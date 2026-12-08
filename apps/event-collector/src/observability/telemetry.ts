import {
  ROOT_CONTEXT,
  trace,
  SpanKind,
  SpanStatusCode,
  SeverityNumber,
  type Attributes,
} from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { TracerProvider, BatchSpanProcessor, type SpanExporter } from '@opentelemetry/sdk-trace';
import {
  LoggerProvider,
  BatchLogRecordProcessor,
  type LogRecordExporter,
} from '@opentelemetry/sdk-logs';
import {
  MeterProvider,
  PeriodicExportingMetricReader,
  type PushMetricExporter,
} from '@opentelemetry/sdk-metrics';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { VenueHealthRunSchema, venueHealthGaugePoints } from '../storage/venue-health.js';
import {
  STAGES,
  SIGNAL_CODES,
  noSignals,
  type CollectionSignals,
  type StageInfo,
  type StageResult,
  type SignalCounts,
} from './signals.js';

export const optionalPresenceFields = [
  'description',
  'lifecycle',
  'availability',
  'showTime',
  'doors',
  'end',
  'tickets',
  'labels',
] as const;

export interface TelemetryOptions {
  enabled?: boolean;
  providerIds?: readonly string[];
  spanExporter?: SpanExporter;
  logExporter?: LogRecordExporter;
  metricExporter?: PushMetricExporter;
  exportTimeoutMs?: number;
  shutdownTimeoutMs?: number;
  drainExports?: { wait: () => Promise<void>; timeoutMs: number };
  productionCi?: { gitSha?: string; runId?: string; attempt?: string };
}
export interface CollectorTelemetry extends CollectionSignals {
  recordRegistryAdoption(change: {
    providerIds: readonly string[];
    rowCounts: { venues: number; locations: number; sources: number; providers: number };
    oldRegistrySha256: string;
    newRegistrySha256: string;
  }): void;
  flush(): Promise<{ ok: boolean; diagnostics: string[] }>;
  shutdown(): Promise<{ ok: boolean; diagnostics: string[] }>;
  diagnostics(): string[];
}
const disabled: CollectorTelemetry = {
  ...noSignals,
  recordRegistryAdoption() {},
  flush: async () => ({ ok: true, diagnostics: [] }),
  shutdown: async () => ({ ok: true, diagnostics: [] }),
  diagnostics: () => [],
};
const outcomes = new Set(['success', 'partial', 'failed', 'cancelled', 'pending', 'unknown']);
const errors = new Set([
  'input',
  'source',
  'coverage',
  'validation',
  'classification',
  'accounting',
  'storage',
  'cancelled',
  'internal',
]);
const id = (value: unknown, prefix: string) =>
  typeof value === 'string' &&
  new RegExp(`^${prefix}:[a-zA-Z0-9][a-zA-Z0-9._-]{0,120}$`).test(value)
    ? value
    : undefined;
const modelId = /^[a-z0-9][a-z0-9._-]{0,39}\/[a-z0-9][a-z0-9._-]{0,95}(?::[a-z0-9-]{1,32})?$/i;
const modelAttemptId =
  /^(?:run:[a-z0-9][a-z0-9._-]{0,120}:attempt|(?:legacy-repair:)?[a-z0-9][a-z0-9._-]{0,95}):[1-9][0-9]{0,5}$/i;
const tokenCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const countNames = [
  'discovered',
  'accepted',
  'rejected',
  'missing',
  'stale',
  'pending',
  'unknown',
  'cacheHits',
  'cacheBytes',
  'blobBytes',
  'r2ReadBytes',
  'r2WrittenBytes',
  'r2GetOperations',
  'r2HeadOperations',
  'r2PutOperations',
  'r2ListOperations',
  'r2DeleteOperations',
  'modelAttempts',
  'inputTokens',
  'outputTokens',
  'knownCostUsd',
  'unknownHolds',
  'coverageAnomalies',
  'failureDossierWriteFailures',
] as const;
/** Owned providers/context; no global registration, auto-instrumentation, environment or credential discovery. */
export function createCollectorTelemetry(options: TelemetryOptions = {}): CollectorTelemetry {
  if (!options.enabled) return disabled;
  const timeout = options.exportTimeoutMs ?? 250;
  const shutdownTimeout = options.shutdownTimeoutMs ?? 1000;
  if (![timeout, shutdownTimeout].every((n) => Number.isSafeInteger(n) && n >= 10 && n <= 10000))
    throw new Error('Invalid telemetry deadline');
  const configuredProviders = new Set(
    (options.providerIds ?? []).slice(0, 256).filter((p) => id(p, 'provider')),
  );
  const problems = new Set<string>();
  const problem = (code: string) => {
    problems.add(code);
  };
  const unconfirmed = new Map<string, number>();
  const diagnostics = () => [...problems, ...unconfirmed.keys()].sort();
  const status = () => ({
    ok: problems.size === 0 && unconfirmed.size === 0,
    diagnostics: diagnostics(),
  });
  const reportedExport = new Error('Collector tracks the export outcome separately');
  let closed = false;
  let stopping = false;
  let finalized = false;
  const pendingExports = new Set<() => void>();
  const bound = async <T>(
    operation: () => Promise<T>,
    milliseconds: number,
    code: string,
  ): Promise<T | undefined> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        Promise.resolve().then(operation),
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => {
            problem(code);
            resolve(undefined);
          }, milliseconds);
        }),
      ]);
    } catch {
      problem(code);
      return undefined;
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  function safeExport<T>(
    exporter: {
      export(data: T, callback: (result: { code: number; error?: Error }) => void): void;
      shutdown(): Promise<void>;
    },
    signal: string,
  ) {
    const unconfirmedCode = `telemetry-${signal}-export-unconfirmed`;
    return {
      export(data: T, callback: (result: { code: number; error?: Error }) => void) {
        if (stopping) {
          callback({ code: 1, error: reportedExport });
          return;
        }
        let waiting = true;
        let settled = false;
        const release = (ok: boolean) => {
          waiting = false;
          clearTimeout(timer);
          pendingExports.delete(cancel);
          callback(ok ? { code: 0 } : { code: 1, error: reportedExport });
        };
        const cancel = () => {
          unconfirmed.set(unconfirmedCode, (unconfirmed.get(unconfirmedCode) ?? 0) + 1);
          release(false);
        };
        const finish = (result: { code: number; error?: Error }) => {
          if (settled || finalized) return;
          settled = true;
          // The pinned OTLP HTTP exporter reports its request deadline as a failed callback.
          // A receiver can have accepted the body even though no response arrived in time.
          if (result.code !== 0 && result.error?.message === 'Request timed out') {
            if (waiting) cancel();
            return;
          }
          if (result.code !== 0) problem(`telemetry-${signal}-export-failed`);
          if (waiting) release(result.code === 0);
          else {
            const remaining = unconfirmed.get(unconfirmedCode)! - 1;
            if (remaining === 0) unconfirmed.delete(unconfirmedCode);
            else unconfirmed.set(unconfirmedCode, remaining);
          }
        };
        const timer = setTimeout(cancel, Math.min(timeout, shutdownTimeout / 4));
        pendingExports.add(cancel);
        queueMicrotask(() => {
          if (!waiting) return;
          try {
            exporter.export(data, finish);
          } catch {
            finish({ code: 1 });
          }
        });
      },
      shutdown: async () => {
        if (options.drainExports) return; // This session owns exporter shutdown and drain.
        await bound(
          () => exporter.shutdown(),
          Math.min(timeout, shutdownTimeout / 4),
          `telemetry-${signal}-shutdown-failed`,
        );
      },
      forceFlush: async () => {},
    };
  }
  const commonResource = {
    'service.name': 'raus-event-collector',
    'service.version': '1',
    'telemetry.policy.version': '2',
    'deployment.environment.name': options.productionCi ? 'production' : 'development',
  };
  const ci = options.productionCi;
  // Correlation belongs on traces/logs only, not on every metric time series.
  const resource = resourceFromAttributes({
    ...commonResource,
    ...(ci?.gitSha && /^[a-f0-9]{40}$/.test(ci.gitSha)
      ? { 'vcs.ref.head.revision': ci.gitSha }
      : {}),
    ...(ci?.runId && /^[0-9]+$/.test(ci.runId) ? { 'cicd.pipeline.run.id': ci.runId } : {}),
    ...(ci?.attempt && /^[0-9]+$/.test(ci.attempt)
      ? { 'cicd.pipeline.run.attempt': ci.attempt }
      : {}),
  });
  const spans = new TracerProvider({
    resource,
    spanProcessors: options.spanExporter
      ? [
          new BatchSpanProcessor({
            exporter: safeExport(options.spanExporter, 'traces'),
            maxQueueSize: 512,
            maxExportBatchSize: 32,
            scheduledDelayMillis: 250,
            exportTimeoutMillis: timeout + 10,
          }),
        ]
      : [],
  });
  const logs = new LoggerProvider({
    resource,
    processors: options.logExporter
      ? [
          new BatchLogRecordProcessor({
            exporter: safeExport(options.logExporter, 'logs'),
            maxQueueSize: 512,
            maxExportBatchSize: 32,
            scheduledDelayMillis: 250,
            exportTimeoutMillis: timeout + 10,
          }),
        ]
      : [],
  });
  const readers = options.metricExporter
    ? [
        new PeriodicExportingMetricReader({
          exporter: {
            ...safeExport(options.metricExporter, 'metrics'),
            ...(options.metricExporter.selectAggregationTemporality
              ? {
                  selectAggregationTemporality:
                    options.metricExporter.selectAggregationTemporality.bind(
                      options.metricExporter,
                    ),
                }
              : {}),
          },
          exportIntervalMillis: 60000,
          exportTimeoutMillis: timeout + 10,
          cardinalityLimits: { default: 256 },
        }),
      ]
    : [];
  const metrics = new MeterProvider({ resource: resourceFromAttributes(commonResource), readers });
  const flushProviders = () =>
    Promise.all([
      spans.forceFlush().catch((errors: unknown) => {
        // The trace provider wraps processor rejections in an array. Batch outcomes are
        // already tracked above, and a late acknowledgment can still reconcile them.
        if (!Array.isArray(errors) || !errors.every((error) => error === reportedExport))
          throw errors;
      }),
      logs.forceFlush(),
      metrics.forceFlush(),
    ]);
  const context = new AsyncLocalStorageContextManager().enable();
  const tracer = spans.getTracer('event-collector', '1');
  const logger = logs.getLogger('event-collector', '1');
  const meter = metrics.getMeter('event-collector', '1');
  const stages = meter.createCounter('collector.stage.outcomes');
  const duration = meter.createHistogram('collector.stage.duration', { unit: 'ms' });
  const weeklyStart = meter.createGauge('collector.weekly.start', { unit: '1' });
  const droppedRowsGauge = meter.createGauge('collector.provider.run.droppedRows', { unit: '1' });
  const presenceDeltaGauges = optionalPresenceFields.map((field) =>
    meter.createGauge(`collector.provider.run.presenceDelta.${field}`, { unit: '1' }),
  );
  const gauges = new Map<string, ReturnType<typeof meter.createGauge>>();
  const counters = Object.fromEntries(
    countNames.map((name) => [
      name,
      meter.createCounter(`collector.${name}`, {
        unit: name === 'knownCostUsd' ? 'USD' : name.endsWith('Bytes') ? 'By' : '1',
      }),
    ]),
  ) as Record<(typeof countNames)[number], ReturnType<typeof meter.createCounter>>;
  const attributes = (info: StageInfo, result?: StageResult, metric = false): Attributes => {
    const attrs: Attributes = {
      'collector.stage': STAGES.includes(info.stage) ? info.stage : 'validation',
    };
    if (info.providerId && configuredProviders.has(info.providerId))
      attrs['collector.provider.id'] = info.providerId;
    else if (info.providerId) attrs['collector.provider.id'] = 'unconfigured';
    if (result)
      attrs['collector.outcome'] = outcomes.has(result.outcome) ? result.outcome : 'failed';
    if (result?.error && errors.has(result.error)) attrs['collector.error.code'] = result.error;
    if (!metric) {
      if (
        info.operation &&
        ['reserve', 'settle', 'dispatch', 'parser-generation', 'parser-repair'].includes(
          info.operation,
        )
      )
        attrs['collector.operation'] = info.operation;
      if (result?.code && SIGNAL_CODES.includes(result.code))
        attrs['collector.failure.code'] = result.code;
      const origin = id(info.originatingRunId, 'run');
      if (origin) attrs['collector.originating.run.id'] = origin;
      const run = id(info.runId, 'run');
      const source = id(info.sourceId, 'source');
      if (run) attrs['collector.run.id'] = run;
      if (source) attrs['collector.source.id'] = source;
      if (info.adapterVersion && /^[a-zA-Z0-9._-]{1,64}$/.test(info.adapterVersion))
        attrs['collector.adapter.version'] = info.adapterVersion;
      else if (info.adapterVersions) {
        const versions = [
          ...new Set(info.adapterVersions.filter((v) => /^[a-zA-Z0-9._-]{1,64}$/.test(v))),
        ]
          .sort()
          .slice(0, 16);
        if (versions.length) attrs['collector.adapter.version'] = versions.join(',');
      }
      if (result?.captureHashes)
        attrs['collector.capture.sha256'] = [
          ...new Set(result.captureHashes.filter((h) => /^[a-f0-9]{64}$/.test(h))),
        ].slice(0, 16);
    }
    return attrs;
  };
  const current = () => context.active() ?? ROOT_CONTEXT;
  const record = (info: StageInfo, result: StageResult, counts?: SignalCounts) => {
    if (closed) return;
    const active = current();
    const attrs = attributes(info, result);
    trace.getSpan(active)?.addEvent('collector.outcome', attrs);
    logger.emit({
      body: 'collector.outcome',
      severityNumber: result.outcome === 'failed' ? SeverityNumber.ERROR : SeverityNumber.INFO,
      attributes: attrs,
      context: active,
    });
    const labels = attributes(info, result, true);
    for (const name of countNames) {
      const value = counts?.[name];
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1e12)
        counters[name].add(value, labels, active);
    }
  };
  return {
    start(info) {
      if (closed) return noSignals.start(info);
      // Snapshot only explicit fields; never spread caller source/error/context objects into OTel.
      const attrs = attributes(info);
      const parent = current();
      const span = tracer.startSpan(
        `collector.${STAGES.includes(info.stage) ? info.stage : 'validation'}`,
        { attributes: attrs },
        parent,
      );
      const active = trace.setSpan(parent, span);
      const began = performance.now();
      let ended = false;
      return {
        within: (action) => context.with(active, action),
        end(result) {
          if (ended) return;
          ended = true;
          try {
            const labels = attributes(info, result, true);
            span.setAttributes(attributes(info, result));
            span.setStatus({
              code:
                result.outcome === 'failed' || result.outcome === 'cancelled'
                  ? SpanStatusCode.ERROR
                  : SpanStatusCode.OK,
            });
            context.with(active, () => record(info, result));
            stages.add(1, labels, active);
            duration.record(Math.max(0, performance.now() - began), labels, active);
          } finally {
            span.end();
          }
        },
      };
    },
    startOpenRouterCall(info) {
      if (closed || !options.spanExporter) return;
      const attrs: Attributes = {
        'gen_ai.operation.name': 'chat',
        'gen_ai.provider.name': 'openrouter',
      };
      const model = modelId.test(info.requestModel) ? info.requestModel : undefined;
      if (model) attrs['gen_ai.request.model'] = model;
      if (info.incidentId && /^[1-9][0-9]{0,15}$/.test(info.incidentId))
        attrs['collector.incident.id'] = info.incidentId;
      if (modelAttemptId.test(info.attemptId)) attrs['collector.attempt.id'] = info.attemptId;
      const span = tracer.startSpan(
        model ? `chat ${model}` : 'chat',
        { kind: SpanKind.CLIENT, attributes: attrs },
        current(),
      );
      return ({ ok, responseModel, inputTokens, outputTokens, costUsd }) => {
        try {
          if (responseModel && modelId.test(responseModel))
            span.setAttribute('gen_ai.response.model', responseModel);
          if (tokenCount(inputTokens)) span.setAttribute('gen_ai.usage.input_tokens', inputTokens);
          if (tokenCount(outputTokens))
            span.setAttribute('gen_ai.usage.output_tokens', outputTokens);
          if (costUsd !== null && Number.isFinite(costUsd) && costUsd >= 0)
            span.setAttribute('collector.model.cost.usd', costUsd);
          if (!ok) span.setStatus({ code: SpanStatusCode.ERROR });
        } finally {
          span.end();
        }
      };
    },
    signal: record,
    recordRegistryAdoption(change) {
      if (closed || !options.logExporter) return;
      const validCount = (n: number) => Number.isSafeInteger(n) && n >= 0;
      const { venues, locations, sources, providers } = change.rowCounts;
      if (
        !/^[a-f0-9]{64}$/.test(change.oldRegistrySha256) ||
        !/^[a-f0-9]{64}$/.test(change.newRegistrySha256) ||
        ![venues, locations, sources, providers].every(validCount)
      )
        return;
      logger.emit({
        body: 'collector.registry.adopted',
        severityNumber: SeverityNumber.INFO,
        attributes: {
          'collector.registry.provider.ids': change.providerIds.filter((p) =>
            configuredProviders.has(p),
          ),
          'collector.registry.venues.added': venues,
          'collector.registry.locations.added': locations,
          'collector.registry.sources.added': sources,
          'collector.registry.providers.added': providers,
          'collector.registry.old.sha256': change.oldRegistrySha256,
          'collector.registry.new.sha256': change.newRegistrySha256,
        },
        context: current(),
      });
    },
    recordWeeklyStart() {
      if (!closed && options.metricExporter && ci) weeklyStart.record(1);
    },
    recordVenueHealth(run, previousRuns, rowQuality) {
      if (closed || !options.metricExporter) return;
      const validated = VenueHealthRunSchema.safeParse(run);
      if (!validated.success) return;
      for (const { name, unit, value, attributes } of venueHealthGaugePoints(
        validated.data,
        previousRuns,
      )) {
        if (!configuredProviders.has(attributes['collector.provider.id']!)) continue;
        let gauge = gauges.get(name);
        if (!gauge) {
          gauge = meter.createGauge(name, { unit });
          gauges.set(name, gauge);
        }
        gauge.record(value, attributes);
      }
      for (const { providerId } of validated.data.providers) {
        if (!configuredProviders.has(providerId)) continue;
        const quality = rowQuality?.get(providerId);
        if (!quality) continue;
        const attributes = { 'collector.provider.id': providerId };
        if (tokenCount(quality.droppedRows))
          droppedRowsGauge.record(quality.droppedRows, attributes);
        optionalPresenceFields.forEach((field, index) => {
          const value = quality.presenceDeltas?.[field];
          if (typeof value === 'number' && value >= -1 && value <= 1)
            presenceDeltaGauges[index]!.record(value, attributes);
        });
      }
    },
    correlation() {
      const span = trace.getSpan(current());
      if (!span) return null;
      const { traceId, spanId } = span.spanContext();
      return { traceId, spanId };
    },
    diagnostics,
    async flush() {
      if (!closed) await bound(flushProviders, shutdownTimeout, 'telemetry-flush-failed');
      return status();
    },
    async shutdown() {
      if (!closed) {
        await bound(flushProviders, shutdownTimeout / 2, 'telemetry-flush-failed');
        closed = true;
        stopping = true;
        for (const cancel of [...pendingExports]) cancel();
        await bound(
          () =>
            Promise.all([
              spans.shutdown().catch((error: unknown) => {
                if (error !== reportedExport) throw error;
              }),
              logs.shutdown(),
              metrics.shutdown(),
            ]),
          shutdownTimeout / 2,
          'telemetry-shutdown-failed',
        );
        context.disable();
        if (options.drainExports)
          await bound(
            options.drainExports.wait,
            options.drainExports.timeoutMs,
            'telemetry-shutdown-failed',
          );
        finalized = true;
      }
      return status();
    },
  };
}
