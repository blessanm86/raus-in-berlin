import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { expect, it, afterEach } from 'vitest';
import { RunIdSchema, type CollectionScope } from '@raus-in-berlin/events';
import { bodyDocument, decodeBodyDocument } from '../src/venues/kesselhaus/body-document.js';
import { occurrence, type State } from '../src/venues/kesselhaus/state.js';
import { createCalendarParser, collectKesselhausSource } from '../src/venues/kesselhaus/adapter.js';
import { CALENDAR, kesselhausRegistry } from '../src/venues/kesselhaus/definition.js';
import { SourceTransport } from '../src/sources/transport.js';
const fixtureDirectory = new URL('./fixtures/kesselhaus-body/', import.meta.url),
  read = (name: string) => readFileSync(new URL(name, fixtureDirectory));
const fixture = JSON.parse(read('current-body.json').toString()),
  manifest = JSON.parse(read('manifest.json').toString()),
  stamp = '2026-10-28T05:30:47.865Z',
  runId = RunIdSchema.parse('run:current-body-fixture'),
  id = fixture.id as string,
  prefix = fixture.month.prefix as string;
const hash = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');
const nav = [
  ...Array.from({ length: 26 }, (_, i) => `${2002 + i}-10`),
  ...Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, '0')}`),
]
  .map((p) => `<a href="?part=${p}">${p}</a>`)
  .join('');
const state = (): State => ({
  [prefix + '/copy/current']: structuredClone(fixture.month.copy),
  [prefix + '/meta:base/' + fixture.month.copy.meta.base]: structuredClone(fixture.month.base),
  [prefix + '/meta:de/' + fixture.month.copy.meta.de]: structuredClone(fixture.month.localized),
  ['store.fixture.doc:' + fixture.month.querySuffix]: {
    results: [structuredClone(fixture.month.queryRecord)],
    nextCursor: ['cursor'],
  },
});
const html = (state: State) =>
  nav +
  '<script id="serverApp-state">' +
  JSON.stringify(state)
    .replaceAll('&', '&a;')
    .replaceAll('"', '&q;')
    .replaceAll("'", '&s;')
    .replaceAll('<', '&l;')
    .replaceAll('>', '&g;') +
  '</script>';
const bytes = (doc: unknown) => Buffer.from(JSON.stringify(doc));
const page = (url: string, body: string | Uint8Array, contentType = 'text/html') => ({
  url,
  status: 200,
  contentType,
  body: Buffer.from(body),
  attempts: 1,
  capture: { sha256: hash(body), bodyPath: 'synthetic', provenancePath: 'synthetic' },
});
const scope: CollectionScope = { kind: 'date-bounded', from: '2026-09-12', to: '2026-09-12' };
function pending() {
  const parser = createCalendarParser({ runId, timestamp: stamp, scope });
  parser.parse(page(CALENDAR, html({})));
  return { parser, month: parser.parse(page(fixture.month.url, html(state()))) };
}
const detailState = (record = fixture.staleHtml): State => ({
  [record.prefix + '/copy/current']: structuredClone(record.copy),
  [record.prefix + '/meta:base/' + record.copy.meta.base]: structuredClone(record.base),
  [record.prefix + '/meta:de/' + record.copy.meta.de]: structuredClone(record.localized),
  [record.prefix + '/body:de/' + record.copy.body.de]: {
    content: { type: 'text', data: { desc: 'Synthetic obsolete prose; never promote' } },
  },
});
function awaitingBody() {
  const result = pending();
  result.parser.parse(page(CALENDAR + '/' + id, html(detailState())));
  return result;
}

// Explicit synthetic unrelated-room candidate verifies retention when a required body fails.
function withCandidate(): State {
  const input = state(),
    key = 'synthetic-other',
    p = 'store.fixture.doc:/events//' + key,
    revision = '2026-01-01T00:00:00.000Z';
  input[p + '/copy/current'] = { stamp: revision, meta: { base: revision, de: revision } };
  input[p + '/meta:base/' + revision] = {
    active: true,
    start: fixture.month.base.start,
    venue: '/venues//maschinenhaus',
    notes: [],
    topics: [],
  };
  input[p + '/meta:de/' + revision] = { title: 'Synthetic retained candidate' };
  (input['store.fixture.doc:' + fixture.month.querySuffix] as { results: unknown[] }).results.push({
    id: key,
    urlid: '/events//' + key,
    stamp: 'current',
    prove: revision,
    doc: { start: fixture.month.base.start, active: true },
  });
  return input;
}
const expected = () => bodyDocument(occurrence(state(), id, false)!)!;
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((p) => rm(p, { recursive: true, force: true })));
});
it('binds the official projection and schedules only the exact current body, with separate metadata/body evidence', () => {
  const source = read('current-body.json');
  expect(source.length).toBe(manifest.files[0].bytes);
  expect(hash(source)).toBe(manifest.files[0].sha256);
  const { parser, month } = pending();
  expect(month.observations).toEqual([]);
  expect(month.links).toEqual([{ url: CALENDAR + '/' + id, kind: 'page' }]);
  expect(parser.complete).toBe(false);
  const fallback = parser.parse(page(CALENDAR + '/' + id, html(detailState())));
  expect(fallback.observations).toEqual([]);
  expect(fallback.links).toEqual([{ url: fixture.api.url, kind: 'detail' }]);
  expect(parser.staleHtmlDetails).toHaveLength(1);
  expect(parser.complete).toBe(false);
  const result = parser.parse(
    page(fixture.api.url, bytes(fixture.projectedDocument), 'application/json'),
  );
  expect(result.observations).toHaveLength(1);
  expect(result.scopeProven).toBe(true);
  const observation = result.observations[0]!;
  expect(observation.facts.title).toBe(fixture.expected.title);
  expect(observation.facts.schedule.show?.instant).toBe(fixture.expected.show);
  expect(observation.facts.locationIds).toEqual([fixture.expected.room]);
  expect(observation.facts.description).toContain('X-Perience');
  expect(observation.identity.nativePerformanceId).toBe(id);
  expect(observation.eventUrl).toBe(CALENDAR + '/' + id);
  const refs = observation.evidence;
  expect(
    refs.some((e) => e.url === fixture.month.url && e.locator.includes('native-language:de')),
  ).toBe(true);
  expect(refs.some((e) => e.url === fixture.api.url && e.locator.includes('native-body:de'))).toBe(
    true,
  );
  expect(refs.find((e) => e.locator.startsWith('native-language:'))!.captureHash).toBe(
    hash(html(state())),
  );
  expect(() =>
    parser.parse(page(fixture.api.url, bytes(fixture.projectedDocument), 'application/json')),
  ).toThrow('unexpected-body-document-url');
});
it('rejects wrong project/database/namespace/identity/language/revision and credential-bearing or unrequested URLs', () => {
  const bound = expected();
  for (const url of [
    bound.url.replace('kessel-europe', 'other-project'),
    bound.url.replace('(default)', 'other'),
    bound.url.replace('/books/events/', '/books/users/'),
    bound.url.replace(id, 'other-id'),
    bound.url.replace('body:de', 'body:en'),
    bound.url.replace('.185Z', '.186Z'),
    bound.url + '?key=secret',
    bound.url + '#fragment',
    bound.url.replace('https://', 'https://user:secret@'),
  ])
    expect(() =>
      awaitingBody().parser.parse(page(url, bytes(fixture.projectedDocument), 'application/json')),
    ).toThrow();
  for (const name of [
    bound.name.replace('kessel-europe', 'other-project'),
    bound.name.replace(id, 'other-id'),
    bound.name.replace('body:de', 'body:en'),
    bound.name.replace('.185Z', '.186Z'),
  ])
    expect(() => decodeBodyDocument(bytes({ ...fixture.projectedDocument, name }), bound)).toThrow(
      'body-document-name-mismatch',
    );
  expect(() =>
    decodeBodyDocument(bytes(fixture.projectedDocument), {
      ...bound,
      url: bound.url.replace('kessel-europe', 'other-project'),
    }),
  ).toThrow('invalid-body-document-binding');
});
it('keeps matching HTML final and rejects newer or unidentified HTML instead of falling back', () => {
  const { parser } = pending(),
    current = { ...fixture.month };
  const result = parser.parse(page(CALENDAR + '/' + id, html(detailState(current))));
  expect(result.links).toEqual([]);
  expect(result.observations).toHaveLength(1);
  expect(parser.staleHtmlDetails).toEqual([]);
  const newer = structuredClone(fixture.staleHtml);
  newer.copy.stamp = '2099-01-01T00:00:00.000Z';
  expect(() => pending().parser.parse(page(CALENDAR + '/' + id, html(detailState(newer))))).toThrow(
    'occurrence-changed-during-crawl',
  );
  expect(() => pending().parser.parse(page(CALENDAR + '/' + id, html({})))).toThrow(
    'required-detail-hydration-missing',
  );
});
it('requires safe explicit native pointers and preserves German preference over English body pointers', () => {
  for (const revision of ['../old', 'x/y', 'x?key=secret', 'x#part', '%2e%2e', 'x'.repeat(129)]) {
    const row = occurrence(state(), id, false)!;
    row.copy.body!.de = revision;
    row.bodyPath = prefix + '/body:de/' + revision;
    expect(() => bodyDocument(row)).toThrow('invalid-body-document-pointer');
  }
  const en = state(),
    copy = structuredClone(fixture.month.copy);
  copy.meta.en = copy.meta.de;
  copy.body.en = copy.body.de;
  en[prefix + '/copy/current'] = copy;
  en[prefix + '/meta:en/' + copy.meta.en] = { title: 'English' };
  expect(bodyDocument(occurrence(en, id, false)!)!.language).toBe('de');
  delete copy.meta.de;
  delete copy.body.de;
  expect(bodyDocument(occurrence(en, id, false)!)!.url).toContain('/body:en/');
  const row = occurrence(state(), id, false)!;
  row.bodyPath = 'wrong';
  expect(() => bodyDocument(row)).toThrow('inconsistent-body-document-pointer');
});
it('rejects malformed typed unions, unsafe numeric values, invalid JSON/UTF8 and unexpected envelopes', () => {
  for (const field of [
    { stringValue: 'x', integerValue: '1' },
    { integerValue: '9007199254740993' },
    { integerValue: '1.5' },
    { doubleValue: 'NaN' },
    { doubleValue: 9007199254740992 },
    { bytesValue: 'YWJj' },
    { mapValue: { unexpected: {} } },
    { arrayValue: { values: {} } },
  ])
    expect(() =>
      decodeBodyDocument(
        bytes({ ...fixture.projectedDocument, fields: { content: field } }),
        expected(),
      ),
    ).toThrow();
  for (const body of [Buffer.from('{bad'), Buffer.from([0xc3, 0x28])])
    expect(() => decodeBodyDocument(body, expected())).toThrow('invalid-body-document-json');
  expect(() =>
    decodeBodyDocument(bytes({ ...fixture.projectedDocument, other: 'field' }), expected()),
  ).toThrow('unexpected-body-document-envelope');
  expect(() =>
    decodeBodyDocument(
      bytes({ ...fixture.projectedDocument, fields: { content: { stringValue: 'not-object' } } }),
      expected(),
    ),
  ).toThrow('invalid-state-object');
});
it('bounds decoder depth/values/bytes and constructs maps without prototype mutation', () => {
  let value: unknown = { stringValue: 'text' };
  for (let i = 0; i < 70; i++) value = { mapValue: { fields: { nested: value } } };
  expect(() =>
    decodeBodyDocument(
      bytes({ ...fixture.projectedDocument, fields: { content: value } }),
      expected(),
    ),
  ).toThrow('body-document-value-limit');
  const huge = {
    mapValue: {
      fields: {
        items: {
          arrayValue: { values: Array.from({ length: 50001 }, () => ({ nullValue: null })) },
        },
      },
    },
  };
  expect(() =>
    decodeBodyDocument(
      bytes({ ...fixture.projectedDocument, fields: { content: huge } }),
      expected(),
    ),
  ).toThrow('body-document-value-limit');
  expect(() => decodeBodyDocument(Buffer.alloc(5000001), expected())).toThrow(
    'body-document-byte-limit',
  );
  const proto = JSON.parse('{"mapValue":{"fields":{"__proto__":{"stringValue":"own-data"}}}}');
  const decoded = decodeBodyDocument(
    bytes({ ...fixture.projectedDocument, fields: { content: proto } }),
    expected(),
  );
  expect(Object.getPrototypeOf(decoded.content)).toBe(Object.prototype);
  expect(Object.hasOwn(decoded.content as object, '__proto__')).toBe(true);
  expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
});
it('retains strict HTML details when current metadata or explicit same-language body pointer is unavailable', () => {
  for (const mode of ['no-pointer', 'missing-metadata']) {
    const input = state();
    if (mode === 'no-pointer') {
      const copy = structuredClone(fixture.month.copy);
      delete copy.body;
      input[prefix + '/copy/current'] = copy;
    } else delete input[prefix + '/meta:de/' + fixture.month.copy.meta.de];
    const parser = createCalendarParser({ runId, timestamp: stamp, scope });
    parser.parse(page(CALENDAR, html({})));
    expect(
      parser.parse(page(fixture.month.url, html(input))).links.map((link) => link.url),
    ).toEqual([CALENDAR + '/' + id]);
  }
});
it('counts API GETs under native shared/source caps and fails closed without promoting month-only observations', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'body-doc-'));
  directories.push(directory);
  for (const mode of [
    'success',
    'matching',
    'shared-cap',
    'source-cap',
    'http',
    'primary-http',
    'malformed',
    'wrong-name',
    'wrong-locale',
  ]) {
    const calls: string[] = [];
    const transport = new SourceTransport({
      runId,
      allowedHosts: kesselhausRegistry.sources[0]!.allowedHosts,
      captureRoot: directory,
      now: () => Date.parse(stamp),
      maxRequests: mode === 'shared-cap' ? 3 : 20,
      fetch: async (input) => {
        const url = String(input);
        calls.push(url);
        if (url === CALENDAR + '/' + id)
          return mode === 'primary-http'
            ? new Response('unavailable', { status: 404 })
            : new Response(
                html(detailState(mode === 'matching' ? fixture.month : fixture.staleHtml)),
                { headers: { 'content-type': 'text/html' } },
              );
        if (url === fixture.api.url) {
          const doc = structuredClone(fixture.projectedDocument);
          if (mode === 'wrong-name') doc.name = doc.name.replace(id, 'wrong-id');
          if (mode === 'wrong-locale') doc.name = doc.name.replace('body:de', 'body:en');
          return mode === 'http'
            ? new Response('unavailable', { status: 404 })
            : new Response(mode === 'malformed' ? '{invalid' : JSON.stringify(doc), {
                headers: { 'content-type': 'application/json' },
              });
        }
        const part = new URL(url).searchParams.get('part'),
          empty = {
            ['store.fixture.doc:/events/content$query/partly|asc|' +
            JSON.stringify({ filter: { start: { from: '2026-08', to: '2026-09' } }, limit: 500 })]:
              { results: [], nextCursor: [] },
          };
        return new Response(
          url === CALENDAR ? html({}) : part === '2026-09' ? html(withCandidate()) : html(empty),
          { headers: { 'content-type': 'text/html' } },
        );
      },
    });
    const result = await collectKesselhausSource(
      { runId, scope },
      { transport, clock: () => stamp },
      mode === 'source-cap' ? { maxRequests: 3 } : {},
    );
    if (mode === 'success' || mode === 'matching') {
      expect(result.status).toBe('success');
      expect(result.scopeComplete).toBe(true);
      expect(result.observations).toHaveLength(2);
      expect(calls).toHaveLength(mode === 'matching' ? 3 : 4);
      expect(result.requestCount).toBe(mode === 'matching' ? 3 : 4);
      if (mode === 'matching') expect(calls).not.toContain(fixture.api.url);
    } else {
      expect(result.status).not.toBe('success');
      expect(result.scopeComplete).toBe(false);
      expect(result.observations).toHaveLength(1);
      expect(result.observations[0]!.facts.title).toBe('Synthetic retained candidate');
      expect(calls).toHaveLength(
        ['shared-cap', 'source-cap', 'primary-http'].includes(mode) ? 3 : 4,
      );
      if (mode === 'http' || mode === 'primary-http') {
        expect(result.diagnostics.some((d) => d.code === 'required-detail-failed')).toBe(true);
        expect(result.partitions[0]!.detailFailureCount).toBe(1);
      }
    }
  }
});
