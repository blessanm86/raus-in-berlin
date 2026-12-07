import { readFileSync } from 'node:fs';
import { parseDocument } from 'htmlparser2';
import { findAll, getOuterHTML } from 'domutils';
import { describe, it, expect } from 'vitest';
import {
  RunIdSchema,
  type CollectionScope,
  type SourceOutcome,
  SourceOccurrenceSchema,
} from '@raus-in-berlin/events';
import {
  comedyCafeRegistry,
  MAIN,
  STUDIOS,
  SOURCE,
  PROGRAMME,
  API,
} from '../src/venues/comedy-cafe-berlin/definition.js';
import {
  collectComedyCafeSource,
  apiURL,
  comedyCafeAdapter,
} from '../src/venues/comedy-cafe-berlin/adapter.js';
import { hash } from '../src/venues/comedy-cafe-berlin/normalize.js';
import type { SourceResult } from '../src/sources/transport.js';
const fixture = JSON.parse(
  readFileSync(
    new URL('./fixtures/comedy-cafe-berlin-audit/source-projections.json', import.meta.url),
    'utf8',
  ),
) as {
  apiRows: Record<string, unknown>[];
  programme: string;
  expected: { nativeId: string; title: string; show: string; end: string; date: string }[];
};
const source = comedyCafeRegistry.sources[0]!,
  runId = RunIdSchema.parse('run:comedy-cafe-fixture'),
  stamp = '2026-11-16T07:12:27.496Z',
  day = '2026-11-16',
  scope: CollectionScope = { kind: 'date-bounded', from: day, to: null };
const root = parseDocument(fixture.programme),
  articles = findAll((n) => n.name === 'article', root.children),
  scripts = findAll(
    (n) => n.name === 'script' && n.attribs.type === 'application/ld+json',
    root.children,
  );
const html = (indices: number[], next?: string) =>
  '<html><body><div class="tribe-events-view--photo">' +
  indices.map((i) => getOuterHTML(scripts[i]!) + getOuterHTML(articles[i]!)).join('') +
  (next ? '<a rel="next" href="' + next + '">Next Events</a>' : '') +
  '</div></body></html>';
