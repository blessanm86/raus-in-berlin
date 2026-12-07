import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import {
  RunIdSchema,
  SourceOccurrenceSchema,
  type EvidenceRef,
  type CollectionScope,
  type SourceOutcome,
} from '@raus-in-berlin/events';
import { document, visibleFlags } from '../src/venues/cassiopeia/html.js';
import {
  parseDetail,
  normalizeClaims,
  berlinTime,
  hash,
  type Card,
} from '../src/venues/cassiopeia/normalize.js';
import {
  cassiopeiaAdapter,
  createCassiopeiaParser,
  collectCassiopeiaSource,
} from '../src/venues/cassiopeia/adapter.js';
import { cassiopeiaRegistry, CLUB, BUILDING } from '../src/venues/cassiopeia/definition.js';
import { legacyDetailReplay } from './legacy-detail-replay.js';
const source = cassiopeiaRegistry.sources[0]!;
const runId = RunIdSchema.parse('run:cassiopeia-fixture');
const stamp = '2026-10-25T05:41:38.094Z';
const evidence: EvidenceRef = {
  sourceId: CLUB,
  runId,
  url: 'https://www.cassiopeia-berlin.de/club',
  captureHash: 'a'.repeat(64),
  locator: 'fixture',
  excerpt: null,
};
const card = (url = 'https://www.cassiopeia-berlin.de/event/synthetic'): Card => ({
  url,
  title: 'Synthetic concert',
  date: '2026-11-30',
  show: '20:00',
  doors: '19:00',
  category: 'Konzert',
  genre: null,
  flags: [],
  evidence: [evidence],
});
function detail(
  c: Card,
  paragraph = 'Event description',
  venue = 'Cassiopeia Berlin',
  ticket = 'https://www.eventim.de/noapp/event/test-21735575',
) {
  return `<link rel="canonical" href="${c.url.replace('www.', '')}"><h1 class="event-date">${c.title}</h1><section><div class="date-wrapper">${c.date ? '30.11.2026' : ''}</div><div class="subheading">${venue}</div></section><div class="date-wrapper">Einlass ${c.doors}</div><div class="date-wrapper">Beginn ${c.show}</div><div class="text-block-wrapper events"><div class="gap">${c.category}</div><div>${c.genre ?? ''}</div></div><div class="flag-wrapper">${c.flags.map((f) => `<div class="sold-out">${f}</div>`).join('')}</div><div class="paragraph events">${paragraph}</div><a class="faq-link-wrapper" href="${ticket}"><div class="subheading">Tickets</div></a>`;
}
const claim = (c = card(), p = 'Event description', v = 'Cassiopeia Berlin', ticket?: string) => {
  const result = parseDetail(
    document(Buffer.from(detail(c, p, v, ticket))),
    c.url,
    c,
    source,
    evidence,
    stamp,
  );
  if (!('observation' in result)) throw new Error('Expected a publishable detail');
  return result;
};
describe('Cassiopeia deterministic adapter boundaries', () => {
  it('keeps normal lifecycle and availability unknown and missing genre absent', () => {
    const o = claim().observation;
    expect(o.facts).toMatchObject({
      lifecycle: 'unknown',
      availability: 'unknown',
      locationIds: [BUILDING],
    });
    expect(o.facts.sourceLabels).toEqual([{ field: 'category', value: 'Konzert' }]);
  });
  it.each(['Cancelled', 'Sold-Out'])(
    'uses the visible %s label rather than its shared CSS class',
    (flag) => {
      const c = card();
      c.flags = [flag];
      const o = claim(c).observation;
      expect(o.facts.lifecycle).toBe(flag === 'Cancelled' ? 'cancelled' : 'unknown');
      expect(o.facts.availability).toBe(flag === 'Sold-Out' ? 'sold_out' : 'unknown');
    },
  );
  it.each([
    'hidden',
    'aria-hidden="true"',
    'class="w-condition-invisible"',
    'style="display:none"',
    'style="visibility: hidden !important"',
  ])('rejects flags hidden by ancestor %s', (attr) => {
    expect(
      visibleFlags(
        document(
          Buffer.from(
            `<section ${attr}><div class="flag-wrapper"><div class="sold-out">Cancelled</div></div></section>`,
          ),
        ),
      ),
    ).toEqual([]);
  });
  it.each(['script', 'template', 'noscript'])('ignores %s status content', (tag) => {
    expect(
      visibleFlags(
        document(
          Buffer.from(
            `<${tag}><div class="flag-wrapper"><div class="sold-out">Sold-Out</div></div></${tag}>`,
          ),
        ),
      ),
    ).toEqual([]);
  });
  it('does not turn biography relocation or cancellation text into event status', () => {
    const o = claim(
      card(),
      'Verlegt bei Example Records. Dieses Album wurde abgesagt.',
    ).observation;
    expect(o.facts.notices).toEqual([]);
    expect(o.facts.locationIds).toEqual([BUILDING]);
    expect(o.facts.lifecycle).toBe('unknown');
  });
  it('preserves the archived inward relocation wording without inventing prior location', () => {
    const o = claim(card(), 'Verlegt von der Neuen Zukunft ins cassiopeia!').observation;
    expect(o.facts.notices).toMatchObject([
      {
        kind: 'relocation',
        text: 'Verlegt von der Neuen Zukunft ins cassiopeia!',
        priorLocationIds: [],
        priorSchedule: null,
      },
    ]);
    expect(o.facts.locationIds).toEqual([BUILDING]);
  });
  it('keeps outward relocation unknown with prior location evidence', () => {
    const c = claim(card(), 'Verlegt ins Lido!');
    expect(c.outward).toBe(true);
    expect(c.observation.facts.locationIds).toEqual([]);
    expect(c.observation.facts.notices[0]!.priorLocationIds).toEqual([BUILDING]);
  });
  it('keeps unsupported room unknown', () => {
    expect(claim(card(), 'Description', 'Unknown Room').observation.facts.locationIds).toEqual([]);
  });
  it('keeps corroborated native identity stable across two aliases, one alias and reverse order', () => {
    const a = claim(card('https://www.cassiopeia-berlin.de/event/a'), 'Z first / A second');
    const b = claim(card('https://www.cassiopeia-berlin.de/event/b'), 'Support: Klavo');
    const both = normalizeClaims([a, b]);
    const reverse = normalizeClaims([b, a]);
    const one = normalizeClaims([b]);
    expect(both.duplicates).toBe(1);
    expect(both.observations[0]!.identity.nativePerformanceId).toBe('eventim:21735575');
    expect(both.observations[0]!.id).toBe(one.observations[0]!.id);
    expect(reverse.observations).toEqual(both.observations);
    expect(both.observations[0]!.facts.description).toBe('Z first / A second / Support: Klavo');
  });
  it('quarantines incompatible ticket claimants symmetrically', () => {
    const a = claim();
    const b = claim(card('https://www.cassiopeia-berlin.de/event/b'));
    b.show = '21:00';
    const result = normalizeClaims([a, b]);
    expect(result.conflicts).toHaveLength(1);
    expect(result.observations).toHaveLength(2);
    expect(result.observations.every((o) => o.identity.keyStrength === 'fallback')).toBe(true);
  });
  it('does not treat generic ticket links or slug numbers as performance IDs', () => {
    const a = claim(
      card('https://www.cassiopeia-berlin.de/event/name-123'),
      'A',
      'Cassiopeia Berlin',
      'https://example.org/shop',
    );
    const b = claim(
      card('https://www.cassiopeia-berlin.de/event/name-456'),
      'B',
      'Cassiopeia Berlin',
      'https://example.org/shop',
    );
    expect(normalizeClaims([a, b]).observations).toHaveLength(2);
    expect(a.observation.identity.nativePerformanceId).toBeNull();
  });
  it('preserves query identity and rejects conflicting canonical query', () => {
    const c = card('https://www.cassiopeia-berlin.de/event/non-numeric?edition=one');
    expect(claim(c).observation.detailUrl).toContain('?edition=one');
    expect(() =>
      parseDetail(
        document(Buffer.from(detail(c).replace('?edition=one', '?edition=two'))),
        c.url,
        c,
        source,
        evidence,
        stamp,
      ),
    ).toThrow();
  });
  it('rejects inconsistent dates but retains the date if optional clocks disagree', () => {
    const c = card();
    expect(() =>
      parseDetail(
        document(Buffer.from(detail(c).replace('30.11.2026', '29.11.2026'))),
        c.url,
        c,
        source,
        evidence,
        stamp,
      ),
    ).toThrow('listing-detail-date-mismatch');
    const result = parseDetail(
      document(Buffer.from(detail(c).replace('Beginn 20:00', 'Beginn 21:00'))),
      c.url,
      c,
      source,
      evidence,
      stamp,
    );
    expect(result).toMatchObject({
      observation: {
        facts: {
          schedule: {
            show: { localDate: '2026-11-30', localTime: null },
            doors: { localTime: '19:00' },
          },
        },
      },
    });
  });
  it('preserves ambiguous and nonexistent Berlin civil times', () => {
    expect(berlinTime('2026-10-25', '02:30', 'literal').resolution).toBe('ambiguous');
    expect(berlinTime('2026-03-29', '02:30', 'literal').resolution).toBe('nonexistent');
  });
  it('requires explicit programme-scoped empty proof', () => {
    const parser = createCassiopeiaParser(source, runId, stamp);
    const fake = (html: string) =>
      ({
        url: source.entryUrls[0]!,
        status: 200,
        contentType: 'text/html',
        body: Buffer.from(html),
        attempts: 1,
        capture: {
          sha256: 'a'.repeat(64),
          bodyPath: '/ignored/body',
          provenancePath: '/ignored/provenance',
        },
      }) as Parameters<typeof parser.parse>[0];
    expect(() =>
      parser.parse(
        fake(
          '<div class="event-list-wrapper w-dyn-list"></div><div class="empty-state w-dyn-empty">Keine Veranstaltungen</div>',
        ),
      ),
    ).toThrow();
    const result = parser.parse(
      fake(
        '<div class="event-list-wrapper w-dyn-list"><div class="empty-state w-dyn-empty">Keine Veranstaltungen</div></div>',
      ),
    );
    expect(result.emptyEvidence).toBe(true);
    expect(parser.closure()).toBe(true);
  });
  it('retains the actual historical GRANDMAS source fixture independently of synthetic regressions', () => {
    const raw = readFileSync(
      new URL(
        './fixtures/historical-benchmark/agent-research/benchmark/fixtures/cassiopeia/grandmas-house.html',
        import.meta.url,
      ),
      'utf8',
    );
    expect(raw).toContain('Verlegt von der Neuen Zukunft ins cassiopeia!');
  });
});

