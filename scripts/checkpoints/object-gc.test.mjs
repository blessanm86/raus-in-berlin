import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { sha256 } from './store.mjs';
import {
  TransferBudget,
  objectLatestKey,
  objectPolicy,
  readLatestObjects,
  restoreObjectPaths,
  saveObjectCheckpoint,
  planObjectGarbageCollection,
} from './objects.mjs';
import {
  applyObjectGarbageCollection,
  collectObjectGarbage,
  objectGarbageCollectionPlanSha256,
} from './object-gc.mjs';
import { summarizeStorageInventory } from './storage-inventory.mjs';
const now = '2026-01-20T00:00:00.000Z',
  old = '2026-01-01T00:00:00.000Z',
  sourceCommit = 'a'.repeat(40),
  token = 'f'.repeat(64);
const meter = () => new TransferBudget(10 * 1024 ** 2);
const validateMaster = (bytes) => assert.equal(JSON.parse(bytes).schemaVersion, 1);
async function fixture(t, mixed = false) {
  const parent = await mkdtemp(join(tmpdir(), 'gc-apply-test-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const root = join(parent, 'source');
  await mkdir(join(root, 'data'), { recursive: true });
  await writeFile(join(root, 'data/master.json'), '{"schemaVersion":1}');
  const blobs = new Map();
  let sequence = 0;
  const store = {
    blobs,
    gets: [],
    bytesReceived: 0,
    deletes: [],
    puts: [],
    failDelete: null,
    async get(key, maxBytes, options) {
      this.gets.push({ key, maxBytes, options });
      const result = blobs.get(key) ?? null;
      this.bytesReceived += result?.bytes.length ?? 0;
      return result;
    },
    async put(key, bytes, etag) {
      assert.equal(blobs.get(key)?.etag ?? null, etag, 'CAS conflict');
      this.puts.push(key);
      blobs.set(key, { bytes: Buffer.from(bytes), etag: String(++sequence), uploadedAt: old });
    },
    async usedBytes() {
      return [...blobs.values()].reduce((n, b) => n + b.bytes.length, 0);
    },
    async inventory() {
      return [...blobs].map(([key, b]) => ({
        key,
        size: b.bytes.length,
        uploadedAt: b.uploadedAt,
      }));
    },
    async deleteReviewedObject(key) {
      if (key === this.failDelete) throw Error('deletion failed');
      this.deletes.push(key);
      blobs.delete(key);
    },
  };
  const context = {
    store,
    root,
    sourceCommit,
    validateMaster,
    now: old,
  };
  await saveObjectCheckpoint({ ...context, base: null, bootstrap: true, budget: meter() });
  if (mixed) {
    for (let i = 0; i < 2; i++) {
      const budget = meter();
      const base = await readLatestObjects(store, { budget });
      await saveObjectCheckpoint({ ...context, base, budget, compressManifest: true });
    }
  }
  const state = await readLatestObjects(store, { budget: meter() });
  const garbage = ['b', 'c'].map((c) => `collector/v2/objects/${c.repeat(64)}.gz`);
  if (mixed) garbage.unshift(`collector/v2/manifests/${'d'.repeat(64)}.json.gz`);
  for (const key of garbage) blobs.set(key, { bytes: Buffer.from('garbage'), uploadedAt: old });
  const plan = await planObjectGarbageCollection({
    store,
    latest: state,
    inventory: await store.inventory(),
    budget: meter(),
    now,
  });
  const apply = (extra) =>
    applyObjectGarbageCollection({
      store,
      plan,
      reviewedPlanSha256: objectGarbageCollectionPlanSha256(plan),
      budget: meter(),
      token,
      ...extra,
    });
  return { root, store, state, plan, garbage, apply };
}
test('reviewed apply deletes exact unreachable keys and releases maintenance preserving shared authority', async (t) => {
  const f = await fixture(t, true),
    rootKeys = [
      objectLatestKey,
      f.state.pointer.manifest.key,
      ...f.state.manifest.retained.map((root) => root.manifest.key),
      ...f.state.manifest.files.map((f) => f.object.key),
    ];
  const result = await f.apply();
  assert.deepEqual(result.deletedKeys, f.garbage);
  assert.equal(result.deletedBytes, 21);
  assert.equal(result.maintenanceReleased, true);
  for (const key of rootKeys) assert(f.store.blobs.has(key));
  assert.deepEqual(f.store.deletes, f.garbage);
  assert.equal(
    (await readLatestObjects(f.store, { budget: meter() })).pointer.manifest.sha256,
    f.state.pointer.manifest.sha256,
  );
});
test('GC inventory separates retained, young, deletable and outside-policy bytes without extra listing', async (t) => {
  const f = await fixture(t);
  const young = `collector/v2/objects/${'d'.repeat(64)}.gz`;
  const publication = `public-programme/v1/${'e'.repeat(64)}/events.public.json`;
  f.store.blobs.set(young, { bytes: Buffer.alloc(11), uploadedAt: now });
  f.store.blobs.set(publication, { bytes: Buffer.alloc(13), uploadedAt: old });
  const listed = await f.store.inventory();
  let reachable;
  const plan = await planObjectGarbageCollection({
    store: f.store,
    latest: f.state,
    inventory: listed,
    budget: meter(),
    now,
    onReachability: (keys) => (reachable = keys),
  });
  assert.deepEqual(plan, {
    ...f.plan,
    protectedKeys: [...f.plan.protectedKeys, young].sort(),
  });
  const before = summarizeStorageInventory(listed, reachable, plan);
  const objectSize = f.state.manifest.files[0].object.size;
  assert.deepEqual(before.byPrefix['collector/v2/objects/'], {
    objects: 4,
    bytes: objectSize + 25,
    byUtcDay: {
      '2026-01-01': { objects: 3, bytes: objectSize + 14 },
      '2026-01-20': { objects: 1, bytes: 11 },
    },
  });
  assert.deepEqual(before.v2Reachability, {
    retainedManifest: { objects: 1, bytes: f.state.pointer.manifest.size },
    retainedOtherObject: { objects: 1, bytes: objectSize },
    graceOrphan: { objects: 1, bytes: 11 },
    eligibleOrphan: { objects: 2, bytes: 14 },
  });
  const applied = await f.apply({
    plan,
    reviewedPlanSha256: objectGarbageCollectionPlanSha256(plan),
    includeInventory: true,
  });
  assert.deepEqual(applied.inventory.byPrefix['public-programme/v1/'], {
    objects: 1,
    bytes: 13,
    byUtcDay: { '2026-01-01': { objects: 1, bytes: 13 } },
  });
  assert.equal(applied.inventory.byPrefix['collector/v2/objects/'].bytes, objectSize + 11);
  assert.equal(applied.inventory.v2Reachability.eligibleOrphan, undefined);
});
test('changed review hash, policy, authority, inventory and traversal candidates cannot write or delete', async (t) => {
  for (const kind of ['hash', 'policy', 'authority', 'inventory', 'traversal']) {
    const f = await fixture(t),
      writes = f.store.puts.length,
      changed = structuredClone(f.plan);
    const args = {};
    if (kind === 'hash') args.reviewedPlanSha256 = 'a'.repeat(64);
    if (kind === 'policy') {
      delete changed.orphanGraceHours;
      changed.orphanGraceDays = 14;
      args.plan = changed;
      args.reviewedPlanSha256 = objectGarbageCollectionPlanSha256(changed);
    }
    if (kind === 'authority') {
      changed.authorityEtag = 'changed';
      args.plan = changed;
      args.reviewedPlanSha256 = objectGarbageCollectionPlanSha256(changed);
    }
    if (kind === 'inventory')
      f.store.blobs.set(`collector/v2/objects/${'d'.repeat(64)}.gz`, {
        bytes: Buffer.from('new garbage'),
        uploadedAt: old,
      });
    if (kind === 'traversal') {
      changed.candidates[0].key = '../escaped';
      args.plan = changed;
      args.reviewedPlanSha256 = objectGarbageCollectionPlanSha256(changed);
    }
    await assert.rejects(
      f.apply(args),
      kind === 'policy'
        ? /Invalid reviewed garbage collection plan/
        : /hash differs|authority changed|inventory or reachability changed|Invalid reviewed/,
    );
    assert.equal(f.store.puts.length, writes);
    assert.equal(f.store.deletes.length, 0);
  }
});
test('a newly shared or forged protected candidate fails reachability recomputation before fencing', async (t) => {
  const f = await fixture(t),
    changed = structuredClone(f.plan),
    masterObject = f.state.manifest.files[0].object;
  changed.candidates = [{ key: masterObject.key, size: masterObject.size }];
  changed.candidateBytes = masterObject.size;
  changed.protectedKeys = changed.protectedKeys.filter((k) => k !== masterObject.key);
  const writes = f.store.puts.length;
  await assert.rejects(
    f.apply({ plan: changed, reviewedPlanSha256: objectGarbageCollectionPlanSha256(changed) }),
    /inventory or reachability changed/,
  );
  assert.equal(f.store.puts.length, writes);
  assert.equal(f.store.deletes.length, 0);
});
test('delete failure leaves fence and retry under exact token resumes only remaining approved keys', async (t) => {
  const f = await fixture(t);
  f.store.failDelete = f.garbage[1];
  let fence;
  await assert.rejects(f.apply(), (error) => {
    fence = error.maintenanceFence;
    return /fence retained/.test(error.message);
  });
  assert(fence);
  assert.deepEqual(f.store.deletes, [f.garbage[0]]);
  await assert.rejects(readLatestObjects(f.store, { budget: meter() }), /maintenance fence/);
  await assert.rejects(f.apply({ fence, token: 'e'.repeat(64) }), /fence retained/);
  assert.deepEqual(f.store.deletes, [f.garbage[0]]);
  f.store.failDelete = null;
  const budget = meter(),
    before = f.store.bytesReceived;
  const result = await f.apply({ fence, budget });
  assert.equal(
    budget.summary().receivedBytes,
    f.store.bytesReceived - before,
    'resumed transfer counts store bytes, not synthetic pointer qualification',
  );
  assert.deepEqual(result.alreadyAbsent, [f.garbage[0]]);
  assert.deepEqual(result.deletedKeys, [f.garbage[1]]);
  assert.equal(result.maintenanceReleased, true);
  assert.deepEqual(f.store.deletes, f.garbage);
});
test('pointer changes immediately before fence CAS stop apply without deleting anything', async (t) => {
  const f = await fixture(t),
    originalPut = f.store.put;
  f.store.put = async function (key, bytes, etag) {
    if (key === objectLatestKey && JSON.parse(bytes).maintenance) {
      const current = this.blobs.get(key);
      this.blobs.set(key, { ...current, etag: 'raced' });
    }
    return originalPut.call(this, key, bytes, etag);
  };
  await assert.rejects(f.apply(), /CAS conflict/);
  assert.equal(f.store.deletes.length, 0);
});
test('lost fence after first delete prevents all subsequent deletions and never releases foreign fence', async (t) => {
  const f = await fixture(t),
    originalDelete = f.store.deleteReviewedObject;
  f.store.deleteReviewedObject = async function (key) {
    await originalDelete.call(this, key);
    const current = this.blobs.get(objectLatestKey);
    const pointer = JSON.parse(current.bytes);
    pointer.maintenance.token = 'e'.repeat(64);
    this.blobs.set(objectLatestKey, {
      ...current,
      bytes: Buffer.from(JSON.stringify(pointer) + '\n'),
      etag: 'foreign',
    });
  };
  await assert.rejects(f.apply(), /fence retained/);
  assert.deepEqual(f.store.deletes, [f.garbage[0]]);
  assert(f.store.blobs.has(f.garbage[1]));
  assert.equal(
    JSON.parse(f.store.blobs.get(objectLatestKey).bytes).maintenance.token,
    'e'.repeat(64),
  );
});
test('budget exhaustion under fence fails closed and can be retried explicitly with sufficient budget', async (t) => {
  const f = await fixture(t),
    enough = meter(),
    originalPut = f.store.put;
  let fenced = false;
  f.store.put = async function (key, bytes, etag) {
    await originalPut.call(this, key, bytes, etag);
    if (key === objectLatestKey && JSON.parse(bytes).maintenance) {
      fenced = true;
      enough.maxBytes = enough.reservedBytes + 4096;
    }
  };
  let fence;
  await assert.rejects(f.apply({ budget: enough }), (error) => {
    fence = error.maintenanceFence;
    return /fence retained/.test(error.message);
  });
  assert(fenced);
  assert(fence);
  assert(f.store.blobs.has(f.garbage[0]));
  f.store.put = originalPut;
  const result = await f.apply({ fence });
  assert.equal(result.maintenanceReleased, true);
});

async function legacyPlan(f, retiredAt = old, retiredByV2 = 'a'.repeat(64)) {
  const archive = `collector/v1/archives/${'d'.repeat(64)}.json.gz`,
    manifest = `collector/v1/manifests/${'e'.repeat(64)}.json`,
    markerKey = 'collector/v1/latest.json';
  f.store.blobs.set(archive, { bytes: Buffer.from('legacy archive'), uploadedAt: old });
  f.store.blobs.set(manifest, { bytes: Buffer.from('legacy manifest'), uploadedAt: old });
  const marker = Buffer.from(
    JSON.stringify({ schemaVersion: 1, manifest: { key: manifest }, retiredByV2, retiredAt }) +
      '\n',
  );
  f.store.blobs.set(markerKey, { bytes: marker, etag: 'legacy-retired', uploadedAt: old });
  const plan = await planObjectGarbageCollection({
    store: f.store,
    latest: f.state,
    inventory: await f.store.inventory(),
    budget: meter(),
    now,
  });
  return {
    archive,
    manifest,
    markerKey,
    plan,
    reviewedPlanSha256: objectGarbageCollectionPlanSha256(plan),
  };
}
test('legacy archives expire only after authenticated retirement window; marker and current v2 objects survive', async (t) => {
  const f = await fixture(t);
  const recentLegacy = `collector/v1/archives/${'a'.repeat(64)}.json.gz`;
  f.store.blobs.set(recentLegacy, {
    bytes: Buffer.from('late legacy upload'),
    uploadedAt: '2026-01-18T00:00:00.000Z',
  });
  const args = await legacyPlan(f);
  assert.equal(args.plan.legacyRetirement.etag, 'legacy-retired');
  assert(args.plan.candidates.some((item) => item.key === args.archive));
  assert(args.plan.protectedKeys.includes(args.markerKey));
  const result = await f.apply(args);
  assert(result.deletedKeys.includes(args.archive));
  assert(result.deletedKeys.includes(args.manifest));
  assert(f.store.blobs.has(args.markerKey));
  assert(f.store.blobs.has(recentLegacy));
  assert(f.store.blobs.has(f.state.manifest.files[0].object.key));
  assert.equal(result.maintenanceReleased, true);
});
test('active, malformed and not-yet-expired legacy retirement markers never authorize legacy deletion', async (t) => {
  for (const [date, hash] of [
    ['2026-01-10T00:00:00.000Z', 'a'.repeat(64)],
    ['2026-01-06T00:00:00.000Z', 'a'.repeat(64)],
    ['invalid-date', 'a'.repeat(64)],
    [old, 'invalid-plan-hash'],
  ]) {
    const f = await fixture(t),
      args = await legacyPlan(f, date, hash);
    assert(!args.plan.candidates.some((item) => item.key.startsWith('collector/v1/')));
    assert(args.plan.protectedKeys.includes(args.archive));
  }
  const f = await fixture(t),
    args = await legacyPlan(f);
  f.store.blobs.delete(args.markerKey);
  const plan = await planObjectGarbageCollection({
    store: f.store,
    latest: f.state,
    inventory: await f.store.inventory(),
    budget: meter(),
    now,
  });
  assert.equal(plan.legacyRetirement, null);
  assert(!plan.candidates.some((item) => item.key.startsWith('collector/v1/')));
});
test('legacy retirement marker change after acquiring v2 fence prevents all deletions and keeps fence', async (t) => {
  const f = await fixture(t),
    args = await legacyPlan(f),
    originalPut = f.store.put;
  f.store.put = async function (key, bytes, etag) {
    await originalPut.call(this, key, bytes, etag);
    if (key === objectLatestKey && JSON.parse(bytes).maintenance) {
      const marker = this.blobs.get(args.markerKey);
      this.blobs.set(args.markerKey, { ...marker, etag: 'legacy-changed' });
    }
  };
  await assert.rejects(f.apply(args), /fence retained/);
  assert.equal(f.store.deletes.length, 0);
  assert(f.store.blobs.has(args.archive));
  await assert.rejects(readLatestObjects(f.store, { budget: meter() }), /maintenance fence/);
});
test('successful delete acknowledgement without actual removal cannot release maintenance', async (t) => {
  const f = await fixture(t),
    originalDelete = f.store.deleteReviewedObject;
  let fence;
  f.store.deleteReviewedObject = async function (key) {
    this.deletes.push(key);
  };
  await assert.rejects(f.apply(), (error) => {
    fence = error.maintenanceFence;
    return /fence retained/.test(error.message) && /remains in inventory/.test(error.cause.message);
  });
  assert(fence);
  await assert.rejects(readLatestObjects(f.store, { budget: meter() }), /maintenance fence/);
  f.store.deleteReviewedObject = originalDelete;
  const result = await f.apply({ fence });
  assert.deepEqual(result.verifiedAbsentKeys, f.garbage);
});

/** Volume is the behavior: five realistic per-file manifests, one current plus four recovery roots. */
function largeManifestStore(captureCount = 6000) {
  const blobs = new Map(),
    reads = [],
    puts = [],
    deletes = [];
  let receivedBytes = 0,
    etag = 100;
  const encode = (value) => Buffer.from(JSON.stringify(value) + '\n');
  const object = (bytes) => {
    const zipped = gzipSync(bytes),
      hash = sha256(zipped),
      key = `collector/v2/objects/${hash}.gz`;
    blobs.set(key, { bytes: zipped, etag: String(++etag), uploadedAt: old });
    return { key, sha256: hash, size: zipped.length, decodedSize: bytes.length };
  };
  const captures = Array.from({ length: captureCount }, (_, i) =>
      Buffer.from(`case-${String(i).padStart(6, '0')}`),
    ),
    pack = object(Buffer.concat(captures));
  let offset = 0;
  const captureFiles = captures.map((bytes) => {
    const hash = sha256(bytes),
      file = {
        path: `.local/event-collector/captures/sha256/${hash}`,
        sha256: hash,
        size: bytes.length,
        offset,
        object: pack,
      };
    offset += bytes.length;
    return file;
  });
  const descriptors = [],
    times = [],
    sizes = [];
  for (let i = 0; i < 5; i++) {
    const master = encode({ schemaVersion: 1, revision: i }),
      masterObject = object(master),
      createdAt = new Date(Date.parse(old) + i * 86400000).toISOString();
    times.push(createdAt);
    const manifest = {
      schemaVersion: 2,
      checkpointId: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      sequence: i + 1,
      createdAt,
      sourceCommit,
      files: [
        {
          path: 'data/master.json',
          sha256: sha256(master),
          size: master.length,
          offset: 0,
          object: masterObject,
        },
        ...captureFiles,
      ],
      retained:
        i === 4
          ? descriptors.map((manifest, n) => ({ manifest, createdAt: times[n] })).reverse()
          : [],
    };
    const bytes = encode(manifest),
      hash = sha256(bytes),
      key = `collector/v2/manifests/${hash}.json`,
      descriptor = { key, sha256: hash, size: bytes.length };
    descriptors.push(descriptor);
    sizes.push(bytes.length);
    blobs.set(key, { bytes, etag: String(++etag), uploadedAt: old });
  }
  blobs.set(objectLatestKey, {
    bytes: encode({ schemaVersion: 2, manifest: descriptors[4] }),
    etag: String(++etag),
    uploadedAt: old,
  });
  const garbage = `collector/v2/objects/${'f'.repeat(64)}.gz`;
  blobs.set(garbage, { bytes: Buffer.from('expired unreferenced object'), uploadedAt: old });
  const store = {
    blobs,
    reads,
    puts,
    deletes,
    descriptors,
    manifestSizes: sizes,
    garbage,
    get receivedBytes() {
      return receivedBytes;
    },
    async get(key, maxBytes, options) {
      reads.push({ key, maxBytes, options });
      const result = blobs.get(key) ?? null;
      receivedBytes += result?.bytes.length ?? 0;
      return result;
    },
    async put(key, bytes, expectedEtag) {
      assert.equal(blobs.get(key)?.etag ?? null, expectedEtag, 'CAS conflict');
      puts.push(key);
      blobs.set(key, { bytes: Buffer.from(bytes), etag: String(++etag), uploadedAt: now });
    },
    async inventory() {
      return [...blobs].map(([key, b]) => ({
        key,
        size: b.bytes.length,
        uploadedAt: b.uploadedAt,
      }));
    },
    async usedBytes() {
      return [...blobs.values()].reduce((n, b) => n + b.bytes.length, 0);
    },
    async deleteReviewedObject(key) {
      deletes.push(key);
      blobs.delete(key);
    },
  };
  return store;
}
async function planAndApplyLargeGc(store, budget) {
  const latest = await readLatestObjects(store, { budget });
  const plan = await planObjectGarbageCollection({
    store,
    latest,
    inventory: await store.inventory(),
    budget,
    now,
  });
  return applyObjectGarbageCollection({
    store,
    plan,
    reviewedPlanSha256: objectGarbageCollectionPlanSha256(plan),
    budget,
    token,
  });
}
test('manual GC qualifies five ~2.5MB manifests under 16MiB; no-cache control fails before writes', async (t) => {
  class CacheDisabledBudget extends TransferBudget {
    get(store, key, bytes, options) {
      return super.get(store, key, bytes, { ...options, useCache: false });
    }
  }
  const control = largeManifestStore();
  assert(control.manifestSizes.every((size) => size >= 2400000 && size <= 2800000));
  await assert.rejects(
    planAndApplyLargeGc(control, new CacheDisabledBudget(16 * 1024 ** 2)),
    /Transfer budget exhausted/,
  );
  assert.equal(control.puts.length, 0);
  assert.equal(control.deletes.length, 0);
  const store = largeManifestStore(),
    b = new TransferBudget(16 * 1024 ** 2),
    result = await planAndApplyLargeGc(store, b);
  assert.equal(result.maintenanceReleased, true);
  assert.deepEqual(result.deletedKeys, [store.garbage]);
  for (const descriptor of store.descriptors)
    assert.equal(
      store.reads.filter((r) => r.key === descriptor.key).length,
      1,
      'each immutable manifest reaches wire exactly once per operation',
    );
  assert(
    store.reads.filter((r) => r.key === objectLatestKey).length >= 5,
    'authority and fencing remain fresh reads',
  );
  assert.equal(b.summary().receivedBytes, store.receivedBytes);
  assert.equal(b.summary().attempts, store.reads.length);
  assert(b.summary().manifestCacheHits >= 8);
  assert(b.summary().receivedBytes < 16 * 1024 ** 2);
  t.diagnostic(
    JSON.stringify({
      scenario: 'manual-gc',
      manifestBytes: store.manifestSizes,
      transfer: b.summary(),
      control: 'budget rejection before writes',
    }),
  );
});
test('cold collection save and GC fit the collection budget after the observed recovery-run transfer', async (t) => {
  const store = largeManifestStore(24000),
    b = new TransferBudget(objectPolicy.collectionReadBytes),
    latest = await readLatestObjects(store, { budget: b });
  const parent = await mkdtemp(join(tmpdir(), 'large-collection-budget-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const root = join(parent, 'state');
  await restoreObjectPaths({
    store,
    root,
    latest,
    paths: ['data/master.json'],
    validateMaster,
    budget: b,
  });
  const priorMasterKey = latest.manifest.files.find((f) => f.path === 'data/master.json').object
    .key;
  await restoreObjectPaths({
    store,
    root: join(parent, 'prior-cold'),
    latest,
    paths: ['data/master.json'],
    validateMaster,
    budget: b,
  });
  assert.equal(
    store.reads.filter((r) => r.key === priorMasterKey).length,
    2,
    'payload cache cannot turn a cold master check into a memory-only check',
  );
  await writeFile(
    join(root, 'data/master.json'),
    JSON.stringify({ schemaVersion: 1, revision: 5 }),
  );
  const saved = await saveObjectCheckpoint({
    store,
    root,
    base: latest,
    sourceCommit,
    validateMaster,
    now: '2026-01-06T00:00:00.000Z',
    budget: b,
  });
  const updated = await readLatestObjects(store, { budget: b });
  assert.equal(updated.pointer.manifest.sha256, saved.pointer.manifest.sha256);
  await restoreObjectPaths({
    store,
    root: join(parent, 'new-cold'),
    latest: updated,
    paths: ['data/master.json'],
    validateMaster,
    budget: b,
  });
  assert.equal(JSON.parse(await readFile(join(parent, 'new-cold/data/master.json'))).revision, 5);
  // Numeric compressed sizes from the saved migration plan, synthesized without
  // production IDs/content. These eleven buffers qualify transfer accounting only;
  // real master gzip/schema checks above remain separate and wire-backed.
  const payloadSizes = [
    5835573, 1899745, 99760, 1730691, 43482, 2052217, 1195677, 1939975, 1380394, 1611119, 1596481,
  ];
  assert.equal(
    payloadSizes.reduce((n, size) => n + size, 0),
    19385114,
  );
  const beforePayload = b.summary().receivedBytes;
  for (const [i, size] of payloadSizes.entries()) {
    const bytes = Buffer.alloc(size, i),
      key = `collector/v2/objects/${sha256(bytes)}.gz`;
    store.blobs.set(key, { bytes, etag: 'synthetic-transfer-weight', uploadedAt: now });
    await b.get(store, key, size, { useCache: true });
  }
  assert.equal(b.summary().receivedBytes - beforePayload, 19385114);
  // Account for the rest of the recovery run's 124,740,799 wire bytes without
  // allocating additional bodies. The manifests, CAS and GC below still run for real.
  const additionalBytes = 124740799 - b.summary().receivedBytes;
  await b.get(
    { get: async () => ({ receivedBytes: additionalBytes }) },
    'metered',
    additionalBytes,
  );
  const plan = await planObjectGarbageCollection({
    store,
    latest: updated,
    inventory: await store.inventory(),
    budget: b,
    now,
  });
  const result = await applyObjectGarbageCollection({
    store,
    plan,
    reviewedPlanSha256: objectGarbageCollectionPlanSha256(plan),
    budget: b,
    token,
  });
  assert.equal(result.maintenanceReleased, true);
  assert.equal(b.summary().receivedBytes, store.receivedBytes + additionalBytes);
  assert.equal(b.summary().attempts, store.reads.length + 1);
  assert(b.summary().manifestCacheHits >= 10);
  assert(b.summary().receivedBytes > 128 * 1024 ** 2);
  for (const descriptor of [...store.descriptors, saved.pointer.manifest])
    assert(
      store.reads.filter((r) => r.key === descriptor.key).length <= 1,
      'no immutable manifest refetch across the collection operation',
    );
  t.diagnostic(
    JSON.stringify({
      scenario: 'collection-save-cold-gc',
      manifestBytes: saved.pointer.manifest.size,
      transfer: b.summary(),
      payloadWireReads: store.reads.filter((r) => r.key.includes('/objects/')).length,
      syntheticMasterAndTenReportBytes: 19385114,
    }),
  );
});

test('warm collection restores and collects garbage under 32 MiB with 15 MB recovery manifests', async (t) => {
  const store = largeManifestStore(34000);
  const parent = await mkdtemp(join(tmpdir(), 'indexed-collection-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const save = async (n, budget) => {
    const base = await readLatestObjects(store, { budget }),
      root = join(parent, `state-${n}`);
    await restoreObjectPaths({
      store,
      root,
      latest: base,
      paths: ['data/master.json'],
      validateMaster,
      budget,
    });
    assert.equal(JSON.parse(await readFile(join(root, 'data/master.json'))).revision, n - 1);
    await writeFile(
      join(root, 'data/master.json'),
      JSON.stringify({ schemaVersion: 1, revision: n }),
    );
    await saveObjectCheckpoint({
      store,
      root,
      base,
      sourceCommit,
      validateMaster,
      budget,
      indexRecovery: true,
      now: `2026-01-0${n + 1}T00:00:00.000Z`,
    });
    return readLatestObjects(store, { budget });
  };
  const warmed = await save(5, new TransferBudget(objectPolicy.collectionReadBytes));
  const bytesBefore = store.receivedBytes;
  // Two ~15 MB current manifests fit below 32 MiB; a single extra historical GET cannot.
  const budget = new TransferBudget(32 * 1024 ** 2);
  const latest = await save(6, budget);
  const inventory = await store.inventory();
  const indexed = await planObjectGarbageCollection({
    store,
    latest,
    inventory,
    budget,
    useRecoveryIndex: true,
    now,
  });
  const usedBeforeControl = store.receivedBytes - bytesBefore;
  const cold = await planObjectGarbageCollection({
    store,
    latest,
    inventory,
    budget: new TransferBudget(96 * 1024 ** 2),
    now,
  });
  assert.deepEqual(indexed, cold);
  const afterControl = store.receivedBytes;
  const result = await collectObjectGarbage({ store, latest, budget });
  assert(result.maintenanceReleased);
  assert(result.deletedKeys.includes(store.garbage));
  assert(store.blobs.has(warmed.pointer.manifest.key));
  assert.deepEqual(new Set(result.deletedKeys), new Set(cold.candidates.map((c) => c.key)));
  assert.equal(budget.receivedBytes, usedBeforeControl + store.receivedBytes - afterControl);
  assert(budget.receivedBytes < 32 * 1024 ** 2);
  t.diagnostic(`wire bytes with indexed GC: ${budget.receivedBytes}`);
});
