import { readdir, readFile } from 'node:fs/promises';
import { stableJson } from '../../apps/event-collector/dist/storage/master.js';
import { generatedVenueRegistry } from '../../apps/event-collector/dist/maintenance/venue-runtime.js';
import { canonical, digest } from '../../apps/event-collector/dist/maintenance/venue-data.js';
import { ProviderRegistrySchema } from '../../packages/events/dist/index.js';
import { policyDirectory, readPolicy } from '../model-policy/layout.mjs';
import { sha256 } from './store.mjs';
const same = (a, b) => stableJson(a) === stableJson(b);
const fail = (message) => {
  throw Error(message);
};
const collections = ['venues', 'locations', 'sources', 'providers'];
export const registryHash = (registry) => sha256(stableJson(registry));
export function registryDelta(before, after) {
  const changes = [];
  for (const collection of collections) {
    const old = new Map(before[collection].map((row) => [row.id, row]));
    const next = new Map(after[collection].map((row) => [row.id, row]));
    for (const id of old.keys())
      if (!next.has(id)) fail('Registry removal requires separate review');
    for (const [id, row] of next) {
      const previous = old.get(id);
      if (!previous) changes.push({ collection, id, added: row });
      else
        for (const field of [...new Set([...Object.keys(previous), ...Object.keys(row)])].sort()) {
          if (!same(previous[field] ?? null, row[field] ?? null))
            changes.push({
              collection,
              id,
              field,
              before: previous[field] ?? null,
              after: row[field] ?? null,
            });
        }
    }
  }
  return changes;
}

// Both registries are schema-validated. Partition the added rows into disjoint
// provider graphs, then refuse any unclaimed row or edge outside its graph.
export function additiveRegistryChange(before, after, activeProviderIds) {
  const added = {};
  for (const key of collections) {
    const ids = new Set(before[key].map((row) => row.id));
    if (
      !same(
        before[key],
        after[key].filter((row) => ids.has(row.id)),
      )
    )
      return null;
    added[key] = new Map(after[key].filter((row) => !ids.has(row.id)).map((row) => [row.id, row]));
  }
  if (!added.providers.size) return null;

  const rowCounts = Object.fromEntries(collections.map((key) => [key, added[key].size]));
  for (const provider of added.providers.values()) {
    const { id, venueId, sourceIds, locationIds } = provider;
    const venue = added.venues.get(venueId);
    if (
      provider.state !== 'enabled' ||
      !activeProviderIds.has(id) ||
      venue?.state !== 'enabled' ||
      venue.locationIds.some((id) => !locationIds.includes(id))
    )
      return null;
    added.venues.delete(venueId);
    for (const id of locationIds) {
      const location = added.locations.get(id);
      if (
        location?.venueId !== venueId ||
        (location.parentLocationId !== null && !locationIds.includes(location.parentLocationId))
      )
        return null;
      added.locations.delete(id);
    }
    for (const id of sourceIds) {
      const source = added.sources.get(id);
      if (
        !source ||
        !same(source.servedVenueIds, [venueId]) ||
        source.servedLocationIds.some((id) => !locationIds.includes(id))
      )
        return null;
      added.sources.delete(id);
    }
  }
  if (added.venues.size || added.locations.size || added.sources.size) return null;
  return {
    providerIds: [...added.providers.keys()],
    rowCounts,
    oldRegistrySha256: registryHash(before),
    newRegistrySha256: registryHash(after),
  };
}

async function admittedPackages(root) {
  const paths = await readdir(new URL(policyDirectory, root));
  const { transitions } = await readPolicy(
    new Set(paths.map((name) => policyDirectory + name)),
    (path) => readFile(new URL(path, root), 'utf8'),
  );
  return transitions.flatMap((entry) => entry.packages ?? []);
}

async function installedGraph(root, row, pkg) {
  const path = new URL(
    `apps/event-collector/dist/generated-venues/${row.slug}/${row.version}/`,
    root,
  );
  const [bundle, receipt] = await Promise.all(
    ['bundle.json', 'installation.json'].map(async (name) =>
      JSON.parse(await readFile(new URL(name, path), 'utf8')),
    ),
  );
  if (
    bundle.providerId !== row.providerId ||
    bundle.slug !== row.slug ||
    bundle.version !== row.version ||
    receipt.promotionHash !== row.promotionHash ||
    receipt.bundleHash !== pkg.bundleHash ||
    digest(canonical(bundle)) !== pkg.bundleHash ||
    !/^[a-f0-9]{64}$/.test(receipt.helperClosureHash)
  )
    fail('Generated successor installation integrity mismatch');
  return ProviderRegistrySchema.parse(generatedVenueRegistry(bundle, receipt.helperClosureHash));
}

function ownGraph(registry, provider) {
  const sources = registry.sources.filter((row) => provider.sourceIds.includes(row.id));
  const served = new Set(sources.flatMap((row) => row.servedLocationIds));
  const offsite = new Set(
    registry.locations
      .filter((row) => row.venueId === null && served.has(row.id))
      .map((row) => row.id),
  );
  if (
    provider.state !== 'enabled' ||
    sources.some((row) => !same(row.servedVenueIds, [provider.venueId])) ||
    registry.providers.some(
      (row) =>
        row.id !== provider.id && row.sourceIds.some((id) => provider.sourceIds.includes(id)),
    ) ||
    registry.sources.some(
      (row) =>
        !provider.sourceIds.includes(row.id) && row.servedLocationIds.some((id) => offsite.has(id)),
    )
  )
    return null;
  return {
    schemaVersion: registry.schemaVersion,
    venues: registry.venues.filter((row) => row.id === provider.venueId),
    locations: registry.locations.filter(
      (row) => row.venueId === provider.venueId || offsite.has(row.id),
    ),
    sources,
    providers: [provider],
  };
}