const cardHTML = (c: Card) =>
  `<div class="event-item"><a class="event-wrapper" href="${c.url}"><h2 fs-cmsfilter-field="title">${c.title}</h2><div class="event-date-wrapper">${c.date ? '30.11.November 2026' : ''}</div><div fs-cmsfilter-field="category">${c.category}</div><div fs-cmsfilter-field="genre">${c.genre ?? ''}</div><div class="event-details _5">${c.doors}</div><div class="event-details _8">${c.show}</div><div class="flag-wrapper"></div></a></div>`;
const pageHTML = (cards: Card[], number = 1, total = 1) =>
  `<div class="event-list-wrapper w-dyn-list">${cards.map(cardHTML).join('')}<div class="w-page-count" aria-label="Page ${number} of ${total}">${number} / ${total}</div>${number < total ? `<a class="w-pagination-next" href="?cms_page=${number + 1}">Next</a>` : ''}${number > 1 ? `<a class="w-pagination-previous" href="?cms_page=${number - 1}">Previous</a>` : ''}</div>`;

const detailCrawlFixture = new URL(
  './fixtures/cassiopeia-audit/detail-crawl-replay.json',
  import.meta.url,
);
legacyDetailReplay(
  detailCrawlFixture,
  cassiopeiaAdapter,
  () => {
    const { slugs } = JSON.parse(readFileSync(detailCrawlFixture, 'utf8')) as { slugs: string[] };
    const { examples } = JSON.parse(
      readFileSync(new URL('./fixtures/cassiopeia-audit/examples.json', import.meta.url), 'utf8'),
    ) as {
      examples: {
        expected: Card & {
          canonicalURL: string;
          ticketURL: string;
          venue: string;
          activeFlags: string[];
        };
        fragments: { html: string; sha256: string }[];
      }[];
    };
    const pages = new Map<string, string>();
    const cards = slugs.map((slug) => {
      const { expected: e, fragments } = examples.find((x) => x.expected.url.endsWith('/' + slug))!;
      const [title, date, show, doors, cancelled, soldOut, category, genre, ...text] =
        fragments.map((f) => {
          expect(hash(f.html)).toBe(f.sha256);
          return f.html;
        });
      pages.set(
        e.url,
        `<link rel="canonical" href="${e.canonicalURL}">${title}<section>${date}<div class="subheading">${e.venue}</div></section>${show}${doors}<div class="flag-wrapper">${cancelled}${soldOut}</div><div class="text-block-wrapper events">${category}${genre}</div>${text.join('')}<a class="faq-link-wrapper" href="${e.ticketURL}"><div class="subheading">Tickets</div></a>`,
      );
      const month = new Intl.DateTimeFormat('de-DE', { month: 'long', timeZone: 'UTC' }).format(
        new Date(e.date!),
      );
      const [year, number, day] = e.date!.split('-');
      return cardHTML({ ...card(e.url), ...e }).replace(
        '30.11.November 2026',
        `${day}.${number}.${month} ${year}`,
      );
    });
    pages.set(
      source.entryUrls[0]!,
      pageHTML([]).replace(
        '<div class="w-page-count"',
        cards.join('') + '<div class="w-page-count"',
      ),
    );
    pages.set(
      cassiopeiaRegistry.sources[1]!.entryUrls[0]!,
      '<div class="event-list-wrapper w-dyn-list"><div class="empty-state w-dyn-empty">Keine Veranstaltungen</div></div>',
    );
    return pages;
  },
  (body) => body.replace(/<h1[^>]+>[^<]+<\/h1>/, '$&$&'),
);

