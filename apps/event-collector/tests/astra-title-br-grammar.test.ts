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
  readFileSync(new URL('./fixtures/astra-audit/title-br-grammar.json', import.meta.url), 'utf8'),
) as {
  kind: string;
  card: Fragment;
  fragments: Fragment[];
  originalDetail: { url: string; sha256: string };
  captureStartedAt: string;
};
const runId = RunIdSchema.parse('run:astra-br-grammar-regression'),
  title =
    'CHAMPIONS LEAGUE: RONNY TRETTMANN & RANKING SMO RECORD RELEASE PARTY feat. SENTINEL & THREEKS';
const encoded =
  'CHAMPIONS LEAGUE:&lt;br /&gt;RONNY TRETTMANN &amp; RANKING SMO&lt;br /&gt;RECORD RELEASE PARTY&lt;br /&gt; feat. SENTINEL &amp; THREEKS';
const evidence = (url: string): EvidenceRef => ({
  sourceId: SOURCE,
  runId,
  url,
  captureHash: f.originalDetail.sha256,
  locator: 'exact-original-three-break-subtree',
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
describe('Astra bounded encoded BR comparison grammar', () => {
  it('binds exact original subtrees and all three independent break contexts', () => {
    expect(f.kind).toBe('exact-original-subtrees-br-grammar-not-complete-graph');
    for (const x of [f.card, ...f.fragments]) {
      expect(createHash('sha256').update(x.html).digest('hex')).toBe(x.sha256);
      expect(x.html.length).toBe(x.endUTF16 - x.startUTF16);
    }
    expect(f.card.html.match(/<br>/g)).toHaveLength(3);
    expect(f.fragments.find((x) => x.role === 'header')!.html.match(/<br>/g)).toHaveLength(3);
    expect(
      f.fragments.find((x) => x.role === 'structured')!.html.match(/&lt;br \/&gt;/g),
    ).toHaveLength(3);
  });
  it('accepts the actual whole title and retains native schedule, prose, ticket and identity', () => {
    const o = read();
    expect(SourceOccurrenceSchema.safeParse(o).success).toBe(true);
    expect(o.facts.title).toBe(title);
    expect(o.identity.occurrenceKey).toBe(f.originalDetail.url);
    expect(o.facts.schedule.show).toMatchObject({
      localDate: '2010-11-13',
      localTime: '23:00',
      resolution: 'resolved',
      instant: '2010-11-13T22:00:00.000Z',
    });
    expect(o.facts.schedule.doors).toBeNull();
    expect(o.facts.description!.length).toBeGreaterThan(100);
    expect(o.ticketUrls).toEqual(['http://www.astra-berlin.de/']);
  });
  it('retains already matching metadata byte-stable semantics', () => {
    const a = read(),
      b = read(rename(title));
    expect(a.id).toBe(b.id);
    expect(a.facts).toEqual(b.facts);
    expect(a.payloadHash).toBe(b.payloadHash);
  });
  it.each(['br', 'br/', 'br /', 'BR\t/', 'bR        /', 'Br\t\t', 'br \t /', 'BR'])(
    'controlled synthetic equivalent spelling%s preserves all three break positions',
    (spelling) => {
      const o = read(rename(encoded.replaceAll('&lt;br /&gt;', '&lt;' + spelling + '&gt;')));
      expect(o.facts.title).toBe(title);
      expect(o.facts).toEqual(read().facts);
    },
  );
  it('maps prior apostrophe/amp and BR tokens simultaneously on original input in a labelled synthetic title', () => {
    const body = html.replaceAll('CHAMPIONS LEAGUE:', 'A&#39;'),
      card = f.card.html.replaceAll('CHAMPIONS LEAGUE:', 'A&#39;');
    expect(read(body, card).facts.title).toBe(title.replace('CHAMPIONS LEAGUE:', "A'"));
  });
  it.each([
    '&amp;lt;br /&amp;gt;',
    '<br/>',
    '<BR>',
    '&lt;br class=x/&gt;',
    '&lt;p/&gt;',
    '&#60;br/&#62;',
    '&LT;br/&GT;',
    '&lt;br         /&gt;',
    '&lt;br\n/&gt;',
    '&lt;br\r/&gt;',
    '&lt;br\f/&gt;',
    '&lt;br / &gt;',
    '&lt;br//&gt;',
  ])('rejects unsupported/double/raw token%s', (token) =>
    expect(() => read(rename(encoded.replaceAll('&lt;br /&gt;', token)))).toThrow(
      'structured-identity-mismatch',
    ),
  );
  it('requires agreement of the entire title beyond matching break spellings', () =>
    expect(() => read(rename(encoded.replace('CHAMPIONS', 'OTHER')))).toThrow(
      'structured-identity-mismatch',
    ));
  it('retains independent selected date guard', () =>
    expect(() => read(html.replace('2010-11-13T23:00', '2010-11-14T23:00'))).toThrow(
      'listing-detail-date-mismatch',
    ));
  it('retains selected URL guard', () =>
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
