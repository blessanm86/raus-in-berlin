import { randomUUID, createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { resolve, dirname, basename, relative, isAbsolute } from 'node:path';
import { z } from 'zod';
import {
  CollectionReportSchema,
  CollectionScopeSchema,
  ProviderRegistrySchema,
  ProviderResultSchema,
  SourceOccurrenceSchema,
  RevisionSchema,
  RunIdSchema,
  VenueIdSchema,
  LocalDateSchema,
  type ProviderRegistry,
  type ProviderAdapter,
  type ProviderResult,
  type CollectionReport,
  type CollectionScope,
  type SourceOutcome,
  type Classification,
  type SourceOccurrence,
} from '@raus-in-berlin/events';
import {
  MasterSchema,
  MasterUnknownMetadata,
  stableJson,
  summarizeRun,
  withMasterWriter,
  type Master,
  type LoadedMaster,
  type MasterWriter,
} from '../storage/master.js';
import { readMaster } from '../storage/recovery.js';
import { emptyIdentityState } from '../events/identity.js';
import { emptyLifecycleState } from '../events/lifecycle-state.js';
import { prepareReconciliation, proposeReconciliation } from '../events/reconcile.js';
import {
  SourceRuntimePolicySchema,
  sourceRuntimePolicy,
  type SourceRuntimePolicy,
} from '../sources/runtime-policy.js';
import {
  SourceTransport,
  SourceError,
  type Capture,
  type RedirectCounts,
} from '../sources/transport.js';
import {
  createSonnetClassificationService,
  SONNET_CLASSIFICATION_VERSION,
  SONNET_MODEL,
} from '../events/classification/sonnet.js';
import { prepareClassificationInput } from '../events/classification/cache.js';
import { createDurableAttemptGate, type PricingPolicy } from '../models/budget.js';
import type { ModelSettings } from '../models/openrouter.js';
import {
  beginStage,
  endStage,
  inStage,
  inStageSync,
  emitSignal,
  signalCode,
  withinOnce,
  readCorrelation,
  type CollectionSignals,
  type ProviderSignals,
  type StageHandle,
} from '../observability/signals.js';
import {
  writeDetailedReport,
  readDetailedCollection,
  CollectionSummarySchema,
  type SourceRedirectObservation,
} from './report.js';
import {
  advanceUpcomingCountReference,
  baselineReviewWindowMs,
  baselineScopeKey,
  recoverUpcomingCountReference,
  reviewBaseline,
} from './baseline-review.js';
import { GeneratedTransitionIsolationError } from '../maintenance/hosted-transition.js';
import { LegacyBrokerError } from '../maintenance/legacy-provider-wire.js';
const BaselineApprovalSchema = z.strictObject({
  providerId: ProviderResultSchema.shape.providerId,
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  note: z.string().trim().min(1).max(500),
});
export const CollectRequestSchema = z
  .strictObject({
    venueIds: z.array(VenueIdSchema).default([]),
    from: LocalDateSchema.optional(),
    to: LocalDateSchema.optional(),
    allPublished: z.boolean().default(false),
    dryRun: z.boolean().default(false),
    sourceMaxRequests: SourceRuntimePolicySchema.shape.maxRequests.optional(),
    sourceRunTimeoutMs: SourceRuntimePolicySchema.shape.runTimeoutMs.optional(),
    baselineApproval: BaselineApprovalSchema.optional(),
  })
  .refine((r) => !r.from || !r.to || r.from <= r.to, 'Calendar bounds must be ordered')
  .refine(
    (r) => !r.allPublished || (!r.from && !r.to),
    'All-published scope cannot be combined with date bounds',
  )
  .refine(
    (r) => !r.baselineApproval || (!r.dryRun && r.venueIds.length === 1),
    'Baseline approval requires one explicit venue and a real commit',
  );
export type CollectRequest = z.input<typeof CollectRequestSchema>;
export interface ProviderRuntime {
  transport: Pick<SourceTransport, 'get'>;
  clock: () => string;
  referenceTime?: string;
  telemetry?: ProviderSignals;
  signal?: AbortSignal;
  previous?: SourceOutcome;
  previousSources?: ReadonlyMap<string, SourceOutcome>;
}
export interface CollectPaths {
  masterPath: string;
  reportDirectory: string;
  captureDirectory: string;
  ledgerDirectory: string;
}
export interface CollectionHookEvent {
  type: 'run-start' | 'provider-start' | 'provider-finish' | 'master-committed' | 'run-finish';
  runId: string;
  providerId?: string;
  outcome?: string;
}
export interface CollectServices {
  registry: ProviderRegistry;
  adapters: Readonly<Record<string, ProviderAdapter<ProviderRuntime>>>;
  paths: CollectPaths;
  /** Exclude retired venues from live runs without changing checkpoint authority. */
  retiredVenueIds?: ReadonlySet<string>;
  /** Trusted startup diagnosis, before any generated transition runs. Keep these providers in the registry. */
  providerRuntimeFailures?: Partial<
    Record<
      string,
      | 'generated-engine-mismatch'
      | 'generated-runtime-mismatch'
      | 'generated-runtime-host-unsupported'
      | 'generated-runtime-image-unavailable'
    >
  >;
  clock: () => string;
  allocateRunId?: () => string;
  signal?: AbortSignal;
  /** Offline callers only. Capture ownership in memory, never in the report. */
  captureReplayInputs?: boolean;
  /** Trusted runtime factory must enforce the frozen configured sourceRuntime policy across this invocation. */
  createRuntime?: (context: {
    runId: string;
    scope: CollectionScope;
    registry: ProviderRegistry;
    dryRun: boolean;
    sourceRuntime: SourceRuntimePolicy;
  }) => Promise<ProviderRuntime> | ProviderRuntime;
  classification?: {
    settings: ModelSettings;
    language: string | null;
    apiKey?: string;
    pricing?: PricingPolicy[];
    contractAcceptance?: unknown;
    fetcher?: import('@openrouter/sdk/lib/http.js').Fetcher;
  };
  writeReport?: typeof writeDetailedReport;
  restoreReport?: (runId: string) => Promise<void>;
  telemetry?: CollectionSignals;
  onEvent?: (event: CollectionHookEvent) => void | Promise<void>;
}
const defaultSettings: ModelSettings = {
  model: SONNET_MODEL,
  allowedProviders: ['Anthropic'],
  reasoningEffort: 'medium',
  temperature: 0,
  maxOutputTokens: 3500,
  maxPromptBytes: 100000,
  maxResponseBytes: 100000,
  timeoutMs: 60000,
};
export const maxReplayRequestSlots = 32;
type ReplayRequest = {
  slot: number;
  providerId: string;
  sourceId: string | undefined;
  previous: SourceOutcome | null;
  capture?: Capture;
};
// The adapter receives a mutable capture; its edits must not change slot ownership.
const snapshotCapture = ({ sha256, bodyPath, provenancePath }: Capture): Capture => ({
  sha256,
  bodyPath,
  provenancePath,
});
export interface CollectResult {
  /** Validated configured ceilings; honoring them is the trusted injected runtime's responsibility. */
  sourceRuntime: SourceRuntimePolicy | null;
  /** Provider-local slots from the opt-in recorder; overflowing providers are omitted. */
  replayRequests?: ReplayRequest[];
  sourceRedirects?: SourceRedirectObservation[];
  failedRequests?: Map<
    string,
    Map<string, { url: string; httpStatus?: number; captureHash?: string }>
  >;
  /** Runner-only timings, kept separate from diagnostics that reports and the CLI serialize. */
  isolationSourceTimings?: Map<
    string,
    NonNullable<GeneratedTransitionIsolationError['sourceTiming']>
  >;
  telemetry?: { traceId: string; spanId: string };
  exitCode: 0 | 1 | 2;
  commitOutcome: 'not-attempted' | 'committed' | 'not-committed' | 'unknown';
  runId: string | null;
  committed: boolean;
  dryRun: boolean;
  reportPath: string | null;
  master: Master | null;
  collection: CollectionReport | null;
  /** Exact fingerprint of a freshly proven pending review, not a committed result. */
  replacementBaselineFingerprint?: string;
  summary: z.infer<typeof CollectionSummarySchema>;
  diagnostics: {
    code: string;
    providerId?: string;
    occurrenceId?: string;
    isolationPhase?: GeneratedTransitionIsolationError['phase'];
    isolationReason?: GeneratedTransitionIsolationError['reason'];
  }[];
}
const digest = (value: unknown) => createHash('sha256').update(stableJson(value)).digest('hex');
function initialMaster(registry: ProviderRegistry): Master {
  return MasterSchema.parse({
    schemaVersion: 1,
    revision: 1,
    venues: registry.venues,
    locations: registry.locations,
    registry,
    sourceOccurrences: [],
    occurrences: [],
    revisions: [],
    runs: [],
    identity: emptyIdentityState(),
    lifecycle: emptyLifecycleState(),
  });
}
/** Callable controller. No CLI framework, global output streams, process exit or hidden credential discovery. */
export async function collect(
  rawRequest: CollectRequest,
  services: CollectServices,
): Promise<CollectResult> {
  const result: CollectResult = {
    sourceRuntime: null,
    exitCode: 1,
    commitOutcome: 'not-attempted',
    runId: null,
    committed: false,
    dryRun: false,
    reportPath: null,
    master: null,
    collection: null,
    summary: {
      requestedProviders: [],
      accepted: 0,
      rejected: 0,
      additions: 0,
      updates: 0,
      missing: 0,
      stale: 0,
      identityReviews: 0,
      classificationPending: 0,
      classificationUnknown: 0,
      accountingPending: 0,
      modelNeeded: 0,
      knownCoverageGaps: [],
    },
    diagnostics: [],
  };
  let runHandle: StageHandle | undefined;
  try {
    const request = CollectRequestSchema.parse(rawRequest);
    const sourceRuntime = sourceRuntimePolicy(request);
    result.sourceRuntime = sourceRuntime;
    if (!request.dryRun && services.captureReplayInputs) result.replayRequests = [];
    // Snapshot caller-owned configuration before the first await. Runtime objects/functions remain explicit injected services.
    services = {
      ...services,
      paths: { ...services.paths },
      adapters: { ...services.adapters },
      providerRuntimeFailures: { ...services.providerRuntimeFailures },
      ...(services.classification
        ? {
            classification: {
              ...services.classification,
              settings: structuredClone(services.classification.settings),
              ...(services.classification.pricing
                ? { pricing: structuredClone(services.classification.pricing) }
                : {}),
              ...(services.classification.contractAcceptance
                ? {
                    contractAcceptance: structuredClone(services.classification.contractAcceptance),
                  }
                : {}),
            },
          }
        : {}),
    };
    const registry = ProviderRegistrySchema.parse(services.registry);
    const known = new Set(registry.venues.map((v) => v.id));
    if (request.venueIds.some((id) => !known.has(id))) throw new Error('Unknown configured venue');
    const venueIds = new Set(request.venueIds);
    const selected = registry.providers.filter(
      (p) =>
        !services.retiredVenueIds?.has(p.venueId) &&
        (venueIds.size
          ? venueIds.has(p.venueId)
          : p.state === 'enabled' &&
            registry.venues.some((v) => v.id === p.venueId && v.state === 'enabled')),
    );
    for (const id of venueIds)
      if (!selected.some((p) => p.venueId === id))
        throw new Error('Requested venue has no configured provider');
    if (
      request.baselineApproval &&
      !selected.some((p) => p.id === request.baselineApproval!.providerId)
    )
      throw new Error('Approval provider is not selected');
    result.dryRun = request.dryRun;
    result.summary.requestedProviders = selected.map((p) => p.id);
    result.summary.knownCoverageGaps = registry.venues
      .filter(
        (v) =>
          !services.retiredVenueIds?.has(v.id) &&
          !registry.providers.some(
            (p) => p.venueId === v.id && p.state === 'enabled' && v.state === 'enabled',
          ),
      )
      .map((v) => v.id);
    if (selected.length === 0) {
      result.exitCode = 2;
      result.diagnostics.push({ code: 'no-enabled-providers' });
      return result;
    }
    await validatePaths(services.paths);
    const startedAt = services.clock();
    const berlinDay = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Europe/Berlin',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(startedAt));
    const scope = CollectionScopeSchema.parse(
      request.allPublished
        ? { kind: 'all-published' }
        : request.from || request.to
          ? { kind: 'date-bounded', from: request.from ?? null, to: request.to ?? null }
          : { kind: 'date-bounded', from: berlinDay, to: null },
    );
    const runId = RunIdSchema.parse((services.allocateRunId ?? (() => `run:${randomUUID()}`))());
    result.runId = runId;
    runHandle = beginStage(services.telemetry, { stage: 'run', runId });
    const hook = async (event: Omit<CollectionHookEvent, 'runId'>) => {
      try {
        await observeBounded(() => services.onEvent?.({ runId, ...event }));
      } catch {
        result.diagnostics.push({ code: 'observer-failed' });
      }
    };
    async function execute(loaded: LoadedMaster, writer?: MasterWriter) {
      const correlation = readCorrelation(services.telemetry);
      if (correlation) result.telemetry = correlation;
      const previous = loaded.master ?? initialMaster(registry);
      if (stableJson(previous.registry) !== stableJson(registry))
        throw new Error('Registry migration required');
      await hook({ type: 'run-start' });
      const enabled = selected.filter(
        (p) =>
          p.state === 'enabled' &&
          registry.venues.some((v) => v.id === p.venueId && v.state === 'enabled') &&
          services.adapters[p.id],
      );
      const hosts = [
        ...new Set(
          registry.sources
            .filter((s) => enabled.some((p) => p.sourceIds.includes(s.id)))
            .flatMap((s) => s.allowedHosts),
        ),
      ];
      const createdRuntime =
        enabled.length === 0
          ? null
          : services.createRuntime
            ? await services.createRuntime(
                Object.freeze({ runId, scope, registry, dryRun: request.dryRun, sourceRuntime }),
              )
            : {
                transport: new SourceTransport({
                  runId,
                  allowedHosts: hosts,
                  captureRoot: services.paths.captureDirectory,
                  ...sourceRuntime,
                }),
                clock: services.clock,
                ...(services.signal ? { signal: services.signal } : {}),
              };
      const runtime = createdRuntime
        ? { ...createdRuntime, clock: services.clock, referenceTime: startedAt }
        : null;
      const sourceRedirects: SourceRedirectObservation[] = [];
      const rejectedCandidates: { providerId: string; observation: SourceOccurrence }[] = [];
      const rejected = (id: string, code: string): ProviderResult =>
        ProviderResultSchema.parse({
          schemaVersion: 1,
          providerId: id,
          runId,
          requestedScope: scope,
          startedAt,
          finishedAt: services.clock(),
          disposition: 'quarantined',
          health: 'failed',
          sources: [],
          acceptedPartitions: [],
          reasons: [{ code, message: code, evidence: [] }],
        });
      const results: ProviderResult[] = [];
      const history = [...previous.runs].reverse();
      const scopeKey = baselineScopeKey(scope, startedAt);
      const upcomingFrom =
        scopeKey === 'upcoming' && scope.kind === 'date-bounded' ? scope.from : null;
      const countReferences = new Map(
        registry.providers.map((p) => [
          p.id,
          new Map(
            (previous.upcomingCountReferences ?? [])
              .filter((ref) => ref.providerId === p.id)
              .map((ref) => [ref.sourceId as string, ref]),
          ),
        ]),
      );
      const countReferenceDateLimit = (providerId: string) => {
        const code = 'count-reference-date-limit';
        if (!result.diagnostics.some((d) => d.code === code && d.providerId === providerId))
          result.diagnostics.push({ code, providerId });
      };
      const manualCountSources = new Map<string, Set<string>>();
      const reports = new Map<string, CollectionReport>();
      const readReport = async (run: Master['runs'][number]) => {
        const cached = reports.get(run.runId);
        if (cached) return cached;
        await services.restoreReport?.(run.runId);
        const full = await readDetailedCollection(services.paths.reportDirectory, run.runId);
        if (stableJson(summarizeRun(full)) !== stableJson(run))
          throw new Error('Detailed report does not match durable summary');
        reports.set(run.runId, full);
        return full;
      };
      for (const provider of selected) {
        // Overflow disqualifies this provider's evidence, not the other providers' slots.
        let providerReplay: ReplayRequest[] | undefined = result.replayRequests && [];
        const redirectCounts = new Map<string, Partial<RedirectCounts>>();
        const failedRequests = new Map<
          string,
          { url: string; httpStatus?: number; captureHash?: string }
        >();
        const responseStatuses = new Map<string, number>();
        await hook({ type: 'provider-start', providerId: provider.id });
        const providerStage = {
          stage: 'provider' as const,
          runId,
          providerId: provider.id,
          adapterVersions: registry.sources
            .filter((source) => provider.sourceIds.includes(source.id))
            .map((source) => source.adapterVersion),
        };
        const value = await inStage(
          services.telemetry,
          providerStage,
          async () => {
            let value: ProviderResult;
            const adapter = services.adapters[provider.id];
            const runtimeFailure = services.providerRuntimeFailures?.[provider.id];
            if (runtimeFailure) value = rejected(provider.id, runtimeFailure);
            else if (!adapter || !runtime || !enabled.some((p) => p.id === provider.id))
              value = {
                ...rejected(provider.id, 'provider-blocked-or-unimplemented'),
                disposition: 'blocked',
                health: 'blocked',
              };
            else {
              let raw: unknown;
              try {
                if (stableJson(adapter.definition) !== stableJson(provider))
                  throw new Error('Adapter definition mismatch');
                const refs = countReferences.get(provider.id)!;
                const previousSources = new Map<string, SourceOutcome>();
                const reviewBaselines = new Map<string, SourceOutcome>();
                const lastAttempt = history.find((r) =>
                  r.results.some((p) => p.providerId === provider.id),
                );
                for (const sourceId of provider.sourceIds) {
                  if (upcomingFrom !== null && !refs.has(sourceId)) {
                    const recovered = await recoverUpcomingCountReference(
                      { runs: history, readReport },
                      provider.id,
                      sourceId,
                      upcomingFrom,
                      countReferenceDateLimit,
                    );
                    if (recovered) refs.set(sourceId, recovered);
                  }
                  const version = registry.sources.find((s) => s.id === sourceId)?.adapterVersion;
                  const priorRun = history.find((r) =>
                    r.results.some(
                      (p) =>
                        p.providerId === provider.id &&
                        p.disposition === 'accepted' &&
                        p.sources.some(
                          (s) =>
                            s.sourceId === sourceId &&
                            s.adapterVersion === version &&
                            (stableJson(s.requestedScope) === stableJson(scope) ||
                              (scopeKey === 'upcoming' &&
                                baselineScopeKey(s.requestedScope, r.startedAt) === scopeKey &&
                                Date.parse(startedAt) - Date.parse(r.finishedAt) <
                                  baselineReviewWindowMs)),
                        ),
                    ),
                  );
                  if (!priorRun) continue;
                  try {
                    const full = await readReport(priorRun);
                    const outcome = full.results
                      .find((p) => p.providerId === provider.id && p.disposition === 'accepted')
                      ?.sources.find((s) => s.sourceId === sourceId);
                    if (!outcome) throw new Error('Missing scoped source baseline');
                    reviewBaselines.set(sourceId, outcome);
                    // Preserve the adapter's existing exact-scope runtime contract.
                    if (stableJson(outcome.requestedScope) === stableJson(scope))
                      previousSources.set(sourceId, outcome);
                  } catch {
                    result.diagnostics.push({
                      code: 'source-baseline-unavailable',
                      providerId: provider.id,
                    });
                    throw new Error('Prior accepted source baseline unavailable');
                  }
                }
                const sourceContext =
                  provider.sourceIds.length === 1
                    ? registry.sources.find((s) => s.id === provider.sourceIds[0])
                    : undefined;
                const info = {
                  runId,
                  providerId: provider.id,
                  ...(sourceContext
                    ? { sourceId: sourceContext.id, adapterVersion: sourceContext.adapterVersion }
                    : {}),
                };
                const providerSignals: ProviderSignals = {
                  stageSync: (stage, action, source) =>
                    inStageSync(services.telemetry, { ...info, stage, ...source }, action),
                  stage: (stage, action, source) =>
                    inStage(services.telemetry, { ...info, stage, ...source }, action),
                  signal: (stage, outcome, counts, source) =>
                    emitSignal(services.telemetry, { ...info, stage, ...source }, outcome, counts),
                };
                // Preserve exactly what the adapter was given, including explicit absence.
                const replayPrevious = providerReplay && structuredClone(previousSources);
                const transport: ProviderRuntime['transport'] = {
                  get: async (url, signal, budget, representation) =>
                    inStage(services.telemetry, { ...info, stage: 'fetch' }, async () => {
                      const sourceId = budget?.sourceId ?? sourceContext?.id;
                      let replay: ReplayRequest | undefined;
                      if (providerReplay) {
                        if (providerReplay.length === maxReplayRequestSlots)
                          providerReplay = undefined;
                        else {
                          replay = {
                            slot: providerReplay.length,
                            providerId: provider.id,
                            sourceId,
                            previous: (sourceId && replayPrevious?.get(sourceId)) || null,
                          };
                          providerReplay.push(replay);
                        }
                      }
                      let counts =
                        sourceId === undefined ? undefined : redirectCounts.get(sourceId);
                      if (sourceId !== undefined && !counts)
                        redirectCounts.set(sourceId, (counts = {}));
                      try {
                        const fetched = await runtime.transport.get(
                          url,
                          signal,
                          budget,
                          representation,
                          counts,
                        );
                        if (replay) replay.capture = snapshotCapture(fetched.capture);
                        responseStatuses.set(
                          `${sourceId}:${fetched.url}:${fetched.capture.sha256}`,
                          fetched.status,
                        );
                        emitSignal(
                          services.telemetry,
                          { ...info, stage: 'fetch' },
                          { outcome: 'success', captureHashes: [fetched.capture.sha256] },
                        );
                        return fetched;
                      } catch (error) {
                        if (
                          replay &&
                          error instanceof SourceError &&
                          error.code === 'http' &&
                          error.capture
                        )
                          replay.capture = snapshotCapture(error.capture);
                        if (
                          sourceId &&
                          provider.sourceIds.some((id) => id === sourceId) &&
                          !failedRequests.has(sourceId) &&
                          error instanceof SourceError &&
                          error.code !== 'policy'
                        )
                          failedRequests.set(sourceId, {
                            url,
                            ...(error.status !== undefined ? { httpStatus: error.status } : {}),
                            ...(error.capture ? { captureHash: error.capture.sha256 } : {}),
                          });
                        emitSignal(
                          services.telemetry,
                          { ...info, stage: 'fetch' },
                          {
                            outcome: services.signal?.aborted ? 'cancelled' : 'failed',
                            error: 'source',
                            ...(error instanceof SourceError
                              ? {
                                  ...(signalCode(`transport-${error.code}`)
                                    ? { code: signalCode(`transport-${error.code}`)! }
                                    : {}),
                                  ...(error.capture
                                    ? { captureHashes: [error.capture.sha256] }
                                    : {}),
                                }
                              : {}),
                          },
                        );
                        throw error;
                      }
                    }),
                };
                raw = await inStage(
                  services.telemetry,
                  { ...info, stage: 'discovery' },
                  () =>
                    adapter.collect(
                      { runId, scope },
                      {
                        ...runtime,
                        transport,
                        telemetry: providerSignals,
                        previousSources,
                        ...(provider.sourceIds.length === 1 &&
                        previousSources.has(provider.sourceIds[0]!)
                          ? { previous: previousSources.get(provider.sourceIds[0]!)! }
                          : {}),
                      },
                    ),
                  (value) => ({
                    outcome: services.signal?.aborted
                      ? 'cancelled'
                      : value.disposition === 'accepted'
                        ? 'success'
                        : 'partial',
                  }),
                );
                value = await inStage(
                  services.telemetry,
                  { stage: 'validation', runId, providerId: provider.id },
                  () => ProviderResultSchema.parse(raw),
                );
                if (
                  value.providerId !== provider.id ||
                  value.runId !== runId ||
                  stableJson(value.requestedScope) !== stableJson(scope)
                )
                  throw new Error('Provider request mismatch');
                CollectionReportSchema.parse({
                  schemaVersion: 1,
                  runId,
                  startedAt,
                  finishedAt: services.clock(),
                  registry,
                  results: [value],
                });
                // Only core can attest to an accepted review or supply a repeat key.
                if (
                  value.reasons.some((d) => d.code === 'baseline-review') ||
                  value.sources.some((s) =>
                    s.diagnostics.some((d) => d.code.startsWith('baseline-review-')),
                  )
                )
                  throw new Error('Reserved baseline review diagnostic');
                const manual = new Set<string>();
                manualCountSources.set(provider.id, manual);
                if (!services.signal?.aborted)
                  value = await reviewBaseline({
                    provider,
                    candidate: value,
                    baselines: reviewBaselines,
                    startedAt,
                    history: { runs: history, readReport },
                    countReferences: refs,
                    onManualCountAcceptance: (id) => manual.add(id),
                    ...(lastAttempt
                      ? {
                          prior: {
                            result: lastAttempt.results.find((p) => p.providerId === provider.id)!,
                            finishedAt: lastAttempt.finishedAt,
                          },
                        }
                      : {}),
                    ...(request.baselineApproval?.providerId === provider.id
                      ? { approval: request.baselineApproval }
                      : {}),
                    validate: (candidate) => {
                      const proposal = proposeReconciliation({
                        master: previous,
                        report: {
                          schemaVersion: 1,
                          runId,
                          startedAt,
                          finishedAt: services.clock(),
                          registry,
                          results: [candidate],
                        },
                      });
                      if (proposal.identity.quarantined.length)
                        throw new Error('Baseline candidate has unresolved identities');
                    },
                  });
              } catch (error) {
                if (error instanceof GeneratedTransitionIsolationError) {
                  // A close deadline discards this venue's result. Failed cleanup still stops the run.
                  const venueScoped =
                    error.venueScoped ||
                    (error.phase === 'close' &&
                      (error.reason === 'source-timeout' || error.reason === 'timeout'));
                  const code = venueScoped
                    ? `generated-transition-venue-rejected-${error.reason}`
                    : error.message;
                  result.diagnostics.push({
                    code,
                    providerId: provider.id,
                    isolationPhase: error.phase,
                    isolationReason: error.reason,
                  });
                  if (!venueScoped) throw error;
                  if (error.sourceTiming)
                    (result.isolationSourceTimings ??= new Map()).set(
                      provider.id,
                      error.sourceTiming,
                    );
                  return rejected(provider.id, code);
                }
                // Retain well-shaped candidates separately; raw exception strings/invalid opaque payloads may contain secrets.
                if (
                  raw &&
                  typeof raw === 'object' &&
                  'sources' in raw &&
                  Array.isArray(raw.sources)
                )
                  for (const source of raw.sources)
                    if (
                      source &&
                      typeof source === 'object' &&
                      'observations' in source &&
                      Array.isArray(source.observations)
                    )
                      for (const observation of source.observations) {
                        const candidate = SourceOccurrenceSchema.safeParse(observation);
                        if (candidate.success)
                          rejectedCandidates.push({
                            providerId: provider.id,
                            observation: candidate.data,
                          });
                      }
                // The host broker constructs these errors locally; guest frames are data.
                const code =
                  error instanceof LegacyBrokerError &&
                  (error.code === 'isolation-unavailable' || error.code === 'cleanup-unconfirmed')
                    ? `legacy-provider-${error.code}`
                    : 'provider-output-rejected';
                value = rejected(provider.id, code);
              }
            }
            emitSignal(
              services.telemetry,
              providerStage,
              {
                outcome: value.disposition === 'accepted' ? 'success' : 'partial',
                ...(value.disposition === 'accepted' ? {} : { error: 'coverage' as const }),
              },
              {
                discovered: value.sources.reduce((n, s) => n + s.observations.length, 0),
                coverageAnomalies: value.disposition === 'accepted' ? 0 : 1,
              },
            );
            for (const source of value.sources)
              emitSignal(
                services.telemetry,
                {
                  stage: 'validation',
                  runId,
                  providerId: provider.id,
                  sourceId: source.sourceId,
                  adapterVersion: source.adapterVersion,
                },
                {
                  outcome:
                    source.status === 'success' && source.scopeComplete ? 'success' : 'partial',
                  captureHashes: source.scopeEvidence.map((e) => e.captureHash),
                  ...(source.scopeComplete ? {} : { error: 'coverage' as const }),
                },
              );
            for (const source of value.sources)
              for (const diagnostic of source.diagnostics) {
                const code = signalCode(diagnostic.code);
                if (code)
                  emitSignal(
                    services.telemetry,
                    {
                      stage: 'validation',
                      runId,
                      providerId: provider.id,
                      sourceId: source.sourceId,
                      adapterVersion: source.adapterVersion,
                    },
                    {
                      outcome: 'partial',
                      error: 'coverage',
                      code,
                      captureHashes: diagnostic.evidence.map((e) => e.captureHash),
                    },
                    { coverageAnomalies: 1 },
                  );
              }
            return value;
          },
          (value) => ({
            outcome: services.signal?.aborted
              ? 'cancelled'
              : value.disposition === 'accepted'
                ? 'success'
                : 'partial',
          }),
        );
        for (const sourceId of provider.sourceIds) {
          const { redirectHops, changedFinalUrls } = redirectCounts.get(sourceId) ?? {};
          if (redirectHops !== undefined && changedFinalUrls !== undefined)
            sourceRedirects.push({
              providerId: provider.id,
              sourceId,
              redirectHops,
              changedFinalUrls,
            });
        }
        if (value.disposition !== 'accepted') {
          // A parser rejection can have an HTTP success. Bind that status to the
          // diagnostic's captured URL and hash, never to the last response seen.
          const source = value.sources.find((row) => row.status !== 'success');
          const ref = source?.diagnostics[0]?.evidence.find(
            (row) => row.sourceId === source.sourceId && row.runId === runId,
          );
          if (ref) {
            const httpStatus = responseStatuses.get(
              `${ref.sourceId}:${ref.url}:${ref.captureHash}`,
            );
            if (httpStatus !== undefined)
              failedRequests.set(ref.sourceId, {
                url: ref.url,
                httpStatus,
                captureHash: ref.captureHash,
              });
          }
          if (failedRequests.size)
            (result.failedRequests ??= new Map()).set(provider.id, failedRequests);
        }
        if (value.disposition === 'quarantined' && providerReplay?.some((r) => r.capture))
          result.replayRequests?.push(...providerReplay);
        results.push(value);
        await hook({
          type: 'provider-finish',
          providerId: provider.id,
          outcome: value.disposition,
        });
      }
      const report: CollectionReport = CollectionReportSchema.parse({
        schemaVersion: 1,
        runId,
        startedAt,
        finishedAt: services.clock(),
        registry,
        results,
      });
      const proposal = await inStage(services.telemetry, { stage: 'reconciliation', runId }, () => {
        const propose = prepareReconciliation(previous);
        const sourceIds = selected.flatMap((provider) => provider.sourceIds);
        // Shared sources and linked identities can let one provider change another provider's
        // reconciliation. Keep prefix isolation there so a later result cannot mask or move a fault.
        const independent =
          new Set(sourceIds).size === sourceIds.length &&
          previous.identity.claims.length === 0 &&
          previous.identity.overrides.every((override) => override.kind === 'alias') &&
          previous.occurrences.every((occurrence) => occurrence.sourceOccurrenceIds.length === 1);
        let combined: ReturnType<typeof propose> | undefined;
        if (independent) {
          try {
            // This validates the same combined proposal that would otherwise be committed last.
            combined = propose({ report });
          } catch {
            // Retry in registry order so one invalid provider does not reject the run.
          }
        }
        if (!combined)
          report.results = inStageSync(
            services.telemetry,
            { stage: 'reconciliation-isolation', runId },
            () => {
              const checked: ProviderResult[] = [];
              for (const provider of report.results) {
                try {
                  propose({ report: { ...report, results: [...checked, provider] } });
                  checked.push(provider);
                } catch {
                  for (const source of provider.sources)
                    for (const observation of source.observations)
                      rejectedCandidates.push({ providerId: provider.providerId, observation });
                  checked.push(rejected(provider.providerId, 'provider-reconciliation-rejected'));
                  emitSignal(
                    services.telemetry,
                    { stage: 'validation', runId, providerId: provider.providerId },
                    {
                      outcome: 'failed',
                      error: 'validation',
                      code: 'provider-reconciliation-rejected',
                    },
                    { coverageAnomalies: 1 },
                  );
                }
              }
              return checked;
            },
          );
        if (request.baselineApproval) {
          const { providerId, fingerprint, note } = request.baselineApproval;
          const provider = report.results.find((p) => p.providerId === providerId);
          if (
            provider?.disposition !== 'accepted' ||
            !provider.sources.some((s) =>
              s.diagnostics.some(
                (d) => d.code === 'baseline-review-manually-accepted' && d.message === note,
              ),
            )
          ) {
            result.diagnostics.push({ code: 'baseline-approval-not-applied', providerId });
            // Only core can emit this provider reason, after proving the candidate passes normal acceptance.
            const replacement =
              provider?.disposition === 'quarantined' &&
              provider.reasons.find((d) => d.code === 'baseline-review')?.message;
            if (!services.signal?.aborted && replacement && replacement !== fingerprint)
              result.replacementBaselineFingerprint = replacement;
            return;
          }
        }
        return combined ?? propose({ report });
      });
      if (!proposal) return;
      let master = proposal.master;
      const classificationOptions = services.classification;
      const settings = classificationOptions?.settings ?? defaultSettings;
      const language = classificationOptions?.language ?? null;
      // Construction performs no ledger I/O. Dry-run never constructs even the gate.
      const durableGate =
        !request.dryRun && classificationOptions?.pricing?.length
          ? createDurableAttemptGate({
              ledgerDirectory: services.paths.ledgerDirectory,
              runId,
              purpose: 'classification',
              pricing: classificationOptions.pricing,
            })
          : undefined;
      const gate = durableGate
        ? {
            authorize: (identity: Parameters<typeof durableGate.authorize>[0]) =>
              inStage(services.telemetry, { stage: 'ledger', runId, operation: 'reserve' }, () =>
                durableGate.authorize(identity),
              ),
            settle: (receipt: Parameters<typeof durableGate.settle>[0]) =>
              inStage(services.telemetry, { stage: 'ledger', runId, operation: 'settle' }, () =>
                durableGate.settle(receipt),
              ),
          }
        : undefined;
      let classifier = createSonnetClassificationService({
        settings,
        clock: services.clock,
        maxConcurrent: 1,
        ...(classificationOptions?.apiKey ? { apiKey: classificationOptions.apiKey } : {}),
        ...(gate ? { gate } : {}),
        ...(classificationOptions?.contractAcceptance
          ? { contractAcceptance: classificationOptions.contractAcceptance }
          : {}),
        ...(classificationOptions?.fetcher ? { fetcher: classificationOptions.fetcher } : {}),
      });
      const pool = new Map<string, Classification>();
      for (const event of [
        ...previous.occurrences,
        ...previous.lifecycle.archive.map((a) => a.occurrence),
      ])
        if (event.classification?.validationState === 'validated')
          pool.set(event.classification.inputHash, event.classification);
      const inFlight = new Map<string, ReturnType<typeof classifier.classify>>();
      const classifications: {
        occurrenceId: string;
        status: string;
        unresolvedHeads: string[];
        modelNeeded: string[];
        diagnostics: { code: string; message: string }[];
        attemptIds: string[];
      }[] = [];
      const attempts = new Map<
        string,
        Omit<import('../models/openrouter.js').AttemptResult<unknown>, 'text' | 'value'>
      >();
      const relevantSources = new Set(selected.flatMap((p) => p.sourceIds));
      for (const occurrence of master.occurrences) {
        if (
          !occurrence.sourceOccurrenceIds.some((id) =>
            master.sourceOccurrences.some(
              (o) => o.id === id && relevantSources.has(o.identity.sourceId),
            ),
          )
        )
          continue;
        const inputHash = prepareClassificationInput(occurrence.facts, {
          language,
          promptVersion: SONNET_CLASSIFICATION_VERSION,
          modelSettings: settings,
        }).inputHash;
        let work = inFlight.get(inputHash);
        if (!work) {
          work = inStage(
            services.telemetry,
            { stage: 'classification', runId },
            () =>
              classifier.classify(occurrence.facts, {
                language,
                workId: occurrence.id,
                existing: pool.get(inputHash) ?? occurrence.classification,
                dryRun: request.dryRun,
                ...(services.signal ? { signal: services.signal } : {}),
              }),
            (classified) => ({
              outcome: classified.unresolvedHeads.length ? 'pending' : 'success',
            }),
          );
          inFlight.set(inputHash, work);
        }
        const classified = await work;
        if (classified.attempts.some((a) => !a.settlementRecorded)) {
          // A failed settlement is a run-wide stop, even for unrelated later semantic inputs.
          classifier = createSonnetClassificationService({
            settings,
            clock: services.clock,
            maxConcurrent: 1,
            ...(classificationOptions?.contractAcceptance
              ? { contractAcceptance: classificationOptions.contractAcceptance }
              : {}),
          });
          result.diagnostics.push({ code: 'classification-accounting-stop' });
        }
        if (classified.classification.validationState === 'validated')
          pool.set(inputHash, classified.classification);
        classifications.push({
          occurrenceId: occurrence.id,
          status: classified.status,
          unresolvedHeads: classified.unresolvedHeads,
          modelNeeded: classified.modelNeeded,
          diagnostics: classified.diagnostics,
          attemptIds: classified.attempts.map((a) => a.identity.attemptId),
        });
        for (const { text: _text, value: _value, ...attempt } of classified.attempts) {
          if (!attempts.has(attempt.identity.attemptId))
            emitSignal(
              services.telemetry,
              { stage: 'classification', runId },
              {
                outcome: attempt.ok ? 'success' : 'failed',
                ...(attempt.ok ? {} : { error: 'classification' as const }),
              },
              {
                modelAttempts: 1,
                ...(attempt.charge === 'known' && attempt.metadata.costUsd !== null
                  ? { knownCostUsd: attempt.metadata.costUsd }
                  : {}),
                unknownHolds: attempt.charge === 'unknown' ? 1 : 0,
                inputTokens:
                  typeof attempt.metadata.usage?.prompt_tokens === 'number'
                    ? attempt.metadata.usage.prompt_tokens
                    : 0,
                outputTokens:
                  typeof attempt.metadata.usage?.completion_tokens === 'number'
                    ? attempt.metadata.usage.completion_tokens
                    : 0,
              },
            );
          attempts.set(attempt.identity.attemptId, attempt);
        }
        for (const d of classified.diagnostics)
          result.diagnostics.push({ code: d.code, occurrenceId: occurrence.id });
        emitSignal(
          services.telemetry,
          { stage: 'classification', runId },
          { outcome: classified.unresolvedHeads.length ? 'pending' : 'success' },
          {
            pending: classified.classification.validationState === 'validated' ? 0 : 1,
            unknown: classified.unresolvedHeads.length ? 1 : 0,
            cacheHits: classified.status === 'cache' ? 1 : 0,
          },
        );
        if (classified.modelNeeded.length) result.summary.modelNeeded++;
        if (classified.classification.validationState !== 'validated')
          result.summary.classificationPending++;
        if (classified.unresolvedHeads.length) result.summary.classificationUnknown++;
        const before = occurrence.classification;
        const after = classified.classification;
        const semantic = (v: Classification | null) =>
          v === null ? null : { ...v, updatedAt: '' };
        if (stableJson(semantic(before)) !== stableJson(semantic(after))) {
          const evidence = occurrence.provenance.flatMap((p) => p.evidence);
          occurrence.classification = after;
          occurrence.revision++;
          occurrence.updatedAt = services.clock();
          master.revisions.push(
            RevisionSchema.parse({
              schemaVersion: 1,
              id: `revision:${randomUUID()}`,
              occurrenceId: occurrence.id,
              runId,
              revision: occurrence.revision,
              recordedAt: occurrence.updatedAt,
              changes: [{ field: 'classification', before, after, evidence }],
            }),
          );
        }
      }
      report.finishedAt = services.clock();
      if (upcomingFrom !== null)
        for (const provider of report.results)
          if (provider.disposition === 'accepted') {
            const refs = countReferences.get(provider.providerId)!;
            for (const source of provider.sources)
              refs.set(
                source.sourceId,
                advanceUpcomingCountReference(
                  provider.providerId,
                  source,
                  upcomingFrom,
                  refs.get(source.sourceId),
                  manualCountSources.get(provider.providerId)?.has(source.sourceId) ?? false,
                  countReferenceDateLimit,
                ),
              );
          }
      const upcomingCountReferences = [...countReferences.values()].flatMap((refs) => [
        ...refs.values(),
      ]);
      master = MasterSchema.parse({
        ...master,
        revision: loaded.master === null ? 1 : master.revision,
        runs: [...previous.runs, summarizeRun(report)],
        ...(upcomingCountReferences.length ? { upcomingCountReferences } : {}),
      });
      result.master = master;
      result.collection = report;
      if (sourceRedirects.length) result.sourceRedirects = sourceRedirects;
      result.summary.accepted = report.results.filter((p) => p.disposition === 'accepted').length;
      result.summary.rejected = report.results.length - result.summary.accepted;
      const previousEvents = new Map(previous.occurrences.map((o) => [o.id, o]));
      result.summary.additions = master.occurrences.filter((o) => !previousEvents.has(o.id)).length;
      result.summary.updates = master.occurrences.filter(
        (o) => previousEvents.has(o.id) && o.revision !== previousEvents.get(o.id)?.revision,
      ).length;
      result.summary.missing = master.occurrences.filter(
        (o) => o.freshness.state === 'missing',
      ).length;
      result.summary.stale = master.occurrences.filter((o) => o.freshness.state === 'stale').length;
      result.summary.identityReviews = proposal.identity.reviews.length;
      emitSignal(
        services.telemetry,
        { stage: 'reconciliation', runId },
        { outcome: 'success' },
        {
          missing: result.summary.missing,
          stale: result.summary.stale,
          accepted: report.results
            .filter((p) => p.disposition === 'accepted')
            .reduce(
              (n, p) => n + p.sources.reduce((count, s) => count + s.observations.length, 0),
              0,
            ),
          rejected:
            rejectedCandidates.length +
            report.results
              .filter((p) => p.disposition !== 'accepted')
              .reduce(
                (n, p) => n + p.sources.reduce((count, s) => count + s.observations.length, 0),
                0,
              ),
        },
      );
      result.summary.accountingPending = [...attempts.values()].filter(
        (a) => a.charge === 'unknown' || !a.settlementRecorded,
      ).length;
      result.exitCode =
        result.summary.accountingPending ||
        result.summary.rejected ||
        result.summary.classificationPending ||
        result.summary.classificationUnknown ||
        result.summary.identityReviews
          ? 2
          : 0;
      if (writer) {
        try {
          await inStage(services.telemetry, { stage: 'master', runId }, () =>
            writer.replace(loaded, master),
          );
          result.committed = true;
          result.commitOutcome = 'committed';
        } catch (error) {
          if (error instanceof MasterUnknownMetadata) result.diagnostics.push({ code: error.code });
          result.exitCode = 1;
          result.commitOutcome = 'unknown';
          try {
            const observed = await readMaster(services.paths.masterPath);
            result.committed = observed.hash === digest(master);
            result.commitOutcome = result.committed
              ? 'committed'
              : observed.hash === loaded.hash
                ? 'not-committed'
                : 'unknown';
            result.diagnostics.push({
              code: result.committed
                ? 'master-committed-durability-error'
                : 'master-commit-outcome-unknown',
            });
          } catch {
            result.diagnostics.push({ code: 'master-commit-outcome-unknown' });
          }
        }
        if (result.committed) await hook({ type: 'master-committed' });
      }
      if (!request.dryRun) {
        try {
          result.reportPath = await inStage(services.telemetry, { stage: 'report', runId }, () =>
            (services.writeReport ?? writeDetailedReport)(services.paths.reportDirectory, runId, {
              schemaVersion: 1,
              sourceRuntime,
              ...(result.sourceRedirects ? { sourceRedirects: result.sourceRedirects } : {}),
              committed: result.committed,
              commitOutcome: result.commitOutcome,
              diagnostics: result.diagnostics.map(
                ({ isolationPhase, isolationReason, ...diagnostic }) => diagnostic,
              ),
              ...(result.telemetry ? { telemetry: result.telemetry } : {}),
              collection: report,
              summary: result.summary,
              classifications,
              attempts: [...attempts.values()],
              retainedCandidates: proposal.retainedCandidates,
              quarantinedIdentities: proposal.identity.quarantined,
              rejectedCandidates,
              reconciliationDiagnostics: proposal.diagnostics,
            }),
          );
        } catch {
          result.exitCode = 1;
          result.diagnostics.push({
            code: result.committed
              ? 'supplementary-report-failed-master-committed'
              : 'supplementary-report-failed',
          });
        }
      }
      await hook({ type: 'run-finish', outcome: String(result.exitCode) });
    }
    await withinOnce(runHandle, async () => {
      if (request.dryRun) await execute(await readMaster(services.paths.masterPath));
      else
        await withMasterWriter(services.paths.masterPath, async (writer) =>
          execute(await writer.load(), writer),
        );
    });
  } catch (error) {
    result.exitCode = 1;
    if (error instanceof GeneratedTransitionIsolationError) {
      if (!result.diagnostics.some(({ code }) => code === error.message))
        result.diagnostics.push({
          code: error.message,
          isolationPhase: error.phase,
          isolationReason: error.reason,
        });
    } else {
      result.diagnostics.push({
        code:
          error instanceof MasterUnknownMetadata
            ? error.code
            : result.committed
              ? 'post-commit-storage-failure'
              : 'input-configuration-or-storage-failure',
      });
    }
  } finally {
    if (runHandle)
      endStage(runHandle, {
        outcome: services.signal?.aborted
          ? 'cancelled'
          : result.exitCode === 0
            ? 'success'
            : result.exitCode === 2
              ? 'partial'
              : 'failed',
        ...(result.exitCode === 1 ? { error: 'storage' as const } : {}),
      });
  }
  return result;
}

async function canonicalPath(path: string): Promise<string> {
  const absolute = resolve(path);
  try {
    return await realpath(absolute);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    const parent = dirname(absolute);
    if (parent === absolute) throw error;
    return resolve(await canonicalPath(parent), basename(absolute));
  }
}
async function validatePaths(paths: CollectPaths) {
  const master = await canonicalPath(paths.masterPath);
  const directories = await Promise.all(
    [paths.reportDirectory, paths.captureDirectory, paths.ledgerDirectory].map(canonicalPath),
  );
  const inside = (parent: string, child: string) => {
    const r = relative(parent, child);
    return r === '' || (!r.startsWith('..') && !isAbsolute(r));
  };
  if (directories.some((d) => inside(d, master) || inside(master, d)))
    throw new Error('Master overlaps output directory');
  if (directories.some((d, i) => directories.some((other, j) => i !== j && inside(d, other))))
    throw new Error('Output directories overlap');
}

async function observeBounded(callback: () => void | Promise<void>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.resolve().then(callback),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Observer timeout')), 100);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
