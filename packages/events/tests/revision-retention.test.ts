import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CanonicalOccurrenceSchema,
  EventCatalogSchema,
  SourceOccurrenceSchema,
} from '@raus-in-berlin/events';
const original = JSON.parse(
  readFileSync(new URL('./fixtures/catalog.json', import.meta.url), 'utf8'),
);
const compacted = () => {
  const data = structuredClone(original);
  data.occurrences[0].revision = 5;
  data.occurrences[0].revisionBase = 3;
  data.revisions = [4, 5].map((revision) => ({
    schemaVersion: 1,
    id: `revision:fixture-${revision}`,
    occurrenceId: data.occurrences[0].id,
    runId: 'run:fixture',
    revision,
    recordedAt: '2026-10-18T18:00:00Z',
    changes: [
      {
        field: 'title',
        before: `Title ${revision - 1}`,
        after: `Title ${revision}`,
        evidence: data.sourceOccurrences[0].evidence,
      },
    ],
  }));
  return data;
};
describe('explicit retained revision checkpoint', () => {
  it('leaves legacy data unchanged and accepts a declared contiguous suffix without resetting revision numbers', () => {
    expect(EventCatalogSchema.parse(original)).toEqual(original);
    expect(EventCatalogSchema.parse(compacted()).revisions.map((r) => r.revision)).toEqual([4, 5]);
  });
  it('rejects missing or unrelated schedule anchors and invented current ticket URL metadata', () => {
    const event = structuredClone(original.occurrences[0]);
    event.scheduleProof = { show: [], doors: [], end: [], rawDateText: [] };
    expect(CanonicalOccurrenceSchema.safeParse(event).success).toBe(false);
    const oldProof = event.provenance.find(
      (p: { field: string }) => p.field === 'schedule',
    ).evidence;
    for (const slot of ['show', 'doors', 'end', 'rawDateText'])
      if (event.facts.schedule[slot] !== null)
        event.scheduleProof[slot] = structuredClone(oldProof);
    expect(CanonicalOccurrenceSchema.safeParse(event).success).toBe(true);
    event.scheduleProof.show[0].captureHash = 'f'.repeat(64);
    expect(CanonicalOccurrenceSchema.safeParse(event).success).toBe(false);
    expect(
      SourceOccurrenceSchema.safeParse({
        ...original.sourceOccurrences[0],
        currentTicketUrls: ['https://example.invalid/not-published'],
      }).success,
    ).toBe(false);
  });
  it('rejects undeclared gaps, missing suffix revisions and an invalid checkpoint boundary', () => {
    const undeclared = compacted();
    delete undeclared.occurrences[0].revisionBase;
    expect(EventCatalogSchema.safeParse(undeclared).success).toBe(false);
    const gap = compacted();
    gap.revisions.shift();
    expect(EventCatalogSchema.safeParse(gap).success).toBe(false);
    expect(
      CanonicalOccurrenceSchema.safeParse({ ...compacted().occurrences[0], revisionBase: 6 })
        .success,
    ).toBe(false);
    expect(
      CanonicalOccurrenceSchema.safeParse({ ...compacted().occurrences[0], revisionBase: 0 })
        .success,
    ).toBe(false);
    const extraOld = compacted();
    extraOld.revisions.push({ ...extraOld.revisions[0], id: 'revision:old', revision: 3 });
    expect(EventCatalogSchema.safeParse(extraOld).success).toBe(false);
  });
});
