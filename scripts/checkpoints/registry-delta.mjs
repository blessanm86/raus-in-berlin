import { stableJson } from '../../apps/event-collector/dist/storage/master.js';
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
