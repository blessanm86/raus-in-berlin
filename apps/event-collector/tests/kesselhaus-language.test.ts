import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { RunIdSchema } from '@raus-in-berlin/events';
import { occurrence, decode, type State } from '../src/venues/kesselhaus/state.js';
import { createCalendarParser } from '../src/venues/kesselhaus/adapter.js';
import { normalize, hash } from '../src/venues/kesselhaus/normalize.js';
import { CALENDAR, SOURCE } from '../src/venues/kesselhaus/definition.js';
const directory = new URL('./fixtures/kesselhaus-language/', import.meta.url),
  read = (name: string) => readFileSync(new URL(name, directory));
const fixture = JSON.parse(read('english-only.json').toString()),
  manifest = JSON.parse(read('manifest.json').toString());
const id = fixture.id as string,
  prefix = fixture.provenance.prefix as string,
  timestamp = '2026-10-28T05:30:47.865Z',
  runId = RunIdSchema.parse('run:language-fixture');
const baseState = (): State => ({
  [prefix + '/copy/current']: structuredClone(fixture.copy),
  [prefix + '/meta:base/' + fixture.copy.meta.base]: structuredClone(fixture.base),
  [prefix + '/meta:en/' + fixture.copy.meta.en]: structuredClone(fixture.localized),
  [prefix + '/body:en/' + fixture.copy.body.en]: structuredClone(fixture.body),
});
const ref = {
  sourceId: SOURCE,
  runId,
  url: CALENDAR + '/' + id,
  captureHash: fixture.provenance.sha256,
  locator: 'native-detail',
  excerpt: null,
};
const encoded = (state: State) =>
  JSON.stringify(state)
    .replaceAll('&', '&a;')
    .replaceAll('"', '&q;')
    .replaceAll("'", '&s;')
    .replaceAll('<', '&l;')
    .replaceAll('>', '&g;');
