import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  readLatest,
  restoreCheckpoint,
  inventory,
  sha256,
  limits,
  assertLegacyCheckpointWritable,
} from './store.mjs';
import {
  readLatestObjects,
  saveObjectCheckpoint,
  restoreObjectPaths,
  objectPolicy,
  prepareObjectUploads,
} from './objects.mjs';
import { retainOperationalState } from '../collection/retention-state.mjs';
import { validateMaster } from './master.mjs';
const json = (value) => Buffer.from(JSON.stringify(value) + '\n');
const hash = (value) => sha256(json(value));
const hex = (value) => /^[a-f0-9]{64}$/.test(value ?? '');
const legacyKey = 'collector/v1/latest.json';
/** One-use, exact-pinned plan/apply. Never fetches venues, publishes or deletes. */
export async function migrateObjectStorage({
  store,
  root,
  sourceCommit,
  now,
  expectedLegacyManifestSha256,
  expectedLegacyMasterSha256,
  budget,
  mode = 'plan',
  reviewedPlanSha256,
}) {
  if (
    !['plan', 'apply'].includes(mode) ||
    !/^[a-f0-9]{40}$/.test(sourceCommit) ||
    !hex(expectedLegacyManifestSha256) ||
    !hex(expectedLegacyMasterSha256) ||
    new Date(now).toISOString() !== now ||
    (mode === 'apply' && !hex(reviewedPlanSha256))
  )
    throw Error('Exact reviewed migration inputs required');
  if (await readLatestObjects(store, { budget }))
    throw Error('v2 already exists; no migration overwrite');
  const bounds = new Map();
  const reader = {
    get: (key, max, ...options) =>
      budget.get(store, key, Math.min(max, bounds.get(key) ?? max), ...options),
  };
  // A failed apply leaves v1 fenced. Only the exact reviewed plan may resume it.
  const original = await budget.get(store, legacyKey, 4096);
  if (!original) throw Error('Missing legacy authority');
  const rawPointer = JSON.parse(original.bytes);
  bounds.set(rawPointer.manifest?.key, rawPointer.manifest?.size);
  if (rawPointer.retiredByV2 && rawPointer.retiredAt !== now)
    throw Error('Migration reference time differs from installed fence');
  if (rawPointer.retiredByV2 && (mode !== 'apply' || rawPointer.retiredByV2 !== reviewedPlanSha256))
    throw Error('Legacy migration fenced; exact reviewed apply required');
  const legacyReader = {
    get: (key, max, ...options) =>
      key === legacyKey
        ? Promise.resolve({
            bytes: json({ schemaVersion: 1, manifest: rawPointer.manifest }),
            etag: original.etag,
          })
        : reader.get(key, max, ...options),
  };
  const base = await readLatest(legacyReader);
  assertLegacyCheckpointWritable(rawPointer, base.manifest);
  if (
    base.pointer.manifest.sha256 !== expectedLegacyManifestSha256 ||
    base.manifest.files.find((f) => f.path === 'data/master.json')?.sha256 !==
      expectedLegacyMasterSha256
  )
    throw Error('Legacy authority differs from reviewed pins');
  for (const archive of base.manifest.archives) bounds.set(archive.key, archive.size);
  budget.preflight(base.manifest.archives.reduce((n, a) => n + a.size, 0));
  await restoreCheckpoint({ store: reader, root, latest: base, validateMaster });
  const before = await validateMaster(await readFile(join(root, 'data/master.json')), {
    writable: true,
  });
  const retained = await retainOperationalState({ root, master: before, now });
  const prepared = await prepareObjectUploads({ root });
  const files = prepared.files;
  const storeBytes = await store.usedBytes();
  const uploadObjectBytes = prepared.uploadBytes;
  const plan = {
    schemaVersion: 1,
    ticket: 'BLE-261',
    sourceCommit,
    referenceTime: now,
    legacyManifestSha256: expectedLegacyManifestSha256,
    legacyMasterSha256: expectedLegacyMasterSha256,
    nextMasterSha256: sha256(await readFile(join(root, 'data/master.json'))),
    policy: objectPolicy,
    files,
    newObjectCount: prepared.newObjectCount,
    estimatedAdvancedOperations: prepared.newObjectCount + 4,
    uploadObjectBytes,
    storeLimitBytes: limits.store,
    legacyArchiveDownloadBytes: base.manifest.archives.reduce((n, a) => n + a.size, 0),
    retention: {
      removedEvents: retained.summary.removed.occurrenceIds.length,
      removedObservations: retained.summary.removed.observationIds.length,
      removedRuns: retained.summary.removed.runIds.length,
      unknownDates: retained.summary.retainedUnknownOccurrenceIds.length,
      expiredDependencies: retained.summary.retainedExpiredDependencyIds.length,
    },
    legacyDeletes: 0,
    sourceRequests: 0,
    modelCalls: 0,
    publications: 0,
  };
  // Conservative metadata allowance protects temporary v1/v2 coexistence.
  if (storeBytes + uploadObjectBytes + limits.metadata + 4096 > limits.store)
    throw Error('Insufficient migration coexistence headroom');
  const planSha256 = hash(plan);
  if (mode === 'plan')
    return {
      plan,
      planSha256,
      capacity: {
        existingStoreBytes: storeBytes,
        uploadObjectBytes,
        conservativeMetadataAllowance: limits.metadata + 4096,
      },
      transfer: budget.summary(),
      storeWrites: 0,
    };
  if (planSha256 !== reviewedPlanSha256)
    throw Error('Recomputed migration differs from reviewed plan');
  const current = await budget.get(store, legacyKey, 4096);
  if (!current || current.etag !== original.etag || !current.bytes.equals(original.bytes))
    throw Error('Legacy authority advanced during migration');
  // This CAS invalidates every previously loaded v1 writer token before v2 exists.
  if (!rawPointer.retiredByV2)
    await store.put(
      legacyKey,
      json({ ...rawPointer, retiredByV2: planSha256, retiredAt: now }),
      original.etag,
    );
  const saved = await saveObjectCheckpoint({
    store,
    root,
    base: null,
    sourceCommit,
    validateMaster,
    now,
    budget,
    bootstrap: true,
    migrationPlanSha256: planSha256,
  });
  const latest = await readLatestObjects(store, { budget });
  if (latest.pointer.manifest.sha256 !== saved.pointer.manifest.sha256)
    throw Error('Migration authority changed after activation');
  const verifiedRoot = root + '-verified';
  await restoreObjectPaths({
    store,
    root: verifiedRoot,
    latest,
    paths: ['data/master.json'],
    validateMaster,
    budget,
  });
  if (sha256(await readFile(join(verifiedRoot, 'data/master.json'))) !== plan.nextMasterSha256)
    throw Error('Migrated master cold verification failed');
  return {
    plan,
    planSha256,
    transfer: budget.summary(),
    checkpoint: latest.pointer.manifest,
    verifiedMasterSha256: plan.nextMasterSha256,
    legacyFenced: true,
    legacyDeletes: 0,
  };
}
export async function writeMigrationSummary(path, result) {
  await writeFile(path, json(result), { flag: 'wx', mode: 0o600 });
}
