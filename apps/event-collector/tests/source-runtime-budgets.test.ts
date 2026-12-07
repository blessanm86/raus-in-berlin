import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import {
  ProviderRegistrySchema,
  SourceOccurrenceSchema,
  type ProviderAdapter,
} from '@raus-in-berlin/events';
import { collect, type CollectServices, type ProviderRuntime } from '../src/collector/collect.js';
import { DetailedReportSchema } from '../src/collector/report.js';
import { SourceTransport } from '../src/sources/transport.js';
import { crawlSource, gateProviders } from '../src/sources/coverage.js';
import { VenueHealthHistorySchema, venueHealthRun } from '../src/storage/venue-health.js';
import { DEFAULT_SOURCE_RUNTIME, sourceRuntimePolicy } from '../src/sources/runtime-policy.js';
import { runCollectorCli } from '../src/cli/app.js';
import { kesselhausRegistry } from '../src/venues/kesselhaus/definition.js';
import { domain } from './fixtures/storage-domain.js';
const directories: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});
async function fixture(oneProvider = false) {
  const path = await mkdtemp(join(tmpdir(), 'source-runtime-'));
  directories.push(path);
  const keys = ['a', 'b'];
  const venueKey = (key: string) => (oneProvider ? 'a' : key);
  const registry = ProviderRegistrySchema.parse({
    schemaVersion: 1,
    venues: keys
      .filter((key) => venueKey(key) === key)
      .map((key) => ({
        schemaVersion: 1,
        id: `venue:${key}`,
        aliases: [],
        name: key,
        locationIds: keys.filter((k) => venueKey(k) === key).map((k) => `location:${k}`),
        state: 'enabled',
        blockedReason: null,
        sourceUrls: ['https://budget.example/'],
      })),
    locations: keys.map((key) => ({
      schemaVersion: 1,
      id: `location:${key}`,
      aliases: [],
      name: key,
      venueId: `venue:${venueKey(key)}`,
      parentLocationId: null,
      address: null,
      sourceUrls: [],
    })),
    sources: keys.map((key) => ({
      schemaVersion: 1,
      id: `source:${key}`,
      adapterVersion: 'budget-fixture-v1',
      origin: 'venue-owned',
      venuePageUrl: 'https://budget.example/',
      delegationUrl: null,
      allowedHosts: ['budget.example'],
      entryUrls: [`https://budget.example/${key}`],
      servedVenueIds: [`venue:${venueKey(key)}`],
      servedLocationIds: [`location:${key}`],
      discovery: 'api',
      terminationRule: 'Explicit fixture end',
      emptyResultRule: 'Explicit fixture zero',
      maxRequests: 10,
      maxDurationMs: 60000,
    })),
    providers: keys
      .filter((key) => venueKey(key) === key)
      .map((key) => ({
        schemaVersion: 1,
        id: `provider:${key}`,
        venueId: `venue:${key}`,
        sourceIds: keys.filter((k) => venueKey(k) === key).map((k) => `source:${k}`),
        locationIds: keys.filter((k) => venueKey(k) === key).map((k) => `location:${k}`),
        state: 'enabled',
        blockedReason: null,
        coverageContractVersion: 'budget-fixture-v1',
        acceptanceUnit: 'whole-provider',
        fixturePaths: ['tests/source-runtime-budgets.test.ts'],
      })),
  });
  const adapters: Record<string, ProviderAdapter<ProviderRuntime>> = {};
  for (const provider of registry.providers) {
    adapters[provider.id] = {
      definition: provider,
      async collect(request, runtime) {
        const startedAt = runtime.clock();
        const sources = await Promise.all(
          registry.sources
            .filter((s) => provider.sourceIds.includes(s.id))
            .map((source) => {
              const key = source.id.slice('source:'.length);
              return crawlSource(
                {
                  ...request,
                  source,
                  fixture: {
                    adapterVersion: source.adapterVersion,
                    passed: true,
                    reference: 'synthetic offline fixture',
                  },
                },
                {
                  now: () => Date.parse(runtime.clock()),
                  transport: {
                    get: (url, signal, budget) =>
                      runtime.transport.get(
                        url,
                        runtime.signal
                          ? AbortSignal.any([runtime.signal, ...(signal ? [signal] : [])])
                          : signal,
                        budget,
                      ),
                  },
                  parse: (page) => {
                    const evidence = {
                      sourceId: source.id,
                      runId: request.runId,
                      url: page.url,
                      captureHash: page.capture.sha256,
                      locator: 'fixture',
                      excerpt: null,
                    };
                    const observation = SourceOccurrenceSchema.parse({
                      ...structuredClone(domain.sourceOccurrences[0]),
                      id: `observation:${key}`,
                      identity: {
                        sourceId: source.id,
                        occurrenceKey: `performance:${key}`,
                        keyStrength: 'native_performance_id',
                        nativePerformanceId: key,
                        productionId: null,
                        aliases: [],
                      },
                      eventUrl: `https://budget.example/${key}`,
                      evidence: [evidence],
                      facts: {
                        ...domain.sourceOccurrences[0].facts,
                        title: `Concert ${key}`,
                        lifecycle: 'scheduled',
                        sourceLabels: [
                          { field: 'category', value: 'Concert' },
                          { field: 'genre', value: 'Rock' },
                        ],
                        locationIds: [`location:${key}`],
                      },
                      firstSeenAt: runtime.clock(),
                      lastSeenAt: runtime.clock(),
                      lastConfirmedAt: null,
                      lastConfirmedRunId: null,
                    });
                    return {
                      observations: [observation],
                      links: [],
                      termination: 'source-end',
                      emptyEvidence: false,
                      hydrationMatched: true,
                      scopeProven: true,
                      locationIds: source.servedLocationIds,
                      evidenceLocator: 'fixture-end',
                    };
                  },
                },
              );
            }),
        );
        return gateProviders({
          registry,
          ...request,
          startedAt,
          finishedAt: runtime.clock(),
          sources,
        }).find((p) => p.providerId === provider.id)!;
      },
    };
  }
  let id = 0;
  const services: CollectServices = {
    registry,
    adapters,
    paths: {
      masterPath: join(path, 'master.json'),
      reportDirectory: join(path, 'reports'),
      captureDirectory: join(path, 'captures'),
      ledgerDirectory: join(path, 'ledgers'),
    },
    clock: () => new Date().toISOString(),
    allocateRunId: () => `run:runtime-${++id}`,
  };
  return { services, path };
}
const ok = () =>
  new Response('synthetic programme', { headers: { 'content-type': 'application/json' } });
