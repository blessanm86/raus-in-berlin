import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RunIdSchema, type CollectionScope, type SourceOutcome } from '@raus-in-berlin/events';
import { SourceTransport, type SourceResult } from '../src/sources/transport.js';
import {
  createCalendarParser,
  collectKesselhausSource,
  kesselhausAdapter,
} from '../src/venues/kesselhaus/adapter.js';
import { CALENDAR, SOURCE, location } from '../src/venues/kesselhaus/definition.js';
import {
  closure,
  decode,
  navigation,
  occurrence,
  type State,
} from '../src/venues/kesselhaus/state.js';
import { hash, normalize, plain, utcTime } from '../src/venues/kesselhaus/normalize.js';
import { legacyDetailReplay } from './legacy-detail-replay.js';
const runId = RunIdSchema.parse('run:kesselhaus-fixture'),
  timestamp = '2026-10-25T06:00:00.000Z';
const scope: CollectionScope = { kind: 'all-published' };
// Every graph below is synthetic: 303 empty month responses are not an official full archive replay.
const nav = () =>
  [
    ...Array.from({ length: 26 }, (_, i) => `${2002 + i}-10`),
    ...Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, '0')}`),
  ]
    .map((p) => `<a href="?part=${p}" aria-disabled="false">${p}</a>`)
    .join('');
const encode = (state: State) =>
  JSON.stringify(state)
    .replaceAll('&', '&a;')
    .replaceAll('"', '&q;')
    .replaceAll("'", '&s;')
    .replaceAll('<', '&l;')
    .replaceAll('>', '&g;');
const html = (state: State) =>
  nav() + `<script id="serverApp-state" type="application/json">${encode(state)}</script>`;
const response = (url: string, body: string): SourceResult => ({
  url,
  status: 200,
  contentType: 'text/html',
  body: Buffer.from(body),
  attempts: 1,
  capture: { sha256: hash(body), bodyPath: '/ignored/body', provenancePath: '/ignored/provenance' },
});
const query = (part: string) =>
  '/events/content$query/partly|asc|' +
  JSON.stringify({
    filter: {
      start: {
        from: part,
        to: part.endsWith('-12')
          ? `${Number(part.slice(0, 4)) + 1}-01`
          : `${part.slice(0, 4)}-${String(Number(part.slice(5)) + 1).padStart(2, '0')}`,
      },
    },
    limit: 500,
  });
function native(
  id = 'id-one',
  start = '2026-10-21T18:00:00.000Z',
  venue: string | undefined | null = '/venues//kesselhaus',
  body = true,
): State {
  const p = `store.test.doc:/events//${id}`;
  return {
    [p + '/copy/current']: {
      stamp: 'revision',
      meta: { base: 'revision', de: 'revision' },
      body: { de: 'revision' },
    },
    [p + '/meta:base/revision']: {
      active: true,
      start,
      ...(venue ? { venue } : {}),
      notes: [],
      topics: [],
      type: '/categories//event-types//subs//concert',
    },
    [p + '/meta:de/revision']: { title: 'Synthetic concert' },
    ...(body
      ? {
          [p + '/body:de/revision']: {
            content: { type: 'text', data: { desc: '<p>Programme description</p>' } },
          },
        }
      : {}),
  };
}
function month(part: string, rows: State[] = []): State {
  const values = rows.map((s) => {
    const key = Object.keys(s).find((k) => k.endsWith('/copy/current'))!,
      id = key.split('/events//')[1]!.split('/')[0]!,
      p = key.replace('/copy/current', '');
    return {
      id,
      urlid: `/events//${id}`,
      stamp: 'current',
      prove: 'revision',
      doc: { ...(s[p + '/meta:base/revision'] as Record<string, unknown>) },
    };
  });
  return Object.assign(
    {
      ['store.test.doc:' + query(part)]: {
        results: values,
        nextCursor: values.length ? ['cursor'] : [],
      },
    },
    ...rows,
  );
}
function graph(
  options: {
    row?: State;
    missingDetail?: boolean;
    lateFailure?: boolean;
    repeatBody?: boolean;
  } = {},
) {
  const row = options.row ?? native();
  return async (url: string) => {
    if (url === CALENDAR) return html({});
    if (url.includes('/id-one')) {
      if (options.missingDetail) throw Error('synthetic missing detail');
      return html(row);
    }
    const part = new URL(url).searchParams.get('part')!;
    if (options.lateFailure && part === '2027-12') throw Error('synthetic late failure');
    return html(month(options.repeatBody ? '2026-01' : part, part === '2026-10' ? [row] : []));
  };
}
async function collect(options: Parameters<typeof graph>[0] = {}, limit = 12000) {
  const calls: string[] = [];
  const get = graph(options);
  const transport = new SourceTransport({
    runId,
    allowedHosts: ['www.kesselhaus.net', 'firestore.googleapis.com'],
    maxRequests: 12000,
    now: () => Date.parse(timestamp),
    fetch: async (input) => {
      const url = String(input);
      calls.push(url);
      try {
        return new Response(await get(url), { headers: { 'content-type': 'text/html' } });
      } catch {
        return new Response('synthetic failure', {
          status: 404,
          headers: { 'content-type': 'text/html' },
        });
      }
    },
  });
  return {
    outcome: await collectKesselhausSource(
      { runId, scope },
      { transport, clock: () => timestamp },
      { maxRequests: limit },
    ),
    calls,
  };
}
const parser = () => {
  const p = createCalendarParser({ runId, timestamp });
  p.parse(response(CALENDAR, html({})));
  return p;
};
const evidence = [
  {
    sourceId: SOURCE,
    runId,
    url: CALENDAR,
    captureHash: hash('fixture'),
    locator: 'synthetic',
    excerpt: null,
  },
];
describe('Kesselhaus deterministic adapter with synthetic source graph', () => {
  it('decodes Angular escapes exactly once and preserves inline words/block separators', () => {
    expect(decode(html({ value: 'literal &q; <post-punk> "quoted"' })).state.value).toBe(
      'literal &q; <post-punk> "quoted"',
    );
    expect(plain('<p>post-<b>punk</b></p><p>next<br>line</p><script>secret</script>')).toBe(
      'post-punk next line',
    );
  });
  it('rejects duplicate part keys and ignores disabled ancestor navigation', () => {
    expect(() =>
      navigation(
        decode(html({}) + '<a href="?part=2026-10&amp;part=2026-11">ambiguous</a>').document,
      ),
    ).toThrow('invalid-month-navigation');
    const parts = navigation(
      decode(html({}) + '<div class="disabled"><a href="?part=2002-01">disabled</a></div>')
        .document,
    );
    expect(parts).not.toContain('2002-01');
    expect(() =>
      parser().parse(response(CALENDAR + '?part=2026-10&part=2026-10', html(month('2026-10')))),
    ).toThrow('unexpected-or-repeated-month');
  });
  it('discovers all enabled archive months without a current-date horizon', () => {
    const result = createCalendarParser({ runId, timestamp }).parse(response(CALENDAR, html({})));
    expect(result.links).toHaveLength(303);
    expect(result.links[0]!.url).toContain('2002-10');
    expect(result.links.at(-1)!.url).toContain('2027-12');
    expect(() => closure(['2026-10'])).toThrow('incomplete-year-navigation');
    expect(
      closure([...Array.from({ length: 26 }, (_, i) => `${2002 + i}-10`), '2002-11', '2002-12']),
    ).toHaveLength(303);
  });
  it('accepts complete synthetic 303-month traversal with honest explicit empty months', async () => {
    const { outcome, calls } = await collect();
    expect(outcome.status).toBe('success');
    expect(outcome.observations).toHaveLength(1);
    expect(calls).toHaveLength(304);
    expect(outcome.partitions[0]!.visitedUrls).toContain(`${CALENDAR}?part=2002-10`);
    expect(outcome.partitions[0]!.emptyEvidence).toHaveLength(302);
  }, 20000);
  it('reports the nonterminal navigation root once without changing coverage proof', async () => {
    const { rootHtml, monthHtml, inScopeDate, outOfScopeDate, month } = JSON.parse(
      readFileSync(
        new URL('./fixtures/kesselhaus-adapter/navigation-root.json', import.meta.url),
        'utf8',
      ),
    );
    const monthUrl = `${CALENDAR}?part=${month}`;
    const replay = (date: string, root = rootHtml) =>
      kesselhausAdapter.collect(
        { runId, scope: { kind: 'date-bounded', from: date, to: date } },
        {
          clock: () => timestamp,
          transport: {
            get: async (url) => {
              if (url === CALENDAR) return response(url, root);
              expect(url).toBe(monthUrl);
              return response(url, monthHtml);
            },
          },
        },
      );
    const rootRef = {
      sourceId: SOURCE,
      runId,
      url: CALENDAR,
      captureHash: hash(rootHtml),
      locator: 'enabled-year-month-navigation',
      excerpt: null,
    };
    const rootDiagnostics = (source: SourceOutcome) =>
      source.diagnostics
        .flatMap((d) => d.evidence)
        .filter((ref) => ref.locator === rootRef.locator);
    const nonterminal = await replay(inScopeDate);
    expect(nonterminal.disposition).toBe('accepted');
    const source = nonterminal.sources[0]!;
    expect(source.partitions[0]!.visitedUrls).toEqual([CALENDAR, monthUrl]);
    expect(source.scopeEvidence.map((ref) => ref.captureHash)).toEqual([hash(monthHtml)]);
    expect(source.partitions[0]!.terminationEvidence).toEqual(source.scopeEvidence);
    expect(rootDiagnostics(source)).toEqual([rootRef]);

    const terminal = await replay(outOfScopeDate);
    expect(terminal.disposition).toBe('accepted');
    expect(terminal.sources[0]!.partitions[0]!.termination).toBe('explicit-empty');
    expect(terminal.sources[0]!.scopeEvidence).toEqual([rootRef]);
    expect(rootDiagnostics(terminal.sources[0]!)).toEqual([]);

    const invalid = await replay(inScopeDate, '<script id="serverApp-state">{}</script>');
    expect(invalid.disposition).toBe('quarantined');
    expect(rootDiagnostics(invalid.sources[0]!)).toEqual([]);
  });
  it('ignores unrelated preload hydration and resolves only exact target query', () => {
    const p = parser(),
      state = month('2026-10', [native()]);
    state['store.test.doc:' + query('2026-07')] = {
      results: [{ id: 'preload-no-meta' }],
      nextCursor: ['cursor'],
    };
    const result = p.parse(response(`${CALENDAR}?part=2026-10`, html(state)));
    expect(result.observations).toHaveLength(1);
    expect(result.links).toEqual([]);
    expect(result.scopeProven).toBe(true);
  });
  // Two complete 303-month traversals: allow twice the existing 20-second single-traversal budget.
  it('supplements absent exact body pointers but does not fetch positively excluded-room details', async () => {
    const { outcome, calls } = await collect({
      row: native('id-one', '2026-10-21T18:00:00.000Z', '/venues//kesselhaus', false),
      missingDetail: true,
    });
    expect(outcome.status).toBe('partial');
    expect(calls).toContain(`${CALENDAR}/id-one`);
    expect(outcome.diagnostics.some((d) => d.code === 'failed')).toBe(true);
    expect(outcome.diagnostics.some((d) => d.code === 'required-detail-failed')).toBe(true);
    expect(outcome.partitions[0]!.detailFailureCount).toBe(1);
    expect(outcome.diagnostics.some((d) => d.code === 'calendar-closure-incomplete')).toBe(true);
    const excluded = await collect({
      row: native('id-one', '2026-10-21T18:00:00.000Z', '/venues//maschinenhaus', false),
    });
    expect(excluded.outcome.status).toBe('success');
    expect(excluded.calls).not.toContain(`${CALENDAR}/id-one`);
    expect(excluded.outcome.observations[0]!.facts.locationIds).toEqual([
      location('maschinenhaus'),
    ]);
  }, 40000);
  it('fails closed on missing target, cap500, revision mismatch and repeated IDs', () => {
    for (const kind of ['missing', 'cap', 'revision', 'duplicate', 'empty-cursor']) {
      const p = parser(),
        s = month('2026-10', [native()]);
      const q = s['store.test.doc:' + query('2026-10')] as { results: unknown[] };
      if (kind === 'empty-cursor') q.results = [];
      if (kind === 'missing') delete s['store.test.doc:' + query('2026-10')];
      if (kind === 'cap') q.results = Array(500).fill(q.results[0]);
      if (kind === 'revision') (q.results[0] as { prove: string }).prove = 'changed';
      if (kind === 'duplicate') q.results.push(q.results[0]);
      expect(() => p.parse(response(`${CALENDAR}?part=2026-10`, html(s)))).toThrow();
    }
  });
  // Late-failure and repeated-body cases each traverse 303 months; match the existing finite two-archive allowance.
  it('keeps earlier candidates on late failure and quarantines caps/repeated pages', async () => {
    const late = await collect({ lateFailure: true });
    expect(late.outcome.status).toBe('partial');
    expect(late.outcome.observations).toHaveLength(1);
    const cap = await collect({}, 3);
    expect(cap.outcome.status).toBe('partial');
    expect(cap.outcome.scopeComplete).toBe(false);
    const repeated = await collect({ repeatBody: true });
    expect(repeated.outcome.status).toBe('partial');
    expect(repeated.outcome.diagnostics.some((d) => d.code === 'repeated-page')).toBe(true);
  }, 40000);
  it.each(['title', 'date'])('closes a native month with one missing %s', async (field) => {
    const input = JSON.parse(
      readFileSync(
        new URL('./fixtures/kesselhaus-adapter/missing-row-title.json', import.meta.url),
        'utf8',
      ),
    );
    const expected = ['id-one', 'id-two', 'id-three', 'id-four'];
    const good = expected.map((id, i) =>
      native(id, input.utcStart, i === 0 ? null : '/venues//maschinenhaus'),
    );
    const control = `store.test.doc:/events//${expected[0]}`;
    good[0]![`${control}/body:de/revision`] = {
      type: 'text',
      data: { desc: `<p>${input.invalidDoors}</p>` },
    };
    const missing = native(input.id, input.utcStart, '/venues//kesselhaus');
    const key = `store.test.doc:/events//${input.id}`;
    if (field === 'title') missing[`${key}/meta:de/revision`] = {};
    else delete (missing[`${key}/meta:base/revision`] as State).start;
    Object.assign(missing[`${key}/meta:base/revision`] as object, {
      notes: ['/categories//event-notes//subs//cancelled'],
    });
    missing[`${key}/body:de/revision`] = { type: 'text', data: { desc: `<p>${input.notice}</p>` } };
    const bounded = { kind: 'date-bounded', from: '2026-10-26', to: '2026-10-26' } as const;
    const state = month('2026-10', [...good, missing]);
    delete (state[`${control}/meta:base/revision`] as State).start;
    const body = html(state);
    const replay = (monthBody: string, previous?: SourceOutcome) =>
      kesselhausAdapter.collect(
        { runId, scope: bounded },
        {
          transport: {
            get: async (url) => {
              if (url === CALENDAR) return response(url, html({}));
              expect(url).toBe(`${CALENDAR}?part=2026-10`);
              return response(url, monthBody);
            },
          },
          clock: () => timestamp,
          ...(previous && { previous }),
        },
      );
    const baseline = await replay(body.replace(input.invalidDoors, input.priorDoors));
    expect(baseline.sources[0]?.observations[0]?.facts.schedule.doors?.localTime).toBe('18:30:00');
    const res = await replay(body, baseline.sources[0]);
    expect(res.disposition).toBe('accepted');
    const out = res.sources[0]!;
    expect(out.observations.map((o) => o.identity.nativePerformanceId).sort()).toEqual(
      [...expected].sort(),
    );
    expect(out.observations[0]!.facts.locationIds).toEqual([location('kesselhaus')]);
    expect(out.observations[1]!.facts.locationIds).toEqual([location('maschinenhaus')]);
    expect(out.observations[0]!.facts.schedule.show?.localDate).toBe('2026-10-26');
    expect(out.observations[0]!.facts.schedule.doors).toBeNull();
    expect(out.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'optional-field-loss',
        message: 'Previously known fields: doors',
      }),
    );
    expect(out.diagnostics.filter((d) => d.code === 'unusable-doors-time')).toHaveLength(1);
    expect(out.diagnostics.filter((d) => d.code === 'room-fallback')).toHaveLength(1);
    const drop = out.diagnostics.filter((d) => d.code === `row-dropped-missing-${field}`);
    expect(drop).toHaveLength(1);
    expect(drop[0]!.evidence[0]).toMatchObject({ captureHash: hash(body), locator: 'row:5' });
    expect(out.diagnostics).toContainEqual({
      code: 'dropped-row-status-notice',
      message: expect.stringContaining(input.notice),
      evidence: drop[0]!.evidence,
    });
  });
  it('uses Berlin date bounds, including the preceding UTC month at a local midnight boundary', () => {
    const p = createCalendarParser({
      runId,
      timestamp,
      scope: { kind: 'date-bounded', from: '2026-11-01', to: '2026-11-01' },
    });
    const initial = p.parse(response(CALENDAR, html({})));
    expect(initial.links.map((l) => l.url)).toEqual([
      CALENDAR + '?part=2026-10',
      CALENDAR + '?part=2026-11',
    ]);
    const inside = native('boundary', '2026-10-31T23:30:00.000Z'),
      outside = native('outside', '2026-10-31T20:00:00.000Z');
    const result = p.parse(
      response(CALENDAR + '?part=2026-10', html(month('2026-10', [inside, outside]))),
    );
    expect(result.observations.map((o) => o.identity.nativePerformanceId)).toEqual(['boundary']);
    expect(result.observations[0]!.facts.schedule.show?.localDate).toBe('2026-11-01');
    p.parse(response(CALENDAR + '?part=2026-11', html(month('2026-11'))));
    expect(p.complete).toBe(true);
  });
  it('preserves ambiguous/nonexistent explicitly labelled doors and undated TBA as current review', () => {
    for (const [start, resolution] of [
      ['2026-03-29T18:00:00.000Z', 'nonexistent'],
      ['2026-10-25T18:00:00.000Z', 'ambiguous'],
    ]) {
      const row = occurrence(native('dst', start), 'dst', true)!;
      row.body = { content: { type: 'text', data: { desc: 'Einlass: 02:30 Uhr' } } };
      expect(normalize(row, evidence, timestamp).facts.schedule.doors).toMatchObject({
        resolution,
        instant: null,
        offset: null,
      });
    }
    const row = occurrence(native('tba', '2026-10-01T18:00:00.000Z', null), 'tba', true)!;
    row.base.notes = ['/categories//event-notes//subs//relocated'];
    row.localized.subtitle = 'Verlegt auf tba';
    const result = normalize(row, evidence, timestamp);
    expect(result.facts.lifecycle).toBe('postponed');
    expect(result.facts.schedule.show).toBeNull();
    expect(result.facts.notices[0]!.priorSchedule!.show!.localDate).toBe('2026-10-01');
  });
  it('retains explicitly inactive non-rendered records as context, while contradictions and missing active fail closed', () => {
    const inactive = native('inactive');
    (
      inactive['store.test.doc:/events//inactive/meta:base/revision'] as { active: boolean }
    ).active = false;
    const state = month('2026-10', [inactive]);
    delete (
      state['store.test.doc:' + query('2026-10')] as { results: { doc: { active?: boolean } }[] }
    ).results[0]!.doc.active;
    const p = parser(),
      result = p.parse(response(CALENDAR + '?part=2026-10', html(state)));
    expect(result.observations).toEqual([]);
    expect(result.emptyEvidence).toBe(true);
    expect(p.inactiveContexts).toHaveLength(1);
    expect(() =>
      parser().parse(
        response(
          CALENDAR + '?part=2026-10',
          html(state) + `<a href="${CALENDAR}/inactive">visible</a>`,
        ),
      ),
    ).toThrow('inactive-rendered-publication-conflict');
    delete (inactive['store.test.doc:/events//inactive/meta:base/revision'] as { active?: boolean })
      .active;
    expect(() =>
      parser().parse(response(CALENDAR + '?part=2026-10', html(month('2026-10', [inactive])))),
    ).toThrow();
  });
  it('distinguishes an absent optional German body pointer on full detail from a missing referenced body', () => {
    const row = native('id-one');
    const copy = row['store.test.doc:/events//id-one/copy/current'] as { body?: { de: string } };
    delete copy.body;
    const p = parser();
    expect(
      p.parse(response(CALENDAR + '?part=2026-10', html(month('2026-10', [row])))).links,
    ).toHaveLength(1);
    const full = p.parse(response(CALENDAR + '/id-one', html(row)));
    expect(full.observations[0]!.facts.description).toBeNull();
    const missing = native('id-one', '2026-10-21T18:00:00.000Z', '/venues//kesselhaus', false);
    const other = parser();
    other.parse(response(CALENDAR + '?part=2026-10', html(month('2026-10', [missing]))));
    expect(other.parse(response(CALENDAR + '/id-one', html(missing))).links[0]!.url).toContain(
      'https://firestore.googleapis.com/',
    );
  });
  it('keeps native joint-room occurrence singular and source status separate from biography text', () => {
    const s = native('joint', '2026-10-03T20:00:00.000Z', '/venues//kesselhaus-maschinenhaus');
    const row = occurrence(s, 'joint', true)!;
    row.body = {
      content: {
        type: 'text',
        data: {
          desc: 'They played sold-out shows, recorded in Studio and cancelled a rehearsal. Einlass 19:00 in their old biography.',
        },
      },
    };
    const result = normalize(row, evidence, timestamp);
    expect(result.facts.locationIds).toEqual([location('kesselhaus'), location('maschinenhaus')]);
    expect(result.facts.lifecycle).toBe('scheduled');
    expect(result.facts.availability).toBe('unknown');
    expect(result.facts.schedule.doors).toBeNull();
    expect(result.identity.nativePerformanceId).toBe('joint');
  });
  it('retains explicit doors and UTC DST conversions, refusing to invent end time', () => {
    expect(utcTime('2026-08-08T18:00:00.000Z')).toMatchObject({
      localTime: '20:00:00',
      offset: '+02:00',
    });
    expect(utcTime('2026-11-05T19:00:00.000Z')).toMatchObject({
      localTime: '20:00:00',
      offset: '+01:00',
    });
    const row = occurrence(native(), 'id-one', true)!;
    row.body = { content: { type: 'text', data: { desc: 'Einlass ab 19:00 Uhr' } } };
    expect(normalize(row, evidence, timestamp).facts.schedule).toMatchObject({
      doors: { localTime: '19:00:00' },
      end: null,
    });
  });
  it('preserves identity-bearing ticket queries while dropping credential-bearing links', () => {
    const row = occurrence(native(), 'id-one', true)!;
    row.base.tickets = [
      { url: 'https://tickets.example/show?eventdate_id=123&author=venue' },
      { url: 'https://tickets.example/show?X-Amz-Signature=secret' },
      { url: 'https://tickets.example/show#access_token=secret' },
    ];
    expect(normalize(row, evidence, timestamp).ticketUrls).toEqual([
      'https://tickets.example/show?eventdate_id=123&author=venue',
    ]);
  });
  it('provider remains quarantined when complete source proof fails', async () => {
    const transport = {
      get: async () => {
        throw Error('synthetic failed source');
      },
    };
    const result = await kesselhausAdapter.collect(
      { runId, scope },
      { transport, clock: () => timestamp },
    );
    expect(result.disposition).toBe('quarantined');
    expect(result.acceptedPartitions).toEqual([]);
  });
});
const official = JSON.parse(
  readFileSync(
    new URL('./fixtures/kesselhaus-audit/official-records.json', import.meta.url),
    'utf8',
  ),
) as {
  id: string;
  prefix: string;
  pointers: { meta: { base: string; de: string } };
  base: Record<string, unknown>;
  de: Record<string, unknown>;
}[];
const detailCrawlFixture = new URL(
  './fixtures/kesselhaus-audit/detail-crawl-replay.json',
  import.meta.url,
);
legacyDetailReplay(
  detailCrawlFixture,
  kesselhausAdapter,
  () => {
    const { ids, target } = JSON.parse(readFileSync(detailCrawlFixture, 'utf8')) as {
      ids: string[];
      target: string;
    };
    const rows = ids.map((id) => {
      const record = official.find((row) => row.id === id)!;
      const state = native(id);
      const prefix = `store.test.doc:/events//${id}`;
      state[prefix + '/meta:base/revision'] = record.base;
      state[prefix + '/meta:de/revision'] = record.de;
      return { state, part: (record.base.start as string).slice(0, 7), prefix };
    });
    const october = month(
      '2026-10',
      rows.filter((r) => r.part === '2026-10').map((r) => r.state),
    );
    // The monthly query retains the native ID and revision, but no inline target hydration.
    for (const key of Object.keys(rows[0]!.state)) delete october[key];
    return new Map([
      [CALENDAR, html({})],
      [CALENDAR + '?part=2026-10', html(october)],
      [
        CALENDAR + '?part=2026-11',
        html(
          month(
            '2026-11',
            rows.filter((r) => r.part === '2026-11').map((r) => r.state),
          ),
        ),
      ],
      [target, html(rows[0]!.state)],
    ]);
  },
  (body) => body.replace(/(&q;title&q;:&q;).*?(&q;)/, '$1$2'),
);