function graph() {
  const rows = structuredClone(fixture.apiRows);
  return new Map([
    [
      apiURL(day),
      JSON.stringify({
        events: rows,
        total: rows.length,
        total_pages: 1,
        rest_url: API + '/?page=1&per_page=25&status=publish&starts_after=2026-11-15+01%3A00%3A00',
      }),
    ],
    [PROGRAMME, fixture.programme],
  ]);
}
const result = (url: string, body: string): SourceResult => ({
  url,
  status: 200,
  contentType: url.includes('/wp-json/') ? 'application/json' : 'text/html',
  body: Buffer.from(body),
  attempts: 1,
  capture: {
    sha256: hash(body),
    bodyPath: '/controlled/subset',
    provenancePath: '/controlled/subset-proof',
  },
});
async function collect(
  options: {
    mutate?: (g: Map<string, string>) => void;
    scope?: CollectionScope;
    previous?: SourceOutcome;
    fail?: string;
    cap?: number;
  } = {},
) {
  const saved = graph(),
    requested: string[] = [],
    budgets: unknown[] = [];
  options.mutate?.(saved);
  const outcome = await collectComedyCafeSource(
    { runId, scope: options.scope ?? scope },
    source,
    {
      clock: () => stamp,
      ...(options.previous ? { previousSources: new Map([[SOURCE, options.previous]]) } : {}),
      transport: {
        async get(url, _signal, budget, repr) {
          expect(repr).toBe(url.includes('/wp-json/') ? 'json' : 'html');
          requested.push(url);
          budgets.push(budget);
          if (budget) budget.remainingRequests--;
          if (url === options.fail) throw Error('Controlled late source failure');
          const b = saved.get(url);
          if (b === undefined) throw Error('Controlled missing page');
          return result(url, b);
        },
      },
    },
    { maxRequests: options.cap ?? 80 },
  );
  return { outcome, requested, budgets };
}
const apiChange = (mutate: (a: any) => void) => (g: Map<string, string>) => {
  const a = JSON.parse(g.get(apiURL(day))!);
  mutate(a);
  g.set(apiURL(day), JSON.stringify(a));
};
describe('Comedy Café original required-field projections', () => {
  it('joins all eight exact native records and ignores presentation view IDs', async () => {
    const r = await collect();
    expect(r.outcome.status).toBe('success');
    expect(r.requested).toEqual([apiURL(day), PROGRAMME]);
    expect(r.budgets[0]).toBe(r.budgets[1]);
    expect(r.outcome.observations).toHaveLength(8);
    for (const e of fixture.expected) {
      const o = r.outcome.observations.find((o) => o.identity.nativePerformanceId === e.nativeId)!;
      expect(SourceOccurrenceSchema.safeParse(o).success).toBe(true);
      expect(o.facts.title).toBe(e.title);
      expect(o.facts.schedule).toMatchObject({
        show: { localDate: e.date, localTime: e.show },
        doors: null,
        end: { localTime: e.end },
      });
      expect(o.identity.keyStrength).toBe('native_performance_id');
      expect(o.detailUrl).toBeNull();
      expect(o.facts).toMatchObject({ lifecycle: 'scheduled', availability: 'available' });
    }
    expect(
      r.outcome.observations.every((o) => !o.identity.nativePerformanceId!.startsWith('10011')),
    ).toBe(true);
  });
  it('accepts the closed inventory with one title absent across API, visible and structured records', async () => {
    const test = JSON.parse(
      readFileSync(
        new URL('./fixtures/comedy-cafe-berlin-audit/missing-title.json', import.meta.url),
        'utf8',
      ),
    ) as { nativeId: string; title: string; remaining: string[] };
    const saved = graph();
    apiChange((page) => {
      const row = page.events.find((event: { id: number }) => String(event.id) === test.nativeId);
      expect(row.title).toBe(test.title);
      delete row.title;
    })(saved);
    const damaged = saved.get(PROGRAMME)!.replaceAll(test.title, '');
    saved.set(PROGRAMME, damaged);
    const actual = await comedyCafeAdapter.collect(
      { runId, scope },
      {
        clock: () => stamp,
        transport: { get: async (url) => result(url, saved.get(url)!) },
      },
    );
    expect(actual.disposition).toBe('accepted');
    expect(actual.sources[0]!.observations.map((o) => o.identity.nativePerformanceId)).toEqual(
      test.remaining,
    );
    expect(actual.sources[0]!.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'row-dropped-missing-title',
        evidence: [expect.objectContaining({ captureHash: hash(damaged), locator: 'row:1' })],
      }),
    );
  });
  it('uses the actual Studios location separately from the main address', async () => {
    const { outcome } = await collect();
    expect(
      outcome.observations.find((o) => o.identity.nativePerformanceId === '153427')!.facts
        .locationIds,
    ).toEqual([STUDIOS]);
    expect(
      outcome.observations.find((o) => o.identity.nativePerformanceId === '153293')!.facts
        .locationIds,
    ).toEqual([MAIN]);
  });
  it('preserves entities, all published categories, literal German language and free cost without invented genres', async () => {
    const { outcome } = await collect();
    expect(
      outcome.observations.find((o) => o.identity.nativePerformanceId === '153316')!.facts.title,
    ).toContain('…');
    expect(
      outcome.observations.find((o) => o.identity.nativePerformanceId === '153344')!.facts
        .sourceLabels,
    ).toContainEqual({ field: 'category', value: 'auf Deutsch' });
    expect(
      outcome.observations.find((o) => o.identity.nativePerformanceId === '153287')!.facts
        .sourceLabels,
    ).toContainEqual({ field: 'price', value: 'Free' });
  });
  it('keeps repeated source/native identities and semantic hashes stable', async () => {
    const a = await collect(),
      b = await collect({ previous: a.outcome });
    expect(b.outcome.status).toBe('success');
    expect(b.outcome.observations.map((o) => [o.id, o.identity, o.payloadHash])).toEqual(
      a.outcome.observations.map((o) => [o.id, o.identity, o.payloadHash]),
    );
  });
  it('closes two synthetic subset programme pages around exact original articles without detail requests', async () => {
    const next = PROGRAMME + 'page/2/';
    const r = await collect({
      mutate: (g) => {
        g.set(PROGRAMME, html([0, 1, 2, 3], next));
        g.set(next, html([4, 5, 6, 7]));
      },
    });
    expect(r.outcome.status).toBe('success');
    expect(r.outcome.observations).toHaveLength(8);
    expect(r.requested).toEqual([apiURL(day), PROGRAMME, next]);
  });
  it('reconstructs a second API request with unchanged strict query despite the advertised dropped parameter', async () => {
    const r = await collect({
      mutate: (g) => {
        const rows = structuredClone(fixture.apiRows);
        for (let i = 0; i < 18; i++) {
          const e = {
            ...structuredClone(rows[0]!),
            id: 900000 + i,
            url: 'https://www.comedycafeberlin.com/event/controlled-' + i + '/',
            global_id: 'www.comedycafeberlin.com?id=' + (900000 + i),
            global_id_lineage: ['www.comedycafeberlin.com?id=' + (900000 + i)],
          };
          rows.push(e);
        }
        const base = API + '/?per_page=25&status=publish&starts_after=2026-11-15+01%3A00%3A00';
        for (let p = 1; p <= 2; p++)
          g.set(
            apiURL(day, p),
            JSON.stringify({
              events: rows.slice((p - 1) * 25, p * 25),
              total: 26,
              total_pages: 2,
              rest_url: base + '&page=' + p,
              ...(p === 1 ? { next_rest_url: base + '&page=2' } : {}),
            }),
          );
        let extra = '';
        for (let i = 0; i < 18; i++)
          extra +=
            getOuterHTML(scripts[0]!).replaceAll(
              String(fixture.apiRows[0]!.url),
              'https://www.comedycafeberlin.com/event/controlled-' + i + '/',
            ) +
            getOuterHTML(articles[0]!).replaceAll(
              String(fixture.apiRows[0]!.url),
              'https://www.comedycafeberlin.com/event/controlled-' + i + '/',
            );
        g.set(PROGRAMME, fixture.programme.replace('</div></body>', extra + '</div></body>'));
      },
    });
    expect(r.outcome.status).toBe('success');
    expect(r.outcome.observations).toHaveLength(26);
    expect(r.requested).toEqual([apiURL(day), apiURL(day, 2), PROGRAMME]);
    expect(new URL(r.requested[1]!).searchParams.get('strict_dates')).toBe('true');
  });
  it('proves bounded future emptiness after complete current discovery without applying a future cutoff', async () => {
    const r = await collect({ scope: { kind: 'date-bounded', from: '2031-01-01', to: null } });
    expect(r.outcome.status).toBe('success');
    expect(r.outcome.observations).toEqual([]);
    expect(r.outcome.partitions[0]!.emptyEvidence.length).toBeGreaterThan(0);
  });
  it('ignores the invalid non-programme footer business JSON while rejecting malformed selected event JSON', async () => {
    const good = await collect({
      mutate: (g) =>
        g.set(
          PROGRAMME,
          g.get(PROGRAMME)! +
            '<footer><script type="application/ld+json">INVALID BUSINESS JSON</script></footer>',
        ),
    });
    expect(good.outcome.status).toBe('success');
    const bad = await collect({
      mutate: (g) =>
        g.set(PROGRAMME, g.get(PROGRAMME)!.replace('"@type":"Event"', '"@type":BROKEN')),
    });
    expect(bad.outcome.status).not.toBe('success');
  });
  it('retains source-accepted Comedy Cafe in the historical ten and current defaults without a hosted-health claim', async () => {
    const { productionRegistry } = await import('../src/venues/registry.js');
    const { milestoneTwoCandidateRegistry } =
      await import('../src/venues/milestone-two-candidate.js');
    expect(milestoneTwoCandidateRegistry.providers).toHaveLength(10);
    expect(
      milestoneTwoCandidateRegistry.providers.some((p) => p.id === comedyCafeAdapter.definition.id),
    ).toBe(true);
    expect(productionRegistry.providers.some((p) => p.id === comedyCafeAdapter.definition.id)).toBe(
      true,
    );
  });
});
describe('Comedy Café controlled rejection boundaries', () => {
  it.each([
    [
      'implicit starts_before horizon',
      (a: any) => {
        a.rest_url += '&starts_before=2028-11-16';
      },
    ],
    [
      'implicit upper horizon',
      (a: any) => {
        a.rest_url += '&end_date=2028-11-16';
      },
    ],
    [
      'lower bound skips today',
      (a: any) => {
        a.rest_url = a.rest_url.replace('2026-11-15', '2026-11-17');
      },
    ],
    [
      'wrong total',
      (a: any) => {
        a.total++;
      },
    ],
    [
      'duplicate identity',
      (a: any) => {
        a.events[1].id = a.events[0].id;
        a.events[1].global_id = a.events[0].global_id;
        a.events[1].global_id_lineage = a.events[0].global_id_lineage;
      },
    ],
    [
      'unknown venue',
      (a: any) => {
        a.events[0].venue.address = 'Unknown street';
      },
    ],
    [
      'conflicting UTC',
      (a: any) => {
        a.events[0].utc_start_date = '2026-11-18 18:00:00';
      },
    ],
    [
      'publication is not availability',
      (a: any) => {
        a.events[0].status = 'draft';
      },
    ],
    [
      'unsupported all-day',
      (a: any) => {
        a.events[0].all_day = true;
      },
    ],
  ])('rejects %s', async (_name, mutate) => {
    const r = await collect({ mutate: apiChange(mutate!) });
    expect(r.outcome.status).not.toBe('success');
    expect(r.outcome.scopeComplete).toBe(false);
  });
  it.each([
    ['selected date', 'datetime="2026-11-18"', 'datetime="2026-11-19"'],
    ['selected lifecycle', 'EventScheduled', 'EventCancelled'],
    [
      'unknown continuation',
      '</div></body>',
      '<a rel="next" href="https://example.com/next">MORE</a></div></body>',
    ],
  ])('rejects %s contradictions', async (_name, from, to) => {
    const r = await collect({
      mutate: (g) => {
        expect(g.get(PROGRAMME)).toContain(from);
        g.set(PROGRAMME, g.get(PROGRAMME)!.replace(from, to));
      },
    });
    expect(r.outcome.status).not.toBe('success');
  });
  it.each(['control', 'date-only', 'undated'] as const)(
    'collects the closed inventory with %s selected schedule evidence',
    async (mode) => {
      const known = JSON.parse(
        readFileSync(
          new URL('./fixtures/comedy-cafe-berlin-audit/missing-title.json', import.meta.url),
          'utf8',
        ),
      ) as { nativeId: string; date: string; show: string };
      const saved = graph();
      if (mode !== 'control') {
        apiChange((page) => {
          const target = page.events.find((e: { id: number }) => String(e.id) === known.nativeId);
          delete target.start_date;
          delete target.utc_start_date;
        })(saved);
        let selected = getOuterHTML(scripts[0]!) + getOuterHTML(articles[0]!);
        selected = selected.replace('inStock', 'VIP');
        if (mode === 'undated') {
          selected = selected.replace(/"startDate":"[^"]+"/, '"startDate":null');
          selected = selected.replace(`datetime="${known.date}"`, 'datetime=""');
        }
        saved.set(
          PROGRAMME,
          html([...articles.keys()]).replace(
            getOuterHTML(scripts[0]!) + getOuterHTML(articles[0]!),
            selected,
          ),
        );
      }
      const outcome = await comedyCafeAdapter.collect(
        { runId, scope },
        { clock: () => stamp, transport: { get: async (url) => result(url, saved.get(url)!) } },
      );
      expect(outcome.disposition).toBe('accepted');
      const observations = outcome.sources[0]!.observations;
      expect(observations).toHaveLength(mode === 'undated' ? 7 : 8);
      const target = observations.find((o) => o.identity.nativePerformanceId === known.nativeId);
      const diagnostics = outcome.sources[0]!.diagnostics;
      const drops = diagnostics.filter((d) => d.code.startsWith('row-dropped-'));
      if (mode === 'undated') {
        expect(target).toBeUndefined();
        expect(drops).toEqual([expect.objectContaining({ code: 'row-dropped-missing-date' })]);
      } else {
        expect(drops).toEqual([]);
        expect(target?.facts.schedule.show).toMatchObject({
          localDate: known.date,
          localTime: mode === 'control' ? known.show : null,
        });
        expect(target?.facts.availability).toBe(mode === 'control' ? 'available' : 'unknown');
      }
    },
  );
  it('rejects an unexplained empty API instead of treating 200 as completeness', async () => {
    const r = await collect({
      mutate: apiChange((a) => {
        a.events = [];
        a.total = 0;
        a.total_pages = 0;
      }),
    });
    expect(r.outcome.scopeComplete).toBe(false);
  });
  it('retains a successful prefix while withholding promotion after a late required programme failure', async () => {
    const next = PROGRAMME + 'page/2/';
    const r = await collect({
      fail: next,
      mutate: (g) => {
        g.set(PROGRAMME, html([0, 1, 2, 3], next));
        g.set(next, html([4, 5, 6, 7]));
      },
    });
    expect(r.outcome.scopeComplete).toBe(false);
    expect(r.outcome.observations).toHaveLength(4);
  });
  it('does not accept request caps or an unproved historical override', async () => {
    expect((await collect({ cap: 1 })).outcome.scopeComplete).toBe(false);
    expect((await collect({ scope: { kind: 'all-published' } })).outcome.scopeComplete).toBe(false);
  });
});

it('pins the explicit official photo route and rejects the actual default-list representation without fallback', async () => {
  expect(PROGRAMME).toBe('https://www.comedycafeberlin.com/schedule/photo/');
  const wrong = JSON.parse(
    readFileSync(
      new URL('./fixtures/comedy-cafe-berlin-audit/default-list-view.json', import.meta.url),
      'utf8',
    ),
  ) as { html: string };
  const r = await collect({ mutate: (g) => g.set(PROGRAMME, wrong.html) });
  expect(r.requested).toEqual([apiURL(day), PROGRAMME]);
  expect(r.outcome.scopeComplete).toBe(false);
  expect(r.outcome.diagnostics.some((d) => d.code === 'missing-programme-module')).toBe(true);
});
