import assert from 'node:assert/strict';
import { CollectionScopeSchema, InstantSchema } from '@raus-in-berlin/events';
import { z } from 'zod';
import { LEGACY_BASELINE_CAPTURE_BYTES } from '../dist/maintenance/isolation.js';
import { LegacyReplacementBaselineSchema } from '../dist/maintenance/legacy-replacement.js';
import { canonical, digest } from '../dist/maintenance/venue-data.js';

const sha = z.string().regex(/^[a-f0-9]{64}$/);
const label = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
const splits = ['training', 'held-out', 'changed-layout', 'previous-good'];
const replayCase = z.strictObject({
  id: label,
  split: z.enum(splits),
  productionGroup: label,
  bodyHash: sha,
  referenceTime: InstantSchema,
  scope: CollectionScopeSchema,
  expected: z.record(z.string(), z.json()),
});
export const RecordedLegacyReplaySchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    baseline: LegacyReplacementBaselineSchema,
    approvedRequestHash: sha,
    attemptReceiptHash: sha,
    cases: z.array(replayCase).min(4).max(8),
  })
  .superRefine(({ cases }, ctx) => {
    const fail = (message) => ctx.addIssue({ code: 'custom', message });
    if (
      new Set(cases.map((row) => row.id)).size !== cases.length ||
      new Set(cases.map((row) => row.bodyHash)).size !== cases.length ||
      splits.some((split) => !cases.some((row) => row.split === split))
    ) {
      fail('Replay requires unique IDs and bodies and all four case splits');
    }
    const training = new Set(
      cases.filter((row) => row.split === 'training').map((row) => row.productionGroup),
    );
    if (cases.some((row) => row.split === 'held-out' && training.has(row.productionGroup))) {
      fail('Training and held-out production groups must be disjoint');
    }
    for (const row of cases) {
      if (
        row.expected.captureHash !== row.bodyHash ||
        !Array.isArray(row.expected.observationFacts)
      ) {
        fail('Expected outcome must include full observation facts and name the exact response');
      }
      if (
        row.split === 'previous-good' &&
        (row.expected.disposition !== 'accepted' || row.expected.scopeComplete !== true)
      ) {
        fail('Previous-good replay requires independently expected accepted coverage');
      }
    }
  });

export async function readRecordedLegacyReplay(store, suiteHash) {
  const suite = await store.load(suiteHash, RecordedLegacyReplaySchema);
  assert.equal(
    digest(canonical(suite)),
    suiteHash,
    'Replay manifest differs from its canonical pin',
  );
  const cases = [];
  for (const row of suite.cases) {
    const bytes = await store.blob(row.bodyHash);
    assert(
      bytes.length > 0 && bytes.length <= LEGACY_BASELINE_CAPTURE_BYTES,
      'Saved replay response exceeds the capture bound',
    );
    const html = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    assert(Buffer.from(html, 'utf8').equals(bytes), 'Saved response bytes changed during decoding');
    cases.push({ ...row, html });
  }
  return { ...suite, store, suiteHash, cases };
}
