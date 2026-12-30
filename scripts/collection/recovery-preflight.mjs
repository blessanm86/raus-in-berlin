import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DetailedReportSchema } from '../../apps/event-collector/dist/collector/report.js';
import { exportPublicSnapshot } from '../../apps/event-collector/dist/snapshot/export.js';
import { stableJson, summarizeRun } from '../../apps/event-collector/dist/storage/master.js';
import { ProviderIdSchema, RunIdSchema } from '../../packages/events/dist/index.js';
import { parseCheckpointMaster } from '../checkpoints/master.mjs';
import {
  readLatestObjects,
  restoreObjectPaths,
  TransferBudget,
  objectPolicy,
} from '../checkpoints/objects.mjs';
import { sha256 } from '../checkpoints/store.mjs';
import { reportPath } from './object-paths.mjs';
import { complete, composePublication, retiredVenueIds } from './publication.mjs';
import {
  guardPublication,
  readPublicationPointer,
  readSnapshotPublication,
} from './snapshot-publication.mjs';

const equal = (a, b) => stableJson(a) === stableJson(b);
const hold = (reason) => {
  throw Error(`recovery-preflight: ${reason}`);
};

/** Offline preview only. Supply a disposable reader and scratch parent, and independently pinned
 * inputs. No publication writer, authorization, environment reads, or deployable provenance. */
