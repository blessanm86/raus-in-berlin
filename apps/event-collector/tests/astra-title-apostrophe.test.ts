import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { RunIdSchema, SourceOccurrenceSchema, type EvidenceRef } from '@raus-in-berlin/events';
import { astraRegistry, SOURCE, HOME, VERSION } from '../src/venues/astra-kulturhaus/definition.js';
import { document, one, cls } from '../src/venues/astra-kulturhaus/html.js';
import { parseCard, parseDetail } from '../src/venues/astra-kulturhaus/normalize.js';
import { productionRegistry } from '../src/venues/registry.js';
interface Fragment {
  role: string;
  html: string;
  sha256: string;
  startUTF16: number;
  endUTF16: number;
}
const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/astra-audit/title-apostrophe.json', import.meta.url), 'utf8'),
) as {
  kind: string;
  card: Fragment;
  fragments: Fragment[];
  originalDetail: { url: string; sha256: string };
  captureStartedAt: string;
};
const runId = RunIdSchema.parse('run:astra-apostrophe-regression');
const evidence = (url: string): EvidenceRef => ({
  sourceId: SOURCE,
  runId,
  url,
  captureHash: fixture.originalDetail.sha256,
  locator: 'exact-original-title-subtree',
  excerpt: null,
});
const card = parseCard(
  one(document(Buffer.from(fixture.card.html)), (n) => cls(n, 'event'), 'fixture-card'),
  evidence(HOME),
);
const html = `<main class="page-content">${fixture.fragments.map((f) => f.html).join('')}</main>`;
const read = (change = (s: string) => s) =>
  parseDetail(
    document(Buffer.from(change(html))),
    fixture.originalDetail.url,
    card,
    astraRegistry.sources[0]!,
    evidence(fixture.originalDetail.url),
    fixture.captureStartedAt,
  ).observation;
const rename = (name: string) => (body: string) =>
  body.replace(
    /("name"\s*:\s*")THE BONES \+ MURPHY&#39;S LAW(")/,
    (_match, prefix: string, suffix: string) => prefix + name + suffix,
  );
describe('Astra captured numeric apostrophe comparison', () => {
  it('uses exact original selected fragments with unmodified raw metadata', () => {
    expect(fixture.kind).toBe('exact-original-subtrees-numeric-apostrophe-not-complete-graph');
    for (const f of [fixture.card, ...fixture.fragments]) {
      expect(createHash('sha256').update(f.html).digest('hex')).toBe(f.sha256);
      expect(f.html.length).toBe(f.endUTF16 - f.startUTF16);
    }
    expect(html).toContain('"name": "THE BONES + MURPHY&#39;S LAW"');
  });
  it('accepts only the corroborated spelling while preserving visible title/date/URL/identity', () => {
    const o = read();
    expect(SourceOccurrenceSchema.safeParse(o).success).toBe(true);
    expect(o.facts.title).toBe("THE BONES + MURPHY'S LAW");
    expect(o.identity.occurrenceKey).toBe(fixture.originalDetail.url);
    expect(o.facts.schedule.show).toMatchObject({
      localDate: '2026-11-01',
      localTime: '17:00',
      instant: '2026-11-01T16:00:00.000Z',
    });
    expect(html).toContain('&#39;');
  });
  it('preserves already matching unencoded title without semantic or identity churn', () => {
    const encoded = read(),
      plain = read(rename("THE BONES + MURPHY'S LAW"));
    expect(plain.id).toBe(encoded.id);
    expect(plain.facts).toEqual(encoded.facts);
    expect(plain.payloadHash).toBe(encoded.payloadHash);
  });
  it.each([
    'THE BONES + MURPHY&amp;#39;S LAW',
    'THE BONES + MURPHY&#x27;S LAW',
    'THE BONES + MURPHY&#039;S LAW',
    'THE BONES + MURPHY&apos;S LAW',
    'THE BONES + MURPHY&quot;S LAW',
    'THE BONES + MURPHY<b>&#39;</b>S LAW',
    'THE BONES + MURPHY&#39;S OTHER LAW',
  ])('rejects unsupported/mismatching structured name%s', (name) => {
    expect(() => read(rename(name))).toThrow('structured-identity-mismatch');
  });
  it('does not repair invalid JSON', () => {
    expect(() => read((s) => s.replace('"@context"', 'invalid "@context"'))).toThrow(
      'invalid-selected-structured-json',
    );
  });
  it('still rejects a mismatching independent selected date', () => {
    expect(() => read((s) => s.replace('2026-11-01T17:00', '2026-11-02T17:00'))).toThrow(
      'listing-detail-date-mismatch',
    );
  });
  it('still rejects a mismatching structured selected URL', () => {
    expect(() =>
      read((s) =>
        s.replace(
          '"url" : "' + fixture.originalDetail.url + '"',
          '"url" : "https://www.astra-berlin.de/events/another"',
        ),
      ),
    ).toThrow('structured-identity-mismatch');
  });
  it('retains the historical title fixture while wiring the reviewed upcoming contract', () => {
    expect(VERSION).toBe('astra-html-v20');
    expect(astraRegistry.providers[0]!.coverageContractVersion).toBe(VERSION);
    expect(astraRegistry.sources[0]!.adapterVersion).toBe(VERSION);
    expect(productionRegistry.providers.some((p) => p.id === 'provider:astra-kulturhaus')).toBe(
      true,
    );
  });
});
