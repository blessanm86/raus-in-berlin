import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { RunIdSchema, type EvidenceRef } from '@raus-in-berlin/events';
import { pfefferbergRegistry } from '../src/venues/pfefferberg-theater/definition.js';
import { parseDetail, type Card } from '../src/venues/pfefferberg-theater/normalize.js';
import { document } from '../src/venues/pfefferberg-theater/html.js';
const fixture = JSON.parse(
  readFileSync(
    new URL('./fixtures/pfefferberg-empty-subtitle/schreiber.json', import.meta.url),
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
  runId: RunIdSchema.parse('run:pfefferberg-empty-subtitle'),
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
it('accepts the exact saved JSON title with an empty subtitle suffix and agreeing responsive/date/identity evidence', () => {
  const result = parse();
  if (!('observation' in result)) throw new Error('Expected a publishable detail');
  expect(result.unresolved).toBe(false);
  expect(result.diagnostics).toEqual([]);
  expect(result.observation.facts.title).toBe('Constantin Schreiber presents Late Night');
  expect(result.observation.identity.nativePerformanceId).toBe('eventdate:32255');
  expect(result.observation.facts.schedule.show).toMatchObject({
    localDate: '2026-11-09',
    localTime: '20:00',
  });
  expect(result.observation.facts.lifecycle).toBe('scheduled');
});
it.each([
  'Constantin Schreiber presents Late',
  'Constantin Schreiber presents Late Night Extra',
  'Constantin Schreiber presents Late Night – ',
  'Constantin Schreiber presents Late Night- ',
  'Different production - ',
])('rejects a nonmatching JSON title %s', (name) => {
  expect(() =>
    parse(
      html.replace(
        '"name": "Constantin Schreiber presents Late Night - "',
        `"name": ${JSON.stringify(name)}`,
      ),
    ),
  ).toThrow('jsonld-title-mismatch');
});
it('retains the selected schedule mismatch gate even with an accepted empty subtitle', () => {
  expect(() =>
    parse(html.replace('2026-11-09T20:00:00+01:00', '2026-11-10T20:00:00+01:00')),
  ).toThrow('jsonld-selected-date-mismatch');
});
it('binds each exact original UTF16 fragment to its SHA256', () => {
  for (const f of fixture.fragments) {
    expect(createHash('sha256').update(f.html).digest('hex')).toBe(f.sha256);
    expect(f.html.length).toBe(f.endUTF16 - f.startUTF16);
  }
});
