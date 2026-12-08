// Historical fixture contract: explicitly replay the full saved programme.
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { Socket } from 'node:net';
import { Writable, Readable } from 'node:stream';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createOpenRouterAdapter, type AttemptRequest } from '../src/models/openrouter.js';
import {
  OtlpSettingsSchema,
  telemetryFromEnvironment,
  parseOtlpHeaders,
  validateAmbientOtlp,
  createOtlpSession,
  checkOtlpDelivery,
  type OtlpSession,
} from '../src/observability/otlp.js';
import { withCliTelemetry } from '../src/observability/cli-lifecycle.js';
import { runCollectorCli } from '../src/cli/app.js';
import { collect, type CollectServices } from '../src/collector/collect.js';
import { ProviderRegistrySchema, CollectionReportSchema } from '@raus-in-berlin/events';
import { report as fixtureReport } from './fixtures/storage-domain.js';
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(cleanup.splice(0).map((fn) => fn()));
});
async function server(
  status = 200,
  hang = false,
  retryAfter?: string,
  holdResponse?: (respond: () => void) => void,
) {
  const received: { path: string; headers: Record<string, string>; body: unknown }[] = [];
  const active = new Set<Writable>();
  const spy = vi.spyOn(http, 'request').mockImplementation(((
    url: URL,
    options: { headers: Record<string, string> },
    respond: (response: Readable & { statusCode: number; headers: Record<string, string> }) => void,
  ) => {
    const chunks: Buffer[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const request = new Writable({
      write(chunk, _encoding, done) {
        chunks.push(Buffer.from(chunk));
        done();
      },
      final(done) {
        received.push({
          path: url.pathname,
          headers: options.headers,
          body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
        });
        if (!hang) {
          const acknowledge = () => {
            const response = Object.assign(Readable.from([Buffer.from('{}')]), {
              statusCode: status,
              headers: retryAfter ? { 'retry-after': retryAfter } : {},
            });
            respond(response);
            response.once('end', () => {
              if (timer) clearTimeout(timer);
              active.delete(request);
            });
          };
          if (holdResponse) holdResponse(acknowledge);
          else queueMicrotask(acknowledge);
        }
        done();
      },
      destroy(error, done) {
        if (timer) clearTimeout(timer);
        active.delete(request);
        done(error);
      },
    });
    active.add(request);
    Object.assign(request, {
      setHeader() {},
      setTimeout(ms: number, callback: () => void) {
        timer = setTimeout(callback, Math.max(1, ms));
        return request;
      },
    });
    return request;
  }) as typeof http.request);
  syncBuiltinESMExports();
  cleanup.push(async () => {
    spy.mockRestore();
    syncBuiltinESMExports();
    for (const request of active) request.destroy();
  });
  return { endpoint: 'http://127.0.0.1:4318', received, active };
}
function configured(endpoint: string) {
  return {
    settings: OtlpSettingsSchema.parse({
      enabled: true,
      endpoint,
      headers: { authorization: 'Bearer dummy-test-token', 'dash0-dataset': 'offline-fixture' },
      requestTimeoutMs: 50,
      shutdownTimeoutMs: 400,
    }),
    diagnostics: [],
  };
}
function session(endpoint: string) {
  const value = createOtlpSession(configured(endpoint), ['provider:fixture'], {});
  cleanup.push(() => value.shutdown());
  return value;
}

it('exports only allowlisted GenAI attributes from dispatched OpenRouter calls', async () => {
  const payloads: string[] = [];
  const receiver = http.createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    if (request.url === '/v1/traces') payloads.push(Buffer.concat(chunks).toString());
    response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
  });
  await new Promise<void>((resolve, reject) => {
    receiver.once('error', reject);
    receiver.listen(0, '127.0.0.1', resolve);
  });
  const address = receiver.address();
  if (!address || typeof address === 'string') throw new Error('Expected loopback receiver');
  const port = address.port;
  const guard = vi.mocked(Socket.prototype.connect);
  const blocked = guard.getMockImplementation()!;
  guard.mockRestore();
  const connect = Socket.prototype.connect;
  vi.spyOn(Socket.prototype, 'connect').mockImplementation(function (this: Socket, ...args) {
    // Node's HTTP agent supplies normalized connect arguments, wrapped in an array.
    const options = (Array.isArray(args[0]) ? args[0][0] : args[0]) as
      { host?: string; port?: number } | undefined;
    if (options?.host !== '127.0.0.1' || Number(options.port) !== port)
      throw new Error('Only the test OTLP receiver is allowed');
    return Reflect.apply(connect, this, args);
  });
  const configuration = configured(`http://127.0.0.1:${port}`);
  const enabled = createOtlpSession(
    {
      ...configuration,
      settings: { ...configuration.settings, requestTimeoutMs: 300, shutdownTimeoutMs: 2_000 },
    },
    [],
    {},
  );
  const disabled = createOtlpSession({ settings: { enabled: false }, diagnostics: [] });
  try {
    const fakeOpenRouter = vi
      .fn()
      .mockImplementationOnce(async () =>
        Response.json({
          id: 'PRIVATE_GENERATION_ID',
          object: 'chat.completion',
          system_fingerprint: null,
          created: 1,
          model: 'anthropic/claude-sonnet-5.5-20261130',
          provider: 'PRIVATE_PROVIDER',
          choices: [
            {
              index: 0,
              finish_reason: 'stop',
              message: { role: 'assistant', content: 'PRIVATE_REPLY' },
            },
          ],
          usage: { prompt_tokens: 17, completion_tokens: 3, total_tokens: 20, cost: 0.00123 },
        }),
      )
      .mockImplementationOnce(async () =>
        Response.json(
          {
            model: 'https://private.invalid/not-a-model',
            error: { message: 'PRIVATE_ERROR' },
            usage: { prompt_tokens: 'PRIVATE_BAD_TOKEN_COUNT', completion_tokens: -1, cost: -0.5 },
            openrouter_metadata: { url: 'https://private.invalid/routing' },
          },
          { status: 429 },
        ),
      )
      .mockImplementationOnce(async () => {
        throw new Error('PRIVATE_DISABLED_TRANSPORT');
      });
    const request: AttemptRequest<string> = {
      operation: 'parser-repair',
      attemptId: 'run:fixture:attempt:1',
      promptVersion: 'fixture',
      system: 'PRIVATE_SYSTEM',
      input: 'PRIVATE_PROMPT https://private.invalid/input',
      settings: {
        model: 'anthropic/claude-sonnet-5.5',
        allowedProviders: ['Anthropic'],
        reasoningEffort: 'none',
        maxOutputTokens: 20,
        timeoutMs: 1_000,
        maxPromptBytes: 1_024,
        maxResponseBytes: 4_096,
      },
      output: { kind: 'text', schema: z.string() },
    };
    const adapter = (signals: OtlpSession['telemetry']) =>
      createOpenRouterAdapter({
        apiKey: 'PRIVATE_TEST_KEY',
        maxConcurrent: 1,
        signals,
        incidentId: '349',
        fetcher: fakeOpenRouter,
        gate: {
          async authorize(identity) {
            if (identity.attemptId.endsWith(':3')) throw new Error('PRIVATE_RESERVATION_DENIAL');
            return { reservationId: 'fixture' };
          },
          async settle() {},
        },
      });
    const repair = adapter(enabled.telemetry);
    const parent = enabled.telemetry.start({ stage: 'generation' });
    const success = await parent.within(() => repair.attempt(request));
    parent.end({ outcome: 'success' });
    expect(success).toMatchObject({ ok: true, text: 'PRIVATE_REPLY', settlementRecorded: true });
    expect(
      await repair.attempt({ ...request, attemptId: 'legacy-repair:fixture:2' }),
    ).toMatchObject({ ok: false, error: 'rate-limit' });
    await expect(
      repair.attempt({ ...request, attemptId: 'run:fixture:attempt:3' }),
    ).rejects.toThrow('PRIVATE_RESERVATION_DENIAL');
    expect(
      await adapter(disabled.telemetry).attempt({ ...request, attemptId: 'fixture:4' }),
    ).toMatchObject({ error: 'transport' });
    expect(fakeOpenRouter).toHaveBeenCalledTimes(3);
    expect(await enabled.shutdown()).toEqual({ ok: true, diagnostics: [] });

    type WireSpan = {
      name: string;
      spanId: string;
      parentSpanId?: string;
      kind: number;
      attributes: {
        key: string;
        value: { stringValue?: string; intValue?: string | number; doubleValue?: number };
      }[];
      status: { code?: number; message?: string };
      events?: unknown[];
    };
    const spans: WireSpan[] = payloads
      .flatMap((json) => JSON.parse(json).resourceSpans)
      .flatMap((resource) => resource.scopeSpans)
      .flatMap((scope) => scope.spans);
    const modelSpans = spans.filter((span) => span.kind === 3);
    expect(modelSpans).toHaveLength(2);
    const attrs = (span: WireSpan) =>
      Object.fromEntries(
        span.attributes.map(({ key, value }) => [
          key,
          value.stringValue ?? value.doubleValue ?? Number(value.intValue),
        ]),
      );
    const [good, failed] = modelSpans as [WireSpan, WireSpan];
    const base = {
      'gen_ai.operation.name': 'chat',
      'gen_ai.provider.name': 'openrouter',
      'gen_ai.request.model': 'anthropic/claude-sonnet-5.5',
      'collector.incident.id': '349',
    };
    expect(good.parentSpanId).toBe(
      spans.find((span) => span.name === 'collector.generation')?.spanId,
    );
    expect(attrs(good)).toEqual({
      ...base,
      'collector.attempt.id': 'run:fixture:attempt:1',
      'gen_ai.response.model': 'anthropic/claude-sonnet-5.5-20261130',
      'gen_ai.usage.input_tokens': 17,
      'gen_ai.usage.output_tokens': 3,
      'collector.model.cost.usd': 0.00123,
    });
    expect(attrs(failed)).toEqual({ ...base, 'collector.attempt.id': 'legacy-repair:fixture:2' });
    expect(failed.status).toEqual({ code: 2 });
    expect(payloads.join('')).not.toMatch(/PRIVATE_|private\.invalid|openrouter\.ai/);
  } finally {
    await enabled.shutdown();
    await disabled.shutdown();
    vi.mocked(Socket.prototype.connect).mockRestore();
    vi.spyOn(Socket.prototype, 'connect').mockImplementation(blocked);
    await new Promise<void>((resolve, reject) =>
      receiver.close((e) => (e ? reject(e) : resolve())),
    );
  }
});

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'otlp-collection-'));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const registry = ProviderRegistrySchema.parse(fixtureReport.registry);
  const clock = () => '2026-10-24T12:00:00Z';
  const services: CollectServices = {
    registry,
    clock,
    allocateRunId: () => 'run:otlp-fixture',
    paths: {
      masterPath: join(directory, 'master.json'),
      reportDirectory: join(directory, 'reports'),
      captureDirectory: join(directory, 'captures'),
      ledgerDirectory: join(directory, 'ledger'),
    },
    createRuntime: () => ({ clock, transport: { get: vi.fn() } }),
    adapters: {},
  };
  services.adapters = {
    'provider:fixture': {
      definition: registry.providers[0]!,
      collect: async ({ runId }) => {
        const report = CollectionReportSchema.parse(
          JSON.parse(JSON.stringify(fixtureReport).replaceAll('run:fixture', runId)),
        );
        const provider = report.results[0]!;
        provider.startedAt = clock();
        provider.finishedAt = clock();
        for (const source of provider.sources) {
          source.startedAt = clock();
          source.finishedAt = clock();
          for (const observation of source.observations)
            observation.facts.sourceLabels = [
              { field: 'category', value: 'Concert' },
              { field: 'genre', value: 'Rock' },
            ];
        }
        return provider;
      },
    },
  };
  return services;
}
it('defaults off without reading other environment inputs and rejects unknown header syntax/encoding', () => {
  const environment = new Proxy(
    {},
    {
      get(_object, key) {
        if (key === 'WGB_TELEMETRY_ENABLED') return undefined;
        throw new Error('Unexpected environment discovery');
      },
    },
  );
  expect(telemetryFromEnvironment(environment)).toEqual({
    settings: { enabled: false },
    diagnostics: [],
  });
  expect(parseOtlpHeaders('Authorization=Bearer%20dummy-token,Dash0-Dataset=fixture')).toEqual({
    authorization: 'Bearer dummy-token',
    'dash0-dataset': 'fixture',
  });
  for (const header of [
    'x-secret=private',
    'authorization=Bearer%0Aprivate',
    'authorization=Bearer%20a,Authorization=Bearer%20a',
    'authorization=%ZZ',
    '%41uthorization=Bearer%20dummy',
    '%78-secret=private',
  ])
    expect(() => parseOtlpHeaders(header)).toThrow();
});
it.each([
  'http://remote.example',
  'https://user:secret@example.invalid',
  'https://example.invalid/?token=private',
  'https://example.invalid/#private',
])('rejects unsafe endpoint %s without echoing it', (endpoint) => {
  const result = telemetryFromEnvironment({
    WGB_TELEMETRY_ENABLED: 'true',
    OTEL_EXPORTER_OTLP_ENDPOINT: endpoint,
  });
  expect(result).toEqual({
    settings: { enabled: false },
    diagnostics: ['telemetry-configuration-invalid'],
  });
});
it('refuses unsupported/conflicting generic/per-signal ambient headers and certificate file inputs before construction', () => {
  const config = configured('https://ingress.example.invalid');
  for (const name of [
    'OTEL_EXPORTER_OTLP_HEADERS',
    'OTEL_EXPORTER_OTLP_TRACES_HEADERS',
    'OTEL_EXPORTER_OTLP_LOGS_HEADERS',
    'OTEL_EXPORTER_OTLP_METRICS_HEADERS',
  ]) {
    expect(() => validateAmbientOtlp(config.settings, { [name]: 'X-Secret=private' })).toThrow();
    expect(() =>
      validateAmbientOtlp(config.settings, { [name]: 'Authorization=Bearer%20different' }),
    ).toThrow();
    expect(() =>
      validateAmbientOtlp(config.settings, {
        [name]: 'Authorization=Bearer%20dummy-test-token,Dash0-Dataset=offline-fixture',
      }),
    ).not.toThrow();
  }
  for (const prefix of [
    'OTEL_EXPORTER_OTLP',
    'OTEL_EXPORTER_OTLP_TRACES',
    'OTEL_EXPORTER_OTLP_LOGS',
    'OTEL_EXPORTER_OTLP_METRICS',
  ])
    for (const suffix of ['CERTIFICATE', 'CLIENT_CERTIFICATE', 'CLIENT_KEY'])
      expect(() =>
        validateAmbientOtlp(config.settings, { [`${prefix}_${suffix}`]: '/private/secret-key' }),
      ).toThrow();
});
it('validates actual process ambient state even when a programmatic caller supplies a safe snapshot', () => {
  vi.stubEnv('OTEL_EXPORTER_OTLP_TRACES_HEADERS', 'x-secret=private');
  const value = createOtlpSession(configured('https://ingress.example.invalid'), [], {});
  expect(value.configured).toBe(false);
  expect(value.diagnostics).toEqual(['telemetry-configuration-invalid']);
});
it('uses genuine official HTTP/JSON serializers for all three signals and returns transport ack distinct from visibility', async () => {
  const fake = await server();
  const value = session(fake.endpoint);
  const result = await checkOtlpDelivery(value);
  expect(value.configured).toBe(true);
  expect(
    result.transportAccepted,
    JSON.stringify({ result, received: fake.received.map((r) => r.path) }),
  ).toBe(true);
  expect(result.backendVisibility).toBe('not-verified');
  expect(result.diagnostics).toEqual([]);
  expect(result.telemetry?.traceId).toMatch(/^[a-f0-9]{32}$/);
  expect(fake.received.map((r) => r.path).sort()).toEqual([
    '/v1/logs',
    '/v1/metrics',
    '/v1/traces',
  ]);
  for (const request of fake.received) {
    expect(request.headers.authorization).toBe('Bearer dummy-test-token');
    expect(request.headers['dash0-dataset']).toBe('offline-fixture');
    expect(request.headers['Content-Type'] ?? request.headers['content-type']).toContain(
      'application/json',
    );
    expect(JSON.stringify(request.body)).not.toContain('dummy-test-token');
  }
  const byPath = new Map(fake.received.map((r) => [r.path, r.body]));
  expect(byPath.get('/v1/traces')).toHaveProperty('resourceSpans');
  expect(byPath.get('/v1/logs')).toHaveProperty('resourceLogs');
  expect(byPath.get('/v1/metrics')).toHaveProperty('resourceMetrics');
});
it('clears each wrapper deadline when the receiver acknowledges during shutdown', async () => {
  const responses: (() => void)[] = [];
  const fake = await server(200, false, undefined, (respond) => responses.push(respond));
  const config = configured(fake.endpoint);
  const value = createOtlpSession({
    ...config,
    settings: { ...config.settings, requestTimeoutMs: 500, shutdownTimeoutMs: 2100 },
  });
  cleanup.push(() => value.shutdown());
  const delivery = checkOtlpDelivery(value);
  await vi.waitFor(
    () =>
      expect(value.telemetry.diagnostics()).toEqual([
        'telemetry-logs-export-unconfirmed',
        'telemetry-metrics-export-unconfirmed',
        'telemetry-traces-export-unconfirmed',
      ]),
    { interval: 5 },
  );
  expect(responses).toHaveLength(3);
  for (const respond of responses) respond();
  expect(await delivery).toMatchObject({ transportAccepted: true, diagnostics: [] });
  expect(await value.shutdown()).toEqual({ ok: true, diagnostics: [] });
  expect(value.acknowledgedSignals()).toEqual(['logs', 'metrics', 'traces']);
});
it.each([
  [
    { gitSha: 'A'.repeat(40), runId: '004271', attempt: '2 invalid' },
    { 'cicd.pipeline.run.id': '004271' },
  ],
  [
    { gitSha: 'ab'.repeat(20), runId: '12e5', attempt: '3' },
    { 'vcs.ref.head.revision': 'ab'.repeat(20), 'cicd.pipeline.run.attempt': '3' },
  ],
] as const)(
  'omits each malformed scheduled attribute without automatic resource discovery',
  async (ci, allowed) => {
    const fake = await server();
    vi.stubEnv('OTEL_RESOURCE_ATTRIBUTES', 'host.name=private-host,process.pid=123');
    vi.stubEnv('OTEL_SERVICE_NAME', 'private-service');
    vi.stubEnv('GITHUB_SHA', 'ef'.repeat(20));
    vi.stubEnv('GITHUB_RUN_ID', '999999999');
    vi.stubEnv('GITHUB_RUN_ATTEMPT', '9');
    const value = createOtlpSession(configured(fake.endpoint), [], {}, ci);
    cleanup.push(() => value.shutdown());
    expect((await checkOtlpDelivery(value)).transportAccepted).toBe(true);
    const base = {
      'service.name': 'raus-event-collector',
      'service.version': '1',
      'deployment.environment.name': 'production',
      'telemetry.policy.version': '2',
    };
    for (const { body, path } of fake.received) {
      const [blocks] = Object.values(
        body as Record<
          string,
          { resource: { attributes: { key: string; value: { stringValue: string } }[] } }[]
        >,
      );
      expect(blocks).toHaveLength(1);
      const attrs = blocks![0]!.resource.attributes;
      expect(Object.fromEntries(attrs.map(({ key, value }) => [key, value.stringValue]))).toEqual(
        path === '/v1/metrics' ? base : { ...base, ...allowed },
      );
    }
  },
);
it('normalizes case/encoding safely and never forwards unrelated environment variables', async () => {
  const fake = await server();
  vi.stubEnv(
    'OTEL_EXPORTER_OTLP_HEADERS',
    'Authorization=Bearer%20dummy-test-token,Dash0-Dataset=offline-fixture',
  );
  vi.stubEnv('OTEL_EXPORTER_OTLP_TRACES_HEADERS', 'authorization=Bearer%20dummy-test-token');
  vi.stubEnv('PRIVATE_UNRELATED_KEY', 'unrelated-private-key');
  const value = session(fake.endpoint);
  expect((await checkOtlpDelivery(value)).transportAccepted).toBe(true);
  expect(JSON.stringify(fake.received)).not.toContain('unrelated-private-key');
});
it.each([false, true])(
  'preserves authoritative master/full report during failed or hung export (hang=%s)',
  async (hang) => {
    const fake = await server(400, hang);
    const value = session(fake.endpoint);
    const services = await fixture();
    const errors: string[] = [];
    const result = await withCliTelemetry(
      {
        services,
        create: () => value,
        stderr: (text) => {
          errors.push(text);
        },
      },
      async (services) => collect({ allPublished: true }, services),
    );
    expect(result.exitCode).toBe(0);
    expect(result.committed).toBe(true);
    expect(JSON.parse(await readFile(services.paths.masterPath, 'utf8')).runs[0].runId).toBe(
      result.runId,
    );
    expect(JSON.parse(await readFile(result.reportPath!, 'utf8')).telemetry).toEqual(
      result.telemetry,
    );
    for (const signal of ['logs', 'metrics', 'traces'])
      expect(errors.join('')).toContain(
        `telemetry-${signal}-export-${hang ? 'unconfirmed' : 'failed'}`,
      );
    expect(errors.join('')).not.toContain(`-export-${hang ? 'failed' : 'unconfirmed'}`);
    expect(errors.join('')).not.toContain('dummy-test-token');
    expect(errors.join('')).not.toContain(fake.endpoint);
  },
);
it('does not create telemetry for help/sources/validate/snapshot or invalid collect options', async () => {
  const services = await fixture();
  const create = vi.fn(() => session('http://127.0.0.1:1'));
  const output: string[] = [];
  const dependencies = {
    createServices: async () => services,
    createTelemetry: create,
    io: {
      stdout: (text: string) => {
        output.push(text);
      },
      stderr: (text: string) => {
        output.push(text);
      },
    },
  };
  for (const args of [
    ['--help'],
    ['sources'],
    ['validate'],
    ['snapshot', '--output', join(tmpdir(), 'unused-otlp-snapshot.json')],
    ['collect', '--from', 'bad'],
  ])
    await runCollectorCli(args, dependencies);
  expect(create).not.toHaveBeenCalled();
});
it('cleans signal subscription and shuts down on application error without hiding it', async () => {
  const services = await fixture();
  const value = createOtlpSession({ settings: { enabled: false }, diagnostics: [] });
  const stop = vi.spyOn(value, 'shutdown');
  const unsubscribe = vi.fn();
  let handler: (signal: 'SIGINT' | 'SIGTERM') => void = () => {};
  const failure = new Error('private application failure');
  await expect(
    withCliTelemetry(
      {
        services,
        create: () => value,
        signals: {
          subscribe(listener) {
            handler = listener;
            return unsubscribe;
          },
        },
        stderr: () => {},
      },
      async (services, interrupted) => {
        handler('SIGTERM');
        expect(services.signal?.aborted).toBe(true);
        expect(interrupted()).toBe(true);
        throw failure;
      },
    ),
  ).rejects.toBe(failure);
  expect(stop).toHaveBeenCalledOnce();
  expect(unsubscribe).toHaveBeenCalledOnce();
});
it('explicit telemetry check skips cleanly when unconfigured and performs no service/source/model work', async () => {
  const createServices = vi.fn(async () => fixture());
  const output: string[] = [];
  expect(
    await runCollectorCli(['telemetry-check'], {
      createServices,
      createTelemetry: () => createOtlpSession({ settings: { enabled: false }, diagnostics: [] }),
      io: {
        stdout: (text) => {
          output.push(text);
        },
        stderr: (text) => {
          output.push(text);
        },
      },
    }),
  ).toBe(2);
  expect(createServices).not.toHaveBeenCalled();
  expect(output.join('')).toContain('not-verified');
});

