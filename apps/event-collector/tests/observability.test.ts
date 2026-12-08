// Historical fixture contract: explicitly replay the full saved programme.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { trace, context } from '@opentelemetry/api';
import { InMemorySpanExporter, type SpanExporter } from '@opentelemetry/sdk-trace';
import { InMemoryLogRecordExporter } from '@opentelemetry/sdk-logs';
import { InMemoryMetricExporter, AggregationTemporality } from '@opentelemetry/sdk-metrics';
import { ProviderRegistrySchema, CollectionReportSchema } from '@raus-in-berlin/events';
import {
  createCollectorTelemetry,
  type CollectorTelemetry,
} from '../src/observability/telemetry.js';
import {
  inStage,
  inStageSync,
  emitSignal,
  withinOnce,
  noSignals,
  type CollectionSignals,
} from '../src/observability/signals.js';
import {
  SONNET_MODEL,
  SONNET_PROVIDER,
  SONNET_CONTRACT_DIGEST,
  SONNET_CLASSIFICATION_VERSION,
  classificationAcceptanceSettingsHash,
} from '../src/events/classification/sonnet.js';
import { collect, type CollectServices } from '../src/collector/collect.js';
import { report as fixtureReport } from './fixtures/storage-domain.js';
const instances: CollectorTelemetry[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(instances.splice(0).map((t) => t.shutdown()));
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});
function telemetry() {
  const traces = new InMemorySpanExporter();
  const logs = new InMemoryLogRecordExporter();
  const metrics = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  const instance = createCollectorTelemetry({
    enabled: true,
    providerIds: ['provider:fixture'],
    spanExporter: traces,
    logExporter: logs,
    metricExporter: metrics,
    exportTimeoutMs: 50,
    shutdownTimeoutMs: 500,
  });
  instances.push(instance);
  return { instance, traces, logs, metrics };
}

it('exports committed registry adoption as bounded operational metadata only', async () => {
  const { instance, logs } = telemetry();
  const oldRegistrySha256 = 'a'.repeat(64);
  const newRegistrySha256 = 'b'.repeat(64);
  instance.recordRegistryAdoption({
    providerIds: ['provider:fixture', 'provider:unconfigured'],
    rowCounts: { venues: 1, locations: 3, sources: 2, providers: 1 },
    oldRegistrySha256,
    newRegistrySha256,
  });
  await instance.flush();
  const [entry] = logs.getFinishedLogRecords();
  expect(entry?.body).toBe('collector.registry.adopted');
  expect(entry?.attributes).toEqual({
    'collector.registry.provider.ids': ['provider:fixture'],
    'collector.registry.venues.added': 1,
    'collector.registry.locations.added': 3,
    'collector.registry.sources.added': 2,
    'collector.registry.providers.added': 1,
    'collector.registry.old.sha256': oldRegistrySha256,
    'collector.registry.new.sha256': newRegistrySha256,
  });
});

