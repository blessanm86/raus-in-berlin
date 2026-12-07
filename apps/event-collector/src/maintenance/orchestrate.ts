import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import type { Fetcher } from '@openrouter/sdk/lib/http.js';
import { RunIdSchema } from '@raus-in-berlin/events';
import {
  BudgetDenied,
  createDurableAttemptGate,
  PricingPolicySchema,
  readBudgetLedger,
} from '../models/budget.js';
import {
  createOpenRouterAdapter,
  ModelSettingsSchema,
  type AttemptResult,
} from '../models/openrouter.js';
import {
  emitSignal,
  inStage,
  readCorrelation,
  type CollectionSignals,
} from '../observability/signals.js';
import {
  canonical,
  CandidateSchema,
  digest,
  extractModelArtifact,
  FixtureSuiteSchema,
  InvestigationSchema,
  ModelParserResponseSchema,
  outputSchemaMatches,
  prepareGeneration,
  ReplaySchema,
  replayCandidate,
  retainCandidate,
  type MaintenanceStore,
} from './candidates.js';
import { createParserIsolation, type IsolationConfig } from './isolation.js';
const sha = z.string().regex(/^[a-f0-9]{64}$/);
export const GenerationRequestSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    runId: RunIdSchema,
    explicitRequest: z.literal(true),
    requestedBy: z.string().min(1).max(256),
    requestedAt: z.iso.datetime(),
    validUntil: z.iso.datetime(),
    mode: z.enum(['offline-simulation', 'live-paid']),
    authorization: z.enum(['offline-simulation-only', 'user-requested-paid-operation']),
    operation: z.enum(['parser-generation', 'parser-repair']),
    providerId: z.string().regex(/^provider:[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/),
    originatingErrorCode: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
    suiteHash: sha,
    investigationHash: sha,
    promptVersion: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/),
    trainingFailures: z.record(z.string(), z.json()),
    settings: ModelSettingsSchema,
    capNanoUsd: z
      .string()
      .max(24)
      .regex(/^[1-9][0-9]*$/),
    pricing: z.array(PricingPolicySchema).min(1).max(16),
    maxAttempts: z.number().int().min(1).max(3),
    maxElapsedMs: z.number().int().min(1).max(300000),
    maxDelayMs: z.number().int().min(1).max(30000),
  })
  .superRefine((r, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
    if ((r.mode === 'offline-simulation') !== (r.authorization === 'offline-simulation-only'))
      fail('Explicit mode/authorization mismatch');
    if (
      r.settings.model !== 'anthropic/claude-sonnet-5.5' ||
      r.settings.allowedProviders.length !== 1 ||
      r.settings.allowedProviders[0] !== 'Anthropic'
    )
      fail('Reviewed Sonnet/Anthropic-only route required');
    if (
      r.settings.maxResponseBytes > 1048576 ||
      r.settings.maxPromptBytes > 4194304 ||
      r.settings.maxOutputTokens > 32768 ||
      r.settings.timeoutMs > r.maxElapsedMs
    )
      fail('Generation request exceeds bounded input/output/deadline');
    if (
      Date.parse(r.validUntil) <= Date.parse(r.requestedAt) ||
      Date.parse(r.validUntil) - Date.parse(r.requestedAt) > 86400000
    )
      fail('Authorization interval invalid');
  });
