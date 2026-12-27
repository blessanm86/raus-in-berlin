import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import {
  SourceOutcomeSchema,
  ProviderRegistrySchema,
  type SourceOutcome,
  type ProviderRegistry,
  type ProviderAdapter,
  type CollectionScope,
  type RunId,
} from '@raus-in-berlin/events';
import { gateLegacyProviders as gateProvidersWithRowLimit } from '../parsing/event-rows.js';
import { gateProviders } from '../sources/gate-providers.js';
import { SourceError, SourceTransport, type SourceResult } from '../sources/transport.js';
import type { ProviderSignals } from '../observability/signals.js';
import { canonical, digest } from './venue-data.js';
import { VenueBundleResponseSchema, type VenueBundle } from './venue-contract.js';
import { runVenueMachine, venueEngineHash } from './venue-engine.js';
import { MAX_VENUE_GRAPH_BYTES } from './venue-response-limit.js';
import type { VenueHelpers } from '../parsing/venue-helpers.js';
import { venueParsingClosureHash } from './venue-parsing-stage.js';
import { withHostedTransition } from './hosted-transition.js';
export interface GeneratedServices {
  transport: Pick<SourceTransport, 'get'>;
  clock: () => string;
  /** Frozen graph time, separate from the clock used to stamp source completion.
   * If omitted, the graph uses the initial clock reading for both source timestamps.
   */
  referenceTime?: string;
  signal?: AbortSignal;
  telemetry?: ProviderSignals;
  previousSources?: ReadonlyMap<string, SourceOutcome>;
}
export type VenueTransition = (input: unknown, helpers: VenueHelpers) => unknown;
export function generatedVenueRegistry(
  bundle: VenueBundle,
  helperHash = venueParsingClosureHash(),
): ProviderRegistry {
  const adapterVersion = digest(
    canonical([bundle.providerId, bundle.registryVersion ?? bundle.version, helperHash]),
  );
  return {
    ...bundle.registry,
    sources: bundle.registry.sources.map((source) => ({ ...source, adapterVersion })),
  };
}
/** The immutable inactive seed still passes a legacy factory; never invoke it. */
export function createGeneratedAdapter(
  raw: VenueBundle,
  _archivedSeed?: { fresh: () => Promise<VenueTransition> },
): ProviderAdapter<GeneratedServices> {
  return createVenueAdapter(raw, undefined);
}
/** Trusted fixture functions can exercise the host graph without Docker in ordinary offline tests. */
export function createVenueAdapter(
  raw: VenueBundle,
  trustedFixture: VenueTransition | undefined,
): ProviderAdapter<GeneratedServices> {
  const helperHash = venueParsingClosureHash();
  const bundle = VenueBundleResponseSchema.parse(raw),
    registry = generatedVenueRegistry(bundle, helperHash),
    definition = registry.providers[0]!;
  const adapterVersion = registry.sources[0]!.adapterVersion;
  return {
    definition,
    async collect(request, services) {
      const { referenceTime } = services;
      const startedAt = referenceTime ?? services.clock(),
        sources: SourceOutcome[] = [];
      let receivedBytes = 0;
      for (const source of bundle.registry.sources) {
        const budget = {
          remainingRequests: source.maxRequests,
          deadline: Date.parse(services.clock()) + source.maxDurationMs,
          allowedHosts: source.allowedHosts,
          sourceId: source.id,
        };
        const sourceContract = bundle.contract.sources.find((c) => c.sourceId === source.id)!;
        const previous = services.previousSources?.get(source.id);
        const run = (
          transition: VenueTransition,
          signal = services.signal,
          markTransport?: (waiting: boolean) => void,
        ) =>
          runVenueMachine(
            {
              source,
              format: bundle.format,
              registeredLocations: registry.locations,
              runId: request.runId,
              scope: request.scope,
              referenceTime: startedAt,
              previous: previous
                ? {
                    ...previous,
                    adapterVersion:
                      previous.adapterVersion === adapterVersion
                        ? source.adapterVersion
                        : previous.adapterVersion,
                  }
                : null,
              contract: {
                ...sourceContract,
                initialState: bundle.contract.initialState,
                stateBytes: bundle.contract.stateBytes,
              },
            },
            (input, helpers) => {
              const extract = () => transition(input, helpers);
              return services.telemetry
                ? services.telemetry.stage('extraction', extract, {
                    sourceId: source.id,
                    adapterVersion,
                  })
                : extract();
            },
            async (wire) => {
              if (receivedBytes > MAX_VENUE_GRAPH_BYTES)
                throw Object.assign(Error('source-body-budget'), { sourceAttempts: 0 });
              const before = budget.remainingRequests;
              let page: SourceResult | undefined;
              try {
                markTransport?.(true);
                try {
                  page = await services.transport.get(
                    wire.url,
                    signal,
                    budget,
                    wire.representation ?? undefined,
                  );
                } finally {
                  markTransport?.(false);
                }
                receivedBytes += page.body.byteLength;
                if (receivedBytes > MAX_VENUE_GRAPH_BYTES)
                  return {
                    url: page.url,
                    status: page.status,
                    contentType: page.contentType,
                    body: '',
                    captureHash: page.capture.sha256,
                    attempts: page.attempts,
                    errorCode: 'source-body-budget',
                  };
                return {
                  ...normalizedResponse(page),
                  ...(bundle.format === 'row-facts-v2' && page.capturedAt !== undefined
                    ? { fetchedAt: page.capturedAt }
                    : {}),
                };
              } catch (error) {
                if (page)
                  return {
                    url: page.url,
                    status: page.status,
                    contentType: page.contentType,
                    body: '',
                    captureHash: page.capture.sha256,
                    attempts: page.attempts,
                    errorCode: 'source-encoding-invalid',
                  };
                if (error instanceof SourceError && error.capture) {
                  const record = JSON.parse(readFileSync(error.capture.provenancePath, 'utf8'));
                  if (
                    record.sha256 !== error.capture.sha256 ||
                    record.runId !== request.runId ||
                    !Number.isSafeInteger(record.bytes) ||
                    record.bytes < 0 ||
                    !source.allowedHosts.includes(new URL(record.finalUrl).hostname)
                  )
                    throw Error('capture-provenance-invalid');
                  receivedBytes += record.bytes;
                  return {
                    url: record.finalUrl,
                    status: record.status,
                    contentType: record.contentType,
                    body: '',
                    captureHash: record.sha256,
                    attempts: record.attempts,
                    errorCode:
                      receivedBytes > MAX_VENUE_GRAPH_BYTES
                        ? 'source-body-budget'
                        : `source-${error.code}${error.status ? '-' + error.status : ''}`,
                  };
                }
                const failure = Object.assign(
                  new Error(
                    error instanceof SourceError
                      ? 'source-' + error.code
                      : 'source-transport-failed',
                  ),
                  { sourceAttempts: Math.max(1, before - budget.remainingRequests) },
                );
                throw failure;
              }
            },
            digest,
          );
        const deadline = AbortSignal.timeout(source.maxDurationMs);
        const signal = services.signal ? AbortSignal.any([deadline, services.signal]) : deadline;
        const value = (
          trustedFixture
            ? await run(trustedFixture)
            : await withHostedTransition(
                bundle.parser.code,
                signal,
                (transition, markTransport) => run(transition, signal, markTransport),
                helperHash,
                deadline,
                {
                  id: source.id,
                  transportAttempts: () => source.maxRequests - budget.remainingRequests,
                },
              )
        ) as { source: unknown };
        // The transition and archived graph fixtures retain the authored source version.
        const outcome = SourceOutcomeSchema.parse(value.source);
        sources.push({
          ...outcome,
          adapterVersion,
          finishedAt: referenceTime === undefined ? outcome.finishedAt : services.clock(),
        });
      }
      const gate = bundle.format === 'row-facts-v2' ? gateProvidersWithRowLimit : gateProviders;
      return gate({
        registry,
        runId: request.runId,
        scope: request.scope,
        startedAt,
        finishedAt: services.clock(),
        sources,
      })[0]!;
    },
  };
}
export function normalizedResponse(page: SourceResult) {
  return {
    url: page.url,
    status: page.status,
    contentType: page.contentType,
    body: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(page.body),
    captureHash: page.capture.sha256,
    attempts: page.attempts,
    safePaginationHeaders: page.safePaginationHeaders ?? {},
  };
}
/** Deterministic registry composition rejects identifier collisions before source I/O. */
export function combineGeneratedRegistry(
  base: ProviderRegistry,
  additions: readonly VenueBundle[],
) {
  return ProviderRegistrySchema.parse({
    schemaVersion: 1,
    venues: [...base.venues, ...additions.flatMap((b) => b.registry.venues)],
    locations: [...base.locations, ...additions.flatMap((b) => b.registry.locations)],
    sources: [...base.sources, ...additions.flatMap((b) => generatedVenueRegistry(b).sources)],
    providers: [...base.providers, ...additions.flatMap((b) => b.registry.providers)],
  });
}
/** Exact supported dependency closure: fixed shared code, domain validation and pinned Zod; generated modules cannot import packages. */
function generatedRuntimeBindings() {
  const compiled = new URL(
    import.meta.url.endsWith('.ts') ? '../../dist/' : '../',
    import.meta.url,
  );
  const files = [
    'venue-runtime',
    'venue-engine',
    'venue-response-limit',
    'venue-row',
    'venue-contract',
    'venue-data',
    'venue-install',
    'venue-replay',
    'venue-syntax',
    'venue-worker',
    'venue-command',
    'isolation',
    'compiler-pin',
    'venue-parsing-stage',
    'legacy-package',
    'hosted-transition',
    'hosted-transition-worker',
  ].map((name) => `maintenance/${name}.js`);
  files.push(
    'maintenance/hosted-transition-pins.json',
    'maintenance/generated-adapter-template.json',
    'models/openrouter.js',
    'models/budget.js',
    'sources/transport.js',
    'sources/coverage.js',
    'sources/coverage-gate.js',
    'sources/gate-providers.js',
    'sources/critical-fields.js',
    'parsing/event-rows.js',
    'storage/master.js',
  );
  const result = files.map((path) => ({
    path: 'shared/' + path,
    sha256: digest(readFileSync(new URL(path, compiled))),
  }));
  for (const [name, entry] of [
    ['events', import.meta.resolve('@raus-in-berlin/events')],
    ['zod', import.meta.resolve('zod')],
    ['acorn', import.meta.resolve('acorn')],
  ] as const) {
    const base = dirname(fileURLToPath(entry));
    result.push({ path: name + '/entry', sha256: digest(fileURLToPath(entry).slice(base.length)) });
    let manifest = base;
    for (let level = 0; level < 4; level++) {
      try {
        const bytes = readFileSync(join(manifest, 'package.json'));
        const value = JSON.parse(bytes.toString());
        if (value.name === name || (name === 'events' && value.name === '@raus-in-berlin/events')) {
          result.push({ path: name + '/package.json', sha256: digest(bytes) });
          break;
        }
      } catch {}
      manifest = dirname(manifest);
    }
    const visit = (directory: string, relative: string) => {
      for (const item of readdirSync(directory, { withFileTypes: true })) {
        if (item.name === 'node_modules') continue;
        const path = join(directory, item.name),
          key = relative + '/' + item.name;
        if (name === 'events' && key === '/civil-time.js') continue;
        if (item.isDirectory()) visit(path, key);
        else if (
          item.isFile() &&
          (/\.(?:js|cjs|mjs)$/.test(item.name) || item.name === 'package.json')
        )
          result.push({ path: name + key, sha256: digest(readFileSync(path)) });
      }
    };
    visit(base, '');
  }
  return result.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}
// The immutable wrapper pins the core; helper-only drift is qualified by exact-head replay.
export const generatedRuntimeCoreHash = () =>
  digest(
    canonical({
      format: 'state-machine-v1',
      node: process.versions.node,
      engine: venueEngineHash(),
      adapter: 'generated-adapter-v2',
      evidence: 'native-source-transport-v1',
      dependencies: generatedRuntimeBindings(),
    }),
  );
export const generatedRuntimeContractHash = (helperClosureHash = venueParsingClosureHash()) =>
  digest(canonical({ core: generatedRuntimeCoreHash(), helperClosureHash }));

export interface GeneratedRegistration {
  slug: string;
  version: string;
  providerId: string;
  active: boolean;
  load: () => Promise<{
    bundle: VenueBundle;
    registry: ProviderRegistry;
    adapter: ProviderAdapter<GeneratedServices>;
  }>;
}