async function services(signals: CollectorTelemetry) {
  const directory = await mkdtemp(join(tmpdir(), 'collector-observe-'));
  dirs.push(directory);
  const registry = ProviderRegistrySchema.parse(fixtureReport.registry);
  const clock = () => '2026-10-24T12:00:00Z';
  const config: CollectServices = {
    telemetry: signals,
    registry,
    clock,
    allocateRunId: () => 'run:observability',
    paths: {
      masterPath: join(directory, 'master.json'),
      reportDirectory: join(directory, 'reports'),
      captureDirectory: join(directory, 'captures'),
      ledgerDirectory: join(directory, 'ledger'),
    },
    createRuntime: () => ({
      clock,
      transport: {
        get: async () => ({
          url: 'https://example.invalid/private?secret=do-not-export',
          status: 200,
          contentType: 'text/html',
          body: Buffer.from('raw secret HTML'),
          attempts: 1,
          capture: {
            sha256: 'a'.repeat(64),
            bodyPath: '/private/secret-capture',
            provenancePath: '/private/secret-provenance',
          },
        }),
      },
    }),
    adapters: {},
  };
  config.adapters = {
    'provider:fixture': {
      definition: registry.providers[0]!,
      collect: async ({ runId }, runtime) => {
        await runtime.transport.get('https://example.invalid/secret?token=private');
        const report = CollectionReportSchema.parse(
          JSON.parse(JSON.stringify(fixtureReport).replaceAll('run:fixture', runId)),
        );
        const provider = report.results[0]!;
        provider.startedAt = clock();
        provider.finishedAt = clock();
        for (const source of provider.sources) {
          source.startedAt = clock();
          source.finishedAt = clock();
          for (const o of source.observations)
            o.facts.sourceLabels = [
              { field: 'category', value: 'Concert' },
              { field: 'genre', value: 'Rock' },
            ];
        }
        return runtime.telemetry!.stage(
          'extraction',
          async () => {
            await delay(5);
            return provider;
          },
          { sourceId: 'source:programme', adapterVersion: '1' },
        );
      },
    },
  };
  return config;
}
it('uses genuine SDK traces/logs/metrics with isolated async parent context and monotonic durations', async () => {
  const t = telemetry();
  const globalProvider = trace.getTracerProvider();
  const globalContext = context.active();
  let rootId = '';
  await inStage(t.instance, { stage: 'run', runId: 'run:one' }, async () => {
    rootId = t.instance.correlation()!.traceId;
    await Promise.all(
      ['provider:fixture', 'provider:other'].map((providerId) =>
        inStage(t.instance, { stage: 'provider', providerId }, async () => {
          await delay(5);
          expect(t.instance.correlation()!.traceId).toBe(rootId);
          await inStage(t.instance, { stage: 'fetch', sourceId: 'source:programme' }, async () =>
            delay(5),
          );
        }),
      ),
    );
  });
  expect((await t.instance.flush()).ok).toBe(true);
  const spans = t.traces.getFinishedSpans();
  expect(spans).toHaveLength(5);
  expect(new Set(spans.map((s) => s.spanContext().traceId))).toEqual(new Set([rootId]));
  const root = spans.find((s) => s.name === 'collector.run')!;
  expect(
    spans
      .filter((s) => s.name === 'collector.provider')
      .every((s) => s.parentSpanContext?.spanId === root.spanContext().spanId),
  ).toBe(true);
  expect(t.logs.getFinishedLogRecords().every((log) => log.spanContext?.traceId === rootId)).toBe(
    true,
  );
  expect(t.metrics.getMetrics().length).toBeGreaterThan(0);
  expect(trace.getTracerProvider()).toBe(globalProvider);
  expect(context.active()).toBe(globalContext);
  expect(t.instance.correlation()).toBeNull();
});
it('exports separate checkpoint cache and Blob transfer measures', async () => {
  const t = telemetry();
  t.instance.signal(
    { stage: 'checkpoint-transfer' },
    { outcome: 'success' },
    { cacheHits: 3, cacheBytes: 4102, blobBytes: 221 },
  );
  await t.instance.flush();
  const points = t.metrics
    .getMetrics()
    .flatMap((resource) =>
      resource.scopeMetrics.flatMap((scope) =>
        scope.metrics.flatMap(({ descriptor, dataPoints }) =>
          dataPoints
            .filter((point) => point.attributes['collector.stage'] === 'checkpoint-transfer')
            .map((point) => [descriptor.name, descriptor.unit, point.value]),
        ),
      ),
    );
  expect(points.sort()).toEqual([
    ['collector.blobBytes', 'By', 221],
    ['collector.cacheBytes', 'By', 4102],
    ['collector.cacheHits', '1', 3],
  ]);
});
it('strictly allowlists fields and bounds metric dimensions even when caller payloads contain secrets', async () => {
  const t = telemetry();
  const secret = 'DO_NOT_EXPORT_RAW_SECRET';
  const info = Object.assign(
    {
      stage: 'validation' as const,
      runId: 'run:one',
      providerId: 'provider:fixture',
      sourceId: 'source:programme',
      adapterVersion: '1',
    },
    {
      prompt: secret,
      headers: { authorization: secret },
      url: `https://venue/${secret}`,
      body: secret,
    },
  );
  const result = Object.assign(
    {
      outcome: 'partial' as const,
      error: 'coverage' as const,
      code: 'count-drop-review' as const,
      captureHashes: ['b'.repeat(64), secret],
    },
    { message: secret, stack: secret },
  );
  await inStage(t.instance, info, () => {
    emitSignal(t.instance, info, result, { discovered: 23, knownCostUsd: 0.02, unknownHolds: 1 });
  });
  await t.instance.flush();
  const serialized = JSON.stringify({
    spans: t.traces.getFinishedSpans().map((s) => ({ attributes: s.attributes, events: s.events })),
    logs: t.logs.getFinishedLogRecords().map((l) => ({ attributes: l.attributes, body: l.body })),
    metrics: t.metrics.getMetrics(),
  });
  expect(serialized).not.toContain(secret);
  expect(serialized).toContain('count-drop-review');
  expect(serialized).toContain('b'.repeat(64));
  for (const resource of t.metrics.getMetrics())
    for (const scope of resource.scopeMetrics)
      for (const metric of scope.metrics)
        for (const point of metric.dataPoints) {
          expect(
            Object.keys(point.attributes).every((k) =>
              [
                'collector.stage',
                'collector.outcome',
                'collector.provider.id',
                'collector.error.code',
              ].includes(k),
            ),
          ).toBe(true);
          expect(JSON.stringify(point.attributes)).not.toContain('run:one');
        }
});
it('ends failed/cancelled spans without recording exception text or a stack', async () => {
  const t = telemetry();
  await expect(
    inStage(t.instance, { stage: 'master', runId: 'run:one' }, async () => {
      throw new Error('private filesystem /secret');
    }),
  ).rejects.toThrow('private filesystem');
  const span = t.instance.start({ stage: 'run', runId: 'run:cancelled' });
  span.end({ outcome: 'cancelled', error: 'cancelled' });
  span.end({ outcome: 'success' });
  await t.instance.flush();
  const spans = t.traces.getFinishedSpans();
  expect(spans).toHaveLength(2);
  expect(spans.every((s) => s.status.code === 2)).toBe(true);
  expect(
    JSON.stringify(
      spans.map((s) => ({ status: s.status, events: s.events, attributes: s.attributes })),
    ),
  ).not.toContain('/secret');
});
it('disabled telemetry emits nothing and invokes no exporters', async () => {
  const exporter: SpanExporter = { export: vi.fn(), shutdown: vi.fn(async () => {}) };
  const instance = createCollectorTelemetry({ spanExporter: exporter });
  await inStage(instance, { stage: 'run' }, async () => delay(1));
  expect(await instance.shutdown()).toEqual({ ok: true, diagnostics: [] });
  expect(exporter.export).not.toHaveBeenCalled();
  expect(exporter.shutdown).not.toHaveBeenCalled();
});
it.each(['throw', 'callback-failure', 'hang'] as const)(
  'bounds %s exporter failures and shutdown without changing local collection',
  async (mode) => {
    const exporter: SpanExporter = {
      export(_spans, callback) {
        if (mode === 'throw') throw new Error('sensitive exporter headers');
        if (mode === 'callback-failure') callback({ code: 1 });
      },
      shutdown: async () => {
        if (mode === 'hang') await new Promise(() => {});
      },
    };
    const instance = createCollectorTelemetry({
      enabled: true,
      providerIds: ['provider:fixture'],
      spanExporter: exporter,
      exportTimeoutMs: 20,
      shutdownTimeoutMs: 150,
    });
    instances.push(instance);
    const result = await collect({ allPublished: true }, await services(instance));
    expect(result.exitCode).toBe(0);
    expect(result.committed).toBe(true);
    const start = performance.now();
    const stopped = await instance.shutdown();
    expect(performance.now() - start).toBeLessThan(500);
    expect(stopped.ok).toBe(false);
    expect(stopped.diagnostics.join(' ')).not.toContain('sensitive');
  },
);
it('correlates real controller/provider/fetch/evidence/classification/master/report without exposing source bodies/paths', async () => {
  const t = telemetry();
  const result = await collect({ allPublished: true }, await services(t.instance));
  expect(result.exitCode).toBe(0);
  expect(result.telemetry?.traceId).toMatch(/^[a-f0-9]{32}$/);
  const report = JSON.parse(await readFile(result.reportPath!, 'utf8'));
  expect(report.telemetry).toEqual(result.telemetry);
  await t.instance.flush();
  const spans = t.traces.getFinishedSpans();
  for (const stage of [
    'run',
    'provider',
    'fetch',
    'discovery',
    'extraction',
    'validation',
    'reconciliation',
    'classification',
    'master',
    'report',
  ])
    expect(spans.some((s) => s.name === `collector.${stage}`)).toBe(true);
  expect(new Set(spans.map((s) => s.spanContext().traceId))).toEqual(
    new Set([result.telemetry!.traceId]),
  );
  const visible = JSON.stringify(
    spans.map((s) => ({ attributes: s.attributes, events: s.events })),
  );
  expect(visible).toContain('a'.repeat(64));
  expect(visible).not.toContain('raw secret HTML');
  expect(visible).not.toContain('secret-capture');
  expect(visible).not.toContain('token=private');
});
it('records silent source coverage regression codes and pending counts under HTTP success', async () => {
  const t = telemetry();
  const config = await services(t.instance);
  const adapter = config.adapters['provider:fixture']!;
  config.adapters = {
    'provider:fixture': {
      definition: adapter.definition,
      collect: async (r, s) => {
        const provider = await adapter.collect(r, s);
        const source = provider.sources[0]!;
        source.status = 'partial';
        source.scopeComplete = false;
        source.scopeEvidence = [];
        source.diagnostics = [
          {
            code: 'count-drop-review',
            message: 'private source payload',
            evidence: source.observations[0]!.evidence,
          },
        ];
        provider.disposition = 'quarantined';
        provider.health = 'degraded';
        provider.acceptedPartitions = [];
        provider.reasons = source.diagnostics;
        for (const p of source.partitions) p.complete = false;
        return provider;
      },
    },
  };
  const result = await collect({ allPublished: true }, config);
  expect(result.exitCode).toBe(2);
  await t.instance.flush();
  const spans = t.traces.getFinishedSpans();
  expect(spans.find((s) => s.name === 'collector.provider')?.attributes['collector.outcome']).toBe(
    'partial',
  );
  expect(JSON.stringify(spans.map((s) => s.events))).toContain('count-drop-review');
  expect(JSON.stringify(spans.map((s) => s.events))).not.toContain('private source payload');
});
it('supports synchronous extraction spans with exact exception behavior', async () => {
  const t = telemetry();
  expect(inStageSync(t.instance, { stage: 'extraction' }, () => 42)).toBe(42);
  expect(() =>
    inStageSync(t.instance, { stage: 'extraction' }, () => {
      throw new Error('private parse');
    }),
  ).toThrow('private parse');
  await t.instance.flush();
  expect(t.traces.getFinishedSpans()).toHaveLength(2);
});

