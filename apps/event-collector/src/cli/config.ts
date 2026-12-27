import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { dirname, join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import type { ProviderRegistry } from '@raus-in-berlin/events';
import { productionRegistry } from '../venues/registry.js';
import { generatedProviders } from '../generated-venues/index.js';
import catalog from '../generated-venues/catalog.json' with { type: 'json' };
import {
  combineGeneratedRegistry,
  generatedRuntimeCoreHash,
} from '../maintenance/venue-runtime.js';
import { VenueBundleResponseSchema, venueHash } from '../maintenance/venue-contract.js';
import { canonical, digest } from '../maintenance/venue-data.js';
import { venueEngineHash } from '../maintenance/venue-engine.js';
import { hostedTransitionUnavailable } from '../maintenance/hosted-transition.js';
import { venueParsingClosureHash } from '../maintenance/venue-parsing-stage.js';
import type { CollectServices } from '../collector/collect.js';

const installationReceipt = z.strictObject({
  schemaVersion: z.literal(1),
  installer: z.literal('venue-install-v1'),
  promotionHash: venueHash,
  bundleHash: venueHash,
  engineHash: venueHash,
  runtimeCoreHash: venueHash,
  runtimeContractHash: venueHash,
  helperClosureHash: venueHash,
});

// These are the original scheduled registry slots, independent of adapter kind
// or catalog order. Adoption compares the entire stored registry, including order.
const legacyVenueRank = new Map(
  [
    'heimathafen-neukoelln',
    'schokoladen',
    'cassiopeia',
    'pfefferberg-theater',
    'kesselhaus',
    'badehaus',
    'astra-kulturhaus',
    'tempodrom',
    'columbiahalle',
    'comedy-cafe-berlin',
    'lido',
    'privatclub',
    'columbia-theater',
    'bi-nuu',
    'gretchen',
  ].map((slug, rank) => [`venue:${slug}`, rank]),
);

export function orderScheduledRegistry(registry: ProviderRegistry): ProviderRegistry {
  const sourceVenues = new Map(
    registry.providers.flatMap((provider) =>
      provider.sourceIds.map((id) => [id, provider.venueId] as const),
    ),
  );
  const servedLocationVenues = new Map(
    registry.sources.flatMap((source) =>
      source.servedLocationIds.map((id) => [id, sourceVenues.get(source.id)] as const),
    ),
  );
  const rank = (id: string | undefined) => legacyVenueRank.get(id ?? '') ?? legacyVenueRank.size;
  const order = <T>(rows: T[], venue: (row: T) => string | undefined) =>
    rows.toSorted((a, b) => rank(venue(a)) - rank(venue(b)));

  return {
    ...registry,
    venues: order(registry.venues, (row) => row.id),
    providers: order(registry.providers, (row) => row.venueId),
    sources: order(registry.sources, (row) => sourceVenues.get(row.id)),
    locations: order(registry.locations, (row) => row.venueId ?? servedLocationVenues.get(row.id)),
  };
}

async function generatedInstallations() {
  const active = generatedProviders.filter((row) => row.active);
  const catalogActive = catalog.filter((row) => row.active);
  if (active.length !== catalogActive.length) throw Error('Generated registry/catalog mismatch');
  const core = active.length ? generatedRuntimeCoreHash() : null;
  const engine = active.length ? venueEngineHash() : null;
  const installations = await Promise.all(
    active.map(async (row) => {
      const entry = catalogActive.find(
        (p) => p.slug === row.slug && p.version === row.version && p.providerId === row.providerId,
      );
      if (!entry) throw Error('Generated registry/catalog mismatch');
      // Read and authenticate data before importing the immutable adapter wrapper.
      const location = new URL(
        `../generated-venues/${entry.slug}/${entry.version}/`,
        import.meta.url,
      );
      const read = async (name: string): Promise<unknown> =>
        JSON.parse(await readFile(new URL(name, location), 'utf8'));
      const bundle = VenueBundleResponseSchema.parse(await read('bundle.json'));
      const receipt = installationReceipt.parse(await read('installation.json'));
      const staleEngine = receipt.engineHash !== engine;
      const staleCore = receipt.runtimeCoreHash !== core;
      if (
        bundle.providerId !== row.providerId ||
        bundle.slug !== row.slug ||
        bundle.version !== row.version ||
        receipt.promotionHash !== entry.promotionHash ||
        receipt.bundleHash !== digest(canonical(bundle)) ||
        (staleEngine && !staleCore) || // The current core already binds the current engine.
        receipt.runtimeContractHash !==
          digest(
            canonical({
              core: receipt.runtimeCoreHash,
              helperClosureHash: receipt.helperClosureHash,
            }),
          )
      ) {
        throw Error('Generated installation integrity mismatch');
      }
      return { row, bundle, receipt, staleEngine, staleCore };
    }),
  );
  const registry = combineGeneratedRegistry(
    structuredClone(productionRegistry),
    installations.map(({ bundle }) => bundle),
  );
  return { installations, registry: orderScheduledRegistry(registry) };
}

/** Project scheduled defaults without loading generated adapters or probing Docker. */
export async function defaultRegistry() {
  const { installations, registry } = await generatedInstallations();
  const helperHash = installations.length ? venueParsingClosureHash() : null;
  if (
    installations.some(
      ({ staleEngine, staleCore, receipt }) =>
        staleEngine || staleCore || receipt.helperClosureHash !== helperHash,
    )
  )
    throw Error('Generated activation requires current engine, runtime and helper pins');
  return registry;
}

/** Git common-dir resolves to the main checkout even when invoked in an Orca worktree. No credentials are discovered. */
export async function defaultServices(
  loadLegacyAdapters: () => Promise<CollectServices['adapters']> = async () =>
    (await import('../venues/adapters.js')).productionAdapters,
): Promise<CollectServices> {
  const { stdout } = await promisify(execFile)('git', [
    'rev-parse',
    '--path-format=absolute',
    '--git-common-dir',
  ]);
  const root = dirname(stdout.trim());
  const local = join(root, '.local', 'event-collector');
  const adapters = { ...(await loadLegacyAdapters()) };
  const providerRuntimeFailures: NonNullable<CollectServices['providerRuntimeFailures']> = {};
  const { installations, registry } = await generatedInstallations();
  const unavailable = installations.length ? await hostedTransitionUnavailable() : null;
  await Promise.all(
    installations.map(async ({ row, receipt, staleEngine, staleCore }) => {
      const failure = staleEngine
        ? 'generated-engine-mismatch'
        : unavailable === 'generated-runtime-host-unsupported'
          ? unavailable
          : staleCore
            ? 'generated-runtime-mismatch'
            : unavailable;
      if (failure) providerRuntimeFailures[row.providerId] = failure;
      else {
        const value = await row.load();
        if (digest(canonical(value.bundle)) !== receipt.bundleHash)
          throw Error('Generated registry/catalog mismatch');
        adapters[row.providerId] = value.adapter;
      }
    }),
  );
  return {
    registry,
    adapters,
    providerRuntimeFailures,
    clock: () => new Date().toISOString(),
    paths: {
      masterPath: join(root, 'data', 'master.json'),
      reportDirectory: join(root, 'data', 'runs'),
      captureDirectory: join(local, 'captures'),
      ledgerDirectory: join(local, 'budget-ledgers'),
    },
  };
}
