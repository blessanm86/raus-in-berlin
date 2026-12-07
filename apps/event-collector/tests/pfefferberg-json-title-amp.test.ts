import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { RunIdSchema, type EvidenceRef } from '@raus-in-berlin/events';
import { pfefferbergRegistry } from '../src/venues/pfefferberg-theater/definition.js';
import { parseDetail, type Card } from '../src/venues/pfefferberg-theater/normalize.js';
import { document } from '../src/venues/pfefferberg-theater/html.js';
const fixture = JSON.parse(
  readFileSync(
    new URL('./fixtures/pfefferberg-json-title-amp/austen.json', import.meta.url),
    'utf8',
  ),
) as {
  sourceURL: string;
  sourceSHA256: string;
  capturedAt: string;
  card: {
    occurrenceId: string;
    productionId: string;
    title: string;
    localDate: string;
    localTime: string;
  };
  fragments: { startUTF16: number; endUTF16: number; sha256: string; html: string }[];
};
const source = pfefferbergRegistry.sources[0]!;
const evidence: EvidenceRef = {
  sourceId: source.id,
  runId: RunIdSchema.parse('run:pfefferberg-json-title-amp'),
  url: fixture.sourceURL,
  captureHash: fixture.sourceSHA256,
  locator: 'exact-selected-detail-projection',
  excerpt: null,
};
const card: Card = {
  id: fixture.card.occurrenceId,
  productionId: fixture.card.productionId,
  url: fixture.sourceURL,
  date: fixture.card.localDate,
  time: fixture.card.localTime,
  title: fixture.card.title,
  labels: [],
  evidence: [evidence],
};
const html = `<html><head>${fixture.fragments
  .slice(0, 2)
  .map((f) => f.html)
  .join('')}</head><body><main>${fixture.fragments
  .slice(2)
  .map((f) => f.html)
  .join('')}</main></body></html>`;
const parse = (raw = html) =>
  parseDetail(
    document(Buffer.from(raw)),
    fixture.sourceURL,
    card,
    source,
    evidence,
    fixture.capturedAt,
  );
it('accepts the exact saved structured ampersand entity once, preserving the original title and identity', () => {
  const result = parse();
  if (!('observation' in result)) throw new Error('Expected a publishable detail');
  expect(result.unresolved).toBe(false);
  expect(result.diagnostics).toEqual([]);
  expect(result.observation.facts.title).toBe(
    'Jane Austen: Stolz und Vorurteil – Buchpremiere mit Bianca Nawrath & Judith Poznan',
  );
  expect(result.observation.identity.nativePerformanceId).toBe('eventdate:34382');
  expect(result.observation.facts.schedule.show).toMatchObject({
    localDate: '2026-12-02',
    localTime: '19:30',
  });
});
it.each(['&amp;amp;', '&#38;', '&AMP;', '&quot;', 'and', '<b>&amp;</b>'])(
  'rejects unsupported or repeatedly encoded structured title %s',
  (encoded) => {
    expect(() =>
      parse(
        html.replace(
          'Nawrath &amp; Judith Poznan - Literatur LIVE',
          'Nawrath ' + encoded + ' Judith Poznan - Literatur LIVE',
        ),
      ),
    ).toThrow('jsonld-title-mismatch');
  },
);
it('does not repair JSON or relax selected dates while normalizing the parsed title', () => {
  expect(() =>
    parse(html.replace('2026-12-02T19:30:00+01:00', '2026-12-03T19:30:00+01:00')),
  ).toThrow('jsonld-selected-date-mismatch');
});
it('binds each exact original UTF16 fragment to its SHA256', () => {
  for (const f of fixture.fragments) {
    expect(createHash('sha256').update(f.html).digest('hex')).toBe(f.sha256);
    expect(f.html.length).toBe(f.endUTF16 - f.startUTF16);
  }
});
