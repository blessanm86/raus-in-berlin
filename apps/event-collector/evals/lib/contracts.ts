import { createHash } from 'node:crypto';
import { z } from 'zod';
import { stableJson } from '../../dist/storage/master.js';
import { exposureNanoUsd } from '../../dist/models/budget.js';
import { ModelSettingsSchema } from '../../dist/models/openrouter.js';
import { BudgetLedgerSchema } from '../../dist/models/budget.js';
const text = z.string().min(1),
  sha = z.string().regex(/^[a-f0-9]{64}$/);
export const ModeSchema = z.enum(['pass', 'threshold-fail', 'task-fail', 'scorer-fail']);
export type Mode = z.infer<typeof ModeSchema>;
export const FixtureSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    datasetId: text,
    split: z.literal('compatibility'),
    seed: z.number().int().nonnegative(),
    cases: z
      .array(
        z.strictObject({
          id: z.string().regex(/^[a-z][a-z0-9-]*$/),
          content: text,
          costUsd: z.number().nonnegative().nullable(),
          expectedError: z.enum(['invalid-json', 'invalid-output']).nullable(),
          expectedCharge: z.enum(['known', 'unknown']),
        }),
      )
      .min(1),
  })
  .refine(
    (v) => new Set(v.cases.map((c) => c.id)).size === v.cases.length,
    'Duplicate fixture case IDs',
  );