async function collectFixture(
  scope: CollectionScope,
  html = pageHTML([card()]),
  failDetail = false,
  maxRequests = 160,
  previous?: SourceOutcome,
) {
  const requested: string[] = [];
  const result = await collectCassiopeiaSource(
    { runId, scope },
    source,
    {
      clock: () => stamp,
      ...(previous ? { previousSources: new Map([[source.id, previous]]) } : {}),
      transport: {
        async get(url) {
          requested.push(url);
          if (failDetail && url.includes('/event/')) throw new Error('synthetic detail failure');
          const body = url.includes('/event/') ? detail(card()) : html;
          return {
            url,
            status: 200,
            contentType: 'text/html',
            body: Buffer.from(body),
            attempts: 1,
            capture: {
              sha256: hash(body),
              bodyPath: '/ignored/body',
              provenancePath: '/ignored/provenance',
            },
          };
        },
      },
    },
    { maxRequests },
  );
  return { result, requested };
}
describe('Cassiopeia whole-source coverage', () => {
  it('accepts complete inventory/detail closure', async () => {
    const { result } = await collectFixture({ kind: 'all-published' });
    expect(result.status).toBe('success');
    expect(result.observations).toHaveLength(1);
    expect(result.partitions[0]!.recordCount).toBe(1);
  });
  it('records the loss of a previously known availability without blocking', async () => {
    const { priorAvailability } = JSON.parse(
      readFileSync(
        new URL('./fixtures/cassiopeia-audit/missing-title.json', import.meta.url),
        'utf8',
      ),
    ) as { priorAvailability: 'sold_out' };
    const scope = { kind: 'all-published' } as const;
    const previous = (await collectFixture(scope)).result;
    previous.observations[0]!.facts.availability = priorAvailability;
    const { result } = await collectFixture(scope, undefined, false, 160, previous);
    expect(result.status).toBe('success');
    expect(result.observations[0]!.facts.availability).toBe('unknown');
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'optional-field-loss',
        message: expect.stringContaining('availability'),
      }),
    );
  });
  it.each(['title', 'date', null] as const)(
    'validates the entire graph with gap: %s',
    async (gap) => {
      const fixture = JSON.parse(
        readFileSync(
          new URL('./fixtures/cassiopeia-audit/missing-title.json', import.meta.url),
          'utf8',
        ),
      ) as { slugs: string[]; drop: string; notice: string; invalidShow: string };
      const selected = fixture.slugs.map((slug) =>
        card(`https://www.cassiopeia-berlin.de/event/${slug}`),
      );
      const target = selected.find((c) => c.url.endsWith(`/${fixture.drop}`))!;
      if (gap === 'title') target.title = '';
      if (gap === 'date') target.date = null;
      const listingOnly = selected[0]!;
      listingOnly.url = '';
      listingOnly.show = fixture.invalidShow;
      const pages = new Map([
        [source.entryUrls[0]!, pageHTML(selected)],
        [
          cassiopeiaRegistry.sources[1]!.entryUrls[0]!,
          '<div class="event-list-wrapper w-dyn-list"><div class="empty-state w-dyn-empty">Keine Veranstaltungen</div></div>',
        ],
        ...selected.map(
          (c, i) =>
            [
              c.url,
              detail(
                c,
                c === target ? fixture.notice : undefined,
                undefined,
                `https://www.eventim.de/noapp/event/test-${10000 + i}`,
              ),
            ] as const,
        ),
      ]);
      const result = await cassiopeiaAdapter.collect(
        { runId, scope: { kind: 'all-published' } },
        {
          clock: () => stamp,
          transport: {
            async get(url) {
              const html = pages.get(url)!;
              return {
                url,
                status: 200,
                contentType: 'text/html',
                body: Buffer.from(html),
                attempts: 1,
                capture: {
                  sha256: hash(html),
                  bodyPath: '/ignored/body',
                  provenancePath: '/ignored/proof',
                },
              };
            },
          },
        },
      );
      expect(result.disposition).toBe('accepted');
      const club = result.sources[0]!;
      expect(club.observations.map((o) => o.eventUrl).sort()).toEqual(
        selected
          .filter((c) => !gap || c !== target)
          .map((c) => c.url || source.entryUrls[0]!)
          .sort(),
      );
      const fallback = club.observations.find((o) => o.eventUrl === source.entryUrls[0])!;
      expect(fallback.detailUrl).toBeNull();
      expect(fallback.facts.schedule.show).toMatchObject({
        localDate: '2026-11-30',
        localTime: null,
      });
      expect(club.diagnostics.map((d) => d.code)).toContain('unusable-show-time');
      expect(
        club.diagnostics.filter(
          (d) => d.code.startsWith('row-dropped-') && d.code !== 'dropped-row-status-notice',
        ),
      ).toEqual(
        gap
          ? [
              expect.objectContaining({
                code: `row-dropped-missing-${gap}`,
                evidence: [expect.objectContaining({ url: target.url, locator: 'row:1' })],
              }),
            ]
          : [],
      );
      if (gap)
        expect(club.diagnostics).toContainEqual(
          expect.objectContaining({ code: 'dropped-row-status-notice', message: fixture.notice }),
        );
    },
  );
  it('includes only requested dates after complete unfiltered discovery', async () => {
    const { result } = await collectFixture({
      kind: 'date-bounded',
      from: '2026-11-30',
      to: '2026-11-30',
    });
    expect(result.status).toBe('success');
    expect(result.observations).toHaveLength(1);
  });
  it('proves an empty requested range from a nonempty complete inventory', async () => {
    const { result, requested } = await collectFixture({
      kind: 'date-bounded',
      from: '2027-01-01',
      to: null,
    });
    expect(result.status).toBe('success');
    expect(result.observations).toEqual([]);
    expect(result.partitions[0]!.emptyEvidence.length).toBeGreaterThan(0);
    expect(requested).toHaveLength(2);
  });
  it('withholds completion after required detail failure', async () => {
    const { result } = await collectFixture({ kind: 'all-published' }, undefined, true);
    expect(result.scopeComplete).toBe(false);
    expect(result.status).not.toBe('success');
    expect(result.diagnostics.some((d) => d.code === 'detail-closure-incomplete')).toBe(true);
  });
  it('never treats request cap as source end', async () => {
    const { result } = await collectFixture({ kind: 'all-published' }, undefined, false, 1);
    expect(result.scopeComplete).toBe(false);
    expect(result.partitions[0]!.termination).toBe('request-cap');
  });
  it.each([
    [
      'missing next',
      pageHTML([card()], 1, 2).replace(/<a class="w-pagination-next"[^>]*>Next<\/a>/, ''),
    ],
    ['hydrated wrong page', pageHTML([card()], 2, 2)],
    ['contradictory visible count', pageHTML([card()]).replace('1 / 1', '1 / 2')],
    ['layout shell', '<div>No programme collection</div>'],
  ])('rejects %s without guessing completion', async (_name, html) => {
    const { result } = await collectFixture({ kind: 'all-published' }, html);
    expect(result.scopeComplete).toBe(false);
    expect(result.status).not.toBe('success');
  });
});

it('rejects final normalized bounded count collapse independently of provisional URL count', async () => {
  const scope: CollectionScope = { kind: 'date-bounded', from: '2026-11-30', to: '2026-11-30' };
  const before = (await collectFixture(scope)).result;
  const original = before.observations[0]!;
  before.observations = Array.from({ length: 10 }, (_, i) =>
    SourceOccurrenceSchema.parse({
      ...structuredClone(original),
      id: `observation:cassiopeia-prior-${i}`,
      identity: {
        ...original.identity,
        occurrenceKey: `native:prior-${i}`,
        nativePerformanceId: `prior-${i}`,
      },
    }),
  );
  before.partitions[0]!.recordCount = 10;
  const after = (await collectFixture(scope, undefined, false, 160, before)).result;
  expect(after.scopeComplete).toBe(false);
  expect(after.diagnostics.some((d) => d.code === 'normalized-count-drop-review')).toBe(true);
});
