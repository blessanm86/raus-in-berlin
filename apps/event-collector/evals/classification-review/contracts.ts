import { z } from 'zod';
import { TaxonomyTagsSchema, EventTypeSchema, MusicGenreSchema } from '@raus-in-berlin/events';
import { digest } from './hash.ts';
import { stableJson } from '../../dist/storage/master.js';
const text = z.string().min(1),
  sha = z.string().regex(/^[a-f0-9]{64}$/);
export const heads = ['eventTypes', 'musicGenres'] as const;
const head = z.enum(heads);
export const InputSchema = z.strictObject({
  title: text,
  description: z.string(),
  sourceLabels: z.array(text),
});
export const EvidenceSchema = z.strictObject({
  head,
  tag: z.union([EventTypeSchema, MusicGenreSchema]),
  excerpt: text,
});
export const DecisionSchema = z.strictObject({
  tags: TaxonomyTagsSchema,
  unknownHeads: z.array(head),
  evidence: z.array(EvidenceSchema),
});
export type Decision = z.infer<typeof DecisionSchema>;
export const ReviewSchema = z.strictObject({
  decision: z.enum(['confirm', 'correct', 'dispute']),
  reviewer: text,
  reviewedAt: z.iso.datetime(),
  reason: text,
  reference: DecisionSchema.nullable(),
});
export const ReferencesSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    datasetVersion: z.literal('classification-review-v1'),
    revision: z.number().int().positive(),
    parentHash: sha.nullable(),
    archiveDatasetHash: sha,
    contractDigest: sha,
    records: z
      .array(
        z.strictObject({
          id: text,
          groupId: text,
          split: z.enum(['legacy-development', 'legacy-test-exposed']),
          freshHeldOutEligible: z.literal(false),
          language: z.enum(['de', 'en', 'und']),
          inputMode: z.enum(['source_metadata', 'description_only_ablation', 'description_only']),
          input: InputSchema,
          inputHash: sha,
          source: z.strictObject({ path: text, sha256: sha, url: z.url() }),
          proposed: DecisionSchema,
          review: ReviewSchema.nullable(),
        }),
      )
      .min(1),
  })
  .superRefine((refs, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
    if ((refs.revision === 1) !== (refs.parentHash === null))
      fail('New revisions require parent hash; genesis must not have one');
    if (new Set(refs.records.map((r) => r.id)).size !== refs.records.length)
      fail('Duplicate record ID');
    const groups = new Map<string, string>();
    for (const record of refs.records) {
      if (groups.has(record.groupId) && groups.get(record.groupId) !== record.split)
        fail('Production group crosses legacy splits');
      groups.set(record.groupId, record.split);
      if (record.inputHash !== digest(stableJson(record.input))) fail('Input hash mismatch');
      try {
        validateDecision(record.proposed, record.input);
        if (record.review?.reference) validateDecision(record.review.reference, record.input);
      } catch {
        fail(`Invalid literal evidence/unknown policy: ${record.id}`);
      }
      if (
        record.review &&
        (record.review.decision === 'dispute') !== (record.review.reference === null)
      )
        fail('Dispute has no accepted reference; confirm/correct requires one');
      if (
        record.review?.decision === 'confirm' &&
        stableJson(record.review.reference) !== stableJson(record.proposed)
      )
        fail('Confirm cannot silently correct a proposal');
      if (
        record.review?.decision === 'correct' &&
        stableJson(record.review.reference) === stableJson(record.proposed)
      )
        fail('Correction must explicitly change the reference');
    }
  });
export type References = z.infer<typeof ReferencesSchema>;
export function validateDecision(decision: Decision, input: z.infer<typeof InputSchema>) {
  if (decision.tags.eventTypes.includes('other') && decision.tags.eventTypes.length > 1)
    throw new Error('Other is exclusive');
  if (
    new Set(decision.unknownHeads).size !== decision.unknownHeads.length ||
    heads.some((h) => (decision.tags[h].length === 0) !== decision.unknownHeads.includes(h))
  )
    throw new Error('Unknown/abstained heads must exactly match empty supported tag sets');
  const normalize = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim();
  const corpus = [input.title, input.description, ...input.sourceLabels].map(normalize);
  for (const h of heads)
    for (const tag of decision.tags[h])
      if (!decision.evidence.some((e) => e.head === h && e.tag === tag))
        throw new Error('Every positive tag needs evidence');
  for (const e of decision.evidence)
    if (
      !(decision.tags[e.head] as string[]).includes(e.tag) ||
      normalize(e.excerpt) !== e.excerpt ||
      !corpus.some((value) => value.includes(e.excerpt))
    )
      throw new Error('Evidence must be a normalized literal excerpt of one supplied field');
}
export const SelectionSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    packetId: z.literal('classification-review-v1'),
    seed: z.literal(41),
    cases: z.array(z.strictObject({ id: text, reasons: z.array(text).min(1) })).min(1),
    strata: z.array(z.strictObject({ name: text, selectedId: text })).min(1),
  })
  .superRefine((selection, ctx) => {
    if (
      new Set(selection.cases.map((c) => c.id)).size !== selection.cases.length ||
      new Set(selection.strata.map((s) => s.name)).size !== selection.strata.length ||
      selection.strata.some((s) => !selection.cases.some((c) => c.id === s.selectedId))
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Selection IDs/strata must be unique and sample IDs selected',
      });
  });
export type Selection = z.infer<typeof SelectionSchema>;
export const SubmissionSchema = z.strictObject({
  schemaVersion: z.literal(1),
  packetId: z.literal('classification-review-v1'),
  baseReferenceHash: sha,
  selectionHash: sha,
  reviewer: z.strictObject({ kind: z.literal('human'), name: text }),
  reviewedAt: z.iso.datetime(),
  decisions: z
    .array(
      z.strictObject({
        id: text,
        decision: z.enum(['confirm', 'correct', 'dispute']),
        reason: text,
        reference: DecisionSchema.nullable(),
      }),
    )
    .min(1),
});
export const PacketManifestSchema = z.strictObject({
  schemaVersion: z.literal(1),
  packetId: z.literal('classification-review-v1'),
  state: z.literal('pending-human-review'),
  archivedGoldMutated: z.literal(false),
  freshHeldOutRecords: z.literal(0),
  archiveDatasetHash: sha,
  referencesHash: sha,
  selectionHash: sha,
  templateHash: sha,
  markdownHash: sha,
  versions: z.strictObject({
    taxonomy: z.literal(1),
    rules: text,
    rulesDigest: sha,
    input: text,
    prompt: text,
    contractDigest: sha,
    model: z.literal('anthropic/claude-sonnet-5.5'),
    provider: z.literal('Anthropic'),
    reasoning: z.literal('medium'),
    settings: z.null(),
    settingsStatus: z.literal('pending-operator-choice'),
  }),
  counts: z.strictObject({
    records: z.number().int().positive(),
    selected: z.number().int().positive(),
    stratifiedSample: z.number().int().positive(),
    primaryMismatchRows: z.number().int().nonnegative(),
    heldOutErrorRows: z.number().int().nonnegative(),
    protocolFailures: z.number().int().nonnegative(),
    sources: z.number().int().positive(),
  }),
  files: z
    .array(z.strictObject({ path: text, sha256: sha, bytes: z.number().int().nonnegative() }))
    .min(1),
});
