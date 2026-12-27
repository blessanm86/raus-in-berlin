import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import {
  RunIdSchema,
  SourceOccurrenceSchema,
  type EvidenceRef,
  type CollectionScope,
  type SourceOutcome,
} from '@raus-in-berlin/events';
import { badehausRegistry, HOME, SOURCE, VERSION } from '../src/venues/badehaus/definition.js';
import { document, find, cls, tag, safeTicket } from '../src/venues/badehaus/html.js';
import {
  parseCard,
  parseDetail,
  heading,
  berlinTime,
  hash,
  type Card,
} from '../src/venues/badehaus/normalize.js';
import {
  badehausAdapter,
  collectBadehausSource,
  createBadehausParser,
  type BadehausServices,
} from '../src/venues/badehaus/adapter.js';
import { SourceError } from '../src/sources/transport.js';
import { legacyDetailReplay } from './legacy-detail-replay.js';
const source = badehausRegistry.sources[0]!,
  runId = RunIdSchema.parse('run:badehaus-fixture'),
  stamp = '2026-10-30T01:09:12.136Z';
const proof: EvidenceRef = {
  sourceId: SOURCE,
  runId,
  url: HOME + 'events/',
  captureHash: 'a'.repeat(64),
  locator: 'fixture',
  excerpt: null,
};
const baseCard = (id = 'one', date = '2026-11-30', time = '19:00'): Card => ({
  url: HOME + 'events/' + id + '/',
  title: 'Fixture ' + id,
  date,
  time,
  raw: 'Mo. 30.11.2026 | ' + time + ' UHR',
  blurb: 'Source fixture blurb',
  tickets: [],
  flags: [],
  evidence: [proof],
});
const detail = (
  card: Card,
  body = '<p>30.11.2026<br>Badehaus Berlin<br>Einlass 19:00 / Beginn 20:00</p><p>Fixture description</p>',
  native = '100',
  category = '',
) =>
  `<link rel="canonical" href="${card.url}">${category}<div class="em-item em-item-single em-event em-event-single em-event-${native}" id="em-event-6"><div class="single-event-image-wrap"></div><h3>${card.raw}</h3><h1>${card.title}</h1>${body}</div>`;
const parse = (card = baseCard(), body?: string, native?: string) =>
  parseDetail(document(Buffer.from(detail(card, body, native))), card, source, proof, stamp)
    .observation!;
