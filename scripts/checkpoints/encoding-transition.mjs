import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { defaultRegistry } from '../../apps/event-collector/dist/cli/config.js';
import { stableJson } from '../../apps/event-collector/dist/storage/master.js';
import { operationReportPaths } from '../collection/object-paths.mjs';
import { PrivateStoreCompareAndSwapConflict } from './conflict.mjs';
import { validateMaster } from './master.mjs';
import {
  objectLatestKey,
  objectPointerReadLimit,
  planObjectGarbageCollection,
  prepareObjectCheckpoint,
  readLatestObjects,
  restoreObjectPaths,
  reviewedCheckpointId,
  saveObjectCheckpoint,
  TransferBudget,
} from './objects.mjs';
import { limits, sha256 } from './store.mjs';
import { selectedObjectBytes, verifyReports } from './verification.mjs';

const masterPath = 'data/master.json';
const verificationLimit = 32 * 1024 ** 2;
const gcLimit = 96 * 1024 ** 2;
const digest = (value) => sha256(stableJson(value));
const same = (a, b) => stableJson(a) === stableJson(b);
const hash = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

/** Inert: a caller must supply storage, scratch space and separately approved rollout context. */
export async function transitionCheckpointEncoding({
  store,
  root,
  mode,
  operatorCommit,
  referenceTime,
  authority,
  writerWindowSha256,
  writerWindowConfirmed,
  reviewedPlanSha256,
  loadScheduledRegistry = defaultRegistry,
}) {
  const writing = mode === 'apply';
  const preparation = new TransferBudget(verificationLimit);
  const verification = new TransferBudget(verificationLimit);
  const gc = new TransferBudget(gcLimit);
  let stage = 'context',
    cas = 'not-attempted',
    planSha256,
    proposed,
    storeUsedBytes;
  const evidence = () => ({
    stage,
    cas,
    ...(planSha256 && { planSha256, proposed }),
    ...(storeUsedBytes !== undefined && { storeUsedBytes }),
    transfer: {
      preparation: preparation.summary(),
      verification: verification.summary(),
      gc: gc.summary(),
    },
  });
  try {
    if (
      !['plan', 'apply'].includes(mode) ||
      typeof operatorCommit !== 'string' ||
      !/^[a-f0-9]{40}$/.test(operatorCommit) ||
      typeof referenceTime !== 'string' ||
      !Number.isFinite(Date.parse(referenceTime)) ||
      new Date(referenceTime).toISOString() !== referenceTime ||
      !hash(writerWindowSha256) ||
      !hash(authority?.manifestSha256) ||
      !hash(authority?.etagSha256) ||
      !hash(authority?.masterSha256) ||
      !hash(authority?.registrySha256) ||
      (writing && (writerWindowConfirmed !== true || !hash(reviewedPlanSha256)))
    )
      throw Error('Exact transition pins and explicit apply approval are required');

    // No persisted cache in any phase. Only the V2 writer gets a write capability.
    const reader = { get: (...args) => store.get(...args) };
    stage = 'authority';
    const base = await readLatestObjects(reader, { budget: preparation });
    if (
      base?.pointer.manifest.sha256 !== authority.manifestSha256 ||
      !base.pointer.manifest.key.endsWith('.json') ||
      sha256(base.etag) !== authority.etagSha256 ||
      base.manifest.files.find(({ path }) => path === masterPath)?.sha256 !== authority.masterSha256
    )
      throw Error('Pinned plain checkpoint authority differs');

    stage = 'master';
    const registry = await loadScheduledRegistry();
    if (digest(registry) !== authority.registrySha256)
      throw Error('Pinned scheduled registry differs');
    const validate = async (bytes) => {
      if (sha256(bytes) !== authority.masterSha256) throw Error('Pinned master bytes differ');
      return validateMaster(bytes, { registry });
    };
    await mkdir(root, { mode: 0o700 });
    const staged = join(root, 'staged');
    let master;
    await restoreObjectPaths({
      store: reader,
      root: staged,
      latest: base,
      paths: [masterPath],
      budget: preparation,
      validateMaster: async (bytes) => {
        master = await validate(bytes);
      },
    });

    stage = 'prepare';
    const identity = {
      operatorCommit,
      referenceTime,
      writerWindowSha256,
      authority: {
        descriptor: base.pointer.manifest,
        etagSha256: authority.etagSha256,
        masterSha256: authority.masterSha256,
        registrySha256: authority.registrySha256,
      },
    };
    const context = {
      root: staged,
      base,
      sourceCommit: operatorCommit,
      now: referenceTime,
      validateMaster: validate,
      maxNewObjects: 0,
      compressManifest: true,
      checkpointId: reviewedCheckpointId(stableJson(['encoding-transition-v2', identity])),
    };
    const assertEncodingOnly = ({ manifest, newObjectCount, uploadBytes }) => {
      if (
        newObjectCount !== 0 ||
        uploadBytes !== 0 ||
        manifest.files.length !== base.manifest.files.length ||
        manifest.files.some((file, i) => !same(file, base.manifest.files[i]))
      )
        throw Error('Encoding transition would change checkpoint inventory');
      if (!same(manifest.retained[0]?.manifest ?? null, base.pointer.manifest))
        throw Error('Plain authority would fall outside the recovery window');
    };
    const prepared = await prepareObjectCheckpoint(context);
    assertEncodingOnly(prepared);
    proposed = prepared.pointer.manifest;
    const reports = operationReportPaths(master, { mode: 'verify-state', now: referenceTime });
    const paths = [masterPath, ...reports];

    stage = 'preflight';
    const upcomingWriterGetBytes = objectPointerReadLimit + proposed.size;
    const verificationGetBytes =
      2 * objectPointerReadLimit + proposed.size + selectedObjectBytes(prepared.manifest, paths);
    // Include a possible V1 marker and both fresh pointer reads. Count every retained
    // root even when the manifest has a recovery index or the store has a disk cache.
    const gcGetBytes =
      3 * objectPointerReadLimit +
      proposed.size +
      prepared.manifest.retained.reduce((total, { manifest }) => total + manifest.size, 0);
    preparation.preflight(upcomingWriterGetBytes);
    verification.preflight(verificationGetBytes);
    gc.preflight(gcGetBytes);
    const additionalStoreBytes = proposed.size + objectPointerReadLimit;
    stage = 'quota';
    const quota = async () => {
      const used = await store.usedBytes();
      if (!Number.isSafeInteger(used) || used < 0) throw Error('Invalid storage quota measurement');
      storeUsedBytes = used;
      if (used + additionalStoreBytes > limits.store)
        throw Error('Insufficient encoding transition storage headroom');
      return used;
    };

    const plan = {
      schemaVersion: 1,
      kind: 'v2-encoding-transition',
      ...identity,
      result: {
        checkpointId: context.checkpointId,
        sequence: prepared.manifest.sequence,
        descriptor: proposed,
        retained: prepared.manifest.retained.map(({ manifest }) => manifest),
      },
      verificationPaths: paths,
      estimates: {
        additionalStoreBytes,
        preparationGetBytes: preparation.reservedBytes + upcomingWriterGetBytes,
        verificationGetBytes,
        gcGetBytes,
      },
      limits: {
        storeBytes: limits.store,
        preparationGetBytes: verificationLimit,
        verificationGetBytes: verificationLimit,
        gcGetBytes: gcLimit,
      },
    };
    planSha256 = digest(plan);
    if (!writing) {
      await quota();
      stage = 'planned';
      return { plan, ...evidence() };
    }

    stage = 'review';
    if (planSha256 !== reviewedPlanSha256)
      throw Error('Apply requires the exact reviewed encoding plan');
    stage = 'save';
    await saveObjectCheckpoint({
      ...context,
      // Use the same read identity (and cache for this operation only) as the pinned read.
      store: Object.assign(reader, {
        usedBytes: quota,
        async put(key, bytes, expectedEtag) {
          if (key === proposed.key && expectedEtag === null && bytes.equals(prepared.body))
            return store.put(key, bytes, null);
          if (
            key !== objectLatestKey ||
            expectedEtag !== base.etag ||
            !bytes.equals(prepared.pointerBytes)
          )
            throw Error('Unexpected encoding transition write');
          stage = 'pointer-cas';
          cas = 'unknown';
          try {
            await store.put(key, bytes, expectedEtag);
            cas = 'committed';
          } catch (error) {
            if (error instanceof PrivateStoreCompareAndSwapConflict) cas = 'rejected';
            throw error;
          }
        },
      }),
      budget: preparation,
      preflight(actual) {
        assertEncodingOnly(actual);
        if (!same(actual.pointer, prepared.pointer))
          throw Error('Prepared manifest differs from reviewed plan');
        preparation.preflight(upcomingWriterGetBytes);
      },
    });

    const coldReader = { get: reader.get };
    stage = 'cold-verification';
    const latest = await readLatestObjects(coldReader, { budget: verification });
    if (!latest || !same(latest.pointer, prepared.pointer))
      throw Error('Committed encoding authority differs');
    const verified = join(root, 'verified');
    await restoreObjectPaths({
      store: coldReader,
      root: verified,
      latest,
      paths,
      validateMaster: validate,
      budget: verification,
    });
    await verifyReports(verified, master, reports);
    const final = await readLatestObjects(coldReader, { budget: verification });
    if (final?.etag !== latest.etag || !same(final.pointer, latest.pointer))
      throw Error('Authority changed during cold verification');

    stage = 'cold-gc-plan';
    const gcLatest = await readLatestObjects(coldReader, { budget: gc });
    if (gcLatest?.etag !== latest.etag || !same(gcLatest.pointer, latest.pointer))
      throw Error('Authority changed before cold GC planning');
    await planObjectGarbageCollection({
      store: coldReader,
      latest: gcLatest,
      inventory: await store.inventory(),
      budget: gc,
      now: referenceTime,
      useRecoveryIndex: false,
    });
    const gcFinal = await readLatestObjects(coldReader, { budget: gc });
    if (gcFinal?.etag !== latest.etag || !same(gcFinal.pointer, latest.pointer))
      throw Error('Authority changed during cold GC planning');
    stage = 'verified';
    return { plan, ...evidence() };
  } catch (cause) {
    throw Object.assign(Error(`Encoding transition stopped at ${stage} (CAS ${cas})`, { cause }), {
      evidence: evidence(),
    });
  }
}
