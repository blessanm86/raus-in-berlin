import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { RunIdSchema } from '@raus-in-berlin/events';
import { parseInventory, parseDetail, utcTime } from '../src/venues/bi-nuu/normalize.js';
import { literal } from '../src/venues/bi-nuu/literal.js';
import { EN, SOURCE } from '../src/venues/bi-nuu/definition.js';
import { biNuuAdapter, collectBiNuuSource } from '../src/venues/bi-nuu/adapter.js';
import { cases, inventory, detail, response, graph } from './bi-nuu-fixture.js';
import { legacyDetailReplay } from './legacy-detail-replay.js';

legacyDetailReplay(
  new URL('./fixtures/bi-nuu/detail-crawl-replay.json', import.meta.url),
  biNuuAdapter,
  () => graph(),
  (body) => body.replace(/<h1>[^<]+<\/h1>/, '<h1></h1>'),
);

const runId = RunIdSchema.parse('run:bi-nuu-fixture'),
  stamp = '2026-11-18T19:30:00Z',
  scope = { kind: 'date-bounded' as const, from: '2026-11-18', to: null };
const evidence = (url: string, body: Uint8Array) => ({
  sourceId: SOURCE,
  runId,
  url,
  captureHash: response(url, body).capture.sha256,
  locator: 'controlled',
  excerpt: null,
});
function parse(index: number) {
  const c = cases[index]!,
    b = inventory([c]),
    r = parseInventory(b, EN, evidence(EN, b))[0]!,
    d = detail(c);
  const result = parseDetail(d, r.url, r, evidence(r.url, d), stamp);
  if ('notice' in result) throw new Error('Expected a publishable detail');
  return result.observation;
}
describe('Bi Nuu selected typed UTC source', () => {
  it.each([
    [0, 'ylby4nhhd4ugknn', '2026-11-20', '20:00', '19:00', 'unknown'],
    [1, 'h121snolgv684ji', '2026-11-21', '19:30', '18:30', 'sold_out'],
    [2, 'p858vjvye79vewl', '2026-12-31', '22:00', null, 'unknown'],
    [3, '4o5wvdeqvojixn4', '2027-04-08', '19:00', '18:00', 'unknown'],
    [4, 'qreb5goudypnj4p', '2027-11-05', '20:00', '19:00', 'unknown'],
  ] as const)(
    'retains original%s nativeID/date/labelled clocks',
    (i, id, date, show, doors, availability) => {
      const o = parse(i);
      expect(o.identity.nativePerformanceId).toBe(id);
      expect(o.facts.schedule.show?.localDate).toBe(date);
      expect(o.facts.schedule.show?.localTime).toBe(show);
      expect(o.facts.schedule.doors?.localTime ?? null).toBe(doors);
      expect(o.facts.availability).toBe(availability);
      expect(o.facts.lifecycle).toBe('unknown');
      expect(o.facts.sourceLabels.some((l) => l.field === 'event_type')).toBe(false);
    },
  );

  it.each([5, 6, 7])(
    'preserves original support presentation case%s without making it identity authority',
    (index) => {
      const o = parse(index),
        c = cases[index]!;
      expect(o.facts.sourceLabels).toContainEqual({
        field: 'programme_support',
        value: c.listingSupport,
      });
      expect(o.facts.sourceLabels).toContainEqual({
        field: 'detail_programme_support',
        value: c.item.subtitle_2,
      });
      expect(o.identity.nativePerformanceId).toBe(c.item.id);
      expect(o.evidence).toEqual(
        expect.arrayContaining([
          { ...o.evidence[0], url: EN, locator: 'native-event:' + c.item.id },
          { ...o.evidence[1], url: EN + '/' + c.item.id, locator: 'native-event:' + c.item.id },
        ]),
      );
    },
  );

  it.each(['title', 'start'])(
    'keeps required%s agreement despite optional support formatting',
    (field) => {
      const c = structuredClone(cases[5]!);
      c.item[field] = field === 'title' ? 'Changed selected title' : '2026-11-28 20:00:00.000Z';
      const b = inventory([cases[5]!]),
        r = parseInventory(b, EN, evidence(EN, b))[0]!,
        d = detail(c);
      expect(() => parseDetail(d, r.url, r, evidence(r.url, d), stamp)).toThrow(
        'inventory-detail-disagreement',
      );
    },
  );
  it('resolves explicitUTC overlap and Berlin midnight without inventing civil ambiguity', () => {
    const a = utcTime('2027-10-31 00:30:00.000Z'),
      b = utcTime('2027-10-31 01:30:00.000Z');
    expect(a.localTime).toBe('02:30');
    expect(b.localTime).toBe('02:30');
    expect(a.offset).toBe('+02:00');
    expect(b.offset).toBe('+01:00');
    expect(a.resolution).toBe('resolved');
    expect(utcTime('2027-04-08 23:30:00.000Z').localDate).toBe('2027-04-09');
  });
  it.each(['2027-02-30 19:00:00.000Z', '2027-04-08 17:00:00', '2027-04-08T17:00:00.000Z'])(
    'rejects unverifiedUTC grammar%s',
    (v) => expect(() => utcTime(v)).toThrow(),
  );
  it.each([
    '[null,{type:"data",data:{item:fetch("x")},uses:{}}],form:null,error:null});',
    '[null,{type:"data",data:{item:{id:"a",id:"b"}},uses:{}}],form:null,error:null});',
    '[null,{type:"data",data:{item:{__proto__:{}}},uses:{}}],form:null,error:null});',
  ])('never evaluates or repairs bootstrap expressions', (v) =>
    expect(() => literal(v, 0)).toThrow(),
  );

  it('rejects executable data without running side effects', () => {
    const probe = globalThis as typeof globalThis & { __biNuuLiteralProbe?: number },
      previous = probe.__biNuuLiteralProbe;
    try {
      probe.__biNuuLiteralProbe = 0;
      expect(() =>
        literal(
          '[null,{type:"data",data:{item:(globalThis.__biNuuLiteralProbe=1)},uses:{}}],form:null,error:null});',
          0,
        ),
      ).toThrow('unsupported-hydration-expression');
      expect(probe.__biNuuLiteralProbe).toBe(0);
    } finally {
      if (previous === undefined) delete probe.__biNuuLiteralProbe;
      else probe.__biNuuLiteralProbe = previous;
    }
  });
  it('checks naive schema againstUTC instead of converting it as local', () => {
    const c = structuredClone(cases[0]!);
    c.schema.startDate = '2026-11-20T20:00';
    const b = inventory([c]),
      r = parseInventory(b, EN, evidence(EN, b))[0]!,
      d = detail(c);
    expect(() => parseDetail(d, r.url, r, evidence(r.url, d), stamp)).toThrow(
      'selected-schema-disagreement',
    );
  });
  it.each(['identity', 'clock', 'availability', 'location'])(
    'rejects selected%s disagreement',
    (kind) => {
      const c = structuredClone(cases[0]!);
      if (kind === 'identity') c.item.dbId = 'aaaaaaaaaaaaaaa';
      if (kind === 'clock') c.date = c.date.replace('Start: 20:00', 'Start: 21:00');
      if (kind === 'availability') c.item.soldout = true;
      if (kind === 'location') c.schema.location.name = 'Another venue';
      const b = inventory([cases[0]!]),
        r = parseInventory(b, EN, evidence(EN, b))[0]!,
        d = detail(c);
      expect(() => parseDetail(d, r.url, r, evidence(r.url, d), stamp)).toThrow();
    },
  );
  it.each(['truncated', 'missing-card', 'continuation', 'unknown-status', 'unknown-field'])(
    'withholds%s inventory shape',
    (kind) => {
      const c = structuredClone(cases[0]!);
      if (kind === 'unknown-status') c.item.eventStatus = 'c';
      let b = inventory([c]);
      if (kind === 'truncated') b = b.subarray(0, b.length - 7);
      if (kind === 'missing-card')
        b = Buffer.from(b.toString().replace('event-item"', 'not-event"'));
      if (kind === 'continuation')
        b = Buffer.from(b.toString().replace('</main>', '<a href="?page=2">Next</a></main>'));
      if (kind === 'unknown-field')
        b = Buffer.from(
          b.toString().replace('id:"ylby4nhhd4ugknn"', 'newField:true,id:"ylby4nhhd4ugknn"'),
        );
      expect(() => parseInventory(b, EN, evidence(EN, b))).toThrow();
    },
  );
  it('does not interpret opaque nativeID text as pagination', () => {
    const c = structuredClone(cases[0]!);
    c.item.id = 'pagenext1234567';
    c.item.dbId = c.item.id;
    const b = inventory([c]);
    expect(parseInventory(b, EN, evidence(EN, b))[0]!.id).toBe('pagenext1234567');
  });
  it('proves a scoped empty selection from both full nonempty inventories without details', async () => {
    const saved = graph(),
      calls: string[] = [];
    const s = await collectBiNuuSource(
      { runId, scope: { kind: 'date-bounded', from: '2030-01-01', to: null } },
      {
        clock: () => stamp,
        transport: {
          async get(url, _signal, budget) {
            calls.push(url);
            budget!.remainingRequests--;
            return response(url, saved.get(url)!);
          },
        },
      },
    );
    expect(s.status, JSON.stringify(s.diagnostics)).toBe('success');
    expect(calls).toEqual([EN, 'https://binuu.de/de/events']);
    expect(s.observations).toEqual([]);
    expect(s.partitions[0]!.emptyEvidence).toHaveLength(2);
  });

  it.each(['undated-card', 'outside-page', 'outside-next-link', 'unprefixed-page'])(
    'rejects unsupported%s anywhere in published programme',
    (kind) => {
      let b = inventory([cases[0]!]).toString();
      if (kind === 'undated-card')
        b = b
          .replace('</main>', '</main>')
          .replace('</article>', '</article><article><h2>An undated programme</h2></article>');
      if (kind === 'outside-page') b = b.replace('</body>', '<a href="?page=2">Next</a></body>');
      if (kind === 'unprefixed-page')
        b = b.replace('</body>', '<a href="/events?page=2">Next</a></body>');
      if (kind === 'outside-next-link')
        b = b.replace('</body>', '<link rel="next" href="/en/events/page/2"></body>');
      const bytes = Buffer.from(b);
      expect(() => parseInventory(bytes, EN, evidence(EN, bytes))).toThrow();
    },
  );
  it('rejects selected schema availability contradicting source sold-out facts', () => {
    const c = structuredClone(cases[1]!);
    c.schema.offers[0].availability = 'https://schema.org/InStock';
    const b = inventory([cases[1]!]),
      r = parseInventory(b, EN, evidence(EN, b))[0]!,
      d = detail(c);
    expect(() => parseDetail(d, r.url, r, evidence(r.url, d), stamp)).toThrow(
      'selected-offer-availability-disagreement',
    );
  });
  it('never publishes secret-bearing ticket fragments', () => {
    const c = structuredClone(cases[0]!);
    c.item.tickets[0].url = 'https://tickets.example.test/show#access_token=controlled';
    const b = inventory([cases[0]!]),
      r = parseInventory(b, EN, evidence(EN, b))[0]!,
      d = detail(c);
    expect(parseDetail(d, r.url, r, evidence(r.url, d), stamp)).toMatchObject({
      observation: { ticketUrls: [] },
    });
  });
  it.each(['date-only', 'undated'] as const)(
    'isolates one %s row in both closed inventories',
    async (mode) => {
      const fixture = JSON.parse(
        readFileSync(new URL('./fixtures/bi-nuu/missing-title.json', import.meta.url), 'utf8'),
      ) as { dropNativeId: string; publishedDate: string; keptNativeIds: string[] };
      const selected = structuredClone(cases.slice(0, 5));
      const candidate = selected.find(({ item }) => item.id === fixture.dropNativeId)!;
      delete candidate.item.start;
      candidate.item.tickets = [
        { url: 'https://tickets.example.test/show#access_token=controlled' },
      ];
      if (mode === 'undated') delete candidate.schema.startDate;
      const saved = graph(selected);
      const result = await biNuuAdapter.collect(
        { runId, scope },
        {
          clock: () => stamp,
          transport: {
            async get(url, _signal, budget) {
              budget!.remainingRequests--;
              return response(url, saved.get(url)!);
            },
          },
        },
      );
      const source = result.sources[0]!;
      expect(result.disposition, JSON.stringify(source.diagnostics)).toBe('accepted');
      expect(source.observations.map((o) => o.identity.nativePerformanceId).sort()).toEqual(
        [...fixture.keptNativeIds, ...(mode === 'date-only' ? [fixture.dropNativeId] : [])].sort(),
      );
      const drops = source.diagnostics.filter((d) => d.code === 'row-dropped-missing-date');
      if (mode === 'date-only') {
        const row = source.observations.find(
          (o) => o.identity.nativePerformanceId === fixture.dropNativeId,
        );
        expect(row?.facts.schedule.show).toMatchObject({
          localDate: fixture.publishedDate,
          localTime: null,
        });
        expect(row?.ticketUrls).toEqual([]);
        expect(source.diagnostics).toContainEqual(
          expect.objectContaining({ code: 'unusable-ticket-url' }),
        );
        expect(drops).toEqual([]);
      } else {
        expect(drops).toHaveLength(1);
        expect(source.diagnostics).toContainEqual(
          expect.objectContaining({
            code: 'dropped-row-status-notice',
            message: 'The event is sold out!',
            evidence: drops[0]!.evidence,
          }),
        );
      }
    },
  );
  it.each(['blank-title', 'present-title', 'unavailable-detail'] as const)(
    'requires complete Bi Nuu details for %s and drops only a proved blank title',
    async (mode) => {
      const fixture = JSON.parse(
        readFileSync(new URL('./fixtures/bi-nuu/missing-title.json', import.meta.url), 'utf8'),
      ) as { dropNativeId: string; keptNativeIds: string[] };
      const selected = structuredClone(cases.slice(0, 5));
      const candidate = selected.find(({ item }) => item.id === fixture.dropNativeId)!;
      if (mode !== 'present-title') candidate.item.title = candidate.schema.name = '';
      const officialURL = `${EN}/${fixture.dropNativeId}`;
      const saved = graph(selected);
      const result = await biNuuAdapter.collect(
        { runId, scope },
        {
          clock: () => stamp,
          transport: {
            async get(url, _signal, budget) {
              budget!.remainingRequests--;
              const page = response(url, saved.get(url)!);
              return mode === 'unavailable-detail' && url === officialURL
                ? { ...page, status: 503 }
                : page;
            },
          },
        },
      );
      if (mode === 'unavailable-detail') {
        expect(result.disposition).toBe('quarantined');
        expect(
          result.sources[0]!.diagnostics.some((d) => d.code === 'row-dropped-missing-title'),
        ).toBe(false);
        return;
      }
      expect(result.disposition, JSON.stringify(result.reasons)).toBe('accepted');
      const [source] = result.sources;
      const expected =
        mode === 'present-title'
          ? [...fixture.keptNativeIds, fixture.dropNativeId]
          : fixture.keptNativeIds;
      expect(source!.observations.map((o) => o.identity.nativePerformanceId).sort()).toEqual(
        expected.sort(),
      );
      expect(source!.diagnostics.filter((d) => d.code === 'row-dropped-missing-title')).toEqual(
        mode === 'present-title'
          ? []
          : [
              {
                code: 'row-dropped-missing-title',
                message: 'missing title',
                evidence: [
                  expect.objectContaining({
                    url: officialURL,
                    locator: 'row:1',
                    captureHash: response(officialURL, saved.get(officialURL)!).capture.sha256,
                  }),
                ],
              },
            ],
      );
    },
  );
  it('retains required graph and current detail provenance through realcrawlSource', async () => {
    const saved = graph(),
      s = await collectBiNuuSource(
        { runId, scope },
        {
          clock: () => stamp,
          transport: {
            async get(url, signal, budget) {
              expect(signal?.aborted).toBe(false);
              budget!.remainingRequests--;
              const b = saved.get(url);
              expect(b, 'required saved URL').toBeDefined();
              return response(url, b!);
            },
          },
        },
      );
    expect(s.status, JSON.stringify(s.diagnostics)).toBe('success');
    expect(s.observations.map((o) => o.identity.nativePerformanceId).sort()).toEqual([
      '4o5wvdeqvojixn4',
      'h121snolgv684ji',
      'p858vjvye79vewl',
      'qreb5goudypnj4p',
      'ylby4nhhd4ugknn',
    ]);
    expect(s.requestCount).toBe(7);
    expect(s.observations[0]!.evidence.some((e) => e.locator.startsWith('native-event:'))).toBe(
      true,
    );
  });
});