export async function previewScopedRecovery({ store, scratch, pins: input }) {
  const { publicationKey, checkpointSha256, sourceCommit, providerId, runId } = input ?? {};
  if (
    typeof publicationKey !== 'string' ||
    !/^[a-f0-9]{64}$/.test(publicationKey) ||
    typeof checkpointSha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(checkpointSha256) ||
    typeof sourceCommit !== 'string' ||
    !/^[a-f0-9]{40}$/.test(sourceCommit) ||
    !ProviderIdSchema.safeParse(providerId).success ||
    !RunIdSchema.safeParse(runId).success
  )
    hold('missing or invalid pins');
  // Do not pass object-cache or write capabilities to the readers.
  const reader = { get: (...args) => store.get(...args) };
  const budget = new TransferBudget(objectPolicy.collectionReadBytes);
  const readCheckpoint = () => readLatestObjects(reader, { budget, diskCache: false });
  const [pointer, checkpoint] = await Promise.all([
    readPublicationPointer(reader),
    readCheckpoint(),
  ]);
  if (pointer?.current !== publicationKey) hold('stale public base');
  if (
    checkpoint?.pointer.manifest.sha256 !== checkpointSha256 ||
    checkpoint?.manifest.sourceCommit !== sourceCommit
  )
    hold('stale checkpoint');
  const { snapshot: previous } = await readSnapshotPublication(reader, pointer);
  const path = reportPath(runId);
  const root = await mkdtemp(join(scratch, 'recovery-preflight-'));
  let master, reportBytes;
  try {
    await restoreObjectPaths({
      store: reader,
      root,
      latest: checkpoint,
      paths: ['data/master.json', path],
      validateMaster: async (bytes) => {
        master = await parseCheckpointMaster(bytes, { writable: true });
      },
      budget,
      createRoot: false,
      diskCache: false,
    });
    reportBytes = await readFile(join(root, path));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
  const report = DetailedReportSchema.parse(JSON.parse(reportBytes));
  const run = master.runs.at(-1);
  const [result] = run?.results ?? [];
  if (
    run?.runId !== runId ||
    run.results.length !== 1 ||
    result.providerId !== providerId ||
    result.disposition !== 'accepted' ||
    !report.committed ||
    report.commitOutcome !== 'committed' ||
    !equal(run, summarizeRun(report.collection))
  )
    hold('latest run is not an accepted target-only repair');
  const { providers, sources, venues } = master.registry;
  const provider = providers.find((p) => p.id === providerId);
  if (
    provider?.state !== 'enabled' ||
    retiredVenueIds.has(provider.venueId) ||
    !venues.some((v) => v.id === provider.venueId && v.state === 'enabled')
  )
    hold('target is not enabled');
  const { venueId } = provider;
  // The report pins the clock. A preview cannot depend on when or where it is reproduced.
  const now = run.finishedAt;
  if (Date.parse(now) <= Date.parse(previous.generatedAt))
    hold('repair does not follow public base');
  const fresh = exportPublicSnapshot(master, { now, retiredVenueIds });
  const { snapshot } = composePublication({ fresh, previous, collectedAt: now, now });
  for (const key of ['scope', 'venues', 'locations'])
    if (!equal(snapshot[key], previous[key])) hold('venue, location or scope drift');
  const target = snapshot.coverage.find((p) => p.providerId === provider.id);
  const priorTarget = previous.coverage.find((p) => p.providerId === provider.id);
  if (
    !target?.selected ||
    !complete(target) ||
    target.lastAcceptedAt !== result.finishedAt ||
    target.lastAttemptAt !== result.finishedAt ||
    priorTarget?.venueId !== venueId
  )
    hold('target coverage is not proven');
  const otherCoverage = (s) => s.coverage.filter((p) => p.providerId !== provider.id);
  if (!equal(otherCoverage(snapshot), otherCoverage(previous))) hold('non-target coverage changed');

  const locations = new Set(
    snapshot.locations
      .filter((l) => l.venueId === venueId && provider.locationIds.includes(l.id))
      .map((l) => l.id),
  );
  const ownedSources = new Set(
    sources
      .filter(
        (s) =>
          provider.sourceIds.includes(s.id) &&
          s.servedVenueIds.length === 1 &&
          s.servedVenueIds[0] === venueId &&
          s.servedLocationIds.every((id) => locations.has(id)) &&
          !providers.some((p) => p.id !== provider.id && p.sourceIds.includes(s.id)),
      )
      .map((s) => s.id),
  );
  if (
    [priorTarget, target].some((coverage) =>
      coverage.sources.some(
        (source) =>
          !ownedSources.has(source.sourceId) ||
          source.partitions.some((part) => part.locationIds.some((id) => !locations.has(id))),
      ),
    )
  )
    hold('target coverage is shared');
  const observations = new Map(
    master.sourceOccurrences.map((row) => [row.id, row.identity.sourceId]),
  );
  const canonical = new Map(master.occurrences.map((row) => [row.id, row]));
  const owned = (row) => {
    const refs = [
      ...row.sourceLinks,
      ...row.provenance.flatMap((p) => p.sources),
      ...row.notices.flatMap((n) => n.sources),
    ];
    return (
      row.locationIds.length > 0 &&
      row.locationIds.every((id) => locations.has(id)) &&
      row.notices.every(
        (n) =>
          n.priorLocationIds.every((id) => locations.has(id)) && n.replacementOccurrenceId === null,
      ) &&
      refs.length > 0 &&
      refs.every((ref) => ownedSources.has(ref.sourceId))
    );
  };
  const changedIds = new Set();
  for (const key of ['events', 'notices']) {
    const before = new Map(previous[key].map((row) => [row.id, row]));
    const next = new Map(snapshot[key].map((row) => [row.id, row]));
    for (const [id, row] of before) {
      if (!next.has(id)) hold('public record removed or expired');
      if (!equal(row.aliases, next.get(id).aliases)) hold('public identity changed');
    }
    for (const [id, row] of next) {
      const old = before.get(id);
      if (old && equal(row, old)) continue;
      const linked = canonical.get(id)?.sourceOccurrenceIds;
      if (
        !owned(row) ||
        (old && !owned(old)) ||
        !linked?.length ||
        !linked.every((observationId) => ownedSources.has(observations.get(observationId)))
      )
        hold('changed record is non-target or shared');
      for (const identity of [id, ...row.aliases]) changedIds.add(identity);
    }
  }
  if (
    [...snapshot.events, ...snapshot.notices].some((row) =>
      row.notices.some((n) => changedIds.has(n.replacementOccurrenceId)),
    )
  )
    hold('changed record has a shared replacement reference');

  const enabledVenues = new Set(
    venues.filter((v) => v.state === 'enabled' && !retiredVenueIds.has(v.id)).map((v) => v.id),
  );
  const enabled = providers.filter((p) => p.state === 'enabled' && enabledVenues.has(p.venueId));
  const latest = new Map(
    master.runs.flatMap((r) => r.results).map((p) => [p.providerId, p.disposition]),
  );
  guardPublication(
    snapshot,
    previous.events.length,
    enabled.filter((p) => latest.get(p.id) === 'accepted').length,
    enabled.length,
  );

  const [currentPublic, currentCheckpoint] = await Promise.all([
    readPublicationPointer(reader),
    readCheckpoint(),
  ]);
  if (
    !equal(currentPublic, pointer) ||
    currentCheckpoint?.etag !== checkpoint.etag ||
    currentCheckpoint?.pointer.manifest.sha256 !== checkpointSha256
  )
    hold('base changed during preview');
  return {
    kind: 'offline-preview',
    publicationKey,
    checkpointSha256,
    sourceCommit,
    providerId,
    runId,
    reportSha256: sha256(reportBytes),
    snapshot,
  };
}
