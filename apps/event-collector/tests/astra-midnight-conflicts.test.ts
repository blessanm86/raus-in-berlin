import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { RunIdSchema, SourceOccurrenceSchema, type EvidenceRef } from '@raus-in-berlin/events';
import { astraRegistry, SOURCE, ARCHIVE } from '../src/venues/astra-kulturhaus/definition.js';
import { document, one, cls } from '../src/venues/astra-kulturhaus/html.js';
import { parseCard, parseDetail } from '../src/venues/astra-kulturhaus/normalize.js';
import { createAstraParser } from '../src/venues/astra-kulturhaus/adapter.js';
import type { SourceResult } from '../src/sources/transport.js';
interface Fragment {
  role: string;
  html: string;
  sha256: string;
  startUTF16: number;
  endUTF16: number;
}
interface Example {
  url: string;
  card: Fragment;
  fragments: Fragment[];
  originalDetail: { sha256: string };
}
const f = JSON.parse(
  readFileSync(new URL('./fixtures/astra-audit/midnight-conflicts.json', import.meta.url), 'utf8'),
) as { kind: string; cases: Example[] };
const stamp = '2026-10-30T20:19:27.330Z',
  runId = RunIdSchema.parse('run:astra-midnight-regression'),
  source = astraRegistry.sources[0]!;
const evidence = (url: string): EvidenceRef => ({
  sourceId: SOURCE,
  runId,
  url,
  captureHash: 'a'.repeat(64),
  locator: 'exact-original-midnight-subtree',
  excerpt: null,
});
const detail = (e: Example) =>
    `<main class="page-content">${e.fragments.map((x) => x.html).join('')}</main>`,
  first = f.cases[0]!;
function read(
  e = first,
  cardHTML = e.card.html,
  body = detail(e),
  reference: string | undefined = stamp,
) {
  const card = parseCard(
    one(document(Buffer.from(cardHTML)), (n) => cls(n, 'event'), 'fixture-card'),
    evidence(ARCHIVE),
    reference,
  );
  return parseDetail(
    document(Buffer.from(body)),
    e.url,
    card,
    source,
    evidence(e.url),
    reference ?? stamp,
  ).observation;
}
const response = (url: string, html: string): SourceResult => ({
  url,
  status: 200,
  contentType: 'text/html',
  body: Buffer.from(html),
  attempts: 1,
  capture: {
    sha256: createHash('sha256').update(html).digest('hex'),
    bodyPath: 'synthetic-not-read',
    provenancePath: 'synthetic-not-read',
  },
});
const archive = (cards: string) =>
  `<main class="page-content"><!-- synthetic isolated one-page archive envelope, not official closure -->${cards}<ul class="pagination"><li class="active">1</li></ul></main>`;