it('rejects invalid callable controls before even reading services paths or creating runtime', async () => {
  const f = await fixture(),
    paths = vi.fn(() => f.services.paths),
    runtime = vi.fn();
  const services = { ...f.services, createRuntime: runtime };
  Object.defineProperty(services, 'paths', { get: paths });
  for (const request of [
    { sourceMaxRequests: 0 },
    { sourceMaxRequests: 50001 },
    { sourceMaxRequests: 1.5 },
    { sourceMaxRequests: NaN },
    { sourceMaxRequests: Infinity },
    { sourceRunTimeoutMs: 0 },
    { sourceRunTimeoutMs: 7200001 },
    { sourceRunTimeoutMs: -1 },
    { sourceRunTimeoutMs: '1000' },
    { sourceMaxRequests: [100, 200] },
    { from: '2026-11-02', to: '2026-11-01' },
  ])
    expect((await collect(request as never, services)).exitCode).toBe(1);
  expect(paths).not.toHaveBeenCalled();
  expect(runtime).not.toHaveBeenCalled();
  expect(await readdir(f.path)).toEqual([]);
});
it('keeps exact defaults and supplies immutable configured policy to a trusted runtime before caller mutation', async () => {
  const f = await fixture();
  const request = { sourceMaxRequests: 12000, sourceRunTimeoutMs: 1800000, dryRun: true };
  let policy:
    Parameters<NonNullable<CollectServices['createRuntime']>>[0]['sourceRuntime'] | undefined;
  f.services.createRuntime = async (context) => {
    policy = context.sourceRuntime;
    expect(Object.isFrozen(context)).toBe(true);
    expect(Object.isFrozen(policy)).toBe(true);
    expect(() => Object.assign(policy!, { maxRequests: 1 })).toThrow();
    return {
      clock: f.services.clock,
      transport: new SourceTransport({
        runId: context.runId,
        allowedHosts: ['budget.example'],
        ...context.sourceRuntime,
        fetch: async () => ok(),
      }),
    };
  };
  const pending = collect(request, f.services);
  request.sourceMaxRequests = 1;
  request.sourceRunTimeoutMs = 1;
  const result = await pending;
  expect(result.exitCode).toBe(0);
  expect(policy).toEqual({ maxRequests: 12000, runTimeoutMs: 1800000 });
  expect(result.sourceRuntime).toBe(policy);
  expect(await readdir(f.path)).toEqual([]);
  expect(sourceRuntimePolicy({})).toEqual({ maxRequests: 1000, runTimeoutMs: 300000 });
  expect(DEFAULT_SOURCE_RUNTIME).toEqual({ maxRequests: 1000, runTimeoutMs: 300000 });
});
it('shares default native physical caps across providers, retries and redirects; preserves prior facts and records policy', async () => {
  const f = await fixture();
  let mode = 'normal';
  let aAttempts = 0;
  const calls: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    calls.push(url);
    if (mode === 'retry-redirect' && url.endsWith('/a')) {
      aAttempts++;
      return aAttempts === 1
        ? new Response('retry', { status: 503 })
        : new Response(null, {
            status: 302,
            headers: { location: 'https://budget.example/a-final' },
          });
    }
    return ok();
  });
  const first = await collect({}, f.services);
  expect(first.exitCode).toBe(0);
  expect(first.sourceRuntime).toEqual(DEFAULT_SOURCE_RUNTIME);
  expect(calls).toHaveLength(2);
  const previousFacts = first.master!.occurrences.map((o) => o.facts);
  calls.length = 0;
  mode = 'retry-redirect';
  const capped = await collect({ sourceMaxRequests: 3 }, f.services);
  expect(calls).toEqual([
    'https://budget.example/a',
    'https://budget.example/a',
    'https://budget.example/a-final',
  ]);
  expect(capped.summary.accepted).toBe(1);
  expect(capped.summary.rejected).toBe(1);
  expect(capped.exitCode).toBe(2);
  expect(capped.master!.occurrences.map((o) => o.facts)).toEqual(previousFacts);
  expect(
    capped.collection!.results[1]!.sources[0]!.diagnostics.some(
      (d) => d.code === 'transport-limit',
    ),
  ).toBe(true);
  const report = DetailedReportSchema.parse(JSON.parse(await readFile(capped.reportPath!, 'utf8')));
  expect(report.sourceRuntime).toEqual({ maxRequests: 3, runTimeoutMs: 300000 });
  const legacy = { ...report };
  delete legacy.sourceRuntime;
  expect(DetailedReportSchema.parse(legacy)).not.toHaveProperty('sourceRuntime');
  const provenanceFiles = await readdir(
    join(f.services.paths.captureDirectory, 'runs', capped.runId!.slice(4)),
  );
  const provenance = JSON.parse(
    await readFile(
      join(f.services.paths.captureDirectory, 'runs', capped.runId!.slice(4), provenanceFiles[0]!),
      'utf8',
    ),
  );
  expect(provenance.sourceRuntime).toEqual({ maxRequests: 3, runTimeoutMs: 300000 });
}, 15000);
it('separates same-host source hops from completed URL changes and persists only the hop total in health', async () => {
  const { services } = await fixture(true);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const { pathname } = new URL(String(input));
    if (pathname === '/a')
      return new Response(null, { status: 301, headers: { location: '/middle' } });
    if (pathname === '/middle')
      return new Response(null, { status: 307, headers: { location: '/final' } });
    if (pathname === '/b')
      return new Response(null, { status: 308, headers: { location: '/b-final' } });
    return ok();
  });
  const result = await collect({}, services);
  expect(result.summary.accepted).toBe(1);
  const report = DetailedReportSchema.parse(JSON.parse(await readFile(result.reportPath!, 'utf8')));
  expect(report.sourceRedirects).toEqual([
    { providerId: 'provider:a', sourceId: 'source:a', redirectHops: 2, changedFinalUrls: 1 },
    { providerId: 'provider:a', sourceId: 'source:b', redirectHops: 1, changedFinalUrls: 1 },
  ]);
  expect(result.sourceRedirects).toEqual(report.sourceRedirects);
  const health = venueHealthRun(report.collection, result.sourceRedirects);
  expect(health.providers[0]).toEqual({
    ...venueHealthRun(report.collection).providers[0],
    redirectHops: 3,
  });
  const { sourceRedirects: _, ...oldReport } = report;
  const legacy = DetailedReportSchema.parse(oldReport);
  const oldHealth = venueHealthRun(legacy.collection, legacy.sourceRedirects);
  expect(
    VenueHealthHistorySchema.parse({ schemaVersion: 1, runs: [oldHealth] }).runs[0]!.providers[0],
  ).not.toHaveProperty('redirectHops');
  const zero = await collect(
    {},
    {
      ...services,
      createRuntime: (context) => ({
        clock: services.clock,
        transport: new SourceTransport({
          runId: context.runId,
          allowedHosts: ['budget.example'],
          captureRoot: services.paths.captureDirectory,
          fetch: async () => ok(),
        }),
      }),
    },
  );
  expect(venueHealthRun(zero.collection!, zero.sourceRedirects).providers[0]!.redirectHops).toBe(0);
  // A wrapper that does not forward transport observations is not evidence of zero.
  const unobserved = await collect(
    {},
    {
      ...services,
      createRuntime: (context) => {
        const native = new SourceTransport({
          runId: context.runId,
          allowedHosts: ['budget.example'],
          captureRoot: services.paths.captureDirectory,
          fetch: async () => ok(),
        });
        return {
          clock: services.clock,
          transport: { get: (url, signal, budget) => native.get(url, signal, budget) },
        };
      },
    },
  );
  expect(
    DetailedReportSchema.parse(JSON.parse(await readFile(unobserved.reportPath!, 'utf8'))),
  ).not.toHaveProperty('sourceRedirects');
  expect(
    venueHealthRun(unobserved.collection!, unobserved.sourceRedirects).providers[0],
  ).not.toHaveProperty('redirectHops');
});
it('larger invocation settings do not override provider-specific physical ceilings', async () => {
  const f = await fixture();
  f.services.registry.sources[0]!.maxRequests = 1;
  const calls: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    calls.push(url);
    return url.endsWith('/a')
      ? new Response(null, { status: 302, headers: { location: 'https://budget.example/a-final' } })
      : ok();
  });
  const result = await collect(
    { sourceMaxRequests: 50000, sourceRunTimeoutMs: 7200000, dryRun: true },
    f.services,
  );
  expect(calls).toEqual(['https://budget.example/a', 'https://budget.example/b']);
  expect(result.summary.rejected).toBe(1);
  expect(result.summary.accepted).toBe(1);
  expect(
    result.collection!.results[0]!.sources[0]!.diagnostics.some((d) => d.code === 'request-cap'),
  ).toBe(true);
  expect(result.sourceRedirects).toEqual([
    { providerId: 'provider:a', sourceId: 'source:a', redirectHops: 1, changedFinalUrls: 0 },
    { providerId: 'provider:b', sourceId: 'source:b', redirectHops: 0, changedFinalUrls: 0 },
  ]);
});
it('native shared elapsed deadline stops later providers and preserves previously accepted facts', async () => {
  const f = await fixture();
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ok());
  const first = await collect({}, f.services);
  expect(first.exitCode).toBe(0);
  let tick = Date.now(),
    calls = 0;
  f.services.clock = () => new Date(tick).toISOString();
  f.services.createRuntime = (context) => ({
    clock: f.services.clock,
    transport: new SourceTransport({
      runId: context.runId,
      allowedHosts: ['budget.example'],
      ...context.sourceRuntime,
      now: () => tick,
      fetch: async () => {
        calls++;
        tick += context.sourceRuntime.runTimeoutMs + 1;
        return ok();
      },
    }),
  });
  const result = await collect({ sourceRunTimeoutMs: 25 }, f.services);
  expect(calls).toBe(1);
  expect(result.exitCode).toBe(2);
  expect(result.summary.accepted).toBe(0);
  expect(
    result
      .collection!.results.flatMap((p) => p.sources)
      .every((s) => s.diagnostics.some((d) => d.code === 'transport-timeout')),
  ).toBe(true);
  expect(result.master!.occurrences.map((o) => o.facts)).toEqual(
    first.master!.occurrences.map((o) => o.facts),
  );
});
it('cancellation reaches the default shared native transport and retains prior facts', async () => {
  const f = await fixture();
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ok());
  const first = await collect({}, f.services);
  expect(first.exitCode).toBe(0);
  const controller = new AbortController();
  f.services.signal = controller.signal;
  const fetch = vi.mocked(globalThis.fetch);
  fetch.mockClear();
  fetch.mockImplementation(async () => {
    controller.abort();
    return ok();
  });
  const result = await collect(
    { sourceMaxRequests: 12000, sourceRunTimeoutMs: 1800000 },
    f.services,
  );
  expect(result.exitCode).toBe(2);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(result.summary.rejected).toBe(2);
  expect(result.master!.occurrences.map((o) => o.facts)).toEqual(
    first.master!.occurrences.map((o) => o.facts),
  );
});
it('Stricli rejects invalid/duplicate controls and calendar order before service construction, without exposing arguments', async () => {
  const createServices = vi.fn(),
    stderr: string[] = [],
    stdout: string[] = [];
  const dependencies = {
    createServices,
    io: {
      stdout: (s: string) => {
        stdout.push(s);
      },
      stderr: (s: string) => {
        stderr.push(s);
      },
    },
  };
  const options = [
    ['--source-max-requests', '0'],
    ['--source-max-requests', '50001'],
    ['--source-max-requests', '1.5'],
    ['--source-max-requests', '1e3'],
    ['--source-max-requests', '0x10'],
    ['--source-run-timeout-ms', 'Infinity'],
    ['--source-run-timeout-ms', '7200001'],
    ['--source-max-requests', 'secret'],
    ['--source-max-requests', '1', '--source-max-requests=2'],
    ['--source-run-timeout-ms=10', '--source-run-timeout-ms', '10'],
    ['--to', '2026-10-01', '--from', '2026-11-01'],
  ];
  for (const flags of options)
    expect(await runCollectorCli(['collect', ...flags], dependencies)).toBe(1);
  expect(createServices).not.toHaveBeenCalled();
  expect(stderr.join('')).not.toContain('secret');
  expect(stdout).toEqual([]);
  expect(await runCollectorCli(['collect', '--help'], dependencies)).toBe(0);
  expect(stdout.join('')).toContain('--source-max-requests');
});
it('Stricli propagates explicit policy and preserves dry-run exit/report behavior', async () => {
  const f = await fixture();
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ok());
  const stdout: string[] = [];
  const dependencies = {
    createServices: async () => f.services,
    io: {
      stdout: (s: string) => {
        stdout.push(s);
      },
      stderr: () => {},
    },
  };
  expect(
    await runCollectorCli(
      ['collect', '--source-max-requests', '12000', '--source-run-timeout-ms=7200000', '--dry-run'],
      dependencies,
    ),
  ).toBe(0);
  expect(JSON.parse(stdout.at(-1)!).sourceRuntime).toEqual({
    maxRequests: 12000,
    runTimeoutMs: 7200000,
  });
  expect(await readdir(f.path)).toEqual(['captures']);
  stdout.length = 0;
  expect(
    await runCollectorCli(['collect', '--source-max-requests', '1', '--dry-run'], dependencies),
  ).toBe(2);
  expect(JSON.parse(stdout.at(-1)!).summary.rejected).toBe(1);
});

it('permits only explicit two-hour ceilings while keeping Kesselhaus request bounds and shared defaults', () => {
  expect(sourceRuntimePolicy({ sourceRunTimeoutMs: 7200000 })).toEqual({
    maxRequests: 1000,
    runTimeoutMs: 7200000,
  });
  expect(sourceRuntimePolicy({})).toEqual({ maxRequests: 1000, runTimeoutMs: 300000 });
  expect(() => sourceRuntimePolicy({ sourceRunTimeoutMs: 7200001 })).toThrow();
  expect(kesselhausRegistry.sources[0]).toMatchObject({
    maxRequests: 12000,
    maxDurationMs: 7200000,
  });
});