it.each(['throw-before', 'throw-after', 'skip', 'twice', 'late'] as const)(
  'context wrapper %s cannot skip or repeat application work',
  async (mode) => {
    let calls = 0;
    const handle = {
      end: () => {},
      within<T>(action: () => T): T {
        if (mode === 'throw-before') throw new Error('observer failure');
        if (mode === 'skip') return undefined as T;
        if (mode === 'late') {
          queueMicrotask(action);
          return undefined as T;
        }
        const value = action();
        if (mode === 'twice') action();
        if (mode === 'throw-after') throw new Error('observer failure');
        return value;
      },
    };
    const operation = vi.fn(async () => {
      calls++;
      await delay(1);
      return 42;
    });
    expect(await withinOnce(handle, operation)).toBe(42);
    await delay(1);
    expect(calls).toBe(1);
    const failure = new Error('application failure');
    let failures = 0;
    await expect(
      inStage({ ...noSignals, start: () => handle }, { stage: 'master' }, async () => {
        failures++;
        throw failure;
      }),
    ).rejects.toBe(failure);
    await delay(1);
    expect(failures).toBe(1);
  },
);
it('throwing/skipping telemetry and correlation do not change real fetch/commit/report behavior', async () => {
  const broken: CollectionSignals = {
    ...noSignals,
    start: () => ({
      within: () => {
        throw new Error('broken observer');
      },
      end: () => {
        throw new Error('broken observer');
      },
    }),
    correlation: () => {
      throw new Error('broken correlation');
    },
    signal: () => {
      throw new Error('broken signal');
    },
  };
  const config = await services(broken as CollectorTelemetry);
  const adapter = config.adapters['provider:fixture']!;
  let calls = 0;
  config.adapters = {
    'provider:fixture': {
      definition: adapter.definition,
      collect: async (r, s) => {
        calls++;
        return adapter.collect(r, s);
      },
    },
  };
  const result = await collect({ allPublished: true }, config);
  expect(result.exitCode).toBe(0);
  expect(result.committed).toBe(true);
  expect(result.reportPath).not.toBeNull();
  expect(calls).toBe(1);
  expect(result.telemetry).toBeUndefined();
});