const fixtureManifest = JSON.parse(
  readFileSync(new URL('./fixtures/badehaus/manifest.json', import.meta.url), 'utf8'),
) as { entries: { slug: string; url: string; path: string; sha256: string }[] };
const listingCards = JSON.parse(
  readFileSync(new URL('./fixtures/badehaus/listing-cards.json', import.meta.url), 'utf8'),
) as { url: string; title: string; dateTimeLabel: string }[];
function sourceFixture(slug: string) {
  const entry = fixtureManifest.entries.find((e) => e.slug === slug)!;
  const body = readFileSync(new URL('../../../' + entry.path, import.meta.url));
  expect(createHash('sha256').update(body).digest('hex')).toBe(entry.sha256);
  const card = listingCards.find((c) => c.url === entry.url)!;
  const raw = /^(.*?UHR)/.exec(card.dateTimeLabel)![1]!;
  const c: Card = { ...baseCard(slug), url: entry.url, title: card.title, ...heading(raw), raw };
  return parseDetail(document(body), c, source, proof, stamp).observation!;
}
describe('Badehaus source-derived positive fields', () => {
  it.each([
    ['campa-record-release', '19:30', '19:00'],
    ['anna-erhard', '20:00', '19:00'],
    ['darlin', '19:30', '19:00'],
    ['pubquiz-with-simply-quiz-191', '20:00', '19:30'],
    ['atr-party-3', null, '23:30'],
    ['call-me-maybe-2000s-2010s-pop-party-10', '23:30', null],
    ['emelie-trahan', '20:00', null],
    ['freak-on-a-leash-unleashed-27', null, '23:30'],
    ['the-swag-jam-133', null, null],
  ])('%s distinguishes labelled show/doors from untyped heading', (slug, show, doors) => {
    const o = sourceFixture(slug!);
    expect(o.facts.schedule.show?.localTime ?? null).toBe(show);
    expect(o.facts.schedule.doors?.localTime ?? null).toBe(doors);
    expect(o.identity.nativePerformanceId).not.toBe('6');
    expect(SourceOccurrenceSchema.safeParse(o).success).toBe(true);
  });
  it.each(['atlas-2', 'antje-schomaker', 'joel-sarakula-2'])(
    'retains %s competing schedule literally without borrowing its show or doors',
    (slug) => {
      const o = sourceFixture(slug);
      expect(o.facts.schedule.show?.localTime).toBeNull();
      expect(o.facts.schedule.doors).toBeNull();
      expect(o.facts.notices).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: 'other',
            text: expect.stringContaining('Published schedule conflict:'),
          }),
        ]),
      );
      expect(o.facts.lifecycle).toBe('unknown');
    },
  );
  it('retains actual timing source lines rather than manufactured raw labels', () => {
    const anna = sourceFixture('anna-erhard');
    expect(anna.facts.schedule.show?.rawText).toBe('Beginn 20 Uhr');
    expect(anna.facts.schedule.doors?.rawText).toBe('Einlass 19 Uhr');
    const atr = sourceFixture('atr-party-3');
    expect(atr.facts.schedule.doors?.rawText).toBe('Doors 11:30 PM');
    const unknown = sourceFixture('the-swag-jam-133');
    expect(unknown.facts.schedule.show?.rawText).toBe('Di. 03.11.2026 | 20:00 UHR');
  });
  it('preserves cancellation from the actual wrapper despite a ticket button', () => {
    const o = sourceFixture('tir-nan-og-born-to-folk');
    expect(o.facts.lifecycle).toBe('cancelled');
    expect(o.ticketUrls.length).toBeGreaterThan(0);
    expect(o.facts.notices[0]!.kind).toBe('cancellation');
  });
  it('preserves current Yosho date and literal tour history without invented old occurrence', () => {
    const o = sourceFixture('yosho');
    expect(o.facts.schedule.show?.localDate).toBe('2027-03-13');
    expect(o.facts.lifecycle).toBe('unknown');
    expect(o.facts.notices.some((n) => n.kind === 'other' && n.text.includes('verschoben'))).toBe(
      true,
    );
    expect(
      o.facts.notices.every((n) => n.priorSchedule === null && n.replacementOccurrenceId === null),
    ).toBe(true);
  });
  it('preserves distinct native identities for Paula Paula and Zusatzshow', () => {
    const a = sourceFixture('paula-paula-2'),
      b = sourceFixture('paula-paula-zusatzshow');
    expect(a.identity.nativePerformanceId).toBe('4979');
    expect(b.identity.nativePerformanceId).toBe('4980');
    expect(a.id).not.toBe(b.id);
  });
  it('normalizes only the actual schemeless www ticket syntax', () => {
    expect(sourceFixture('max-grimm-3').ticketUrls).toContain(
      'https://www.prk-dreamhaus.com/max-grimm',
    );
    expect(() => safeTicket('javascript:alert(1)')).toThrow();
    expect(() => safeTicket('/buy')).toThrow();
  });
  it.each(['training', 'real-heldout'])(
    'replays actual historical %s card fields without claiming old detail closure',
    (name) => {
      const dir = new URL(
        './fixtures/historical-benchmark/agent-research/benchmark/fixtures/additional-venues/badehaus/',
        import.meta.url,
      );
      const raw = readFileSync(new URL(name + '.html', dir));
      const expected = JSON.parse(readFileSync(new URL(name + '-expected.json', dir), 'utf8')) as {
        events: {
          title: string;
          start_date: string;
          source_url: string;
          ticket_url: string;
          status: string | null;
        }[];
      };
      const doc = document(raw);
      const cards = find(doc, (n) => tag(n, 'p') && cls(n, 'eventinfo')).map((n) =>
        parseCard(n.parent!.parent!, proof),
      );
      expect(cards).toHaveLength(expected.events.length);
      for (const e of expected.events) {
        const card = cards.find((c) => c.url === e.source_url)!;
        expect(card.title).toBe(e.title);
        expect(card.date).toBe(e.start_date);
        expect(card.tickets).toContain(e.ticket_url);
        if (e.status === 'cancelled') expect(card.flags).toContain('ABGESAGT');
      }
    },
  );
});
describe('Badehaus controlled field and safety boundaries', () => {
  it('keeps unknown heading time date-only and never infers doors', () => {
    const o = parse(baseCard(), '<p>Artist biography</p>');
    expect(o.facts.schedule.show).toMatchObject({
      resolution: 'date_only',
      localDate: '2026-11-30',
      localTime: null,
    });
    expect(o.facts.schedule.doors).toBeNull();
  });
  it('preserves a standalone minimum age in the description without treating it as a doors clock', () => {
    const body = readFileSync(
      new URL('./fixtures/badehaus/minimum-age-admission.html', import.meta.url),
      'utf8',
    );
    const o = parse(baseCard(), body);
    expect(o.facts.schedule.doors?.localTime).toBe('19:30');
    expect(o.facts.schedule.show?.localTime).toBe('20:15');
    expect(o.facts.description).toContain('Einlass ab 16 Jahren!');
  });
  it.each([
    '<p>Beginn 25:00</p>',
    '<p>Doors 7</p>',
    '<p>Einlass 19:99</p>',
    '<p>Einlass ab 19</p>',
    '<p>Start 13 PM</p>',
    '<p>Beginn 19:00</p><p>Beginn 20:00</p>',
  ])('rejects invalid/competing labelled timing %s', (body) => {
    expect(() => parse(baseCard(), body)).toThrow();
  });
  it('does not parse biography, hidden or late VIP admission hours as schedule', () => {
    const body =
      '<p>30.11.2026<br>Badehaus Berlin<br>Einlass 19 Uhr<br>Beginn 20 Uhr</p><p>Beim Beginn des Songs singt sie um 21:00.</p>' +
      Array.from({ length: 5 }, () => '<p>Short artist biography.</p>').join('') +
      '<p>Einlass 17:00 VIP</p>';
    const o = parse(baseCard(), body);
    expect(o.facts.schedule.show?.localTime).toBe('20:00');
    expect(o.facts.schedule.doors?.localTime).toBe('19:00');
  });
  it.each([
    '<p>Diese Show wurde abgesagt.</p>',
    '<p>Verschoben auf einen späteren Termin.</p>',
    '<p>Venue: Unknown room</p>',
  ])('rejects bounded occurrence-specific change/location claims %s', (body) =>
    expect(() => parse(baseCard(), body)).toThrow(),
  );
  it('does not misread explicit historic concert subjects or artist venues as current moves', () => {
    const o = parse(
      baseCard(),
      '<p>Das Konzert 2015 wurde ins Lido verlegt.</p><p>Die Band spielte 2015 im Lido und hat frühere Touren ausverkauft.</p>',
    );
    expect(o.facts.lifecycle).toBe('unknown');
    expect(o.facts.availability).toBe('unknown');
    expect(o.facts.notices).toEqual([]);
  });
  it('ignores CSS/booking/hidden status labels and conditional ticket prose', () => {
    const c = baseCard();
    const html = detail(
      c,
      '<style>.AUSVERKAUFT{}</style><p hidden>Start 22:00</p><p><span hidden>Start 21:00</span></p><div hidden class="ABGESAGT"></div><p>Tickets (if not sold out). Vergangene Tour ausverkauft.</p>',
    );
    const o = parseDetail(document(Buffer.from(html)), c, source, proof, stamp).observation!;
    expect(o.facts.lifecycle).toBe('unknown');
    expect(o.facts.availability).toBe('unknown');
    expect(o.facts.schedule.show?.localTime).toBeNull();
  });
  it('requires native event identity and stable fields, never repeated view ID', () => {
    const c = baseCard();
    for (const html of [
      detail(c).replace('em-event-100', 'em-event-broken'),
      detail(c).replace('30.11.2026 |', '29.11.2026 |'),
    ])
      expect(() => parseDetail(document(Buffer.from(html)), c, source, proof, stamp)).toThrow();
  });
  it('keeps native identity stable across URL changes and repeat timestamps', () => {
    const a = parse(),
      renamed = baseCard('renamed');
    renamed.title = baseCard().title;
    const b = parse(renamed);
    expect(a.id).toBe(b.id);
    expect(a.identity.occurrenceKey).toBe(b.identity.occurrenceKey);
    expect(a.facts).toEqual(b.facts);
  });
  it('validates impossible dates and preserves both DST uncertainty cases', () => {
    expect(() => berlinTime('2026-02-30', null, 'bad')).toThrow();
    expect(berlinTime('2026-10-25', '02:30', 'literal').resolution).toBe('ambiguous');
    expect(berlinTime('2026-03-29', '02:30', 'literal').resolution).toBe('nonexistent');
    expect(berlinTime('2027-04-11', '20:00', 'summer').instant).toBe('2027-04-11T18:00:00.000Z');
    expect(berlinTime('2026-11-30', '20:00', 'winter').instant).toBe('2026-11-30T19:00:00.000Z');
  });
});
const nav = ['events', 'concerts', 'parties', 'highlights']
  .map((c) => `<a class="button_slide" href="${HOME + c}/">${c}</a>`)
  .join('');
