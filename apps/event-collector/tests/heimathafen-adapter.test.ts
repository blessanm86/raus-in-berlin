import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RunIdSchema, type CollectionScope } from '@raus-in-berlin/events';
import {
  createInventoryParser,
  collectHeimathafenSource,
  heimathafenAdapter,
} from '../src/venues/heimathafen-neukoelln/adapter.js';
import {
  acfTime,
  hash,
  ticketPerformanceId,
  plain,
  resolveRooms,
} from '../src/venues/heimathafen-neukoelln/normalize.js';
import { API, heimathafenRegistry } from '../src/venues/heimathafen-neukoelln/definition.js';
import type { SourceResult } from '../src/sources/transport.js';
const fixture = (file: string) =>
  JSON.parse(
    readFileSync(new URL(`./fixtures/heimathafen-audit/${file}`, import.meta.url), 'utf8'),
  );
const official = fixture('official-records.json');
const terms = fixture('official-terms.json');
const runId = RunIdSchema.parse('run:heimathafen-fixture');
const timestamp = '2026-10-24T12:00:00.000Z';
const scope: CollectionScope = { kind: 'all-published' };
const response = (
  kind: string,
  values: unknown[],
  page = 1,
  total = values.length,
): SourceResult => {
  const body = Buffer.from(JSON.stringify(values));
  const pages = Math.ceil(total / 100);
  return {
    url: `${API}${kind}?per_page=100&page=${page}`,
    status: 200,
    contentType: 'application/json; charset=UTF-8',
    body,
    attempts: 1,
    capture: {
      sha256: hash(body.toString()),
      bodyPath: '/ignored/body',
      provenancePath: '/ignored/provenance',
    },
    safePaginationHeaders: {
      'x-wp-total': String(total),
      'x-wp-totalpages': String(pages),
      link: [
        page > 1 ? `<${API}${kind}?per_page=100&page=${page - 1}>; rel="prev"` : '',
        page < pages ? `<${API}${kind}?per_page=100&page=${page + 1}>; rel="next"` : '',
      ]
        .filter(Boolean)
        .join(', '),
    },
  };
};
function parserWith(records = structuredClone(official), taxonomy = terms) {
  const parser = createInventoryParser({ runId, timestamp });
  parser.parse(
    response(
      'events_cat',
      taxonomy.filter((t: { taxonomy: string }) => t.taxonomy === 'events_cat'),
    ),
  );
  parser.parse(
    response(
      'events_tag',
      taxonomy.filter((t: { taxonomy: string }) => t.taxonomy === 'events_tag'),
    ),
  );
  const parsed = parser.parse(response('events', records));
  return { parser, parsed };
}
describe('Heimathafen deterministic provider adapter', () => {
  it('expands all 27 official fixture rows, distinct repeat performances and custom taxonomy labels', () => {
    const { parsed, parser } = parserWith();
    expect(parsed.observations).toHaveLength(27);
    const florence = parsed.observations.find((o) => o.identity.productionId === '31375')!;
    expect(florence.facts.schedule.show).toMatchObject({
      localDate: '2027-05-04',
      localTime: '20:00',
      instant: '2027-05-04T18:00:00.000Z',
    });
    expect(florence.facts.schedule.doors?.localTime).toBe('19:00');
    expect(florence.facts.sourceLabels).toContainEqual({ field: 'category', value: 'Musik' });
    const liberty = parsed.observations.filter((o) => o.identity.productionId === '31264');
    expect(liberty).toHaveLength(10);
    expect(new Set(liberty.map((o) => o.identity.occurrenceKey)).size).toBe(10);
    expect(liberty.every((o) => o.identity.keyStrength === 'native_performance_id')).toBe(true);
    expect(parser.normalized!.contexts.map((c) => c.postId)).toContain(29475);
    expect(parsed.observations.some((o) => o.identity.productionId === '29475')).toBe(false);
  });
  it('drops only the titleless performance from a closed published inventory', async () => {
    const { untitledPost, row, remainingPerformances } = fixture('missing-title.json');
    const records = structuredClone(official);
    delete records.find((p: { id: number }) => p.id === untitledPost).title;
    const result = await heimathafenAdapter.collect(
      { runId, scope },
      {
        clock: () => timestamp,
        transport: {
          async get(url) {
            const kind = new URL(url).pathname.split('/').at(-1)!;
            return response(
              kind,
              kind === 'events'
                ? records
                : terms.filter((term: { taxonomy: string }) => term.taxonomy === kind),
            );
          },
        },
      },
    );
    expect(result.disposition).toBe('accepted');
    expect(result.sources[0]!.observations).toHaveLength(remainingPerformances);
    expect(
      result.sources[0]!.observations.some((o) => o.identity.productionId === String(untitledPost)),
    ).toBe(false);
    expect(result.sources[0]!.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'row-dropped-missing-title',
        evidence: [
          expect.objectContaining({
            captureHash: response('events', records).capture.sha256,
            locator: `row:${row}`,
          }),
        ],
      }),
    );
  });
  it('drops the missing date but accepts a date-only row and a row without an own link', async () => {
    const { dateOnly, missingDate, missingLink, remainingPerformances } = fixture(
      'required-field-gaps.json',
    );
    const records = structuredClone(official);
    const florence = records.find((p: { id: number }) => p.id === dateOnly.post);
    const row = florence.acf.event_performances[0];
    row.performance_date_time = dateOnly.raw;
    row.performance_status = null;
    row.performance_description = 'Saal • Einlass 25:19 Uhr';
    const relocated = records.find((p: { id: number }) => p.id === missingDate.post);
    relocated.acf.event_performances[0].performance_date_time = '';
    const wholeHouse = records.find((p: { id: number }) => p.id === missingLink.post);
    delete wholeHouse.link;
    wholeHouse.acf.event_performances[0].performance_ticket = missingLink.badTicket;
    const result = await heimathafenAdapter.collect(
      { runId, scope },
      {
        clock: () => timestamp,
        transport: {
          async get(url) {
            const kind = new URL(url).pathname.split('/').at(-1)!;
            return response(
              kind,
              kind === 'events'
                ? records
                : terms.filter((term: { taxonomy: string }) => term.taxonomy === kind),
            );
          },
        },
      },
    );
    expect(result.disposition).toBe('accepted');
    const parsed = result.sources[0]!;
    expect(parsed.scopeComplete).toBe(true);
    expect(parsed.observations).toHaveLength(remainingPerformances);
    expect(
      parsed.observations.find((o) => o.identity.productionId === String(dateOnly.post))?.facts,
    ).toMatchObject({
      lifecycle: 'unknown',
      schedule: {
        show: { localDate: dateOnly.localDate, localTime: null, resolution: 'date_only' },
        doors: null,
      },
    });
    expect(
      parsed.observations.some((o) => o.identity.productionId === String(missingDate.post)),
    ).toBe(false);
    expect(
      parsed.observations.find((o) => o.identity.productionId === String(missingLink.post)),
    ).toMatchObject({
      eventUrl: missingLink.programme,
      detailUrl: null,
      ticketUrls: [],
    });
    expect(
      parsed.observations.find((o) => o.identity.productionId === String(dateOnly.post))?.eventUrl,
    ).toBe(florence.link);
    expect(parsed.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'missing-show-time' }),
        expect.objectContaining({ code: 'missing-status' }),
        expect.objectContaining({ code: 'unparseable-doors' }),
        expect.objectContaining({
          code: 'row-dropped-missing-date',
          evidence: [expect.objectContaining({ locator: expect.stringMatching(/^row:\d+$/) })],
        }),
        expect.objectContaining({ code: 'programme-url-fallback' }),
        expect.objectContaining({ code: 'unparseable-ticket' }),
        expect.objectContaining({
          code: 'dropped-row-status-notice',
          message: expect.stringContaining(missingDate.noticeIncludes),
        }),
      ]),
    );
  });
  it('retains rooms, whole house once, offsite relocation, cancellations and availability separately', () => {
    const { parsed } = parserWith();
    const all = parsed.observations;
    for (const suffix of ['building', 'saal', 'studio', 'rix', 'hof', 'hinterhof', 'rbb', 'lido'])
      expect(
        all.some((o) => o.facts.locationIds.includes(`location:heimathafen-${suffix}` as never)),
      ).toBe(true);
    expect(all.some((o) => o.facts.lifecycle === 'cancelled')).toBe(true);
    expect(all.some((o) => o.facts.availability === 'sold_out')).toBe(true);
    const whole = all.find((o) => o.identity.productionId === '31397')!;
    expect(whole.facts.locationIds).toEqual(['location:heimathafen-building']);
    expect(whole.identity.keyStrength).toBe('fallback');
    const rbb = all.find((o) => o.identity.productionId === '27248')!;
    expect(rbb.facts.locationIds).toEqual(['location:heimathafen-rbb']);
    expect(rbb.facts.notices.some((n) => n.kind === 'relocation')).toBe(true);
    const lido = all.find((o) => o.identity.productionId === '25466')!;
    expect(lido.facts.schedule.show).toBeNull();
    expect(lido.facts.kind).toBe('notice');
    expect(lido.facts.notices.some((n) => n.priorSchedule)).toBe(true);
  });
  it('does not synthesize identity from a production URL, publication date or unstable repeater row index', () => {
    expect(ticketPerformanceId('https://heimathafen-neukoelln.de/billetts')).toBeNull();
    expect(ticketPerformanceId('https://www.eventim.de/artist/production-123')).toBeNull();
    const a = parserWith().parsed.observations;
    const reversed = structuredClone(official).reverse();
    for (const post of reversed)
      if (Array.isArray(post.acf.event_performances)) post.acf.event_performances.reverse();
    const b = parserWith(reversed).parsed.observations;
    expect(a.map((o) => o.id).sort()).toEqual(b.map((o) => o.id).sort());
  });
  it('preserves HTML block boundaries and inline words, excludes scripts, and requires positive production-room context', () => {
    expect(
      plain(
        '<p>Post-<em>punk</em></p><p>Second<br>line &amp; more</p><script>evil()</script><style>.x{}</style>',
      ),
    ).toBe('Post-punk Second line & more');
    expect(resolveRooms('', 'Recorded in Studio / a Saal recording')).toEqual([]);
    expect(resolveRooms('', 'Im Studio aufgenommen / Aufgenommen (Saal)')).toEqual([]);
    expect(resolveRooms('', 'Bestuhlt / Freie Platzwahl (Saal)')).toEqual([
      'location:heimathafen-saal',
    ]);
    expect(resolveRooms('in den rbb Sendesaal', 'Bestuhlt (Saal)')).toEqual([
      'location:heimathafen-rbb',
    ]);
    expect(
      parserWith().parsed.observations.every((o) =>
        o.facts.sourceLabels.every((label) => label.field === 'category'),
      ),
    ).toBe(true);
  });
  it('rejects invalid US dates and preserves DST overlap/gap without invented instants', () => {
    expect(() => acfTime('13/05/2027 8:00 p.m.')).toThrow();
    expect(acfTime('03/29/2026 2:30 a.m.')).toMatchObject({
      resolution: 'nonexistent',
      instant: null,
    });
    expect(acfTime('10/25/2026 2:30 a.m.')).toMatchObject({
      resolution: 'ambiguous',
      instant: null,
    });
    expect(() => acfTime('05/04/2027')).toThrow();
  });
  it('fails changed totals, missing links, wrong page body lengths, layout drift and missing taxonomy labels', () => {
    const parser = createInventoryParser({ runId, timestamp });
    const first = response(
      'events',
      Array.from({ length: 100 }, (_, i) => ({ ...official[0], id: i + 1 })),
      1,
      101,
    );
    parser.parse(first);
    expect(() => parser.parse(response('events', [{ ...official[0], id: 101 }], 2, 102))).toThrow();
    const noLink = response('events', Array(100).fill(official[0]), 1, 101);
    noLink.safePaginationHeaders = { 'x-wp-total': '101', 'x-wp-totalpages': '2' };
    expect(() => createInventoryParser({ runId, timestamp }).parse(noLink)).toThrow();
    expect(() =>
      createInventoryParser({ runId, timestamp }).parse(response('events', [], 1, 1)),
    ).toThrow();
    const broken = structuredClone(official);
    delete broken[0].acf.event_performances;
    expect(() => parserWith(broken)).toThrow();
    const missing = structuredClone(official);
    missing[0].events_tag.push(987654321);
    expect(() => parserWith(missing)).toThrow();
  });
  it('retains actual ticket/day-pass and reschedule edge evidence without row-index identity', () => {
    const records = fixture('official-identity-edge-records.json').filter(
      (post: { id: number }) => ![26918, 26894].includes(post.id),
    );
    const { parsed } = parserWith(records, fixture('official-identity-edge-terms.json'));
    const ultrasound = parsed.observations.filter((o) => o.identity.productionId === '29197');
    expect(ultrasound).toHaveLength(4);
    expect(new Set(ultrasound.map((o) => o.identity.occurrenceKey)).size).toBe(4);
    const pass = ultrasound.find((o) => o.facts.description!.includes('TAGESTICKET'))!;
    expect(pass.facts.kind).toBe('notice');
    expect(pass.identity.keyStrength).toBe('fallback');
    expect(
      ultrasound
        .filter((o) => o.facts.kind === 'performance')
        .every((o) => o.identity.keyStrength === 'native_performance_id'),
    ).toBe(true);
    const gazze = parsed.observations.filter((o) => o.identity.productionId === '16297');
    expect(new Set(gazze.map((o) => o.id)).size).toBe(2);
    expect(
      gazze.find((o) => o.facts.lifecycle === 'rescheduled')!.facts.schedule.show,
    ).toMatchObject({ localDate: '2024-03-25', localTime: null });
    expect(
      gazze.find((o) => o.facts.lifecycle === 'rescheduled')!.facts.notices[0]!.priorSchedule!.show!
        .localDate,
    ).toBe('2023-10-13');
  });
  it('downgrades all conflicting ticket references, retains historical literal rows and blocks current conflicts', async () => {
    const records = fixture('official-identity-edge-records.json').filter((post: { id: number }) =>
      [26918, 26894].includes(post.id),
    );
    const taxonomy = fixture('official-identity-edge-terms.json');
    const { parser, parsed } = parserWith(records, taxonomy);
    const review = parser.normalized!.identityReviews[0]!;
    expect(review).toMatchObject({ historical: true, performanceId: 'reservix.de:2348183' });
    expect(review.evidence).toHaveLength(2);
    const claimants = parsed.observations.filter((o) =>
      o.ticketUrls.some((url) => url.endsWith('/2348183')),
    );
    expect(claimants).toHaveLength(2);
    expect(
      claimants.every((o) => o.identity.keyStrength === 'fallback' && o.facts.kind === 'notice'),
    ).toBe(true);
    expect(new Set(claimants.map((o) => o.id)).size).toBe(2);
    const upcoming = structuredClone(records);
    upcoming[0].acf.event_performances[0].performance_date_time = '01/17/2027 5:00 p.m.';
    const get = async (
      url: string,
      _signal?: AbortSignal,
      budget?: { remainingRequests: number },
    ) => {
      if (budget) budget.remainingRequests--;
      const kind = new URL(url).pathname.split('/').at(-1)!;
      return response(
        kind,
        kind === 'events'
          ? upcoming
          : taxonomy.filter((t: { taxonomy: string }) => t.taxonomy === kind),
      );
    };
    const outcome = await collectHeimathafenSource(
      { runId, scope },
      { transport: { get }, clock: () => timestamp },
    );
    expect(outcome.status).toBe('partial');
    expect(outcome.scopeComplete).toBe(false);
    expect(outcome.observations).toHaveLength(5);
    expect(
      outcome.diagnostics.some(
        (d) => d.code === 'conflicting-ticket-reference-review' && d.evidence.length === 2,
      ),
    ).toBe(true);
  });
  it('accepts reordered WordPress pagination queries and ignores the unrelated API-root link relation', () => {
    const parser = createInventoryParser({ runId, timestamp });
    const page = response(
      'events',
      Array.from({ length: 100 }, (_, i) => ({ ...official[0], id: i + 1 })),
      1,
      101,
    );
    page.safePaginationHeaders = {
      ...page.safePaginationHeaders,
      link: `<https://heimathafen-neukoelln.de/wp-json/>; rel="https://api.w.org/", <${API}events?page=2&per_page=100>; rel="next"`,
    };
    expect(parser.parse(page).links).toEqual([
      { url: `${API}events?per_page=100&page=2`, kind: 'page' },
    ]);
    expect(() => parser.parse(response('events', [{ ...official[0], id: 1 }], 2, 101))).toThrow(
      'duplicate-post-across-pages',
    );
  });
  it('uses the main building rather than assigning an unadvertised room', () => {
    const records = [structuredClone(official[0])];
    records[0].acf.event_performances[0].performance_description = 'Einlass ab 19:00 Uhr';
    records[0].acf.event_text_fields = [{ event_text: 'Heimathafen Neukölln' }];
    const { parsed } = parserWith(records);
    expect(parsed.observations[0]!.facts.locationIds).toEqual(['location:heimathafen-building']);
    expect(parsed.warnings?.map((d) => d.code)).toContain('room-fallback');
  });
  it.each(['published status', 'unknown badge'] as const)(
    'closes the bounded inventory with %s',
    async (kindOfStatus) => {
      const records = structuredClone(official);
      if (kindOfStatus === 'unknown badge')
        Object.assign(
          records.find((post: { id: number }) => post.id === 31375).acf.event_performances[0],
          fixture('unknown-badge.json'),
        );
      const calls: string[] = [];
      const get = async (
        url: string,
        _signal?: AbortSignal,
        budget?: { remainingRequests: number },
      ) => {
        calls.push(url);
        if (budget) budget.remainingRequests--;
        const kind = new URL(url).pathname.split('/').at(-1)!;
        return response(
          kind,
          kind === 'events'
            ? records
            : terms.filter((t: { taxonomy: string }) => t.taxonomy === kind),
        );
      };
      const result = await heimathafenAdapter.collect(
        { runId, scope },
        { transport: { get }, clock: () => timestamp },
      );
      expect(calls).toHaveLength(3);
      expect(result.disposition).toBe('accepted');
      expect(result.sources[0]!.observations).toHaveLength(27);
      const selected = result.sources[0]!.observations.find(
        (o) => o.identity.productionId === '31375',
      );
      expect(selected?.facts).toMatchObject({
        lifecycle: kindOfStatus === 'unknown badge' ? 'unknown' : 'scheduled',
        schedule: { show: { localDate: '2027-05-04', localTime: '20:00' } },
      });
      if (kindOfStatus === 'unknown badge') {
        expect(selected?.facts).toMatchObject({
          availability: 'unknown',
          notices: expect.arrayContaining([
            expect.objectContaining({ kind: 'other', text: 'einlassinfo_folgt' }),
          ]),
        });
        expect(result.sources[0]!.diagnostics).toContainEqual(
          expect.objectContaining({
            code: 'unrecognized-status-notice',
            evidence: [
              expect.objectContaining({
                locator: expect.stringMatching(/\/acf\/event_performances\/0\/performance_status$/),
              }),
            ],
          }),
        );
      }
      expect(
        result.sources[0]!.diagnostics.some((d) => d.code === 'retained-production-context'),
      ).toBe(true);
      expect(heimathafenRegistry.providers[0]!.locationIds).not.toContain(
        'location:heimathafen-rbb',
      );
    },
  );
  it('preserves undated TBA without a room and still reviews a conflicting ticket identity', async () => {
    // Explicit synthetic mutation: prior date is historical, replacement date is genuinely unknown.
    const records = [structuredClone(official[0])];
    const row = records[0].acf.event_performances[0];
    row.performance_date_time = '01/01/2020 8:00 p.m.';
    row.performance_status = 'verlegt';
    row.performance_custom_status_text = 'Verschoben auf tba';
    row.performance_description = '';
    records[0].acf.event_text_fields = [];
    const get = async (
      url: string,
      _signal?: AbortSignal,
      budget?: { remainingRequests: number },
    ) => {
      if (budget) budget.remainingRequests--;
      const kind = new URL(url).pathname.split('/').at(-1)!;
      return response(
        kind,
        kind === 'events'
          ? records
          : terms.filter((t: { taxonomy: string }) => t.taxonomy === kind),
      );
    };
    const outcome = await collectHeimathafenSource(
      { runId, scope },
      { transport: { get }, clock: () => timestamp },
    );
    expect(outcome.status).toBe('success');
    expect(outcome.observations[0]!.facts.schedule.show).toBeNull();
    expect(outcome.observations[0]!.facts.notices.some((n) => n.kind === 'postponement')).toBe(
      true,
    );
    expect(outcome.diagnostics.some((d) => d.code === 'room-fallback')).toBe(true);
    records[0].acf.event_text_fields = [{ event_text: 'Bestuhlt (Saal)' }];
    const second = structuredClone(records[0]);
    second.id = 999;
    second.link = 'https://heimathafen-neukoelln.de/events/synthetic-conflict/';
    second.acf.event_performances[0].performance_date_time = '01/02/2020 8:00 p.m.';
    second.acf.event_performances[0].performance_status = 'default';
    second.acf.event_performances[0].performance_custom_status_text = '';
    records.push(second);
    const conflict = await collectHeimathafenSource(
      { runId, scope },
      { transport: { get }, clock: () => timestamp },
    );
    expect(conflict.status).toBe('partial');
    expect(conflict.observations).toHaveLength(2);
    expect(conflict.diagnostics.some((d) => d.code === 'conflicting-ticket-reference-review')).toBe(
      true,
    );
    expect(
      conflict.diagnostics.some((d) => d.code === 'historical-conflicting-ticket-reference'),
    ).toBe(false);
  });
  it('keeps frozen policy date separate from advancing source clocks', async () => {
    const records = [structuredClone(official[0])];
    records[0].acf.event_performances[0].performance_description = '';
    records[0].acf.event_text_fields = [];
    let tick = Date.parse('2028-01-01T00:00:00Z');
    const get = async (
      url: string,
      _signal?: AbortSignal,
      budget?: { remainingRequests: number },
    ) => {
      if (budget) budget.remainingRequests--;
      const kind = new URL(url).pathname.split('/').at(-1)!;
      return response(
        kind,
        kind === 'events'
          ? records
          : terms.filter((t: { taxonomy: string }) => t.taxonomy === kind),
      );
    };
    const outcome = await collectHeimathafenSource(
      { runId, scope },
      { transport: { get }, clock: () => new Date(tick++).toISOString(), referenceTime: timestamp },
    );
    expect(outcome.status).toBe('success');
    expect(outcome.finishedAt > outcome.startedAt).toBe(true);
    expect(outcome.observations[0]!.firstSeenAt).toBe(timestamp);
  });
  it('traverses every all-published page with stable inventory proof and rejects repeated page bodies', async () => {
    // Explicitly synthetic pagination fixture; official fixture records supply only the schema shape.
    const records = Array.from({ length: 101 }, (_, i) => {
      const post = structuredClone(official[0]);
      post.id = i + 1;
      post.link = `https://heimathafen-neukoelln.de/events/synthetic-${i}/`;
      post.title.rendered = `Synthetic ${i}`;
      post.acf.event_performances[0].performance_ticket = '';
      return post;
    });
    let repeated = false;
    const get = async (
      url: string,
      _signal?: AbortSignal,
      budget?: { remainingRequests: number },
    ) => {
      if (budget) budget.remainingRequests--;
      const u = new URL(url),
        kind = u.pathname.split('/').at(-1)!,
        page = Number(u.searchParams.get('page'));
      if (kind !== 'events')
        return response(
          kind,
          terms.filter((t: { taxonomy: string }) => t.taxonomy === kind),
        );
      return response(
        kind,
        repeated && page === 2
          ? records.slice(0, 100)
          : records.slice((page - 1) * 100, page * 100),
        page,
        101,
      );
    };
    const first = await collectHeimathafenSource(
      { runId, scope },
      { transport: { get }, clock: () => timestamp },
    );
    expect(first.status).toBe('success');
    expect(first.requestCount).toBe(4);
    expect(first.observations).toHaveLength(101);
    expect(first.partitions[0]!.visitedUrls).toContain(`${API}events?per_page=100&page=2`);
    repeated = true;
    const second = await collectHeimathafenSource(
      { runId, scope },
      { transport: { get }, clock: () => timestamp },
    );
    expect(second.status).toBe('partial');
    expect(second.observations).toHaveLength(0);
    expect(second.diagnostics.some((d) => d.code === 'repeated-page')).toBe(true);
  });
  it('accepts an unknown room but rejects unclosed coverage when the request cap is hit', async () => {
    const records = [structuredClone(official[0])];
    records[0].acf.event_performances[0].performance_description = '';
    records[0].acf.event_text_fields = [];
    const get = async (
      url: string,
      _signal?: AbortSignal,
      budget?: { remainingRequests: number },
    ) => {
      if (budget) budget.remainingRequests--;
      const kind = new URL(url).pathname.split('/').at(-1)!;
      return response(
        kind,
        kind === 'events'
          ? records
          : terms.filter((t: { taxonomy: string }) => t.taxonomy === kind),
      );
    };
    const result = await collectHeimathafenSource(
      { runId, scope },
      { transport: { get }, clock: () => timestamp },
    );
    expect(result.status).toBe('success');
    expect(result.scopeComplete).toBe(true);
    expect(result.diagnostics.some((d) => d.code === 'room-fallback')).toBe(true);
    expect(result.observations).toHaveLength(1);
    const capped = await collectHeimathafenSource(
      { runId, scope },
      { transport: { get }, clock: () => timestamp },
      { maxRequests: 2 },
    );
    expect(capped.status).not.toBe('success');
    expect(capped.scopeComplete).toBe(false);
  });
});