export type GenerationRequest = z.infer<typeof GenerationRequestSchema>;
const codes = [
  'input-invalid',
  'triage-non-parser',
  'credentials-required',
  'simulation-fetcher-required',
  'live-fetcher-forbidden',
  'authorization-expired',
  'request-already-attempted',
  'isolation-unavailable',
  'compiler-unavailable',
  'budget-denied',
  'storage-unavailable',
  'accounting-unrecorded',
  'charge-unknown',
  'candidate-rejected',
  'ready-for-review',
  'cancelled',
  'attempts-exhausted',
  'route-rejected',
] as const;
export const OrchestrationReportSchema = z.strictObject({
  schemaVersion: z.literal(1),
  kind: z.literal('parser-orchestration'),
  requestHash: sha.nullable(),
  runId: RunIdSchema.nullable(),
  sourceId: z.string().nullable(),
  providerId: z.string().nullable(),
  originatingErrorCode: z.string().nullable(),
  originatingRunId: z.string().nullable(),
  investigationHash: sha.nullable(),
  envelopeHash: sha.nullable(),
  preflightHash: sha.nullable(),
  attemptHashes: z.array(sha),
  candidateHashes: z.array(sha),
  replayHashes: z.array(sha),
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime(),
  status: z.enum([
    'blocked',
    'triaged',
    'unavailable',
    'rejected',
    'ready-for-review',
    'cancelled',
    'accounting-hold',
  ]),
  code: z.enum(codes),
  trace: z
    .strictObject({
      traceId: z.string().regex(/^[a-f0-9]{32}$/),
      spanId: z.string().regex(/^[a-f0-9]{16}$/),
    })
    .nullable(),
  automaticPromotion: z.literal(false),
});
export interface GenerationOptions {
  store: MaintenanceStore;
  request: unknown;
  apiKey?: string;
  ledgerDirectory: string;
  compilerDirectory: string;
  isolation?: IsolationConfig;
  fetcher?: Fetcher;
  output?: z.ZodType;
  signal?: AbortSignal;
  signals?: CollectionSignals;
  incidentId?: string | undefined;
  clock?: () => Date;
}
export function parserResponseRouteApproved(
  metadata: { responseModel: string | null; actualProvider: string | null },
  settings: GenerationRequest['settings'],
) {
  return (
    metadata.responseModel === settings.model &&
    metadata.actualProvider === settings.allowedProviders[0]
  );
}
export function dispatchDeadline(pricingDeadline: string | undefined, validUntil: string) {
  return new Date(
    Math.min(Date.parse(pricingDeadline ?? validUntil), Date.parse(validUntil)),
  ).toISOString();
}
/** Investigation is an explicit read-only handoff, not an automatic generation trigger. */
export async function investigateFailure(store: MaintenanceStore, raw: unknown) {
  const investigation = InvestigationSchema.parse(raw);
  for (const hash of investigation.evidenceHashes) await store.blob(hash);
  return {
    investigationHash: await store.save(InvestigationSchema, investigation),
    parserEligible: ['parser-layout', 'source-schema'].includes(investigation.cause),
    cause: investigation.cause,
  };
}
export async function orchestrateGeneration(options: GenerationOptions) {
  const now = () => (options.clock?.() ?? new Date()).toISOString(),
    startedAt = now(),
    parsed = GenerationRequestSchema.safeParse(options.request);
  const state: z.infer<typeof OrchestrationReportSchema> = {
    schemaVersion: 1,
    kind: 'parser-orchestration',
    requestHash: null,
    runId: null,
    sourceId: null,
    providerId: null,
    originatingErrorCode: null,
    originatingRunId: null,
    investigationHash: null,
    envelopeHash: null,
    preflightHash: null,
    attemptHashes: [],
    candidateHashes: [],
    replayHashes: [],
    startedAt,
    finishedAt: startedAt,
    status: 'blocked',
    code: 'input-invalid',
    trace: null,
    automaticPromotion: false,
  };
  async function finish(status: typeof state.status, code: typeof state.code) {
    state.status = status;
    state.code = code;
    state.finishedAt = now();
    const report = OrchestrationReportSchema.parse(state);
    try {
      return { reportHash: await options.store.save(OrchestrationReportSchema, report), report };
    } catch {
      report.status = 'accounting-hold';
      report.code = 'storage-unavailable';
      return { reportHash: null, report };
    }
  }
  if (!parsed.success) return finish('blocked', 'input-invalid');
  const request = parsed.data;
  state.runId = request.runId;
  state.providerId = request.providerId;
  state.originatingErrorCode = request.originatingErrorCode;
  state.investigationHash = request.investigationHash;
  try {
    state.requestHash = await options.store.put(canonical(request));
  } catch {
    return finish('accounting-hold', 'storage-unavailable');
  }
  let investigation: z.infer<typeof InvestigationSchema>, suite: z.infer<typeof FixtureSuiteSchema>;
  try {
    investigation = await options.store.load(request.investigationHash, InvestigationSchema);
    suite = await options.store.load(request.suiteHash, FixtureSuiteSchema);
    if (investigation.sourceId !== suite.sourceId) throw new Error();
    for (const hash of investigation.evidenceHashes) await options.store.blob(hash);
  } catch {
    return finish('blocked', 'input-invalid');
  }
  state.sourceId = investigation.sourceId;
  state.originatingRunId = investigation.originatingRunId;
  const operation = new AbortController(),
    operationTimer = setTimeout(() => operation.abort(), request.maxElapsedMs),
    signal = options.signal
      ? AbortSignal.any([options.signal, operation.signal])
      : operation.signal;
  const info = {
    providerId: request.providerId,
    stage: 'repair' as const,
    runId: request.runId,
    sourceId: investigation.sourceId,
    originatingRunId: investigation.originatingRunId,
    operation: request.operation,
  };
  return inStage(
    options.signals,
    info,
    async () => {
      state.trace = readCorrelation(options.signals);
      if (!['parser-layout', 'source-schema'].includes(investigation.cause)) {
        emitSignal(options.signals, info, { outcome: 'pending', code: 'repair-triage-non-parser' });
        return finish('triaged', 'triage-non-parser');
      }
      if (!options.apiKey?.trim()) return finish('blocked', 'credentials-required');
      if (request.mode === 'offline-simulation' && !options.fetcher)
        return finish('blocked', 'simulation-fetcher-required');
      if (request.mode === 'live-paid' && options.fetcher)
        return finish('blocked', 'live-fetcher-forbidden');
      const valid = () =>
        Date.parse(now()) >= Date.parse(request.requestedAt) &&
        Date.parse(now()) < Date.parse(request.validUntil);
      if (!valid()) return finish('blocked', 'authorization-expired');
      if (signal.aborted) return finish('cancelled', 'cancelled');
      let prepared: Awaited<ReturnType<typeof prepareGeneration>>, output: z.ZodType;
      try {
        prepared = await prepareGeneration(options.store, {
          suiteHash: request.suiteHash,
          investigationHash: request.investigationHash,
          promptVersion: request.promptVersion,
          settings: request.settings,
          trainingFailures: request.trainingFailures,
        });
        state.envelopeHash = prepared.envelopeHash;
        output =
          options.output ?? z.fromJSONSchema(suite.outputSchema as z.core.JSONSchema.JSONSchema);
        if (!outputSchemaMatches(z.toJSONSchema(output), suite.outputSchema)) throw new Error();
      } catch {
        return finish('blocked', 'input-invalid');
      }
      const gate = createDurableAttemptGate({
        ledgerDirectory: options.ledgerDirectory,
        runId: request.runId,
        purpose: request.operation,
        parserCapNanoUsd: request.capNanoUsd,
        pricing: request.pricing,
        clock: () => new Date(now()),
      });
      try {
        if ((await readBudgetLedger(gate.ledgerPath))?.attempts.length)
          return finish('blocked', 'request-already-attempted');
      } catch {
        return finish('accounting-hold', 'accounting-unrecorded');
      }
      let isolation: ReturnType<typeof createParserIsolation>,
        verification: Awaited<ReturnType<ReturnType<typeof createParserIsolation>['verify']>>;
      try {
        isolation = createParserIsolation(options.isolation);
        verification = await inStage(options.signals, { ...info, stage: 'validation' }, () =>
          isolation.verify(signal),
        );
      } catch {
        return finish('unavailable', 'isolation-unavailable');
      }
      if (signal.aborted) return finish('cancelled', 'cancelled');
      if (!verification.verified) return finish('unavailable', 'isolation-unavailable');
      const probe =
        'export function parse(input: {fixtureId:string;body:string}): unknown {return input.body;}';
      const compilation = await inStage(options.signals, { ...info, stage: 'validation' }, () =>
        isolation.compile(
          { language: 'erasable-typescript-module', code: probe, sha256: digest(probe) },
          options.compilerDirectory,
          signal,
        ),
      );
      state.preflightHash = await options.store.put(canonical({ verification, compilation }));
      if (signal.aborted) return finish('cancelled', 'cancelled');
      if (compilation.status !== 'passed') return finish('unavailable', 'compiler-unavailable');
      if (!valid()) return finish('blocked', 'authorization-expired');
      if (signal.aborted) return finish('cancelled', 'cancelled');

      let rawResponseHash: string | null = null,
        rawResponseBody: string | null = null,
        evidenceRecorded = true,
        selectedCandidate: string | null = null,
        malformedRetries = 0;
      const receipts: Parameters<typeof retainCandidate>[1]['attempts'] = [];
      const adapter = createOpenRouterAdapter({
        apiKey: options.apiKey,
        signals: options.signals,
        incidentId: options.incidentId,
        gate: {
          async authorize(identity) {
            if (!valid() || signal.aborted)
              throw new BudgetDenied('Authorization expired/cancelled');
            const receipt = await gate.authorize(identity);
            return {
              ...receipt,
              dispatchNotAfter: dispatchDeadline(receipt.dispatchNotAfter, request.validUntil),
            };
          },
          settle: (result) => gate.settle(result),
        },
        maxConcurrent: 1,
        ...(options.fetcher ? { fetcher: options.fetcher } : {}),
        captureResponse: async (body) => {
          try {
            rawResponseBody = body;
            rawResponseHash = digest(body);
            await options.store.put(body);
          } catch {
            evidenceRecorded = false;
            throw new Error('Response evidence unavailable');
          }
        },
      });
      try {
        for (let attempt = 1; attempt <= request.maxAttempts; attempt++) {
          if (signal.aborted) return finish('cancelled', 'cancelled');
          rawResponseHash = null;
          rawResponseBody = null;
          let result: AttemptResult<z.infer<typeof ModelParserResponseSchema>>;
          try {
            result = await inStage(options.signals, { ...info, stage: 'generation' }, () =>
              adapter.attempt({
                attemptId: `${request.runId}:attempt:${attempt}`,
                workId: request.runId,
                operation: request.operation,
                promptVersion: request.promptVersion,
                ...prepared.request,
                settings: request.settings,
                output: {
                  kind: 'json',
                  name: 'parser_candidate',
                  schema: ModelParserResponseSchema,
                },
                signal,
              }),
            );
          } catch (error) {
            if (signal.aborted) return finish('cancelled', 'cancelled');
            if (!valid()) return finish('blocked', 'authorization-expired');
            if (error instanceof BudgetDenied) return finish('blocked', 'budget-denied');
            try {
              let ledgerHash: string | null = null;
              try {
                ledgerHash = await options.store.put(await readFile(gate.ledgerPath));
              } catch {}
              state.attemptHashes.push(
                await options.store.put(
                  canonical({
                    schemaVersion: 1,
                    kind: 'reservation-unresolved',
                    attemptId: `${request.runId}:attempt:${attempt}`,
                    ledgerHash,
                  }),
                ),
              );
            } catch {}
            return finish('accounting-hold', 'accounting-unrecorded');
          }
          const rawOutput = result.text ?? '';
          let ledgerHash: string;
          try {
            const outputHash = await options.store.put(rawOutput);
            state.attemptHashes.push(
              await options.store.put(
                canonical({
                  schemaVersion: 1,
                  kind: 'generation-attempt',
                  result,
                  rawResponseHash,
                  responseFallbackText:
                    result.responseEvidenceRecorded === false ? rawResponseBody : null,
                  rawOutputHash: outputHash,
                }),
              ),
            );
            ledgerHash = await options.store.put(await readFile(gate.ledgerPath));
          } catch {
            return finish('accounting-hold', 'storage-unavailable');
          }
          emitSignal(
            options.signals,
            { ...info, stage: 'generation' },
            {
              outcome: result.ok ? 'success' : result.charge === 'unknown' ? 'unknown' : 'failed',
              ...(result.charge === 'unknown' ? { error: 'accounting' as const } : {}),
            },
            {
              modelAttempts: 1,
              inputTokens: Number(result.metadata.usage?.prompt_tokens ?? 0),
              outputTokens: Number(result.metadata.usage?.completion_tokens ?? 0),
              knownCostUsd: result.metadata.costUsd ?? 0,
              unknownHolds: result.charge === 'unknown' ? 1 : 0,
            },
          );
          if (
            !result.settlementRecorded ||
            !evidenceRecorded ||
            result.responseEvidenceRecorded === false
          )
            return finish('accounting-hold', 'accounting-unrecorded');
          let reservation;
          try {
            const ledger = await readBudgetLedger(gate.ledgerPath);
            reservation = ledger?.attempts.find((a) => a.id === result.reservationId);
            if (!reservation) throw new Error();
          } catch {
            return finish('accounting-hold', 'accounting-unrecorded');
          }
          receipts.push({
            attemptId: result.identity.attemptId,
            reservationId: result.reservationId,
            generationId: result.metadata.generationId,
            responseModel: result.metadata.responseModel,
            provider: result.metadata.actualProvider,
            promptHash: result.identity.promptHash,
            settingsHash: result.identity.settingsHash,
            charge: result.charge,
            costNanoUsd: reservation.knownNanoUsd,
            usage: z.json().parse(result.metadata.usage),
            ledgerHash,
          });
          try {
            const candidateHash = await retainCandidate(options.store, {
              version: `${request.runId.slice(4, 60)}-${attempt}`,
              envelopeHash: prepared.envelopeHash,
              origin: request.mode === 'offline-simulation' ? 'synthetic' : 'model-output',
              rawOutput,
              artifact:
                result.ok && parserResponseRouteApproved(result.metadata, request.settings)
                  ? extractModelArtifact(rawOutput)
                  : null,
              attempts: [...receipts],
              createdAt: now(),
            });
            state.candidateHashes.push(candidateHash);
            if (result.ok && parserResponseRouteApproved(result.metadata, request.settings))
              selectedCandidate = candidateHash;
          } catch {
            return finish('accounting-hold', 'accounting-unrecorded');
          }
          if (result.ok && !parserResponseRouteApproved(result.metadata, request.settings))
            return finish('rejected', 'route-rejected');
          if (result.error === 'authorization-expired')
            return finish('blocked', 'authorization-expired');
          if (result.charge === 'unknown') return finish('accounting-hold', 'charge-unknown');
          if (result.ok) break;
          if (signal.aborted || result.error === 'cancelled')
            return finish('cancelled', 'cancelled');
          if (attempt === request.maxAttempts) break;
          let delay = 0;
          if (result.error === 'invalid-json' || result.error === 'invalid-output') {
            if (malformedRetries++ >= 1) break;
          } else if (
            ['rate-limit', 'timeout', 'transport'].includes(result.error ?? '') ||
            (result.error === 'http' &&
              [408, 429, 500, 502, 503, 504].includes(result.metadata.statusCode ?? 0))
          ) {
            const header = result.metadata.retryAfter,
              seconds =
                header !== null && /^\d+(?:\.\d+)?$/.test(header) ? Number(header) * 1000 : NaN,
              date = header === null ? NaN : Date.parse(header) - Date.parse(now());
            delay = Math.max(
              0,
              Number.isFinite(seconds)
                ? seconds
                : Number.isFinite(date)
                  ? date
                  : 250 * 2 ** (attempt - 1),
            );
            if (delay > request.maxDelayMs) break;
          } else break;
          if (delay > 0) await wait(delay, signal);
        }
      } finally {
        /* whole-operation timer remains active through replay */
      }
      if (!selectedCandidate) return finish('rejected', 'attempts-exhausted');
      if (signal.aborted) return finish('cancelled', 'cancelled');
      const replayHash = await inStage(options.signals, { ...info, stage: 'validation' }, () =>
        replayCandidate(options.store, {
          candidateHash: selectedCandidate!,
          approvedSuiteHash: request.suiteHash,
          compilerDirectory: options.compilerDirectory,
          ...(options.isolation ? { isolation: options.isolation } : {}),
          output,
          now,
          signal,
        }),
      );
      state.replayHashes.push(replayHash);
      const replay = await options.store.load(replayHash, ReplaySchema);
      return finish(
        signal.aborted
          ? 'cancelled'
          : replay.outcome === 'passed'
            ? 'ready-for-review'
            : replay.outcome === 'unavailable'
              ? 'unavailable'
              : 'rejected',
        signal.aborted
          ? 'cancelled'
          : replay.outcome === 'passed'
            ? 'ready-for-review'
            : 'candidate-rejected',
      );
    },
    (result) => ({
      outcome:
        result.report.status === 'ready-for-review'
          ? 'success'
          : result.report.status === 'cancelled'
            ? 'cancelled'
            : result.report.status === 'accounting-hold'
              ? 'unknown'
              : result.report.status === 'triaged'
                ? 'pending'
                : 'failed',
      captureHashes: investigation.evidenceHashes.slice(0, 16),
    }),
  )
    .catch(() =>
      finish(
        signal.aborted ? 'cancelled' : 'accounting-hold',
        signal.aborted ? 'cancelled' : 'storage-unavailable',
      ),
    )
    .finally(() => clearTimeout(operationTimer));
}
async function wait(milliseconds: number, signal: AbortSignal) {
  if (signal.aborted) return;
  await new Promise<void>((resolve) => {
    const end = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', end);
      resolve();
    };
    const timer = setTimeout(end, milliseconds);
    signal.addEventListener('abort', end, { once: true });
  });
}