const cardHTML = (c: Card) =>
  `<div class="${c.flags.join(' ')}"><div class="eventlistimg"></div><div class="nomargin"><p class="eventinfo">${c.raw}</p><h2><a href="${c.url}">${c.title}</a></h2><p>${c.blurb}</p><p><a href="${c.url}">MORE</a></p></div></div>`;
const calendar = (name: string, cards: Card[]) =>
  `<h1>${name}</h1>${nav}<div class="em-list em-events-list">${cards.length ? cards.map(cardHTML).join('') : 'Keine Veranstaltungen'}</div><!-- ${name} -->`;

const detailCrawlFixture = new URL('./fixtures/badehaus/detail-crawl-replay.json', import.meta.url);
legacyDetailReplay(
  detailCrawlFixture,
  badehausAdapter,
  () => {
    const { slugs } = JSON.parse(readFileSync(detailCrawlFixture, 'utf8')) as { slugs: string[] };
    const pages = new Map<string, string>();
    const cards = slugs.map((slug) => {
      const entry = fixtureManifest.entries.find((e) => e.slug === slug)!;
      const body = readFileSync(new URL('../../../' + entry.path, import.meta.url), 'utf8');
      expect(hash(body)).toBe(entry.sha256);
      pages.set(entry.url, body);
      const card = listingCards.find((c) => c.url === entry.url)!;
      const raw = /^(.*?UHR)/.exec(card.dateTimeLabel)![1]!;
      return { ...baseCard(slug), url: entry.url, title: card.title, ...heading(raw), raw };
    });
    for (const name of ['events', 'concerts', 'parties', 'highlights'])
      pages.set(
        HOME + name + '/',
        calendar(name, name === 'events' || name === 'concerts' ? cards : []),
      );
    pages.set(
      HOME + 'events/categories/concert/',
      `<div class="em-category-single"><h3>Kommende Veranstaltungen</h3><ul>${cards.map((c) => `<li><a href="${c.url}">${c.title}</a> - ${c.raw.match(/\d{2}\.\d{2}\.\d{4}/)![0]} - ${c.time} - 23:00</li>`).join('')}</ul></div>`,
    );
    return pages;
  },
  (body) => body.replace(/<h1>[^<]+<\/h1>/, '<h1></h1>'),
);