describe('Kesselhaus official metadata projections in explicitly synthetic state wrappers', () => {
  function projected(id: string) {
    const original = official.find((x) => x.id === id)!;
    const state = native(id);
    const prefix = `store.test.doc:/events//${id}`;
    state[prefix + '/meta:base/revision'] = original.base;
    state[prefix + '/meta:de/revision'] = original.de;
    return occurrence(state, id, true)!;
  }
  it('preserves all three original sold-out misses and the newly changed Eule status', () => {
    for (const id of [
      '-OtmWYPKHQMvGKaNU91a',
      '-OqAiMZ-_uoRuoI0OUKN',
      '-P2vwZKKXRC1khyyNe5w',
      '-OgHag3p1piAQTrWvoN_',
    ])
      expect(normalize(projected(id), evidence, timestamp).facts.availability).toBe('sold_out');
  });
  it('retains cancellation, offsite movement and separate original/new Manolito IDs', () => {
    expect(normalize(projected('-OxB3oh44_8hcE4RxpTC'), evidence, timestamp).facts.lifecycle).toBe(
      'cancelled',
    );
    expect(
      normalize(projected('-Ot8eAezRGAibrJvevaC'), evidence, timestamp).facts.locationIds,
    ).toEqual([location('hole44')]);
    expect(
      normalize(projected('-OfdKrL7T0EkgDeoSd6-'), evidence, timestamp).facts.locationIds,
    ).toEqual([location('huxleys')]);
    const a = normalize(projected('-OyIYw1adArOdmuBAYkK'), evidence, timestamp),
      b = normalize(projected('-P2s0tlWUUYMdjRcgZoo'), evidence, timestamp);
    expect(a.facts.lifecycle).toBe('rescheduled');
    expect(a.facts.kind).toBe('notice');
    expect(a.identity.occurrenceKey).not.toBe(b.identity.occurrenceKey);
    expect(a.facts.schedule.show?.localDate).toBe('2026-11-09');
    expect(b.facts.schedule.show?.localDate).toBe('2027-08-17');
  });
});

