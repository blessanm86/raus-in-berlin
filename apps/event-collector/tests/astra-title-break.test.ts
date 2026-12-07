import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { RunIdSchema, SourceOccurrenceSchema, type EvidenceRef } from '@raus-in-berlin/events';
import { astraRegistry, SOURCE, ARCHIVE } from '../src/venues/astra-kulturhaus/definition.js';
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
  readFileSync(new URL('./fixtures/astra-audit/title-break.json', import.meta.url), 'utf8'),
) as {
  kind: string;
  card: Fragment;
  fragments: Fragment[];
  originalDetail: { url: string; sha256: string };
  captureStartedAt: string;
};
const runId = RunIdSchema.parse('run:astra-title-break-regression');
const evidence = (url: string): EvidenceRef => ({
  sourceId: SOURCE,
  runId,
  url,
  captureHash: f.originalDetail.sha256,
  locator: 'exact-original-title-break-subtree',
  excerpt: null,
});
const html = `<main class="page-content">${f.fragments.map((x) => x.html).join('')}</main>`;
function read(body = html, cardHTML = f.card.html) {
  const card = parseCard(
    one(document(Buffer.from(cardHTML)), (n) => cls(n, 'event'), 'fixture-card'),
    evidence(ARCHIVE),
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
const encoded = 'EMERGENZA FESTIVAL&lt;br/&gt;OST &amp; DEUTSCHLAND - FINALE';
const rename = (name: string) =>
  html.replace('"name": "' + encoded + '"', '"name": "' + name + '"');
describe('Astra exact source-encoded title break comparison', () => {
  it('hash-binds original subtrees including actual listing/header line breaks', () => {
    expect(f.kind).toBe('exact-original-subtrees-title-break-not-complete-graph');
    for (const x of [f.card, ...f.fragments]) {
      expect(createHash('sha256').update(x.html).digest('hex')).toBe(x.sha256);
      expect(x.html.length).toBe(x.endUTF16 - x.startUTF16);
    }
    expect(f.card.html).toContain('EMERGENZA FESTIVAL<br>OST');
    expect(f.fragments.find((x) => x.role === 'header')!.html).toContain(
      'EMERGENZA FESTIVAL<br>OST',
    );
    expect(html).toContain('"name": "' + encoded + '"');
  });
  it('corroborates the whole source title and retains native date/labelled times/tickets/prose', () => {
    const o = read();
    expect(SourceOccurrenceSchema.safeParse(o).success).toBe(true);
    expect(o.facts.title).toBe('EMERGENZA FESTIVAL OST & DEUTSCHLAND - FINALE');
    expect(o.identity.occurrenceKey).toBe(f.originalDetail.url);
    expect(o.facts.schedule.show).toMatchObject({
      localDate: '2009-07-10',
      localTime: '19:00',
      instant: '2009-07-10T17:00:00.000Z',
    });
    expect(o.facts.schedule.doors).toMatchObject({
      localTime: '18:00',
      instant: '2009-07-10T16:00:00.000Z',
    });
    expect(o.facts.description).toContain('23 Bands aus Berlin');
    expect(o.ticketUrls).toHaveLength(2);
  });
  it('keeps already matching visible-title metadata semantically identical', () => {
    const a = read(),
      b = read(rename('EMERGENZA FESTIVAL OST & DEUTSCHLAND - FINALE'));
    expect(a.facts).toEqual(b.facts);
    expect(a.id).toBe(b.id);
    expect(a.payloadHash).toBe(b.payloadHash);
  });
  it('compares all three proven tokens simultaneously in a labelled synthetic case', () => {
    const replace = (s: string) =>
      s
        .replaceAll('EMERGENZA FESTIVAL<br>OST &amp; DEUTSCHLAND - FINALE', 'A&#39;<br>B &amp; C')
        .replace('"name": "' + encoded + '"', '"name": "A&#39;&lt;br/&gt;B &amp; C"');
    expect(read(replace(html), replace(f.card.html)).facts.title).toBe("A' B & C");
  });
  // v8 explicitly admits bounded BR spellings; unsupported forms below still reject.
  it.each([
    '&amp;lt;br/&amp;gt;',
    '&lt;br class=x/&gt;',
    '&lt;br / &gt;',
    '&lt;br         /&gt;',
    '<br/>',
    '<br>',
    '&lt;p/&gt;',
    '<b> </b>',
    '&#60;br/&#62;',
  ])('rejects unsupported or recursively encoded token %s', (token) =>
    expect(() => read(rename(encoded.replace('&lt;br/&gt;', token)))).toThrow(
      'structured-identity-mismatch',
    ),
  );
  it('does not accept an unrelated whole title merely because a break matches', () =>
    expect(() => read(rename(encoded.replace('EMERGENZA', 'OTHER')))).toThrow(
      'structured-identity-mismatch',
    ));
  it('retains structured date disagreement rejection', () =>
    expect(() => read(html.replace('2009-07-10T19:00', '2009-07-11T19:00'))).toThrow(
      'listing-detail-date-mismatch',
    ));
  it('retains selected URL disagreement rejection', () =>
    expect(() =>
      read(
        html.replace(
          '"url" : "' + f.originalDetail.url + '"',
          '"url" : "https://www.astra-berlin.de/events/other"',
        ),
      ),
    ).toThrow('structured-identity-mismatch'));
  it('never repairs invalid strict JSON', () =>
    expect(() => read(html.replace('"@context"', 'invalid "@context"'))).toThrow(
      'invalid-selected-structured-json',
    ));
});