const categoryLink = (name = 'concert') =>
  `<a rel="category tag" href="${HOME}events/categories/${name}/">${name}</a>`;
const category = (cards: Card[], page = 1, total = 1) =>
  `<div class="em-category-single"><h3>Kommende Veranstaltungen</h3><ul>${cards.map((c) => `<li><a href="${c.url}">${c.title}</a> - 30.11.2026 - 19:00 - 23:00</li>`).join('')}</ul>${
    total > 1
      ? `<div class="em-pagination"><span class="page-numbers current">${page}</span>${page > 1 ? `<a class="prev page-numbers" href="${HOME}events/categories/concert/${page === 2 ? '' : '?pno=' + String(page - 1)}">&lt;</a>` : ''}${Array.from(
          { length: total },
          (_, i) => i + 1,
        )
          .filter((n) => n !== page)
          .map(
            (n) =>
              `<a class="page-numbers" href="${HOME}events/categories/concert/${n === 1 ? '' : '?pno=' + n}">${n}</a>`,
          )
          .join(
            '',
          )}${page < total ? `<a class="next page-numbers" href="?pno=${page + 1}">&gt;</a>` : ''}</div>`
      : ''
  }</div>`;
async function collectGraph(
  options: {
    cards?: Card[];
    mutate?: (map: Map<string, string>) => void;
    previous?: SourceOutcome;
    scope?: CollectionScope;
    maxRequests?: number;
    failUrl?: string;
    providerGate?: boolean;
  } = {},
) {
  const cards = options.cards ?? [baseCard()];
  const graph = new Map<string, string>(
    ['events', 'concerts', 'parties', 'highlights'].map((name) => [
      HOME + name + '/',
      calendar(name, name === 'events' || name === 'concerts' ? cards : []),
    ]),
  );
  cards.forEach((c, i) => graph.set(c.url, detail(c, undefined, String(100 + i))));
  options.mutate?.(graph);
  const requested: string[] = [];
  const request = { runId, scope: options.scope ?? { kind: 'all-published' as const } };
  const services: BadehausServices = {
    clock: () => stamp,
    ...(options.previous ? { previousSources: new Map([[SOURCE, options.previous]]) } : {}),
    transport: {
      async get(url, _signal, budget) {
        if (budget) {
          if (budget.remainingRequests <= 0) throw new SourceError('limit', 'request cap');
          budget.remainingRequests--;
        }
        requested.push(url);
        if (url === options.failUrl) throw Error('Controlled late source failure');
        const html = graph.get(url);
        if (html === undefined) throw Error('Uncaptured controlled URL ' + url);
        return {
          url,
          status: 200,
          contentType: 'text/html',
          body: Buffer.from(html),
          attempts: 1,
          capture: {
            sha256: hash(html),
            bodyPath: '/ignored/control/body',
            provenancePath: '/ignored/control/provenance',
          },
        };
      },
    },
  };
  if (options.providerGate) {
    const result = await badehausAdapter.collect(request, services);
    return { outcome: result.sources[0]!, requested, result };
  }
  const outcome = await collectBadehausSource(request, source, services, {
    maxRequests: options.maxRequests ?? 160,
  });
  return { outcome, requested };
}
describe('Badehaus whole-source graph and failure gates', () => {
  it('requires all four calendars and every native detail before completion', async () => {
    const { outcome, requested } = await collectGraph();
    expect(outcome.status).toBe('success');
    expect(outcome.observations).toHaveLength(1);
    expect(requested).toHaveLength(5);
    expect(outcome.partitions[0]!.emptyEvidence.length).toBeGreaterThan(0);
  });
  it('follows real-shaped category pagination with explicit matching terminal page', async () => {
    const cards = [baseCard('one'), baseCard('two')];
    const { outcome, requested } = await collectGraph({
      cards,
      mutate: (m) => {
        cards.forEach((c, i) =>
          m.set(c.url, detail(c, undefined, String(100 + i), categoryLink())),
        );
        m.set(HOME + 'events/categories/concert/', category([cards[0]!], 1, 2));
        m.set(HOME + 'events/categories/concert/?pno=2', category([cards[1]!], 2, 2));
      },
    });
    expect(outcome.status).toBe('success');
    expect(requested).toContain(HOME + 'events/categories/concert/?pno=2');
    expect(outcome.observations).toHaveLength(2);
  });
  it.each(['unchanged overlap', 'changed schedule', 'missing membership'] as const)(
    'checks concert category closure with %s',
    async (mode) => {
      const rap = {
        ...baseCard('berlin-rap-night-friends', '2027-01-29'),
        title: 'Berlin Rap Night & Friends',
        raw: 'Fr. 29.01.2027 | 19:00 UHR',
      };
      const noah = {
        ...baseCard('noah-gundersen', '2027-01-31'),
        title: 'Noah Gundersen',
        raw: 'So. 31.01.2027 | 19:00 UHR',
      };
      const url = HOME + 'events/categories/concert/';
      const page2 = readFileSync(
        new URL('./fixtures/badehaus/concert-page-overlap.html', import.meta.url),
        'utf8',
      );
      const { outcome, requested } = await collectGraph({
        cards: mode === 'missing membership' ? [rap, noah, baseCard('missing')] : [rap, noah],
        mutate: (m) => {
          m.set(rap.url, detail(rap, '<p>Artist biography</p>', '101', categoryLink()));
          m.set(noah.url, detail(noah, '<p>Artist biography</p>', '102', categoryLink()));
          if (mode === 'missing membership') {
            const missing = baseCard('missing');
            m.set(missing.url, detail(missing, undefined, '103'));
          }
          m.set(url, category([rap], 1, 2).replace('30.11.2026', '29.01.2027'));
          m.set(
            url + '?pno=2',
            mode === 'changed schedule' ? page2.replace('23:00', '23:30') : page2,
          );
        },
      });
      expect(requested).toContain(url + '?pno=2');
      if (mode !== 'unchanged overlap') {
        expect(outcome.scopeComplete).toBe(false);
        expect(outcome.diagnostics.map(({ code }) => code)).toContain(
          mode === 'changed schedule'
            ? 'parse-repeated-category-event'
            : 'calendar-detail-closure-incomplete',
        );
        return;
      }
      expect(outcome.diagnostics.map(({ code }) => code)).not.toContain(
        'parse-repeated-category-event',
      );
      expect(outcome.status).toBe('success');
      expect(outcome.scopeComplete).toBe(true);
      expect(outcome.observations.map((o) => o.identity.nativePerformanceId).sort()).toEqual([
        '101',
        '102',
      ]);
    },
  );
  it.each(['detail', 'category', 'undated'] as const)(
    'keeps independent Badehaus dates and isolates a missing date: %s',
    async (mode) => {
      const fixture = JSON.parse(
        readFileSync(new URL('./fixtures/badehaus/missing-title.json', import.meta.url), 'utf8'),
      ) as { slugs: string[]; droppedSlug: string; publishedDate: string; notice: string };
      const cards = fixture.slugs.map((slug) => baseCard(slug));
      const target = cards.find((c) => c.url.endsWith(`/${fixture.droppedSlug}/`))!;
      target.flags = [fixture.notice];
      const { outcome } = await collectGraph({
        cards,
        mutate(map) {
          for (const [url, html] of map) {
            if (url === HOME + 'events/' || url === HOME + 'concerts/')
              map.set(url, html.replace(cardHTML(target), cardHTML({ ...target, raw: '' })));
          }
          const value = detail(
            target,
            undefined,
            '102',
            mode === 'category' ? categoryLink() : undefined,
          );
          map.set(
            target.url,
            mode === 'detail' ? value : value.replace(/<h3>[^<]*<\/h3>/, '<h3></h3>'),
          );
          if (mode === 'category') map.set(HOME + 'events/categories/concert/', category(cards));
        },
      });
      expect(outcome.status, JSON.stringify(outcome.diagnostics)).toBe('success');
      expect(outcome.observations).toHaveLength(mode === 'undated' ? 4 : 5);
      const row = outcome.observations.find((o) => o.eventUrl === target.url);
      const drops = outcome.diagnostics.filter((d) => d.code === 'row-dropped-missing-date');
      if (mode === 'undated') {
        expect(row).toBeUndefined();
        expect(drops).toHaveLength(1);
        expect(outcome.diagnostics).toContainEqual(
          expect.objectContaining({ code: 'dropped-row-status-notice', message: fixture.notice }),
        );
      } else {
        expect(row?.facts.schedule.show?.localDate).toBe(fixture.publishedDate);
        expect(drops).toEqual([]);
      }
    },
  );
  it.each([true, false])(
    'closes the matching calendars and category with a title gap: %s',
    async (gap) => {
      const fixture = JSON.parse(
        readFileSync(new URL('./fixtures/badehaus/missing-title.json', import.meta.url), 'utf8'),
      ) as { slugs: string[]; droppedSlug: string; notice: string };
      const cards = fixture.slugs.map((slug) => baseCard(slug));
      const target = cards.find((c) => c.url.endsWith(`/${fixture.droppedSlug}/`))!;
      if (gap) target.title = '';
      target.flags = [fixture.notice];
      const categoryURL = HOME + 'events/categories/concert/';
      const { outcome, requested } = await collectGraph({
        cards,
        mutate(m) {
          m.set(target.url, detail(target, undefined, '102', categoryLink()));
          m.set(categoryURL, category(cards));
        },
      });
      expect(outcome.status).toBe('success');
      expect(requested).toContain(categoryURL);
      expect(outcome.observations.map((o) => o.eventUrl).sort()).toEqual(
        cards
          .filter((c) => !gap || c !== target)
          .map((c) => c.url)
          .sort(),
      );
      expect(outcome.diagnostics.filter((d) => d.code === 'row-dropped-missing-title')).toEqual(
        gap
          ? [
              expect.objectContaining({
                evidence: [expect.objectContaining({ url: target.url, locator: 'row:1' })],
              }),
            ]
          : [],
      );
      if (gap)
        expect(outcome.diagnostics).toContainEqual(
          expect.objectContaining({ code: 'dropped-row-status-notice', message: fixture.notice }),
        );
    },
  );
  it.each([1, 4])('counts %i unresolved moves only after closing the programme', async (count) => {
    const body = readFileSync(
      new URL('./fixtures/badehaus/unresolved-relocation.html', import.meta.url),
      'utf8',
    );
    const cards = Array.from({ length: 5 }, (_, i) => baseCard(`event-${i}`));
    const moved = cards.slice(0, count);
    for (const card of moved) card.flags = ['VERLEGT'];
    const categoryURL = HOME + 'events/categories/concert/';
    const { outcome, requested, result } = await collectGraph({
      cards,
      providerGate: true,
      mutate(graph) {
        for (const [index, card] of moved.entries())
          graph.set(card.url, detail(card, body, String(100 + index), categoryLink()));
        graph.set(categoryURL, category(cards));
      },
    });

    expect(requested).toContain(categoryURL);
    expect(outcome.scopeComplete).toBe(true);
    expect(outcome.observations.map((row) => row.eventUrl).sort()).toEqual(
      cards.slice(count).map((card) => card.url),
    );
    expect(
      outcome.diagnostics
        .filter((row) => row.code.startsWith('row-dropped-'))
        .map((row) => [row.code, row.evidence[0]?.url, row.evidence[0]?.locator]),
    ).toEqual(moved.map((card) => ['row-dropped-unresolved-relocation', card.url, 'row:1']));
    expect(outcome.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'dropped-row-status-notice',
        message: expect.stringContaining('Das Konzert wurde vom Badehaus ins Bi Nuu'),
      }),
    );
    expect(result?.disposition).toBe(count === 1 ? 'accepted' : 'quarantined');
    if (count > 1) {
      expect(result?.acceptedPartitions).toEqual([]);
      expect(result?.reasons.map((row) => row.code)).toContain('row-drop-limit-exceeded');
    }
  });
  it.each([
    ['shell', (m: Map<string, string>) => m.set(HOME + 'events/', '<div>Layout changed</div>')],
    [
      'unexplained empty ALL',
      (m: Map<string, string>) => m.set(HOME + 'events/', calendar('events', [])),
    ],
    [
      'missing Highlights proof',
      (m: Map<string, string>) =>
        m.set(
          HOME + 'highlights/',
          calendar('highlights', []).replace('Keine Veranstaltungen', ''),
        ),
    ],
    [
      'new calendar pagination',
      (m: Map<string, string>) =>
        m.set(
          HOME + 'events/',
          calendar('events', [baseCard()]).replace(
            '</div><!--',
            '<a class="load-more" href="?page=2">MORE</a></div><!--',
          ),
        ),
    ],
    [
      'unknown category',
      (m: Map<string, string>) =>
        m.set(baseCard().url, detail(baseCard(), undefined, '100', categoryLink('new-kind'))),
    ],
    [
      'native conflict',
      (m: Map<string, string>) => {
        const c = baseCard('two');
        m.set(HOME + 'events/', calendar('events', [baseCard(), c]));
        m.set(HOME + 'concerts/', calendar('concerts', [baseCard(), c]));
        m.set(c.url, detail(c));
      },
    ],
  ])('rejects %s instead of claiming complete coverage', async (_name, mutate) => {
    const { outcome } = await collectGraph({ mutate });
    expect(outcome.scopeComplete).toBe(false);
    expect(outcome.status).not.toBe('success');
  });

  it.each(['missing-next', 'wrong-next', 'repeated-page', 'outside-all'])(
    'rejects category %s without closure',
    async (mode) => {
      const cards = [baseCard('one'), baseCard('two')];
      const { outcome } = await collectGraph({
        cards,
        mutate: (m) => {
          cards.forEach((c, i) =>
            m.set(c.url, detail(c, undefined, String(100 + i), categoryLink())),
          );
          let first = category([cards[0]!], 1, 2);
          if (mode === 'missing-next')
            first = first.replace(/<a class="next page-numbers"[^>]*>.*?<\/a>/, '');
          if (mode === 'wrong-next') first = first.replace('href="?pno=2"', 'href="?pno=3"');
          m.set(HOME + 'events/categories/concert/', first);
          m.set(
            HOME + 'events/categories/concert/?pno=2',
            category(
              [
                mode === 'outside-all'
                  ? baseCard('absent')
                  : mode === 'repeated-page'
                    ? cards[0]!
                    : cards[1]!,
              ],
              2,
              2,
            ),
          );
        },
      });
      expect(outcome.scopeComplete).toBe(false);
      expect(outcome.status).not.toBe('success');
    },
  );
  it('keeps actual native identities and payloads stable when discovery order changes', async () => {
    const one = baseCard('one'),
      two = baseCard('two');
    const a = (await collectGraph({ cards: [one, two] })).outcome;
    const b = (
      await collectGraph({
        cards: [two, one],
        mutate: (m) => {
          m.set(one.url, detail(one, undefined, '100'));
          m.set(two.url, detail(two, undefined, '101'));
        },
      })
    ).outcome;
    const semantic = (o: SourceOutcome) =>
      o.observations.map((v) => [v.id, v.identity.nativePerformanceId, v.payloadHash]).sort();
    expect(a.status).toBe('success');
    expect(b.status).toBe('success');
    expect(semantic(a)).toEqual(semantic(b));
  });
  it('retains earlier observations but rejects the source after a late required detail failure', async () => {
    const cards = [baseCard('one'), baseCard('two')];
    const { outcome } = await collectGraph({ cards, failUrl: cards[1]!.url });
    expect(outcome.scopeComplete).toBe(false);
    expect(outcome.observations).toHaveLength(1);
    expect(outcome.diagnostics.some((d) => d.code === 'calendar-detail-closure-incomplete')).toBe(
      true,
    );
  });
  it('does not convert request caps into termination/absence proof', async () => {
    const { outcome } = await collectGraph({ maxRequests: 4 });
    expect(outcome.scopeComplete).toBe(false);
    expect(outcome.partitions[0]!.termination).toBe('request-cap');
  });
  it('filters dates only after all published calendar/detail closure', async () => {
    const { outcome, requested } = await collectGraph({
      scope: { kind: 'date-bounded', from: '2027-01-01', to: null },
    });
    expect(outcome.status).toBe('success');
    expect(outcome.observations).toEqual([]);
    expect(requested).toHaveLength(5);
    expect(outcome.partitions[0]!.emptyEvidence.length).toBeGreaterThan(0);
  });
  it('compares bounded baselines to the same filtered inventory and warns on optional loss', async () => {
    const scope: CollectionScope = { kind: 'date-bounded', from: '2026-11-30', to: '2026-11-30' };
    const a = (await collectGraph({ scope })).outcome;
    const outside = baseCard('outside', '2026-12-01');
    outside.raw = 'Di. 01.12.2026 | 19:00 UHR';
    const repeated = (
      await collectGraph({
        scope,
        cards: [baseCard(), outside],
        previous: a,
        mutate: (m) => m.set(outside.url, detail(outside, '<p>Biography only</p>', '101')),
      })
    ).outcome;
    expect(repeated.status).toBe('success');
    expect(repeated.observations).toHaveLength(1);
    const lost = (
      await collectGraph({
        scope,
        previous: a,
        mutate: (m) => m.set(baseCard().url, detail(baseCard(), '<p>Biography only</p>')),
      })
    ).outcome;
    expect(lost.scopeComplete).toBe(true);
    expect(lost.diagnostics.some((d) => d.code === 'optional-field-loss')).toBe(true);
  });
});