const nav = [
  ...Array.from({ length: 26 }, (_, i) => `${2002 + i}-10`),
  ...Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, '0')}`),
]
  .map((p) => `<a href="?part=${p}">${p}</a>`)
  .join('');
function page(url: string, state: State) {
  const body = Buffer.from(nav + '<script id="serverApp-state">' + encoded(state) + '</script>');
  return {
    url,
    status: 200,
    contentType: 'text/html',
    body,
    attempts: 1,
    capture: { sha256: hash(body.toString()), bodyPath: 'synthetic', provenancePath: 'synthetic' },
  };
}
it('binds the compact exact official English-only projection and preserves original title/prose/time/language evidence', () => {
  const bytes = read('english-only.json');
  expect(bytes.length).toBe(manifest.files[0].bytes);
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(manifest.files[0].sha256);
  expect(manifest.sourceBodySHA256).toBe(fixture.provenance.sha256);
  const row = occurrence(baseState(), id, 'detail')!;
  expect(row.language).toBe('en');
  expect(row.metadataPath).toBe(fixture.provenance.metadataPath);
  expect(row.bodyPath).toBe(fixture.provenance.bodyPath);
  const result = normalize(row, [ref], timestamp);
  expect(result.facts.title).toBe('The United Kingdolls: Reunited! - Berlin');
  expect(result.facts.description).toContain('World Of Wonder & ITDEVENTS presents');
  expect(result.facts.schedule.show).toMatchObject({
    localDate: '2026-01-23',
    localTime: '20:00:00',
    instant: '2026-01-23T19:00:00.000Z',
  });
  expect(result.facts.locationIds).toEqual(['location:kesselhaus']);
  expect(result.identity.nativePerformanceId).toBe(id);
  expect(
    result.evidence.some(
      (e) =>
        e.locator.includes('native-language:en') &&
        e.locator.includes(fixture.provenance.metadataPath),
    ),
  ).toBe(true);
});
it('prefers an explicitly published German metadata/body pair without mixing English body text', () => {
  const s = baseState(),
    copy = structuredClone(fixture.copy);
  copy.meta.de = 'german-meta';
  copy.body.de = 'german-body';
  s[prefix + '/copy/current'] = copy;
  s[prefix + '/meta:de/german-meta'] = { title: 'Deutscher Titel' };
  s[prefix + '/body:de/german-body'] = { type: 'text', data: { desc: 'Deutscher Text' } };
  const row = occurrence(s, id, 'detail')!;
  expect(row.language).toBe('de');
  const result = normalize(row, [ref], timestamp);
  expect(result.facts.title).toBe('Deutscher Titel');
  expect(result.facts.description).toBe('Deutscher Text');
  expect(result.evidence.some((e) => e.locator.includes('native-language:de'))).toBe(true);
  delete copy.body.de;
  s[prefix + '/copy/current'] = copy;
  expect(occurrence(s, id, 'detail')!.body).toBeUndefined();
  expect(normalize(occurrence(s, id, 'detail')!, [ref], timestamp).facts.description).toBeNull();
});
it('rejects dangling preferred metadata/body pointers instead of falling back to valid English or neighboring revisions', () => {
  for (const kind of ['meta', 'body']) {
    const s = baseState(),
      copy = structuredClone(fixture.copy);
    copy.meta.de = 'missing';
    if (kind === 'body') {
      s[prefix + '/meta:de/missing'] = { title: 'Deutsch' };
      copy.body.de = 'missing-body';
    }
    s[prefix + '/copy/current'] = copy;
    expect(occurrence(s, id, 'detail')).toBeNull();
  }
  const s = baseState(),
    copy = structuredClone(fixture.copy);
  copy.meta.en = 'unpublished-revision';
  s[prefix + '/copy/current'] = copy;
  expect(occurrence(s, id, 'detail')).toBeNull();
  copy.meta.en = fixture.copy.meta.en;
  copy.body.en = 'wrong-body-revision';
  expect(occurrence(s, id, 'detail')).toBeNull();
});
it('requires supported explicit native metadata and current identity; unsupported-only and ambiguous namespaces fail closed', () => {
  const s = baseState();
  s[prefix + '/copy/current'] = {
    stamp: 'x',
    meta: { base: fixture.copy.meta.base, fr: 'fr' },
    body: { fr: 'fr' },
  };
  s[prefix + '/meta:fr/fr'] = { title: 'Français' };
  expect(occurrence(s, id, 'detail')).toBeNull();
  const missing = baseState();
  delete missing[prefix + '/copy/current'];
  expect(occurrence(missing, id, 'detail')).toBeNull();
  const ambiguous = baseState();
  ambiguous['other.doc:/events//' + id + '/copy/current'] = fixture.copy;
  expect(() => occurrence(ambiguous, id, 'detail')).toThrow('ambiguous-state-key');
  const invalid = baseState();
  invalid[prefix + '/body:en/' + fixture.copy.body.en] = 'not a native body object';
  expect(() => occurrence(invalid, id, 'detail')).toThrow('invalid-state-object');
});
it('supplements exact month membership with the official English-only detail through the unchanged parser gate', () => {
  const parser = createCalendarParser({
    runId,
    timestamp,
    scope: { kind: 'date-bounded', from: '2026-01-23', to: '2026-01-23' },
  });
  parser.parse(page(CALENDAR, {}));
  const query =
    '/events/content$query/partly|asc|' +
    JSON.stringify({ filter: { start: { from: '2026-01', to: '2026-02' } }, limit: 500 });
  const month = parser.parse(
    page(CALENDAR + '?part=2026-01', {
      ['store.test.doc:' + query]: {
        results: [
          {
            id,
            urlid: '/events//' + id,
            stamp: 'current',
            prove: fixture.copy.stamp,
            doc: { active: true, start: fixture.base.start },
          },
        ],
        nextCursor: [],
      },
    }),
  );
  expect(month.links.map((link) => link.url)).toEqual([CALENDAR + '/' + id]);
  const result = parser.parse(
    page(
      CALENDAR + '/' + id,
      decode('<script id="serverApp-state">' + encoded(baseState()) + '</script>').state,
    ),
  );
  expect(result.scopeProven).toBe(true);
  expect(result.observations[0]!.facts.title).toBe(fixture.localized.title);
  const changed = createCalendarParser({
    runId,
    timestamp,
    scope: { kind: 'date-bounded', from: '2026-01-23', to: '2026-01-23' },
  });
  changed.parse(page(CALENDAR, {}));
  changed.parse(
    page(CALENDAR + '?part=2026-01', {
      ['store.test.doc:' + query]: {
        results: [
          {
            id,
            urlid: '/events//' + id,
            stamp: 'current',
            prove: 'different-current',
            doc: { active: true, start: fixture.base.start },
          },
        ],
        nextCursor: [],
      },
    }),
  );
  expect(() => changed.parse(page(CALENDAR + '/' + id, baseState()))).toThrow(
    'occurrence-changed-during-crawl',
  );
});