describe('Astra historical published midnight date conflicts', () => {
  it('binds all24 exact original subtrees across3selected details and their archive cards', () => {
    expect(f.kind).toBe('exact-original-three-midnight-conflicts-not-complete-graph');
    expect(f.cases).toHaveLength(3);
    for (const e of f.cases)
      for (const x of [e.card, ...e.fragments]) {
        expect(createHash('sha256').update(x.html).digest('hex')).toBe(x.sha256);
        expect(x.html.length).toBe(x.endUTF16 - x.startUTF16);
      }
  });
  it.each(f.cases.map((e, i) => [i, e] as const))(
    'retains source case%s literal fields with no guessed instant',
    (_i, e) => {
      const o = read(e);
      expect(SourceOccurrenceSchema.safeParse(o).success).toBe(true);
      expect(o.facts.title).toBe('FORM CLUB');
      expect(o.identity.occurrenceKey).toBe(e.url);
      expect(o.facts.schedule.show).toMatchObject({
        localDate: ['2010-06-26', '2010-07-24', '2010-08-28'][_i],
        localTime: '00:00',
        resolution: 'unresolved',
        instant: null,
        offset: null,
        rawText: 'Start 00:00',
      });
      expect(o.facts.schedule.doors).toBeNull();
      expect(
        o.facts.notices.some(
          (n) => n.kind === 'other' && n.text.includes('Published midnight date conflict:'),
        ),
      ).toBe(true);
      expect(o.facts.description).toContain('MTC YAW');
      expect(o.facts.sourceLabels.some((l) => l.value === 'Party @ Foyer')).toBe(true);
      expect(o.ticketUrls).toHaveLength(1);
    },
  );
  it('uses the frozen Berlin calendar day rather than UTC day or wallclock', () => {
    expect(
      read(first, first.card.html, detail(first), '2010-06-26T22:00:00.000Z').facts.schedule.show
        ?.resolution,
    ).toBe('unresolved');
  });
  it.each(['2010-06-26T12:00:00.000Z', '2010-06-25T12:00:00.000Z'])(
    'quarantines current/future literal date for reference%s',
    (reference) =>
      expect(() => read(first, first.card.html, detail(first), reference)).toThrow(
        'selected-visible-date-mismatch',
      ),
  );
  it('requires an explicit frozen clock to admit this conflict', () =>
    expect(() => {
      const card = parseCard(
        one(document(Buffer.from(first.card.html)), (n) => cls(n, 'event'), 'fixture-card'),
        evidence(ARCHIVE),
      );
      return card;
    }).toThrow('selected-visible-date-mismatch'));
  it.each([
    ['two-day gap', (s: string) => s.replace('2010-06-27 00:00', '2010-06-28 00:00')],
    ['previous sorting day', (s: string) => s.replace('2010-06-27 00:00', '2010-06-25 00:00')],
    ['nonmidnight sorting', (s: string) => s.replace('2010-06-27 00:00', '2010-06-27 01:00')],
    [
      'nonmidnight labelled show',
      (s: string) => s.replace('event__time-value">00:00', 'event__time-value">01:00'),
    ],
    [
      'unknown visible date',
      (s: string) => s.replace('event__date--full">26.06.10', 'event__date--full">June26'),
    ],
    [
      'unsupported visible year',
      (s: string) => s.replace('event__date--full">26.06.10', 'event__date--full">26.06.11'),
    ],
    [
      'doors present',
      (s: string) =>
        s.replace(
          '<div class="event__time event__time--start">',
          '<div class="event__time event__time--doors"><div class="event__time-label">Doors</div><div class="event__time-value">23:00</div></div><div class="event__time event__time--start">',
        ),
    ],
  ])('rejects unsupported listing pattern%s', (_label, change) =>
    expect(() => read(first, change(first.card.html))).toThrow(),
  );
  it('rejects absent visible dates instead of deriving the date from a slug', () => {
    const remove = (s: string) =>
      s.replace('<div class="event__date event__date--full">26.06.10</div>', '');
    expect(() => read(first, remove(first.card.html), remove(detail(first)))).toThrow(
      'listing-detail-date-mismatch',
    );
  });
  it('requires a selected visible full date for conflict corroboration', () =>
    expect(() =>
      read(
        first,
        first.card.html,
        detail(first).replace('<div class="event__date event__date--full">26.06.10</div>', ''),
      ),
    ).toThrow('unproven-midnight-date-conflict'));
  it('requires selected visible date agreement', () =>
    expect(() =>
      read(
        first,
        first.card.html,
        detail(first).replace('event__date--full">26.06.10', 'event__date--full">27.06.10'),
      ),
    ).toThrow('selected-visible-date-mismatch'));
  it('requires independent strict structured full date agreement', () =>
    expect(() =>
      read(first, first.card.html, detail(first).replace('2010-06-26T00:00', '2010-06-27T00:00')),
    ).toThrow('listing-detail-date-mismatch'));
  it('requires independent structured time agreement', () =>
    expect(() =>
      read(first, first.card.html, detail(first).replace('2010-06-26T00:00', '2010-06-26T01:00')),
    ).toThrow('unproven-midnight-date-conflict'));
  it('retains strict structured name identity guard', () =>
    expect(() =>
      read(
        first,
        first.card.html,
        detail(first).replace('"name": "FORM CLUB"', '"name": "FORM &copy; CLUB"'),
      ),
    ).toThrow('structured-identity-mismatch'));
  it('retains strict selected URL guard', () =>
    expect(() =>
      read(
        first,
        first.card.html,
        detail(first).replace(
          '"url" : "' + first.url + '"',
          '"url" : "https://www.astra-berlin.de/events/other"',
        ),
      ),
    ).toThrow('structured-identity-mismatch'));
  it('retains strict JSON guard', () =>
    expect(() =>
      read(first, first.card.html, detail(first).replace('"@context"', 'invalid "@context"')),
    ).toThrow('invalid-selected-structured-json'));
  it('leaves ordinary nonconflicting midnight resolved', () => {
    const o = read(first, first.card.html.replace('2010-06-27 00:00', '2010-06-26 00:00'));
    expect(o.facts.schedule.show).toMatchObject({
      localDate: '2010-06-26',
      localTime: '00:00',
      resolution: 'resolved',
      instant: '2010-06-25T22:00:00.000Z',
    });
    expect(o.facts.notices.some((n) => n.text.includes('midnight date conflict'))).toBe(false);
  });
  it('threads frozen run time through actual parser listing and detail dispatch', () => {
    const parser = createAstraParser(source, runId, stamp);
    parser.parse(response(ARCHIVE, archive(f.cases.map((e) => e.card.html).join(''))));
    for (const e of f.cases) parser.parse(response(e.url, detail(e)));
    expect(parser.claims).toHaveLength(3);
    expect(
      parser.claims.every((c) => c.observation.facts.schedule.show?.resolution === 'unresolved'),
    ).toBe(true);
    expect(parser.closure()).toBe(false);
  });
  it('rejects contradictory repeated sorting conflict representations before a prior resolved claim can hide them', () => {
    const parser = createAstraParser(source, runId, stamp);
    expect(() =>
      parser.parse(
        response(
          ARCHIVE,
          archive(
            first.card.html.replace('2010-06-27 00:00', '2010-06-26 00:00') + first.card.html,
          ),
        ),
      ),
    ).toThrow('contradictory-listing-card');
  });
});
