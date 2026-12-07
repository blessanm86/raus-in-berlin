import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { RunIdSchema, SourceOccurrenceSchema, type EvidenceRef } from '@raus-in-berlin/events';
import { astraRegistry, SOURCE, HOME } from '../src/venues/astra-kulturhaus/definition.js';
import { document, one, cls } from '../src/venues/astra-kulturhaus/html.js';
import { parseCard, parseDetail } from '../src/venues/astra-kulturhaus/normalize.js';
interface Fragment {
  role: string;
  html: string;
  sha256: string;
  startUTF16: number;
  endUTF16: number;
}
const f = JSON.parse(
  readFileSync(new URL('./fixtures/astra-audit/description-layout.json', import.meta.url), 'utf8'),
) as {
  kind: string;
  card: Fragment;
  fragments: Fragment[];
  originalDetail: { url: string; sha256: string };
  captureStartedAt: string;
};
const runId = RunIdSchema.parse('run:astra-description-regression');
const evidence = (url: string): EvidenceRef => ({
  sourceId: SOURCE,
  runId,
  url,
  captureHash: f.originalDetail.sha256,
  locator: 'exact-original-description-subtree',
  excerpt: null,
});
const html = `<main class="page-content">${f.fragments.map((x) => x.html).join('')}</main>`,
  layout = f.fragments.find((x) => x.role === 'detail-description-layout')!.html;
function read(body = html) {
  const card = parseCard(
    one(document(Buffer.from(f.card.html)), (n) => cls(n, 'event'), 'fixture-card'),
    evidence(HOME),
  );
  return parseDetail(
    document(Buffer.from(body)),
    f.originalDetail.url,
    card,
    astraRegistry.sources[0]!,
    evidence(f.originalDetail.url),
    f.captureStartedAt,
  ).observation;
}
const replace = (replacement: string) => html.replace(layout, replacement);
describe('Astra source-proven standalone description layout', () => {
  it('hash-binds original subtrees without fabricating a complete graph', () => {
    expect(f.kind).toBe('exact-original-subtrees-description-not-complete-graph');
    for (const x of [f.card, ...f.fragments]) {
      expect(createHash('sha256').update(x.html).digest('hex')).toBe(x.sha256);
      expect(x.html.length).toBe(x.endUTF16 - x.startUTF16);
    }
    expect(html).not.toContain('gig__description');
  });
  it('accepts the real standalone description preserving identity, bilingual status, labels, times and tickets', () => {
    const o = read();
    expect(SourceOccurrenceSchema.safeParse(o).success).toBe(true);
    expect(o.facts.title).toBe('30th BIRTHDAY CELEBRATION – LIL PEEP');
    expect(o.identity.occurrenceKey).toBe(f.originalDetail.url);
    expect(o.facts.availability).toBe('sold_out');
    expect(o.facts.lifecycle).toBe('unknown');
    expect(o.facts.schedule.show).toMatchObject({
      localDate: '2026-11-18',
      localTime: '20:00',
      instant: '2026-11-18T19:00:00.000Z',
    });
    expect(o.facts.schedule.doors).toMatchObject({
      localTime: '19:00',
      instant: '2026-11-18T18:00:00.000Z',
    });
    expect(o.facts.description).toContain("Celebrate Lil Peep's 30th birthday");
    expect(o.facts.description).toContain('DIE SHOW IST RESTLOS AUSVERKAUFT');
    expect(o.facts.sourceLabels.map((x) => x.value)).toEqual(['Concert', 'Konzert']);
    expect(o.ticketUrls).toEqual([
      'https://www.eventim.de/noapp/event/lil-peep-30th-birthday-celebration-astra-kulturhaus-22010568/',
    ]);
  });
  it('retains the known gig-only layout independently', () =>
    expect(
      read(replace('<div class="gig__description">Existing gig description.</div>')).facts
        .description,
    ).toContain('Existing gig description.'));
  it('retains mixed-layout extraction and deduplication', () => {
    const o = read(html + `<div class="gig__description">Gig description.</div>`);
    expect(o.facts.description).toContain('Gig description.');
    expect(o.facts.description).toContain("Celebrate Lil Peep's");
  });
  it.each([
    ['missing', ''],
    ['unknown class', layout.replace('detail__description', 'unknown-description')],
    ['unknown parent', layout.replace('detail detail--10', 'unknown-detail')],
    [
      'unknown tag',
      layout
        .replace('<div class="detail__description">', '<section class="detail__description">')
        .replace('</p></div></div>', '</p></section></div>'),
    ],
    ['empty', '<div class="detail"><div class="detail__description"> </div></div>'],
    ['hidden', layout.replace('class="detail__description"', 'hidden class="detail__description"')],
    ['duplicate', layout + layout],
    ['unscoped', '<div class="detail__description">Unscoped.</div>'],
    ['arbitrary paragraph', '<div class="detail"><p>Do not guess.</p></div>'],
  ])('rejects %s standalone layout', (_label, replacement) =>
    expect(() => read(replace(replacement))).toThrow('missing-description-layout'),
  );
  it('retains title disagreement rejection', () =>
    expect(() => read(html.replace('"name": "30th BIRTHDAY', '"name": "OTHER BIRTHDAY'))).toThrow(
      'structured-identity-mismatch',
    ));
  it('retains date disagreement rejection', () =>
    expect(() => read(html.replace('2026-11-18T20:00', '2026-11-19T20:00'))).toThrow(
      'listing-detail-date-mismatch',
    ));
  it('retains labelled show disagreement rejection', () =>
    expect(() => read(html.replace('2026-11-18T20:00', '2026-11-18T21:00'))).toThrow(
      'structured-labelled-show-mismatch',
    ));
});