function withoutVersions(graph) {
  return {
    ...graph,
    providers: graph.providers.map(({ coverageContractVersion: _version, ...row }) => row),
    sources: graph.sources.map(({ adapterVersion: _version, ...row }) => row),
  };
}

/** Project the first generated install into the exact slots of its legacy incumbent. */
export function projectLegacyCutover(before, generated, providerId) {
  const provider = before.providers.find((row) => row.id === providerId);
  const predecessor = provider && ownGraph(before, provider);
  if (
    !predecessor ||
    same(predecessor, generated) ||
    !same(withoutVersions(predecessor), withoutVersions(generated))
  )
    return null;

  const sources = new Map(generated.sources.map((row) => [row.id, row]));
  const after = ProviderRegistrySchema.parse({
    ...before,
    providers: before.providers.map((row) => (row === provider ? generated.providers[0] : row)),
    sources: before.sources.map((row) => sources.get(row.id) ?? row),
  });
  return {
    predecessor,
    registry: {
      providerIds: [providerId],
      rowCounts: Object.fromEntries(collections.map((key) => [key, 0])),
      oldRegistrySha256: registryHash(before),
      newRegistrySha256: registryHash(after),
      deltaSha256: sha256(stableJson(registryDelta(before, after))),
    },
    after,
  };
}

async function matchesRetiredLegacyGraph(root, row, from) {
  const path = new URL(`scripts/checkpoints/legacy-predecessors/${row.slug}.json`, root);
  const bytes = await readFile(path, 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (bytes === null) return false;
  const { promotionHash, registry } = JSON.parse(bytes);
  return promotionHash === row.promotionHash && same(ProviderRegistrySchema.parse(registry), from);
}

/** Replacements can change only version markers on their own exact reviewed incumbent graph. */
export async function reviewedRegistryChange(
  before,
  after,
  catalog,
  root = new URL('../../', import.meta.url),
) {
  const active = catalog.filter((entry) => entry.active);
  const activeIds = new Set(active.map((entry) => entry.providerId));
  const additive = additiveRegistryChange(before, after, activeIds);
  if (additive) return additive;

  const normalized = { ...after };
  const restore = { sources: new Map(), providers: new Map() };
  const successors = [];
  let packages;
  for (const row of active) {
    const previous = before.providers.find((provider) => provider.id === row.providerId);
    const next = after.providers.find((provider) => provider.id === row.providerId);
    if (!previous || !next) continue;
    const from = ownGraph(before, previous);
    const to = ownGraph(after, next);
    if (!from || !to || same(from, to) || !same(withoutVersions(from), withoutVersions(to)))
      continue;

    packages ??= await admittedPackages(root);
    let index = catalog.indexOf(row);
    const admission = (entry) =>
      packages.find(
        (pkg) =>
          pkg.slug === entry.slug &&
          pkg.version === entry.version &&
          pkg.promotionHash === entry.promotionHash,
      );
    let pkg = admission(row);
    if (!pkg) continue;
    if (!pkg.replacesPromotionHash) {
      if (!(await matchesRetiredLegacyGraph(root, row, from))) continue;
      const sources = new Map(from.sources.map((source) => [source.id, source]));
      const restored = {
        ...after,
        providers: after.providers.map((provider) =>
          provider.id === previous.id ? previous : provider,
        ),
        sources: after.sources.map((source) => sources.get(source.id) ?? source),
      };
      // Reinsert the exact legacy rows in place. The whole registry must then match,
      // so additions, reorders and changes outside this cutover cannot ride along.
      if (!same(restored, before) || !same(await installedGraph(root, row, pkg), to)) continue;
      return {
        providerIds: [previous.id],
        rowCounts: Object.fromEntries(collections.map((key) => [key, 0])),
        oldRegistrySha256: registryHash(before),
        newRegistrySha256: registryHash(after),
        successors: [], // A legacy predecessor has no promotion hash.
      };
    }
    if (!same(await installedGraph(root, row, pkg), to)) continue;
    // Walk only backwards in append-only catalog order; older queued writers cannot downgrade.
    while (pkg.replacesPromotionHash) {
      index = catalog.findIndex(
        (entry, i) =>
          i < index &&
          !entry.active &&
          entry.slug === row.slug &&
          entry.providerId === row.providerId &&
          entry.promotionHash === pkg.replacesPromotionHash,
      );
      if (index < 0) break;
      const predecessor = catalog[index];
      pkg = admission(predecessor);
      if (!pkg) break;
      const graph = await installedGraph(root, predecessor, pkg);
      if (!same(withoutVersions(graph), withoutVersions(to))) break;
      if (!same(graph, from)) continue;

      successors.push({
        providerId: row.providerId,
        fromPromotionHash: predecessor.promotionHash,
        toPromotionHash: row.promotionHash,
      });
      restore.providers.set(previous.id, previous);
      for (const source of from.sources) restore.sources.set(source.id, source);
      break;
    }
  }
  if (!successors.length) return null;
  for (const key of ['sources', 'providers'])
    normalized[key] = after[key].map((row) => restore[key].get(row.id) ?? row);
  // Reuse the additive proof to reject all unrelated changes, even in a mixed adoption.
  const additions = additiveRegistryChange(before, normalized, activeIds);
  if (!additions && !same(before, normalized)) return null;
  return {
    providerIds: [...(additions?.providerIds ?? []), ...successors.map((row) => row.providerId)],
    rowCounts: additions?.rowCounts ?? Object.fromEntries(collections.map((key) => [key, 0])),
    oldRegistrySha256: registryHash(before),
    newRegistrySha256: registryHash(after),
    successors,
  };
}
