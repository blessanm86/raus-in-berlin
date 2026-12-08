import type { HealthRun } from '../storage/venue-health.js';

/** Narrow payload-free instrumentation contract shared by core and provider runtimes. */
export const STAGES = [
  'run',
  'provider',
  'discovery',
  'fetch',
  'extraction',
  'validation',
  'reconciliation',
  'reconciliation-isolation',
  'classification',
  'ledger',
  'master',
  'report',
  'checkpoint-transfer',
  'repair',
  'generation',
] as const;
export type CollectionStage = (typeof STAGES)[number];
export type SignalOutcome = 'success' | 'partial' | 'failed' | 'cancelled' | 'pending' | 'unknown';
export type SignalError =
  | 'input'
  | 'source'
  | 'coverage'
  | 'validation'
  | 'classification'
  | 'accounting'
  | 'storage'
  | 'cancelled'
  | 'internal';
export interface StageInfo {
  operation?: 'reserve' | 'settle' | 'dispatch' | 'parser-generation' | 'parser-repair';
  originatingRunId?: string;
  stage: CollectionStage;
  runId?: string;
  providerId?: string;
  sourceId?: string;
  adapterVersion?: string;
  adapterVersions?: readonly string[];
}
export const SIGNAL_CODES = [
  'repair-triage-non-parser',
  'repair-isolation-unavailable',
  'repair-compiler-unavailable',
  'repair-request-blocked',
  'repair-candidate-rejected',
  'repair-ready-for-review',
  'count-drop-review',
  'critical-field-loss-review',
  'field-regression-description',
  'field-regression-location',
  'field-regression-lifecycle',
  'field-regression-availability',
  'field-regression-showTime',
  'field-regression-show',
  'pagination-loop',
  'repeated-page',
  'unexplained-empty',
  'required-room-missing',
  'required-source-missing',
  'required-detail-failed',
  'scope-unproven',
  'terminal-scope-unproven',
  'unproven-termination',
  'hydration-mismatch',
  'discovery-cap',
  'request-cap',
  'time-cap',
  'baseline-scope-mismatch',
  'fixture-validation-required',
  'upcoming-location-unresolved',
  'conflicting-ticket-reference-review',
  'provider-output-rejected',
  'provider-reconciliation-rejected',
  'source-baseline-unavailable',
  'failure-dossier-write-failed',
  'r2-put-budget-exceeded',
  'r2-list-budget-exceeded',
  'r2-delete-budget-exceeded',
  'contract-unapproved',
  'missing-api-key',
  'missing-budget-gate',
  'budget-unavailable',
  'model-failed',
  'charge-unknown',
  'accounting-unrecorded',
  'transport-policy',
  'transport-limit',
  'transport-timeout',
  'transport-aborted',
  'transport-network',
  'transport-http',
  'transport-capture',
] as const;
export type SignalCode = (typeof SIGNAL_CODES)[number];
export function signalCode(value: string): SignalCode | undefined {
  return SIGNAL_CODES.find((code) => code === value);
}
export interface StageResult {
  code?: SignalCode;
  outcome: SignalOutcome;
  error?: SignalError;
  captureHashes?: readonly string[];
}
export interface SignalCounts {
  discovered?: number;
  accepted?: number;
  rejected?: number;
  missing?: number;
  stale?: number;
  pending?: number;
  unknown?: number;
  cacheHits?: number;
  cacheBytes?: number;
  blobBytes?: number;
  r2ReadBytes?: number;
  r2WrittenBytes?: number;
  r2GetOperations?: number;
  r2HeadOperations?: number;
  r2PutOperations?: number;
  r2ListOperations?: number;
  r2DeleteOperations?: number;
  modelAttempts?: number;
  inputTokens?: number;
  outputTokens?: number;
  knownCostUsd?: number;
  unknownHolds?: number;
  coverageAnomalies?: number;
  failureDossierWriteFailures?: number;
}
export interface StageHandle {
  end(result: StageResult): void;
  within<T>(action: () => T): T;
}
export type EndModelCall = (result: {
  ok: boolean;
  responseModel: string | null;
  inputTokens: unknown;
  outputTokens: unknown;
  costUsd: number | null;
}) => void;
export interface CollectionSignals {
  start(info: StageInfo): StageHandle;
  startOpenRouterCall?(info: {
    requestModel: string;
    incidentId: string | undefined;
    attemptId: string;
  }): EndModelCall | undefined;
  signal(info: StageInfo, result: StageResult, counts?: SignalCounts): void;
  correlation(): { traceId: string; spanId: string } | null;
  recordWeeklyStart?(): void;
  recordVenueHealth?(
    run: HealthRun,
    previousRuns: readonly HealthRun[],
    rowQuality?: ReadonlyMap<
      string,
      { droppedRows?: number; presenceDeltas?: Readonly<Record<string, number>> }
    >,
  ): void;
}
export interface ProviderSignals {
  stageSync<T>(
    stage: 'discovery' | 'extraction' | 'validation',
    action: () => T,
    source?: { sourceId: string; adapterVersion: string },
  ): T;
  stage<T>(
    stage: 'discovery' | 'extraction' | 'validation',
    action: () => Promise<T> | T,
    source?: { sourceId: string; adapterVersion: string },
  ): Promise<T>;
  signal(
    stage: 'discovery' | 'extraction' | 'validation',
    result: StageResult,
    counts?: SignalCounts,
    source?: { sourceId: string; adapterVersion: string },
  ): void;
}
const noHandle: StageHandle = { end: () => {}, within: (action) => action() };
export const noSignals: CollectionSignals = {
  start: () => noHandle,
  signal: () => {},
  correlation: () => null,
};
/** Instrumentation is observational: failure to start/end a signal never retries or skips application work. */
export async function inStage<T>(
  signals: CollectionSignals | undefined,
  info: StageInfo,
  action: () => Promise<T> | T,
  classify?: (value: T) => StageResult,
): Promise<T> {
  let handle = noHandle;
  try {
    handle = signals?.start(info) ?? noHandle;
  } catch {
    /* disabled observer */
  }
  let outcome: StageResult = { outcome: 'success' };
  try {
    const value = await withinOnce(handle, action);
    outcome = classify?.(value) ?? outcome;
    return value;
  } catch (error) {
    outcome = failedStage(info, error);
    throw error;
  } finally {
    try {
      handle.end(outcome);
    } catch {
      /* application result remains authoritative */
    }
  }
}
export function emitSignal(
  signals: CollectionSignals | undefined,
  info: StageInfo,
  result: StageResult,
  counts?: SignalCounts,
) {
  try {
    signals?.signal(info, result, counts);
  } catch {
    /* no exporter can fail application work */
  }
}