it.each([429, 503, 0])(
  'drains official native retries/timeouts and leaves no request/socket timers after shutdown (%s)',
  async (status) => {
    const fake = await server(status || 200, status === 0, '0');
    const value = session(fake.endpoint);
    const services = await fixture();
    let delivered = 0;
    const realSetTimeout = globalThis.setTimeout;
    const realClearTimeout = globalThis.clearTimeout;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const set = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      callback: (...args: unknown[]) => void,
      ms?: number,
      ...args: unknown[]
    ) => {
      const timer = realSetTimeout(() => {
        timers.delete(timer);
        callback(...args);
      }, ms);
      timers.add(timer);
      return timer;
    }) as typeof setTimeout);
    const clear = vi.spyOn(globalThis, 'clearTimeout').mockImplementation(((
      timer: ReturnType<typeof setTimeout>,
    ) => {
      timers.delete(timer);
      realClearTimeout(timer);
    }) as typeof clearTimeout);
    try {
      const result = await collect(
        { allPublished: true },
        { ...services, telemetry: value.telemetry },
      );
      expect(result.committed).toBe(true);
      const start = performance.now();
      await value.shutdown();
      expect(performance.now() - start).toBeLessThan(400);
      expect(fake.active.size).toBe(0);
      expect(timers.size).toBe(0);
      delivered = fake.received.length;
      await new Promise<void>((resolve) => realSetTimeout(resolve, 80));
      expect(fake.received.length).toBe(delivered);
    } finally {
      set.mockRestore();
      clear.mockRestore();
    }
  },
);
it('unsubscribe failure cannot skip exporter shutdown or change a committed collection result', async () => {
  const services = await fixture();
  const value = createOtlpSession({ settings: { enabled: false }, diagnostics: [] });
  const shutdown = vi.spyOn(value, 'shutdown');
  const errors: string[] = [];
  const result = await withCliTelemetry(
    {
      services,
      create: () => value,
      signals: {
        subscribe: () => () => {
          throw new Error('private subscriber exception');
        },
      },
      stderr: (text) => {
        errors.push(text);
      },
    },
    async (services) => collect({ allPublished: true }, services),
  );
  expect(result.committed).toBe(true);
  expect(result.exitCode).toBe(0);
  expect(shutdown).toHaveBeenCalledOnce();
  expect(errors.join('')).toContain('telemetry-signal-unsubscribe-failed');
  expect(errors.join('')).not.toContain('private subscriber exception');
});
