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
  readFileSync(new URL('./fixtures/astra-audit/title-ampersand.json', import.meta.url), 'utf8'),
) as {
  kind: string;
  card: Fragment;
  fragments: Fragment[];
  originalDetail: { url: string; sha256: string };
  captureStartedAt: string;
};
const runId = RunIdSchema.parse('run:astra-ampersand-regression');
const evidence = (url: string): EvidenceRef => ({
  sourceId: SOURCE,
  runId,
  url,
  captureHash: f.originalDetail.sha256,
  locator: 'exact-original-title-subtree',
  excerpt: null,
});
const html = `<main class="page-content">${f.fragments.map((x) => x.html).join('')}</main>`;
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
const rename = (name: string, body = html) =>
  body.replace(
    /("name"\s*:\s*")BRIAN FALLON &amp; THE PAINKILLERS(")/,
    (_m, p: string, s: string) => p + name + s,
  );
describe('Astra source-encoded ampersand comparison', () => {
  it('hash-binds exact original source subtrees without changing metadata', () => {
    expect(f.kind).toBe('exact-original-subtrees-ampersand-not-complete-graph');
    for (const x of [f.card, ...f.fragments]) {
      expect(createHash('sha256').update(x.html).digest('hex')).toBe(x.sha256);
      expect(x.html.length).toBe(x.endUTF16 - x.startUTF16);
    }
    expect(html).toContain('"name": "BRIAN FALLON &amp; THE PAINKILLERS"');
  });
  it('accepts the whole corroborated visible title with independent labelled show/doors', () => {
    const o = read();
    expect(SourceOccurrenceSchema.safeParse(o).success).toBe(true);
    expect(o.facts.title).toBe('BRIAN FALLON & THE PAINKILLERS');
    expect(o.identity.occurrenceKey).toBe(f.originalDetail.url);
    expect(o.facts.schedule.show).toMatchObject({
      localDate: '2026-11-04',
      localTime: '20:00',
      instant: '2026-11-04T19:00:00.000Z',
    });
    expect(o.facts.schedule.doors?.localTime).toBe('19:00');
  });
  it('keeps already matching plain metadata semantically identical', () => {
    const a = read(),
      b = read(rename('BRIAN FALLON & THE PAINKILLERS'));
    expect(a.id).toBe(b.id);
    expect(a.facts).toEqual(b.facts);
    expect(a.payloadHash).toBe(b.payloadHash);
  });
  it('maps both proven forms simultaneously in a controlled synthetic title', () => {
    const body = html.replaceAll('BRIAN FALLON &amp; THE PAINKILLERS', 'A&#39; &amp; B'),
      card = f.card.html.replaceAll('BRIAN FALLON &amp; THE PAINKILLERS', 'A&#39; &amp; B');
    expect(read(body, card).facts.title).toBe("A' & B");
  });
  it('never recursively turns a double-encoded ampersand into an apostrophe', () => {
    const body = html.replaceAll('BRIAN FALLON &amp; THE PAINKILLERS', 'A&#39; &amp; B'),
      card = f.card.html.replaceAll('BRIAN FALLON &amp; THE PAINKILLERS', 'A&#39; &amp; B');
    const double = body.replace('"name": "A&#39; &amp; B"', '"name": "A&amp;#39; &amp; B"');
    expect(() => read(double, card)).toThrow('structured-identity-mismatch');
  });
  it.each([
    'BRIAN FALLON &amp;amp; THE PAINKILLERS',
    'BRIAN FALLON &#38; THE PAINKILLERS',
    'BRIAN FALLON &#x26; THE PAINKILLERS',
    'BRIAN FALLON &AMP; THE PAINKILLERS',
    'BRIAN FALLON <b>&amp;</b> THE PAINKILLERS',
    'UNRELATED &amp; THE PAINKILLERS',
  ])('rejects unsupported/mismatching name%s', (name) =>
    expect(() => read(rename(name))).toThrow('structured-identity-mismatch'),
  );
  it('retains date disagreement rejection', () =>
    expect(() => read(html.replace('2026-11-04T20:00', '2026-11-05T20:00'))).toThrow(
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
  it('never repairs invalid JSON', () =>
    expect(() => read(html.replace('"@context"', 'invalid "@context"'))).toThrow(
      'invalid-selected-structured-json',
    ));
});