it('normalizes the retained NBSP-padded ticket URL without changing its literal path or allowing credentials', () => {
  const published = '\u00a0https://oakheart.ticket.io/7t63cg.';
  expect(safeTicket(published)).toBe('https://oakheart.ticket.io/7t63cg.');
  expect(safeTicket(' \u00a0www.prk-dreamhaus.com/max-grimm\u00a0 ')).toBe(
    'https://www.prk-dreamhaus.com/max-grimm',
  );
  for (const unsafe of [
    '\u00a0javascript:alert(1)',
    '\u00a0https://user:pass@tickets.test/x',
    '\u00a0https://tickets.test/x?access_token=secret',
    '\u00a0/buy',
  ])
    expect(() => safeTicket(unsafe)).toThrow();
});

it('retains the explicit selected BiNuu relocation without changing the native date or using biography venue mentions', () => {
  const card = { ...baseCard(), flags: ['VERLEGT'] };
  const body =
    '<p>!! Verlegt ins BiNuu !!</p><p>Badehaus Berlin<br>30.11.2026<br>Einlass 19:00 / Beginn 20:00</p><p>Biography</p>';
  const o = parse(card, body);
  expect(o.facts.locationIds).toEqual(['location:badehaus-offsite-binuu']);
  expect(o.facts.schedule.show?.localDate).toBe(card.date);
  expect(o.facts.schedule.show?.localTime).toBe('20:00');
  expect(o.identity.nativePerformanceId).toBe('100');
  expect(o.facts.notices).toContainEqual(
    expect.objectContaining({
      kind: 'relocation',
      text: '!! Verlegt ins BiNuu !!',
      replacementOccurrenceId: null,
    }),
  );
  for (const unresolved of [
    '<p>Biography mentions BiNuu</p>',
    '<p>!! Verlegt ins Unknown !!</p>',
    '<p>!! Nicht verlegt ins BiNuu !!</p>',
  ])
    expect(
      parseDetail(document(Buffer.from(detail(card, unresolved))), card, source, proof, stamp),
    ).toMatchObject({ reason: 'unresolved-relocation' });
  expect(() => parse({ ...card, flags: ['VERSCHOBEN'] }, body)).toThrow();
});

it.each(['<p>Verlegt ins Lido!</p>', '<p>Das Konzert wird ins Lido verlegt.</p>'])(
  'drops the occurrence named by an unflagged relocation notice %s',
  (body) => {
    const card = baseCard();
    expect(
      parseDetail(document(Buffer.from(detail(card, body))), card, source, proof, stamp),
    ).toMatchObject({ reason: 'unresolved-relocation' });
  },
);

it('discovers the positively linked Interactive taxonomy and requires its complete ALL-matching page', async () => {
  const c = baseCard(),
    url = HOME + 'events/categories/interactive/';
  const mutate = (m: Map<string, string>) => {
    m.set(c.url, detail(c, undefined, '100', `<a rel="category" href="${url}">Interactive</a>`));
    m.set(url, category([c]));
  };
  const good = await collectGraph({ mutate });
  expect(good.outcome.status).toBe('success');
  expect(good.requested).toContain(url);
  expect(good.outcome.observations[0]!.facts.sourceLabels).toContainEqual({
    field: 'category',
    value: 'Interactive',
  });
  const failed = await collectGraph({ mutate, failUrl: url });
  expect(failed.outcome.scopeComplete).toBe(false);
});