it('pins official publication edges and disabled-child evidence to source capture hashes', () => {
  const bytes = readFileSync(
    new URL('./fixtures/kesselhaus-adapter/publication-edges.json', import.meta.url),
  );
  expect(hash(bytes.toString())).toBe(
    '338562603a36099c91aecd2fc489a9594b95424ed045b8c16fb7b423bb04dc6d',
  );
  const edge = JSON.parse(bytes.toString());
  for (const row of edge.records) {
    expect(row.base.active).toBe(false);
    expect(row.queryResult.doc).not.toHaveProperty('active');
    expect(row.visibleOccurrenceLinkPresent).toBe(false);
    expect(row.captureHash).toMatch(/^[a-f0-9]{64}$/);
  }
  expect(edge.clientFilter.exact).toContain('exec:"client"');
  expect(edge.disabledChild.exact).toContain('month disabled');
});

const relocationProjection = JSON.parse(
  readFileSync(
    new URL('./fixtures/kesselhaus-adapter/relocations-2026-11-11.json', import.meta.url),
    'utf8',
  ),
) as { cases: { id: string; sourceUrl: string; captureHash: string; state: State }[] };
describe('original selected MODUS/Astra relocation metadata', () => {
  it.each(relocationProjection.cases)(
    'resolves $id from the exact selected notice, retaining native time and identity',
    (f) => {
      const row = occurrence(f.state, f.id, false)!;
      const refs = [
        {
          ...evidence[0]!,
          url: f.sourceUrl,
          captureHash: f.captureHash,
          locator: 'exact-selected-native-metadata-projection',
        },
      ];
      const o = normalize(row, refs, '2026-11-11T07:11:26.000Z');
      const target = f.id === '-OzqhrrRfRjad_31TTuT' ? 'modus' : 'astra';
      expect(o.facts.locationIds).toEqual([location(target)]);
      expect(o.identity.nativePerformanceId).toBe(f.id);
      expect(o.facts.schedule.show!.instant).toBe(row.base.start);
      expect(o.facts.notices).toContainEqual(
        expect.objectContaining({
          kind: 'relocation',
          text: expect.stringContaining(target === 'modus' ? 'MODUS' : 'Astra'),
          replacementOccurrenceId: null,
        }),
      );
      expect(o.facts.locationIds).not.toContain(location('kesselhaus'));
    },
  );
  it('leaves negated, conditional, competing or biography-only destinations unresolved', () => {
    for (const subtitle of [
      'Hinweis: Das Konzert wurde nicht vom Kesselhaus ins MODUS verlegt!',
      'Falls die Show ins Astra verlegt wird',
      'Die Show wird aus dem Kesselhaus in das Astra oder ins Huxleys HOCHVERLEGT!',
      'Biografie über MODUS',
    ]) {
      const f = relocationProjection.cases[0]!,
        row = occurrence(structuredClone(f.state), f.id, false)!;
      row.localized.subtitle = subtitle;
      expect(normalize(row, evidence, timestamp).facts.locationIds).toEqual([]);
    }
    const f = relocationProjection.cases[0]!,
      row = occurrence(structuredClone(f.state), f.id, false)!;
    row.localized.subtitle = '';
    row.body = {
      content: {
        type: 'text',
        data: {
          desc: '<p>Biography: Die Show wird aus dem Kesselhaus in das Astra HOCHVERLEGT!</p>',
        },
      },
    };
    expect(normalize(row, evidence, timestamp).facts.locationIds).toEqual([]);
  });
});