export function beginStage(signals: CollectionSignals | undefined, info: StageInfo): StageHandle {
  try {
    return signals?.start(info) ?? noHandle;
  } catch {
    return noHandle;
  }
}
export function endStage(handle: StageHandle, result: StageResult) {
  try {
    handle.end(result);
  } catch {
    /* no application mutation */
  }
}

export function inStageSync<T>(
  signals: CollectionSignals | undefined,
  info: StageInfo,
  action: () => T,
): T {
  const handle = beginStage(signals, info);
  let result: StageResult = { outcome: 'success' };
  try {
    return withinOnce(handle, action);
  } catch (error) {
    result = failedStage(info, error);
    throw error;
  } finally {
    endStage(handle, result);
  }
}

/** Context wrappers are untrusted observers: capture the application's own result, never the wrapper's return value. */
export function withinOnce<T>(handle: StageHandle, action: () => T): T {
  let invoked = false;
  let failed = false;
  let failure: unknown;
  let result: T;
  const once = (): T => {
    if (!invoked) {
      invoked = true;
      try {
        result = action();
      } catch (error) {
        failed = true;
        failure = error;
      }
    }
    if (failed) throw failure;
    return result;
  };
  try {
    const wrapper = handle.within(once);
    if (wrapper && typeof wrapper === 'object' && 'then' in wrapper)
      void Promise.resolve(wrapper).catch(() => {});
  } catch {
    /* observe only the application result below */
  }
  return once();
}
export function readCorrelation(
  signals: CollectionSignals | undefined,
): { traceId: string; spanId: string } | null {
  try {
    const value = signals?.correlation();
    return value && /^[a-f0-9]{32}$/.test(value.traceId) && /^[a-f0-9]{16}$/.test(value.spanId)
      ? { traceId: value.traceId, spanId: value.spanId }
      : null;
  } catch {
    return null;
  }
}

export function providerStageSync<T>(
  signals: ProviderSignals | undefined,
  stage: 'discovery' | 'extraction' | 'validation',
  action: () => T,
  source?: { sourceId: string; adapterVersion: string },
): T {
  return withinOnce(
    {
      within: (invoke) => (signals ? signals.stageSync(stage, invoke, source) : invoke()),
      end: () => {},
    },
    action,
  );
}

function failedStage(info: StageInfo, error: unknown): StageResult {
  const cancelled =
    error !== null &&
    typeof error === 'object' &&
    (('name' in error && error.name === 'AbortError') ||
      ('code' in error && error.code === 'aborted'));
  if (cancelled) return { outcome: 'cancelled', error: 'cancelled' };
  const category: SignalError =
    info.stage === 'ledger'
      ? 'accounting'
      : info.stage === 'validation' ||
          info.stage === 'extraction' ||
          info.stage === 'reconciliation' ||
          info.stage === 'reconciliation-isolation'
        ? 'validation'
        : info.stage === 'master' || info.stage === 'report'
          ? 'storage'
          : info.stage === 'fetch' || info.stage === 'discovery'
            ? 'source'
            : info.stage === 'classification'
              ? 'classification'
              : 'internal';
  return { outcome: 'failed', error: category };
}
