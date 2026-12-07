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
  readFileSync(new URL('./fixtures/astra-audit/empty-detail.json', import.meta.url), 'utf8'),
) as {
  kind: string;
  card: Fragment;
  fragments: Fragment[];
  originalDetail: { url: string; sha256: string };
  captureStartedAt: string;
};
const runId = RunIdSchema.parse('run:astra-empty-detail-regression');
const evidence = (url: string): EvidenceRef => ({
  sourceId: SOURCE,
  runId,
  url,
  captureHash: f.originalDetail.sha256,
  locator: 'exact-original-empty-detail-subtree',
  excerpt: null,
});
const html = `<main class="page-content">${f.fragments.map((x) => x.html).join('')}</main>`,
  layout = f.fragments.find((x) => x.role === 'empty-detail-layout')!.html;
function read(body = html, cardHTML = f.card.html) {
  const card = parseCard(
    one(document(Buffer.from(cardHTML)), (n) => cls(n, 'event'), 'fixture-card'),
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
describe('Astra explicit native empty detail section', () => {
  it('binds seven exact original subtrees without claiming a full graph', () => {
    expect(f.kind).toBe('exact-original-subtrees-empty-detail-not-complete-graph');
    for (const x of [f.card, ...f.fragments]) {
      expect(createHash('sha256').update(x.html).digest('hex')).toBe(x.sha256);
      expect(x.html.length).toBe(x.endUTF16 - x.startUTF16);
    }
    expect(layout).toBe('<div class="detail detail--6"><div class="detail__links"></div></div>');
  });
  it('preserves genuine source fields and null description without ticket-path date inference', () => {
    const o = read();
    expect(SourceOccurrenceSchema.safeParse(o).success).toBe(true);
    expect(o.facts.title).toBe('11FREUNDE KNEIPENQUIZ');
    expect(o.identity.occurrenceKey).toBe(f.originalDetail.url);
    expect(o.facts.description).toBeNull();
    expect(o.facts.availability).toBe('unknown');
    expect(o.facts.lifecycle).toBe('unknown');
    expect(o.facts.schedule.show).toMatchObject({
      localDate: '2026-11-23',
      localTime: '20:00',
      instant: '2026-11-23T19:00:00.000Z',
    });
    expect(o.facts.schedule.doors).toMatchObject({
      localTime: '19:00',
      instant: '2026-11-23T18:00:00.000Z',
    });
    expect(o.facts.sourceLabels.map((x) => x.value)).toEqual(['Kneipenquiz', 'Pub quiz']);
    expect(o.ticketUrls).toEqual([
      'https://shop.11freunde.de/11freunde-kneipenquiz-berlin-oktober-2026.html',
    ]);
  });
  it('preserves an independently corroborated synthetic subtitle without inventing prose', () => {
    const subtitle = (s: string) =>
      s.replace(
        'class="event__subtitle"></div>',
        'class="event__subtitle">Published subtitle.</div>',
      );
    expect(read(subtitle(html), subtitle(f.card.html)).facts.description).toBe(
      'Published subtitle.',
    );
  });
  it('allows only whitespace around the empty direct links marker', () =>
    expect(
      read(replace('<div class="detail"> \n<div class="detail__links"> \n </div> </div>')).facts
        .description,
    ).toBeNull());
  it.each([
    ['missing', ''],
    ['unknown parent', '<div class="unknown"><div class="detail__links"></div></div>'],
    ['wrong parent tag', '<section class="detail"><div class="detail__links"></div></section>'],
    ['wrong links tag', '<div class="detail"><span class="detail__links"></span></div>'],
    ['missing links', '<div class="detail"></div>'],
    ['duplicate', layout + layout],
    [
      'hidden parent',
      layout.replace('class="detail detail--6"', 'hidden class="detail detail--6"'),
    ],
    ['hidden links', layout.replace('class="detail__links"', 'hidden class="detail__links"')],
    ['extra paragraph', layout.replace('</div></div>', '</div><p>Unrecognized text.</p></div>')],
    ['extra hidden content', layout.replace('</div></div>', '</div><p hidden>Unknown.</p></div>')],
    [
      'nonempty links',
      '<div class="detail"><div class="detail__links"><a href="/">Link</a></div></div>',
    ],
    ['unknown links', '<div class="detail"><div class="unknown-links"></div></div>'],
    ['empty description tag', '<div class="detail"><div class="detail__description"></div></div>'],
    [
      'empty description plus marker',
      layout.replace('</div></div>', '</div><div class="detail__description"></div></div>'),
    ],
    [
      'unrecognized text',
      layout.replace('<div class="detail__links">', 'Do not discard.<div class="detail__links">'),
    ],
    ['extra comment', layout.replace('</div></div>', '</div><!-- unknown layout --></div>')],
  ])('rejects %s representation', (_label, replacement) =>
    expect(() => read(replace(replacement))).toThrow('missing-description-layout'),
  );
  it('retains selected date disagreement guard', () =>
    expect(() => read(html.replace('2026-11-23T20:00', '2026-11-24T20:00'))).toThrow(
      'listing-detail-date-mismatch',
    ));
  it('retains structured title disagreement guard', () =>
    expect(() => read(html.replace('"name": "11FREUNDE', '"name": "UNRELATED'))).toThrow(
      'structured-identity-mismatch',
    ));
});
