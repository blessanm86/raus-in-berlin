import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { RunIdSchema, SourceOccurrenceSchema, type EvidenceRef } from '@raus-in-berlin/events';
import { astraRegistry, SOURCE, BUILDING } from '../src/venues/astra-kulturhaus/definition.js';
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
  readFileSync(new URL('./fixtures/astra-audit/absent-caption.json', import.meta.url), 'utf8'),
) as {
  kind: string;
  card: Fragment;
  fragments: Fragment[];
  originalDetail: { url: string; sha256: string };
  originalListing: { url: string };
};
const stamp = '2026-11-09T10:20:00.000Z',
  ev = (url: string): EvidenceRef => ({
    sourceId: SOURCE,
    runId: RunIdSchema.parse('run:astra-absent-caption'),
    url,
    captureHash: f.originalDetail.sha256,
    locator: 'exact-original-known-optional-caption-shell',
    excerpt: null,
  }),
  html = `<main class="page-content">${f.fragments.map((x) => x.html).join('')}</main>`,
  card = (value = f.card.html) =>
    parseCard(
      one(document(Buffer.from(value)), (n) => cls(n, 'event'), 'card'),
      ev(f.originalListing.url),
      stamp,
    ),
  read = (preview = f.card.html, body = html) =>
    parseDetail(
      document(Buffer.from(body)),
      f.originalDetail.url,
      card(preview),
      astraRegistry.sources[0]!,
      ev(f.originalDetail.url),
      stamp,
    ),
  inject = (s: string, value: string) => s.replace('</h1>', '</h1>' + value);
describe('Astra source-proven absent-caption shell', () => {
  it('binds six exact original card/header/data/description/navigation subtrees', () => {
    expect(f.kind).toBe('exact-original-subtrees-known-absent-caption-shell-not-complete-graph');
    for (const x of [f.card, ...f.fragments]) {
      expect(createHash('sha256').update(x.html).digest('hex')).toBe(x.sha256);
      expect(x.html.length).toBe(x.endUTF16 - x.startUTF16);
    }
    expect(f.card.html).not.toContain('event__subtitle');
    expect(f.fragments.find((x) => x.role === 'header')!.html).not.toContain('event__subtitle');
  });
  it('retains actual soldout/date/Doors19/Start20/title/biography without inventing a caption', () => {
    const p = card(),
      c = read(),
      o = c.observation;
    expect(p.subtitle).toBe('');
    expect(c.unresolvedLocation).toBe(false);
    expect(SourceOccurrenceSchema.safeParse(o).success).toBe(true);
    expect(o.facts.title).toBe('OK KID');
    expect(o.facts.availability).toBe('sold_out');
    expect(o.facts.lifecycle).toBe('unknown');
    expect(o.facts.schedule.show).toMatchObject({
      localDate: '2016-10-25',
      localTime: '20:00',
      instant: '2016-10-25T18:00:00.000Z',
    });
    expect(o.facts.schedule.doors?.localTime).toBe('19:00');
    expect(o.facts.locationIds).toEqual([BUILDING]);
    expect(o.facts.description).toContain('OK KID sind in aller Munde');
    expect(o.facts.description).not.toMatch(/undefined|null|missing caption/i);
    expect(o.facts.notices).toEqual([]);
  });
  it('keeps already supported literal empty subtitle behavior identical', () => {
    const a = read().observation,
      b = read(
        inject(f.card.html, '<div class="event__subtitle"></div>'),
        inject(html, '<div class="event__subtitle"></div>'),
      ).observation;
    expect(a.facts).toEqual(b.facts);
    expect(a.payloadHash).toBe(b.payloadHash);
  });
  it.each([
    '<div class="event__subtitle" hidden>Hidden prior caption</div>',
    '<div class="event__subtitle" aria-hidden="true"></div>',
    '<div class="unknown-caption">Unknown field</div>',
    '<div class="unknown-caption"></div>',
    '<div hidden class="unknown-caption">Hidden field</div>',
    'unexplained caption text',
    '<div class="event__subtitle"></div><div class="event__subtitle"></div>',
  ])('rejects hidden/unknown/extra/text/duplicate representation%s', (addition) =>
    expect(() => card(inject(f.card.html, addition))).toThrow('missing-event-subtitle'),
  );
  it('rejects an unknown middle-column wrapper', () =>
    expect(() => card(f.card.html.replace('event__middle-col', 'unknown-middle-col'))).toThrow(
      'missing-event-subtitle',
    ));
  it('rejects unknown event sibling outside the middle column', () =>
    expect(() =>
      card(
        f.card.html.replace(
          '</article>',
          '<div class="unknown-caption">Other caption location</div></article>',
        ),
      ),
    ).toThrow('missing-event-subtitle'));
  it('rejects an unobserved top-level shell', () =>
    expect(() =>
      card(f.card.html.replace('<article', '<section').replace('</article>', '</section>')),
    ).toThrow('missing-event-subtitle'));
  it('never silently drops a nonempty listing caption against absent selected caption', () =>
    expect(() =>
      read(inject(f.card.html, '<div class="event__subtitle">Prior explicit caption</div>')),
    ).toThrow('listing-detail-fields-mismatch'));
  it('rejects absent listing vs nonempty selected caption', () =>
    expect(() =>
      read(
        f.card.html,
        inject(html, '<div class="event__subtitle">Different current caption</div>'),
      ),
    ).toThrow('listing-detail-fields-mismatch'));
  it('rejects absent-caption shell stripped of its required left column', () =>
    expect(() =>
      card(
        f.card.html.replace(
          /<div class="event__left-col">[\s\S]*?(?=<div class="event__middle-col">)/,
          '',
        ),
      ),
    ).toThrow('missing-event-subtitle'));
  it('rejects absent-caption shell stripped of its required border', () =>
    expect(() => card(f.card.html.replace('<div class="event__border"></div>', ''))).toThrow(
      'missing-event-subtitle',
    ));
});
