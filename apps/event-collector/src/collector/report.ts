import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, link, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  CollectionReportSchema,
  ProviderIdSchema,
  SourceIdSchema,
  SourceOccurrenceSchema,
} from '@raus-in-berlin/events';
import { z } from 'zod';
import { stableJson } from '../storage/master.js';
import { SourceRuntimePolicySchema } from '../sources/runtime-policy.js';
import { ModelSettingsSchema } from '../models/openrouter.js';
const text = z.string();
const diagnostic = z.strictObject({
  code: text,
  providerId: text.optional(),
  occurrenceId: text.optional(),
});
export const CollectionSummarySchema = z.strictObject({
  requestedProviders: text.array(),
  accepted: z.number().int().nonnegative(),
  rejected: z.number().int().nonnegative(),
  additions: z.number().int().nonnegative(),
  updates: z.number().int().nonnegative(),
  missing: z.number().int().nonnegative(),
  stale: z.number().int().nonnegative(),
  identityReviews: z.number().int().nonnegative(),
  classificationPending: z.number().int().nonnegative(),
  classificationUnknown: z.number().int().nonnegative(),
  accountingPending: z.number().int().nonnegative(),
  modelNeeded: z.number().int().nonnegative(),
  knownCoverageGaps: text.array(),
});
const AttemptReceiptSchema = z.strictObject({
  identity: z.strictObject({
    attemptId: text,
    workId: text,
    requestBodyBytes: z.number().int().nonnegative(),
    operation: z.enum(['classification', 'parser-generation', 'parser-repair']),
    promptVersion: text,
    promptHash: text,
    schemaHash: text.nullable(),
    settingsHash: text,
    settings: ModelSettingsSchema,
  }),
  reservationId: text,
  ok: z.boolean(),
  error: z
    .enum([
      'cancelled',
      'timeout',
      'rate-limit',
      'http',
      'transport',
      'invalid-json',
      'invalid-output',
      'sdk-response',
      'response-limit',
      'authorization-expired',
    ])
    .nullable(),
  charge: z.enum(['known', 'unknown', 'not-dispatched']),
  settlementRecorded: z.boolean(),
  observerFailed: z.boolean(),
  metadata: z.strictObject({
    generationId: text.nullable(),
    responseModel: text.nullable(),
    actualProvider: text.nullable(),
    usage: z.record(text, z.json()).nullable(),
    costUsd: z.number().nonnegative().nullable(),
    routingMetadata: z.json(),
    statusCode: z.number().int().nullable(),
    retryAfter: text.nullable(),
  }),
});
const sourceRedirectObservation = z.strictObject({
  providerId: ProviderIdSchema,
  sourceId: SourceIdSchema,
  redirectHops: z.int().nonnegative(),
  changedFinalUrls: z.int().nonnegative(),
});
export type SourceRedirectObservation = z.infer<typeof sourceRedirectObservation>;

// sourceRuntime records configured policy; legacy absence stays unknown, injected-runtime enforcement is not attested here.
export const DetailedReportSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    sourceRuntime: SourceRuntimePolicySchema.optional(),
    telemetry: z
      .strictObject({
        traceId: z.string().regex(/^[a-f0-9]{32}$/),
        spanId: z.string().regex(/^[a-f0-9]{16}$/),
      })
      .optional(),
    committed: z.boolean(),
    commitOutcome: z.enum(['not-attempted', 'committed', 'not-committed', 'unknown']),
    diagnostics: diagnostic.array(),
    collection: CollectionReportSchema,
    summary: CollectionSummarySchema,
    sourceRedirects: sourceRedirectObservation.array().optional(),
    classifications: z
      .strictObject({
        occurrenceId: text,
        status: z.enum(['rules', 'cache', 'model', 'pending', 'dry-run']),
        unresolvedHeads: z.enum(['eventTypes', 'musicGenres']).array(),
        modelNeeded: z.enum(['eventTypes', 'musicGenres']).array(),
        diagnostics: z.strictObject({ code: text, message: text }).array(),
        attemptIds: text.array(),
      })
      .array(),
    attempts: AttemptReceiptSchema.array(),
    retainedCandidates: z
      .strictObject({
        observation: SourceOccurrenceSchema,
        reason: z.literal('outside-proven-coverage'),
      })
      .array(),
    quarantinedIdentities: SourceOccurrenceSchema.array(),
    rejectedCandidates: z
      .strictObject({ providerId: text, observation: SourceOccurrenceSchema })
      .array(),
    reconciliationDiagnostics: z.strictObject({ canonicalId: text, code: text }).array(),
  })
  .superRefine((report, ctx) => {
    const ids = new Set(report.attempts.map((a) => a.identity.attemptId));
    if (ids.size !== report.attempts.length)
      ctx.addIssue({ code: 'custom', message: 'Duplicate attempt receipts' });
    for (const classification of report.classifications)
      if (classification.attemptIds.some((id) => !ids.has(id)))
        ctx.addIssue({ code: 'custom', message: 'Missing attempt receipt' });
    if (report.committed !== (report.commitOutcome === 'committed'))
      ctx.addIssue({ code: 'custom', message: 'Inconsistent commit outcome' });
    const providers = new Set(report.collection.results.map((row) => row.providerId));
    const seen = new Set<string>();
    for (const { providerId, sourceId } of report.sourceRedirects ?? []) {
      const key = JSON.stringify([providerId, sourceId]);
      if (
        seen.has(key) ||
        !providers.has(providerId) ||
        !report.collection.registry.providers.some(
          (p) => p.id === providerId && p.sourceIds.includes(sourceId),
        )
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['sourceRedirects'],
          message: 'Duplicate or undeclared provider source observation',
        });
      }
      seen.add(key);
    }
  });
/** Complete structured provider outcomes and rejected candidate retention, separate from the commit point. */
export async function writeDetailedReport(
  directory: string,
  runId: string,
  report: unknown,
): Promise<string> {
  const parsed = DetailedReportSchema.parse(report);
  const collection = parsed.collection;
  if (collection.runId !== runId) throw new Error('Report run mismatch');
  const content = stableJson(parsed);
  await mkdir(directory, { recursive: true });
  const target = join(directory, `${createHash('sha256').update(runId).digest('hex')}.json`);
  try {
    await readFile(target);
    throw new Error('Report already exists');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    const file = await open(temporary, 'wx', 0o600);
    try {
      await file.writeFile(content);
      await file.sync();
    } finally {
      await file.close();
    }
    const staged = await readFile(temporary, 'utf8');
    if (staged !== content) throw new Error('Report staging changed');
    await link(temporary, target);
    const parent = await open(directory, 'r');
    try {
      await parent.sync();
    } finally {
      await parent.close();
    }
    return target;
  } finally {
    await rm(temporary, { force: true });
  }
}

/** Pure read: never creates report directories or fabricates missing observations. */
export async function readDetailedCollection(directory: string, runId: string) {
  const bytes = await readFile(
    join(directory, `${createHash('sha256').update(runId).digest('hex')}.json`),
  );
  const parsed: unknown = JSON.parse(
    new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes),
  );
  const collection = DetailedReportSchema.parse(parsed).collection;
  if (collection.runId !== runId) throw new Error('Report run mismatch');
  return collection;
}
