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
  readFileSync(new URL('./fixtures/astra-audit/title-escaping.json', import.meta.url), 'utf8'),
) as {
  kind: string;
  card: Fragment;
  fragments: Fragment[];
  originalDetail: { url: string; sha256: string };
  captureStartedAt: string;
};
const runId = RunIdSchema.parse('run:astra-title-escaping-regression'),
  title = 'DONOTS "Wake the Dogs"-Tour 2012',
  encoded = 'DONOTS &quot;Wake the Dogs&quot;-Tour 2012';
const evidence = (url: string): EvidenceRef => ({
  sourceId: SOURCE,
  runId,
  url,
  captureHash: f.originalDetail.sha256,
  locator: 'exact-original-quoted-title-subtree',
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
const rename = (name: string, body = html) =>
  body.replace(/"name"\s*:\s*"[^"]*"/, '"name": ' + JSON.stringify(name));
const visible = (s: string, value: string) =>
  s.replace(
    /(<a class="event__title-link"[^>]*>)[\s\S]*?(<\/a>)/,
    (_m, p: string, t: string) => p + value + t,
  );
function synthetic(displayHTML: string, metadata: string) {
  return read(rename(metadata, visible(html, displayHTML)), visible(f.card.html, displayHTML));
}
describe('Astra finite one-pass title-escaping vocabulary', () => {
  it('binds eight exact original subtrees including independent literal quotes', () => {
    expect(f.kind).toBe('exact-original-subtrees-title-escaping-not-complete-graph');
    for (const x of [f.card, ...f.fragments]) {
      expect(createHash('sha256').update(x.html).digest('hex')).toBe(x.sha256);
      expect(x.html.length).toBe(x.endUTF16 - x.startUTF16);
    }
    expect(html).toContain('"name": "' + encoded + '"');
    expect(f.card.html).toContain(title);
  });
  it('preserves actual quoted title, date, labelled times, prose, identity and source absence of ticket options', () => {
    const o = read();
    expect(SourceOccurrenceSchema.safeParse(o).success).toBe(true);
    expect(o.facts.title).toBe(title);
    expect(o.identity.occurrenceKey).toBe(f.originalDetail.url);
    expect(o.facts.schedule.show).toMatchObject({
      localDate: '2012-10-20',
      localTime: '20:00',
      instant: '2012-10-20T18:00:00.000Z',
    });
    expect(o.facts.schedule.doors).toMatchObject({
      localTime: '19:00',
      instant: '2012-10-20T17:00:00.000Z',
    });
    expect(o.facts.description).toContain('Nothington');
    expect(o.ticketUrls).toEqual([]);
  });
  it('keeps already matching strict JSON name semantics identical', () => {
    const a = read(),
      b = read(rename(title));
    expect(a.facts).toEqual(b.facts);
    expect(a.id).toBe(b.id);
    expect(a.payloadHash).toBe(b.payloadHash);
  });
  it('controlled literal-angle punctuation maps all five finite references once as text', () => {
    const o = synthetic(
      'A &lt; B &gt; C &quot;D&quot; &amp; E&#39;',
      'A &lt; B &gt; C &quot;D&quot; &amp; E&#39;',
    );
    expect(o.facts.title).toBe('A < B > C "D" & E\'');
  });
  it('matches encoded BR first rather than turning it into literal markup', () =>
    expect(synthetic('A<br>B &quot;C&quot;', 'A&lt;br /&gt;B &quot;C&quot;').facts.title).toBe(
      'A B "C"',
    ));
  it.each(['&#34;', '&#x22;', '&QUOT;', '&apos;', '&copy;', '&nbsp;', '&amp;quot;'])(
    'does not recursively or generically decode unsupported quote%s',
    (quote) =>
      expect(() => read(rename(encoded.replaceAll('&quot;', quote)))).toThrow(
        'structured-identity-mismatch',
      ),
  );
  it('never recursively decodes doubled angle references into a BR element', () =>
    expect(() => synthetic('A<br>B', 'A&amp;lt;br /&amp;gt;B')).toThrow(
      'structured-identity-mismatch',
    ));
  // v10 admits bounded balanced inline wrappers; MARK remains outside the presentation vocabulary.
  it.each(['A <b>B</b>', 'A &lt;mark&gt;B&lt;/mark&gt;', 'A &lt;script&gt;B&lt;/script&gt;'])(
    'does not parse or strip other markup%s',
    (metadata) =>
      expect(() => synthetic('A <b>B</b>', metadata)).toThrow('structured-identity-mismatch'),
  );
  it('still compares the entire title beyond recognized escaping tokens', () =>
    expect(() => read(rename(encoded.replace('DONOTS', 'OTHER')))).toThrow(
      'structured-identity-mismatch',
    ));
  it('retains strict independent date disagreement rejection', () =>
    expect(() => read(html.replace('2012-10-20T20:00', '2012-10-21T20:00'))).toThrow(
      'listing-detail-date-mismatch',
    ));
  it('retains strict selected URL disagreement rejection', () =>
    expect(() =>
      read(
        html.replace(
          '"url" : "' + f.originalDetail.url + '"',
          '"url" : "https://www.astra-berlin.de/events/other"',
        ),
      ),
    ).toThrow('structured-identity-mismatch'));
  it('never repairs invalid JSON with unescaped literal quotes', () =>
    expect(() =>
      read(html.replace('"name": "' + encoded + '"', '"name": "' + title + '"')),
    ).toThrow('invalid-selected-structured-json'));
});