export type FixtureCase = z.infer<typeof FixtureSchema>['cases'][number];
export const ReceiptSchema = z.strictObject({
  attemptId: text,
  workId: text,
  reservationId: z.uuid(),
  generationId: text.nullable(),
  promptHash: sha,
  schemaHash: sha.nullable(),
  settingsHash: sha,
  ok: z.boolean(),
  error: text.nullable(),
  charge: z.enum(['known', 'unknown', 'not-dispatched']),
  responseModel: text.nullable(),
  actualProvider: text.nullable(),
  statusCode: z.number().int().nullable(),
  usage: z.strictObject({
    inputTokens: z.number().int().nonnegative().nullable(),
    outputTokens: z.number().int().nonnegative().nullable(),
    totalTokens: z.number().int().nonnegative().nullable(),
  }),
  costUsd: z.number().nonnegative().nullable(),
  settlementRecorded: z.boolean(),
  observerFailed: z.boolean(),
  value: z.strictObject({ tag: z.enum(['concert', 'unknown']), evidence: text }).nullable(),
});
export type Receipt = z.infer<typeof ReceiptSchema>;
export const TraceSchema = z.strictObject({
  input: z.strictObject({ attemptId: text, workId: text, promptHash: sha, settingsHash: sha }),
  output: z.strictObject({
    generationId: text.nullable(),
    ok: z.boolean(),
    error: text.nullable(),
    charge: z.enum(['known', 'unknown', 'not-dispatched']),
    costUsd: z.number().nonnegative().nullable(),
  }),
  usage: z
    .strictObject({
      inputTokens: z.number().int().nonnegative(),
      outputTokens: z.number().int().nonnegative(),
      totalTokens: z.number().int().nonnegative(),
    })
    .optional(),
  start: z.number().finite(),
  end: z.number().finite(),
});
export type ManualTrace = z.infer<typeof TraceSchema>;
export const TaskAuditSchema = z.strictObject({
  schemaVersion: z.literal(1),
  outcomeId: text,
  caseId: text,
  taskVersion: text,
  status: z.enum(['success', 'failed']),
  receipt: ReceiptSchema,
  traces: z.array(TraceSchema).min(1),
});
export const ScorerAuditSchema = z.strictObject({
  schemaVersion: z.literal(1),
  caseId: text,
  scorerId: text,
  status: z.enum(['success', 'failed']),
  score: z.number().min(0).max(1),
  metadata: z.strictObject({
    outcomeId: text,
    attemptId: text,
    expectedError: text.nullable(),
    actualError: text.nullable(),
  }),
});
export const ManifestSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    kind: z.literal('offline-evalite-compatibility'),
    runId: text,
    referenceTime: z.iso.datetime(),
    simulation: z.literal(true),
    mode: ModeSchema,
    engine: z.strictObject({
      name: z.literal('evalite'),
      version: text,
      sdkVersion: text,
      vitestVersion: text,
      nodeVersion: text,
      pnpmVersion: text,
      exitCode: z.number().int().nullable(),
      signal: text.nullable(),
    }),
    versions: z.strictObject({
      taxonomy: z.number().int().positive(),
      rules: text,
      rulesDigest: sha,
      classificationInput: text,
      classificationPrompt: text,
      task: text,
      scorer: text,
    }),
    settings: ModelSettingsSchema,
    settingsHash: sha,
    dataset: z.strictObject({
      id: text,
      split: z.literal('compatibility'),
      seed: z.number().int().nonnegative(),
      fixtures: z
        .array(z.strictObject({ path: text, sha256: sha, bytes: z.number().int().nonnegative() }))
        .min(1),
      caseIds: z.array(text).min(1),
    }),
    policy: z.strictObject({
      qualityThresholdsApproved: z.literal(false),
      modelAcceptanceClaimed: z.literal(false),
      compatibilityThreshold: z.literal(100),
      trials: z.literal(1),
      sourceNetworkCalls: z.literal(0),
      modelNetworkCalls: z.literal(0),
      tracing: z.literal('manual-sdk-result-observer'),
      generatedCodeExecuted: z.literal(false),
    }),
    offlineGuard: z
      .strictObject({
        verifiedInWorker: z.literal(true),
        fetchBlocked: z.literal(true),
        socketBlocked: z.literal(true),
      })
      .nullable(),
    implementation: z
      .array(z.strictObject({ path: text, sha256: sha, bytes: z.number().int().nonnegative() }))
      .min(1),
    frameworkExport: z
      .strictObject({ sha256: sha, bytes: z.number().int().nonnegative() })
      .nullable(),
    outcomes: z
      .array(
        z.strictObject({
          caseId: text,
          outcomeId: text,
          taskStatus: z.enum(['success', 'failed', 'not-recorded']),
          scorerStatus: z.enum(['success', 'failed', 'not-run']),
          score: z.number().min(0).max(1),
          receipt: ReceiptSchema.nullable(),
          traces: z.array(TraceSchema),
        }),
      )
      .min(1),
    denominator: z.number().int().positive(),
    simulatedLedger: BudgetLedgerSchema.nullable(),
    exposureNanoUsd: z.string().regex(/^\d+$/),
  })
  .superRefine((m, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
    if (
      m.denominator !== m.dataset.caseIds.length ||
      m.outcomes.length !== m.denominator ||
      new Set(m.outcomes.map((o) => o.caseId)).size !== m.denominator ||
      m.dataset.caseIds.some((id) => !m.outcomes.some((o) => o.caseId === id))
    )
      fail('Every planned case remains in the denominator');
    if (new Set(m.outcomes.map((o) => o.outcomeId)).size !== m.outcomes.length)
      fail('Duplicate outcome identity');
    if (m.settingsHash !== createHash('sha256').update(stableJson(m.settings)).digest('hex'))
      fail('Settings hash mismatch');
    if (
      m.exposureNanoUsd !== (m.simulatedLedger ? String(exposureNanoUsd(m.simulatedLedger)) : '0')
    )
      fail('Ledger exposure mismatch');
    for (const outcome of m.outcomes) {
      if (outcome.receipt) {
        const attempt = m.simulatedLedger?.attempts.find(
          (a) =>
            a.id === outcome.receipt!.reservationId &&
            a.identity.attemptId === outcome.receipt!.attemptId,
        );
        if (
          !attempt ||
          attempt.settlement?.metadata.generationId !== outcome.receipt.generationId ||
          attempt.settlement?.metadata.costUsd !== outcome.receipt.costUsd ||
          attempt.identity.settingsHash !== outcome.receipt.settingsHash ||
          attempt.settlement?.charge !== outcome.receipt.charge ||
          attempt.settlement?.error !== outcome.receipt.error ||
          attempt.settlement?.ok !== outcome.receipt.ok
        )
          fail('Receipt must match authoritative simulated ledger');
        if (outcome.receipt.charge === 'unknown' && attempt?.state !== 'unknown')
          fail('Unknown charges retain holds');
      } else if (outcome.taskStatus !== 'not-recorded')
        fail('Attempt receipt is required for a recorded task');
    }
  });
export type Manifest = z.infer<typeof ManifestSchema>;