it('observes real durable reservations/settlements and known cost once without model payloads', async () => {
  const t = telemetry();
  const config = await services(t.instance);
  const adapter = config.adapters['provider:fixture']!;
  config.adapters = {
    'provider:fixture': {
      definition: adapter.definition,
      collect: async (r, s) => {
        const provider = await adapter.collect(r, s);
        for (const source of provider.sources)
          for (const observation of source.observations) {
            observation.facts.description = 'A jazz concert';
            observation.facts.sourceLabels = [{ field: 'category', value: 'Concert' }];
          }
        return provider;
      },
    },
  };
  const settings = {
    model: SONNET_MODEL,
    allowedProviders: [SONNET_PROVIDER],
    reasoningEffort: 'medium' as const,
    temperature: 0,
    maxOutputTokens: 512,
    maxPromptBytes: 40000,
    maxResponseBytes: 10000,
    timeoutMs: 1000,
  };
  // Synthetic offline pricing/approval only; no human review or paid acceptance has occurred.
  config.classification = {
    settings,
    language: 'en',
    apiKey: 'dummy-private-model-key',
    contractAcceptance: {
      schemaVersion: 1,
      contractDigest: SONNET_CONTRACT_DIGEST,
      promptVersion: SONNET_CLASSIFICATION_VERSION,
      model: SONNET_MODEL,
      provider: SONNET_PROVIDER,
      reasoningEffort: 'medium',
      semanticSettingsHash: classificationAcceptanceSettingsHash(settings),
      humanReview: {
        reviewer: 'OFFLINE FIXTURE ONLY',
        reviewedAt: '2026-10-18T00:00:00Z',
        evidenceRef: 'offline:not-approved',
      },
      paidCanary: {
        reviewer: 'OFFLINE FIXTURE ONLY',
        reviewedAt: '2026-10-18T00:00:00Z',
        evidenceRef: 'offline:no-paid-calls',
      },
    },
    pricing: [
      {
        id: 'offline-fixed-price',
        model: SONNET_MODEL,
        providers: [SONNET_PROVIDER],
        inputNanoUsdPerToken: '0',
        outputNanoUsdPerToken: '0',
        fixedNanoUsd: '100000000',
        maxInputTokens: 1000000,
        maxOutputTokens: 1000,
        inputTokensPerWireByte: 1,
        inputProtocolOverheadTokens: 100,
        tokenBoundEvidence: 'Synthetic fixture only',
        pricingEvidence: 'Not market pricing',
        reviewedBy: 'OFFLINE TEST ONLY',
        reviewedAt: '2026-01-01T00:00:00Z',
        validUntil: '2030-01-01T00:00:00Z',
        allChargesIncluded: true,
        outputCapIncludesReasoning: true,
      },
    ],
    fetcher: async () =>
      Response.json({
        id: 'gen:private-result',
        model: SONNET_MODEL,
        provider: SONNET_PROVIDER,
        object: 'chat.completion',
        created: 1,
        system_fingerprint: null,
        choices: [
          {
            index: 0,
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: JSON.stringify({
                schemaVersion: 1,
                eventTypes: [],
                musicGenres: [{ id: 'jazz_blues', evidence: ['jazz concert'] }],
                abstainedHeads: [],
              }),
            },
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0.02 },
      }),
  };
  const result = await collect({ allPublished: true }, config);
  expect(result.exitCode).toBe(0);
  await t.instance.flush();
  const ledger = t.traces.getFinishedSpans().filter((s) => s.name === 'collector.ledger');
  expect(ledger).toHaveLength(2);
  expect(ledger.map((s) => s.attributes['collector.operation']).sort()).toEqual([
    'reserve',
    'settle',
  ]);
  expect(ledger.every((s) => s.spanContext().traceId === result.telemetry?.traceId)).toBe(true);
  const cost = t.metrics
    .getMetrics()
    .flatMap((r) => r.scopeMetrics.flatMap((s) => s.metrics))
    .filter((m) => m.descriptor.name === 'collector.knownCostUsd');
  expect(cost.map((m) => m.dataPoints.map((p) => p.value)).flat()).toEqual([0.02]);
  const text = JSON.stringify(
    t.logs.getFinishedLogRecords().map((l) => ({ body: l.body, attributes: l.attributes })),
  );
  expect(text).not.toContain('dummy-private-model-key');
  expect(text).not.toContain('gen:private-result');
  expect(text).not.toContain('jazz concert');
});
it('reconciles delayed acknowledgments by batch, not by signal', async () => {
  vi.useFakeTimers();
  const replies: ((result: { code: number }) => void)[] = [];
  const instance = createCollectorTelemetry({
    enabled: true,
    spanExporter: {
      export: (_spans, callback) => replies.push(callback),
      shutdown: async () => {},
    },
    exportTimeoutMs: 20,
  });
  try {
    for (let i = 0; i < 65; i++) instance.start({ stage: 'fetch' }).end({ outcome: 'success' });
    const flushing = instance.flush();
    await vi.advanceTimersByTimeAsync(20);
    expect(replies).toHaveLength(3);
    expect((await flushing).diagnostics).toEqual(['telemetry-traces-export-unconfirmed']);
    replies[0]!({ code: 0 });
    replies[1]!({ code: 1 });
    expect(instance.diagnostics()).toEqual([
      'telemetry-traces-export-failed',
      'telemetry-traces-export-unconfirmed',
    ]);
    replies[2]!({ code: 0 });
    expect(await instance.shutdown()).toEqual({
      ok: false,
      diagnostics: ['telemetry-traces-export-failed'],
    });
  } finally {
    vi.useRealTimers();
  }
});
it('cancels queued exporter timers within shutdown budget and ignores late callbacks', async () => {
  vi.useFakeTimers();
  const callbacks: ((result: { code: number }) => void)[] = [];
  const instance = createCollectorTelemetry({
    enabled: true,
    spanExporter: {
      export(_spans, callback) {
        callbacks.push(callback);
      },
      shutdown: async () => new Promise(() => {}),
    },
    exportTimeoutMs: 10000,
    shutdownTimeoutMs: 20,
  });
  try {
    for (let i = 0; i < 100; i++) {
      const span = instance.start({ stage: 'fetch' });
      span.end({ outcome: 'success' });
    }
    const stopping = instance.shutdown();
    await vi.advanceTimersByTimeAsync(100);
    const result = await stopping;
    expect(result.ok).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    const before = instance.diagnostics();
    for (const callback of callbacks) callback({ code: 0 });
    expect(instance.diagnostics()).toEqual(before);
  } finally {
    vi.useRealTimers();
  }
});

it.each(['logs', 'metrics'] as const)(
  'bounds hanging %s delivery independently',
  async (signal) => {
    const hanging = {
      export: () => {},
      forceFlush: async () => {},
      shutdown: async () => new Promise<void>(() => {}),
    };
    const instance = createCollectorTelemetry({
      enabled: true,
      ...(signal === 'logs' ? { logExporter: hanging } : { metricExporter: hanging }),
      exportTimeoutMs: 20,
      shutdownTimeoutMs: 150,
    });
    instances.push(instance);
    await inStage(instance, { stage: 'run' }, async () => {});
    const started = performance.now();
    const result = await instance.shutdown();
    expect(performance.now() - started).toBeLessThan(500);
    expect(result.ok).toBe(false);
    expect(result.diagnostics.some((code) => code.includes(signal))).toBe(true);
  },
);
