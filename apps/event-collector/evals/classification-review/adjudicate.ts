import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SONNET_CONTRACT_DIGEST } from '../../dist/events/classification/sonnet.js';
import { stableJson } from '../../dist/storage/master.js';
import { digest } from './hash.ts';
import { ReferencesSchema, SubmissionSchema, type References } from './contracts.ts';
import { verifyFrozenPacket, verifyDerivative, type FrozenPacket } from './packet.ts';
/** Human identity is an explicit trusted attestation, never git/agent inference. No acceptance artifact is created. */
export function applyHumanReview(
  baseInput: unknown,
  packetInput: FrozenPacket,
  submissionInput: unknown,
  now: string,
) {
  const { references: frozen, selection } = verifyFrozenPacket(packetInput);
  const base = ReferencesSchema.parse(baseInput),
    submission = SubmissionSchema.parse(submissionInput);
  verifyDerivative(base, frozen);
  if (!Number.isFinite(Date.parse(now)) || Date.parse(submission.reviewedAt) > Date.parse(now))
    throw new Error('Human review timestamp must not be in the future');
  if (
    base.contractDigest !== SONNET_CONTRACT_DIGEST ||
    submission.baseReferenceHash !== digest(stableJson(base)) ||
    submission.selectionHash !== digest(stableJson(selection))
  )
    throw new Error('Review must bind exact current contract/reference/selection versions');
  const selected = new Set(selection.cases.map((c) => c.id));
  if (
    new Set(submission.decisions.map((d) => d.id)).size !== submission.decisions.length ||
    submission.decisions.some(
      (d) => !selected.has(d.id) || !base.records.some((r) => r.id === d.id),
    )
  )
    throw new Error('Unknown or duplicate selected review case');
  const next = structuredClone(base);
  next.revision++;
  next.parentHash = digest(stableJson(base));
  const changes = [];
  for (const decision of submission.decisions) {
    const record = next.records.find((r) => r.id === decision.id)!;
    if (record.review && Date.parse(record.review.reviewedAt) > Date.parse(submission.reviewedAt))
      throw new Error('A new review cannot roll back the prior attestation time');
    const before = structuredClone(record.review?.reference ?? record.proposed);
    record.review = {
      decision: decision.decision,
      reviewer: submission.reviewer.name,
      reviewedAt: submission.reviewedAt,
      reason: decision.reason,
      reference: decision.reference,
    };
    changes.push({
      id: decision.id,
      priorReference: before,
      decision: decision.decision,
      adjudicatedReference: decision.reference,
      reason: decision.reason,
      reviewer: submission.reviewer.name,
      reviewedAt: submission.reviewedAt,
    });
  }
  const references = ReferencesSchema.parse(next);
  return {
    schemaVersion: 1 as const,
    references,
    changes,
    gate: reviewGate(references, packetInput, now),
  };
}
export function reviewGate(refsInput: References, packetInput: FrozenPacket, now: string) {
  const { references: frozen, selection } = verifyFrozenPacket(packetInput);
  const refs = ReferencesSchema.parse(refsInput);
  verifyDerivative(refs, frozen);
  if (
    !Number.isFinite(Date.parse(now)) ||
    refs.records.some((r) => r.review && Date.parse(r.review.reviewedAt) > Date.parse(now))
  )
    throw new Error('Review gate needs an explicit valid clock and no future attestation');
  const pendingIds = selection.cases
    .filter((c) => !refs.records.find((r) => r.id === c.id)?.review)
    .map((c) => c.id);
  const disputedIds = selection.cases
    .filter((c) => refs.records.find((r) => r.id === c.id)?.review?.decision === 'dispute')
    .map((c) => c.id);
  return {
    humanSpotCheckComplete: pendingIds.length === 0 && disputedIds.length === 0,
    pendingIds,
    disputedIds,
    humanReviewedRecords: refs.records.filter((r) => r.review && r.review.decision !== 'dispute')
      .length,
    thresholdsApproved: false as const,
    paidCanaryApproved: false as const,
    settingsApproved: false as const,
    contractAcceptance: 'blocked' as const,
    freshHeldOutRecords: 0 as const,
  };
}
/** Exclusive new files in a fresh revision directory; never overwrite archive/base/submission. */
export async function writeAdjudication(
  parentDirectory: string,
  result: ReturnType<typeof applyHumanReview>,
) {
  await mkdir(parentDirectory, { recursive: true });
  const directory = join(
    parentDirectory,
    `revision-${result.references.revision}-${digest(stableJson(result.references)).slice(0, 16)}`,
  );
  await mkdir(directory);
  await writeFile(join(directory, 'references.json'), stableJson(result.references), {
    flag: 'wx',
    mode: 0o600,
  });
  await writeFile(
    join(directory, 'adjudication.json'),
    stableJson({
      schemaVersion: result.schemaVersion,
      parentHash: result.references.parentHash,
      referenceHash: digest(stableJson(result.references)),
      changes: result.changes,
      gate: result.gate,
    }),
    { flag: 'wx', mode: 0o600 },
  );
  return directory;
}
