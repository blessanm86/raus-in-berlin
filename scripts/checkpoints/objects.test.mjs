import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { CheckpointUnknownMetadata, sha256, limits } from './store.mjs';
import { immutableObjectCache } from './object-cache.mjs';
import {
  applyObjectGarbageCollection,
  collectObjectGarbage,
  objectGarbageCollectionPlanSha256,
} from './object-gc.mjs';
import {
  TransferBudget,
  prepareObjectCheckpoint,
  prepareObjectUploads,
  objectLatestKey,
  objectPolicy,
  readLatestObjects,
  restoreObjectPaths,
  saveObjectCheckpoint,
  planObjectGarbageCollection,
  acquireObjectMaintenance,
  releaseObjectMaintenance,
} from './objects.mjs';
const sourceCommit = 'a'.repeat(40);
const at = (n) => new Date(Date.parse('2026-01-01T00:00:00.000Z') + n * 86400000).toISOString();
const validateMaster = (bytes) => {
  const m = JSON.parse(bytes);
  assert.equal(m.schemaVersion, 1);
};
const budget = () => new TransferBudget(32 * 1024 ** 2);
function memory() {
  const blobs = new Map();
  let version = 0;
  return {
    blobs,
    reads: [],
    heads: [],
    writes: [],
    failKey: null,
    async get(key, maxBytes, options) {
      this.reads.push({ key, maxBytes, options });
      return blobs.get(key) ?? null;
    },
    async head(key) {
      this.heads.push(key);
      const bytes = blobs.get(key)?.bytes;
      return bytes ? { size: bytes.length } : null;
    },
    async put(key, bytes, etag) {
      if (key === this.failKey) throw Error('interrupted');
      assert.equal(blobs.get(key)?.etag ?? null, etag, 'CAS conflict');
      this.writes.push(key);
      blobs.set(key, { bytes: Buffer.from(bytes), etag: String(++version), uploadedAt: at(0) });
    },
    async usedBytes() {
      return [...blobs.values()].reduce((n, f) => n + f.bytes.length, 0);
    },
  };
}
async function fixture(t) {
  const parent = await mkdtemp(join(tmpdir(), 'objects-test-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const root = join(parent, 'source');
  await mkdir(join(root, 'data'), { recursive: true });
  await writeFile(join(root, 'data/master.json'), '{"schemaVersion":1,"revision":1}');
  const store = memory();
  const save = (base, extra = {}) =>
    saveObjectCheckpoint({
      store,
      root,
      base,
      sourceCommit,
      validateMaster,
      now: at(0),
      budget: budget(),
      bootstrap: base === null,
      ...extra,
    });
  return { parent, root, store, save };
}
const latest = (store) => readLatestObjects(store, { budget: budget() });
const listing = (store) =>
  [...store.blobs].map(([key, b]) => ({ key, size: b.bytes.length, uploadedAt: b.uploadedAt }));
function repin(state, change) {
  const changed = structuredClone(state);
  change(changed.manifest);
  const bytes = Buffer.from(JSON.stringify(changed.manifest) + '\n'),
    hash = sha256(bytes);
  changed.pointer.manifest = {
    key: `collector/v2/manifests/${hash}.json`,
    sha256: hash,
    size: bytes.length,
  };
  return changed;
}
test('compressed checkpoints keep the canonical pin, use wire budgets, and remain writable', async (t) => {
  const f = await fixture(t);
  const plain = await f.save(null);
  assert.match(plain.pointer.manifest.key, /\.json$/);
  const saved = await f.save(await latest(f.store), { compressManifest: true });
  const { manifest: descriptor } = saved.pointer;
  const canonical = Buffer.from(JSON.stringify(saved.manifest) + '\n');
  const pointerSize = f.store.blobs.get(objectLatestKey).bytes.length;
  const wire = f.store.blobs.get(descriptor.key).bytes;
  assert.match(descriptor.key, /\.json\.gz$/);
  assert.equal(descriptor.sha256, sha256(canonical));
  assert.equal(descriptor.size, wire.length);
  assert(wire.length < canonical.length);
  assert.deepEqual(saved.manifest.retained[0].manifest, plain.pointer.manifest);

  // Leave room for two fresh pointer reads and only one immutable body.
  const meter = new TransferBudget(4096 + pointerSize + wire.length);
  const state = await readLatestObjects(f.store, { budget: meter });
  assert.deepEqual(await readLatestObjects(f.store, { budget: meter }), state);
  assert.equal(meter.receivedBytes, 2 * pointerSize + wire.length);
  assert.equal(meter.summary().manifestCacheHits, 1);
  const next = await f.save(state);
  assert.match(next.pointer.manifest.key, /\.json\.gz$/);
  assert.deepEqual(next.manifest.retained[0].manifest, descriptor);
});

test('compressed readers reject wrong wire bytes, the wrong JSON pin and oversized decoded output', async (t) => {
  const f = await fixture(t);
  const saved = await f.save(null, { compressManifest: true });
  const { manifest: descriptor } = saved.pointer;
  const blob = f.store.blobs.get(descriptor.key);
  const pointer = f.store.blobs.get(objectLatestKey);
  blob.bytes = Buffer.alloc(descriptor.size);
  await assert.rejects(latest(f.store), /hash mismatch/);

  const replaceWire = (decoded) => {
    blob.bytes = gzipSync(decoded);
    pointer.bytes = Buffer.from(
      JSON.stringify({
        schemaVersion: 2,
        manifest: { ...descriptor, size: blob.bytes.length, wireSha256: sha256(blob.bytes) },
      }),
    );
  };
  replaceWire(JSON.stringify({ ...saved.manifest, sequence: 42 }) + '\n');
  await assert.rejects(latest(f.store), /Decoded manifest hash mismatch/);
  replaceWire(Buffer.alloc(64 * 1024 ** 2 + 1));
  await assert.rejects(latest(f.store), { code: 'ERR_BUFFER_TOO_LARGE' });
});

test('selected master restore does not read captures/backups; content hashes and immutable caching survive', async (t) => {
  const f = await fixture(t),
    capture = Buffer.from('evidence'.repeat(1000));
  const path = `.local/event-collector/captures/sha256/${sha256(capture)}`;
  await mkdir(join(f.root, '.local/event-collector/captures/sha256'), { recursive: true });
  await writeFile(join(f.root, path), capture);
  await f.save(null);
  const state = await latest(f.store);
  f.store.reads.length = 0;
  const meter = budget(),
    dest = join(f.parent, 'selected');
  await restoreObjectPaths({
    store: f.store,
    root: dest,
    latest: state,
    paths: ['data/master.json'],
    validateMaster,
    budget: meter,
  });
  assert.deepEqual(JSON.parse(await readFile(join(dest, 'data/master.json'))), {
    schemaVersion: 1,
    revision: 1,
  });
  assert.equal(f.store.reads.length, 1);
  assert.equal(
    f.store.reads[0].key,
    state.manifest.files.find((f) => f.path === 'data/master.json').object.key,
  );
  assert.equal(f.store.reads[0].options.useCache, true);
  assert.equal(meter.summary().receivedBytes, f.store.reads[0].maxBytes);
  await assert.rejects(readFile(join(dest, path)), /ENOENT/);
});
test('checkpoint runs reuse encrypted bodies, but still read the pointer and check remote sizes', async (t) => {
  const { parent, root, store, save } = await fixture(t);
  const report = `data/runs/${sha256('synthetic-report')}.json`;
  const payload = randomBytes(4 * 1024 ** 2);
  await mkdir(join(root, 'data/runs'));
  await writeFile(join(root, report), payload);
  const saved = await save(null);
  const object = saved.manifest.files.find((file) => file.path === report).object;
  const dir = join(parent, 'cache');
  const credential = 'synthetic test credential';
  async function restore(label, cacheToken = credential) {
    store.reads.length = store.heads.length = 0;
    store.objectCache = immutableObjectCache(dir, cacheToken);
    const meter = budget();
    const latest = await readLatestObjects(store, { budget: meter });
    const destination = join(parent, label);
    await restoreObjectPaths({
      store,
      root: destination,
      latest,
      paths: ['data/master.json', report],
      validateMaster,
      budget: meter,
    });
    assert.deepEqual(await readFile(join(destination, report)), payload);
    return { latest, transfer: meter.summary() };
  }
  const cold = await restore('cold');
  const pointer = store.blobs.get(objectLatestKey);
  await store.put(objectLatestKey, pointer.bytes, pointer.etag);
  const warm = await restore('warm');
  assert.notEqual(warm.latest.etag, cold.latest.etag);
  assert.deepEqual(
    store.reads.map(({ key }) => key),
    [objectLatestKey],
  );
  assert.deepEqual(
    new Set(store.heads),
    new Set([saved.pointer.manifest.key, ...saved.manifest.files.map((f) => f.object.key)]),
  );
  assert.equal(warm.transfer.blobBytes, pointer.bytes.length);
  assert.equal(warm.transfer.cacheHits, 3);
  assert.equal(warm.transfer.cacheBytes, cold.transfer.blobBytes - pointer.bytes.length);
  assert.equal(cold.transfer.cacheBytes, 0);
  assert(warm.transfer.blobBytes < cold.transfer.blobBytes / 100);
  t.diagnostic(
    `offline blobBytes: cold=${cold.transfer.blobBytes}, warm=${warm.transfer.blobBytes}`,
  );

  // A fresh cache entry containing the wrong bytes is authenticated by GCM but not by its Blob key.
  const remote = store.blobs.get(object.key);
  await store.objectCache.write(object.key, Buffer.alloc(object.size, 1));
  const repaired = await restore('wrong-content');
  assert.deepEqual(
    store.reads.map(({ key }) => key),
    [objectLatestKey, object.key],
  );
  assert.equal(repaired.transfer.blobBytes, pointer.bytes.length + object.size);
  const [ciphertext] = (
    await Promise.all(
      (await readdir(dir)).map(async (name) => {
        const path = join(dir, name);
        return { path, bytes: await readFile(path) };
      }),
    )
  ).filter(({ bytes }) => bytes.length === object.size + 28);
  assert(!ciphertext.bytes.includes(remote.bytes.subarray(0, 64)));
  ciphertext.bytes[30] ^= 1;
  await writeFile(ciphertext.path, ciphertext.bytes);
  await restore('corrupt-ciphertext');
  assert.deepEqual(
    store.reads.map(({ key }) => key),
    [objectLatestKey, object.key],
  );

  for (const bytes of [null, remote.bytes.subarray(1)]) {
    if (bytes) store.blobs.set(object.key, { ...remote, bytes });
    else store.blobs.delete(object.key);
    await assert.rejects(restore('no-remote'), /Blob missing or size mismatch/);
    assert.deepEqual(
      store.reads.map(({ key }) => key),
      [objectLatestKey],
    );
    await assert.rejects(readFile(join(parent, 'no-remote', report)), { code: 'ENOENT' });
  }
  store.blobs.set(object.key, remote);
  const rotated = await restore('rotated-token', 'different synthetic credential');
  assert.equal(rotated.transfer.blobBytes, cold.transfer.blobBytes);
});
test('v2 checkpoint metadata is readable but cannot be discarded by save or maintenance', async (t) => {
  const f = await fixture(t);
  await f.save(null);
  const original = await latest(f.store);
  const changed = repin(original, (m) => {
    m.futureHint = { worker: 'newer' };
  });
  const manifestBytes = Buffer.from(JSON.stringify(changed.manifest) + '\n');
  await f.store.put(changed.pointer.manifest.key, manifestBytes, null);
  await f.store.put(objectLatestKey, Buffer.from(JSON.stringify(changed.pointer)), original.etag);
  const state = await latest(f.store);
  const root = join(f.parent, 'compatible');
  await restoreObjectPaths({
    store: f.store,
    root,
    latest: state,
    paths: ['data/master.json'],
    validateMaster,
    budget: budget(),
  });
  assert.deepEqual(
    await readFile(join(root, 'data/master.json')),
    await readFile(join(f.root, 'data/master.json')),
  );
  const writes = f.store.writes.length;
  await assert.rejects(f.save(state), /unknown metadata/);
  const plan = (latest) =>
    planObjectGarbageCollection({
      store: f.store,
      latest,
      inventory: listing(f.store),
      budget: budget(),
      now: at(1),
    });
  await assert.rejects(
    plan(state),
    (error) =>
      error instanceof CheckpointUnknownMetadata &&
      error.message === 'Cannot write checkpoint with unknown metadata',
  );
  const invalid = repin(state, (m) => {
    m.files[0].path = 'data/unrecognized.json';
  });
  await assert.rejects(
    plan(invalid),
    (error) => !(error instanceof CheckpointUnknownMetadata) && /inventory/.test(error.message),
  );
  assert.equal(f.store.writes.length, writes);

  const pointer = { ...original.pointer, futureHint: ['opaque'] };
  await f.store.put(objectLatestKey, Buffer.from(JSON.stringify(pointer)), state.etag);
  const withHint = await latest(f.store);
  assert.deepEqual(withHint.pointer.futureHint, ['opaque']);
  const before = f.store.writes.length;
  const stripped = { ...original, etag: withHint.etag };
  await assert.rejects(f.save(stripped), /unknown metadata/);
  await assert.rejects(
    acquireObjectMaintenance({
      store: f.store,
      latest: stripped,
      token: 'a'.repeat(64),
      budget: budget(),
    }),
    /unknown metadata/,
  );
  assert.equal(f.store.writes.length, before);
});
test('overlay save preserves nonmaterialized capture without downloading it and retains prior recovery', async (t) => {
  const f = await fixture(t),
    bytes = Buffer.from('shared evidence');
  const capture = `.local/event-collector/captures/sha256/${sha256(bytes)}`;
  await mkdir(join(f.root, '.local/event-collector/captures/sha256'), { recursive: true });
  await writeFile(join(f.root, capture), bytes);
  await f.save(null);
  const old = await latest(f.store);
  await rm(join(f.root, '.local'), { recursive: true });
  await writeFile(join(f.root, 'data/master.json'), '{"schemaVersion":1,"revision":2}');
  f.store.reads.length = 0;
  await f.save(old, { now: at(1) });
  const state = await latest(f.store);
  assert.equal(state.manifest.sequence, 2);
  assert.deepEqual(
    state.manifest.files.find((f) => f.path === capture),
    old.manifest.files.find((f) => f.path === capture),
  );
  assert.equal(state.manifest.retained[0].manifest.sha256, old.pointer.manifest.sha256);
  assert(
    !f.store.reads.some(
      (r) => r.key === old.manifest.files.find((f) => f.path === capture).object.key,
    ),
  );
});
test('venue health is replaced with the master and restores from current and retained roots', async (t) => {
  const f = await fixture(t),
    path = 'data/venue-health.json';
  await f.save(null);
  const legacy = await latest(f.store);
  assert(!legacy.manifest.files.some((file) => file.path === path));
  const first = { schemaVersion: 1, runs: [{ runId: 'run:first' }] };
  await writeFile(join(f.root, path), JSON.stringify(first));
  await f.save(legacy, { now: at(1) });
  const prior = await latest(f.store);
  const second = { schemaVersion: 1, runs: [...first.runs, { runId: 'run:second' }] };
  await writeFile(join(f.root, path), JSON.stringify(second));
  await writeFile(join(f.root, 'data/master.json'), '{"schemaVersion":1,"revision":2}');
  await f.save(prior, { now: at(2) });
  const current = await latest(f.store);
  assert.equal(current.manifest.retained[0].manifest.sha256, prior.pointer.manifest.sha256);
  for (const [state, revision, expected] of [
    [prior, 1, first],
    [current, 2, second],
  ]) {
    const dest = join(f.parent, `restored-${revision}`);
    await restoreObjectPaths({
      store: f.store,
      root: dest,
      latest: state,
      paths: ['data/master.json', path],
      validateMaster,
      budget: budget(),
    });
    assert.equal(
      JSON.parse(await readFile(join(dest, 'data/master.json'), 'utf8')).revision,
      revision,
    );
    assert.deepEqual(JSON.parse(await readFile(join(dest, path), 'utf8')), expected);
  }
  const priorHealthKey = prior.manifest.files.find((file) => file.path === path).object.key;
  const plan = await planObjectGarbageCollection({
    store: f.store,
    latest: current,
    inventory: listing(f.store),
    budget: budget(),
    now: at(15),
  });
  assert(plan.protectedKeys.includes(priorHealthKey));
  await f.save(current, { now: at(16) });
  const next = await latest(f.store);
  const afterExpiry = await planObjectGarbageCollection({
    store: f.store,
    latest: next,
    inventory: listing(f.store),
    budget: budget(),
    now: at(17),
  });
  assert(afterExpiry.candidates.some((file) => file.key === priorHealthKey));
});
test('mutable pointer bypasses cache; unbudgeted reads and implicit bootstrap fail', async (t) => {
  const f = await fixture(t);
  await assert.rejects(readLatestObjects(f.store), /budget/);
  await assert.rejects(f.save(null, { bootstrap: false }), /Explicit v2 bootstrap/);
  await f.save(null);
  await latest(f.store);
  assert(
    f.store.reads
      .filter((r) => r.key === objectLatestKey)
      .every((r) => r.options.useCache === false),
  );
  assert(
    f.store.reads
      .filter((r) => r.key.startsWith('collector/v2/') && r.key !== objectLatestKey)
      .every((r) => r.options.useCache === true),
  );
});
test('budget preflight refuses a multi-object restore before downloads or filesystem writes', async (t) => {
  const f = await fixture(t);
  await f.save(null);
  const state = await latest(f.store);
  f.store.reads.length = 0;
  const b = new TransferBudget(state.manifest.files[0].object.size - 1),
    dest = join(f.parent, 'blocked');
  await assert.rejects(
    restoreObjectPaths({
      store: f.store,
      root: dest,
      latest: state,
      paths: ['data/master.json'],
      validateMaster,
      budget: b,
    }),
    /budget exhausted/,
  );
  assert.equal(f.store.reads.length, 0);
  await assert.rejects(readFile(join(dest, 'data/master.json')), /ENOENT/);
});
test('a successful short read releases the unused byte reservation', async () => {
  const short = new TransferBudget(10);
  await short.get({ get: async () => ({ bytes: Buffer.from('ab') }) }, 'metadata', 10);
  assert.equal(short.summary().reservedBytes, 2);
  assert.equal(short.summary().receivedBytes, 2);
});
test('stale writer, interrupted pointer write and retry preserve exact authority', async (t) => {
  const f = await fixture(t);
  await f.save(null);
  const old = await latest(f.store);
  await writeFile(join(f.root, 'data/master.json'), '{"schemaVersion":1,"revision":2}');
  f.store.failKey = objectLatestKey;
  await assert.rejects(f.save(old), /interrupted/);
  assert.equal((await latest(f.store)).etag, old.etag);
  f.store.failKey = null;
  await f.save(old);
  const head = await latest(f.store);
  await assert.rejects(f.save(old), /Stale/);
  assert.equal((await latest(f.store)).etag, head.etag);
});

test('review-bound saves refuse optional checkpoint substitution before writing', async (t) => {
  const f = await fixture(t);
  const now = at(0);
  const migrationPlanSha256 = 'd'.repeat(64);
  f.store.blobs.set('collector/v1/latest.json', {
    bytes: Buffer.from(
      JSON.stringify({ schemaVersion: 1, retiredByV2: migrationPlanSha256, retiredAt: now }),
    ),
    etag: 'legacy-fenced',
  });
  const overlay = join(f.parent, 'unreviewed');
  await mkdir(join(overlay, 'data'), { recursive: true });
  await writeFile(join(overlay, 'data/master.json'), '{"schemaVersion":1,"revision":2}');
  let base = null;
  const prepareOptional = async (stock) => ({
    root: overlay,
    plan: await prepareObjectCheckpoint({
      root: overlay,
      base,
      sourceCommit,
      validateMaster,
      now,
      checkpointId: stock.manifest.checkpointId,
    }),
  });
  await assert.rejects(
    f.save(null, { migrationPlanSha256, prepareOptional }),
    /Optional checkpoint evidence cannot be combined with an approved save/,
  );
  assert.deepEqual(f.store.writes, []);

  await f.save(null, { migrationPlanSha256 });
  base = await latest(f.store);
  f.store.writes.length = 0;
  await assert.rejects(
    f.save(base, {
      prepareOptional,
      preflight({ manifest }) {
        assert.equal(manifest.files[0].sha256, base.manifest.files[0].sha256);
      },
    }),
    /Optional checkpoint evidence cannot be combined with an approved save/,
  );
  assert.deepEqual(f.store.writes, []);
  assert.equal((await latest(f.store)).etag, base.etag);
});

test('quota fails before writes and invalid immutable overwrite cannot be committed', async (t) => {
  const f = await fixture(t);
  const report = `data/runs/${'b'.repeat(64)}.json`;
  await mkdir(join(f.root, 'data/runs'));
  await writeFile(join(f.root, report), 'first');
  await f.save(null);
  const old = await latest(f.store),
    count = f.store.writes.length;
  await writeFile(join(f.root, report), 'other');
  await assert.rejects(f.save(old), /Immutable/);
  assert.equal(f.store.writes.length, count);
  await writeFile(join(f.root, report), 'first');
  f.store.usedBytes = async () => limits.store;
  await assert.rejects(f.save(old), /headroom/);
  assert.equal(f.store.writes.length, count);
});

test('an over-cap checkpoint reclaims only eligible orphans before writing, or fails closed', async (t) => {
  const storeCap = 4 * 1024 ** 3;
  for (const scenario of [
    'eligible orphan',
    'young orphan',
    'concurrent checkpoint',
    'store growth',
  ]) {
    await t.test(scenario, async (t) => {
      const { store, root, save } = await fixture(t);
      await save(null);
      const old = await latest(store);
      const orphan = Buffer.alloc(8192);
      const key = `collector/v2/objects/${sha256(orphan)}.gz`;
      const young = scenario === 'young orphan';
      store.blobs.set(key, {
        bytes: orphan,
        uploadedAt: young ? new Date().toISOString() : at(0),
      });
      // Simulate occupied storage just beyond the R2 cap without allocating it.
      let occupied = storeCap + 1 - (await store.usedBytes());
      store.inventory = async () => [
        ...listing(store),
        { key: 'public-programme/v1/preserved', size: occupied, uploadedAt: at(0) },
      ];
      store.usedBytes = async () => (await store.inventory()).reduce((sum, f) => sum + f.size, 0);
      store.deleteReviewedObject = async (key) => store.blobs.delete(key);
      await writeFile(join(root, 'data/master.json'), '{"schemaVersion":1,"revision":2}');
      const budgetForSave = budget();
      let competing;
      const pending = save(old, {
        budget: budgetForSave,
        reclaimHeadroom: async (latestState, minimumBytes) => {
          const receipt = await collectObjectGarbage({
            store,
            latest: latestState,
            budget: budgetForSave,
            minimumBytes,
          });
          if (scenario === 'concurrent checkpoint') competing = await save(await latest(store));
          if (scenario === 'store growth') occupied += orphan.length;
          return receipt;
        },
      });
      if (young) {
        await assert.rejects(pending, {
          message: 'Private storage headroom exhausted; no objects deleted',
        });
        assert.equal((await latest(store)).etag, old.etag);
        assert(store.blobs.has(key));
      } else if (scenario === 'concurrent checkpoint') {
        await assert.rejects(pending, /Stale object checkpoint writer/);
        assert.equal(
          (await latest(store)).pointer.manifest.sha256,
          competing.pointer.manifest.sha256,
        );
      } else if (scenario === 'store growth') {
        await assert.rejects(pending, /headroom still exhausted after garbage collection/);
        assert.equal((await latest(store)).pointer.manifest.sha256, old.pointer.manifest.sha256);
        assert(!store.blobs.has(key));
      } else {
        const saved = await pending;
        assert.equal((await latest(store)).manifest.sequence, old.manifest.sequence + 1);
        assert(!store.blobs.has(key));
        assert(store.blobs.has(old.pointer.manifest.key));
        const used = await store.usedBytes();
        assert(used < storeCap);
        assert.equal(saved.addedBytes, used - (storeCap + 1 - orphan.length));
      }
    });
  }
});

test('retention removals explicit; master, ledger and unknown removals fail', async (t) => {
  const f = await fixture(t),
    report = `data/runs/${'b'.repeat(64)}.json`;
  await mkdir(join(f.root, 'data/runs'));
  await writeFile(join(f.root, report), 'report');
  await f.save(null);
  const old = await latest(f.store);
  for (const removePaths of [
    ['data/master.json'],
    ['.local/event-collector/budget-ledgers/paid.json'],
    [`data/runs/${'c'.repeat(64)}.json`],
  ])
    await assert.rejects(f.save(old, { removePaths }), /removal/);
  await assert.rejects(f.save(old, { removePaths: [report] }), /remains materialized/);
  await rm(join(f.root, report));
  await f.save(old, { removePaths: [report] });
  assert(!(await latest(f.store)).manifest.files.some((f) => f.path === report));
});
test('recovery roots bounded by count and age, not an implicit parent chain', async (t) => {
  const f = await fixture(t);
  let state = null;
  for (let i = 0; i < 8; i++) {
    await writeFile(
      join(f.root, 'data/master.json'),
      JSON.stringify({ schemaVersion: 1, revision: i }),
    );
    await f.save(state, { now: at(i) });
    state = await latest(f.store);
  }
  assert.equal(state.manifest.retained.length, objectPolicy.previousCheckpoints);
  assert.deepEqual(
    state.manifest.retained.map((r) => r.createdAt),
    [at(6), at(5), at(4), at(3)],
  );
  await f.save(state, { now: at(23) });
  assert.equal((await latest(f.store)).manifest.retained.length, 0);
});
test('GC plan protects retained shared objects and fresh interrupted uploads, never legacy objects', async (t) => {
  const f = await fixture(t);
  await f.save(null);
  const first = await latest(f.store);
  await f.save(first, { now: at(1) });
  const state = await latest(f.store);
  const oldOrphan = `collector/v2/objects/${'b'.repeat(64)}.gz`,
    freshOrphan = `collector/v2/objects/${'c'.repeat(64)}.gz`,
    legacy = 'collector/v1/archive-old.json';
  f.store.blobs.set(oldOrphan, {
    bytes: Buffer.from('old'),
    uploadedAt: '2026-01-20T21:59:59.999Z',
  });
  f.store.blobs.set(freshOrphan, {
    bytes: Buffer.from('new'),
    uploadedAt: '2026-01-20T22:00:00.000Z',
  });
  f.store.blobs.set(legacy, { bytes: Buffer.from('legacy'), uploadedAt: at(0) });
  const writes = f.store.writes.length,
    plan = await planObjectGarbageCollection({
      store: f.store,
      latest: state,
      inventory: listing(f.store),
      budget: budget(),
      now: at(20),
    });
  assert.deepEqual(plan.candidates, [{ key: oldOrphan, size: 3 }]);
  assert(plan.protectedKeys.includes(freshOrphan));
  assert(plan.protectedKeys.includes(first.pointer.manifest.key));
  assert.equal(plan.deletes, 0);
  assert.equal(f.store.writes.length, writes);
  assert(f.store.blobs.has(legacy));
  await assert.rejects(
    planObjectGarbageCollection({
      store: f.store,
      latest: state,
      inventory: listing(f.store).filter((f) => f.key !== first.pointer.manifest.key),
      budget: budget(),
      now: at(20),
    }),
    /Incomplete/,
  );
});
test('GC plan refuses changed authority and malformed recovery state', async (t) => {
  const f = await fixture(t);
  await f.save(null);
  const old = await latest(f.store);
  await f.save(old, { now: at(1) });
  await assert.rejects(
    planObjectGarbageCollection({
      store: f.store,
      latest: old,
      inventory: listing(f.store),
      budget: budget(),
      now: at(20),
    }),
    /Authority changed/,
  );
  const changed = repin(old, (m) => {
    m.retained.push({ createdAt: at(1), manifest: old.pointer.manifest });
  });
  await assert.rejects(
    restoreObjectPaths({
      store: f.store,
      root: join(f.parent, 'future-root'),
      latest: changed,
      paths: ['data/master.json'],
      validateMaster,
      budget: budget(),
    }),
    /Invalid recovery/,
  );
});
test('pointer-bound manifest tampering, path traversal, mismatched backups and object aliases fail before downloads', async (t) => {
  const f = await fixture(t);
  await f.save(null);
  const old = await latest(f.store),
    unpinned = structuredClone(old);
  unpinned.manifest.sequence++;
  await assert.rejects(
    restoreObjectPaths({
      store: f.store,
      root: join(f.parent, 'unbound'),
      latest: unpinned,
      paths: ['data/master.json'],
      validateMaster,
      budget: budget(),
    }),
    /authenticated pointer/,
  );
  for (const [name, change] of [
    [
      'traversal',
      (m) => {
        m.files[0].path = '../escaped';
      },
    ],
    [
      'unapproved-file',
      (m) => {
        m.files.push({ ...m.files[0], path: 'data/future-hint.json' });
      },
    ],
    [
      'backup',
      (m) => {
        m.files.push({ ...m.files[0], path: `data/master.json.backup-${'b'.repeat(64)}.json` });
      },
    ],
    [
      'conflict',
      (m) => {
        m.files.push({ ...m.files[0], size: 1, path: `data/runs/${'b'.repeat(64)}.json` });
      },
    ],
  ]) {
    const bad = repin(old, change);
    f.store.reads.length = 0;
    await assert.rejects(
      restoreObjectPaths({
        store: f.store,
        root: join(f.parent, name),
        latest: bad,
        paths: ['data/master.json'],
        validateMaster,
        budget: budget(),
      }),
      /inventory|backup hash|Conflicting/,
    );
    assert.equal(f.store.reads.length, 0);
  }
  const unsupported = repin(old, (m) => {
    m.schemaVersion = 3;
    m.futureHint = true;
  });
  await assert.rejects(
    restoreObjectPaths({
      store: f.store,
      root: join(f.parent, 'v3'),
      latest: unsupported,
      paths: ['data/master.json'],
      validateMaster,
      budget: budget(),
    }),
    /Invalid object checkpoint manifest/,
  );
  assert.equal(f.store.reads.length, 0);
});
test('corruption, gzip bombs and invalid master never materialize selected files', async (t) => {
  const f = await fixture(t);
  await f.save(null);
  const state = await latest(f.store),
    object = state.manifest.files[0].object,
    original = f.store.blobs.get(object.key);
  f.store.blobs.set(object.key, { ...original, bytes: Buffer.from('corrupt') });
  await assert.rejects(
    restoreObjectPaths({
      store: f.store,
      root: join(f.parent, 'corrupt'),
      latest: state,
      paths: ['data/master.json'],
      validateMaster,
      budget: budget(),
    }),
    /hash mismatch/,
  );
  f.store.blobs.set(object.key, original);
  await assert.rejects(
    restoreObjectPaths({
      store: f.store,
      root: join(f.parent, 'schema'),
      latest: state,
      paths: ['data/master.json'],
      validateMaster: () => {
        throw Error('schema');
      },
      budget: budget(),
    }),
    /schema/,
  );
  const compressed = gzipSync(Buffer.alloc(10000, 'x')),
    hash = sha256(compressed),
    bad = repin(state, (m) => {
      m.files[0].object = {
        key: `collector/v2/objects/${hash}.gz`,
        sha256: hash,
        size: compressed.length,
        decodedSize: m.files[0].size,
      };
    });
  f.store.blobs.set(bad.manifest.files[0].object.key, { bytes: compressed });
  await assert.rejects(
    restoreObjectPaths({
      store: f.store,
      root: join(f.parent, 'bomb'),
      latest: bad,
      paths: ['data/master.json'],
      validateMaster,
      budget: budget(),
    }),
    /larger|buffer|size/i,
  );
  for (const name of ['corrupt', 'schema', 'bomb'])
    await assert.rejects(readFile(join(f.parent, name, 'data/master.json')), /ENOENT/);
});
test('restore refuses existing root and symlinked subdirectories on incremental materialization', async (t) => {
  const f = await fixture(t);
  await f.save(null);
  const state = await latest(f.store);
  await assert.rejects(
    restoreObjectPaths({
      store: f.store,
      root: f.root,
      latest: state,
      paths: ['data/master.json'],
      validateMaster,
      budget: budget(),
    }),
    /EEXIST/,
  );
  const target = join(f.parent, 'links');
  await mkdir(target);
  await symlink(join(f.root, 'data'), join(target, 'data'));
  await assert.rejects(
    restoreObjectPaths({
      store: f.store,
      root: target,
      latest: state,
      paths: ['data/master.json'],
      validateMaster,
      budget: budget(),
      createRoot: false,
    }),
    /Unsafe/,
  );
});

test('maintenance fences block ordinary readers and preloaded writers; explicit release changes authority ETag', async (t) => {
  const f = await fixture(t);
  await f.save(null);
  const old = await latest(f.store);
  const fence = await acquireObjectMaintenance({
    store: f.store,
    latest: old,
    token: 'd'.repeat(64),
    budget: budget(),
  });
  assert.notEqual(fence.etag, old.etag);
  await assert.rejects(latest(f.store), /maintenance fence/);
  await assert.rejects(f.save(old), /maintenance fence/);
  await assert.rejects(
    acquireObjectMaintenance({
      store: f.store,
      latest: old,
      token: 'e'.repeat(64),
      budget: budget(),
    }),
    /maintenance fence/,
  );
  await releaseObjectMaintenance({ store: f.store, fence, budget: budget() });
  const released = await latest(f.store);
  assert.notEqual(released.etag, fence.etag);
  assert.notEqual(released.etag, old.etag);
  assert.equal(released.pointer.manifest.sha256, old.pointer.manifest.sha256);
  await assert.rejects(f.save(old), /Stale/);
});
test('maintenance failures leave the installed fence; foreign tokens cannot release it', async (t) => {
  const f = await fixture(t);
  await f.save(null);
  const old = await latest(f.store);
  const fence = await acquireObjectMaintenance({
    store: f.store,
    latest: old,
    token: 'd'.repeat(64),
    budget: budget(),
  });
  const foreign = structuredClone(fence);
  foreign.pointer.maintenance.token = 'e'.repeat(64);
  await assert.rejects(
    releaseObjectMaintenance({ store: f.store, fence: foreign, budget: budget() }),
    /fence changed/,
  );
  f.store.failKey = objectLatestKey;
  await assert.rejects(
    releaseObjectMaintenance({ store: f.store, fence, budget: budget() }),
    /interrupted/,
  );
  f.store.failKey = null;
  await assert.rejects(latest(f.store), /maintenance fence/);
  await releaseObjectMaintenance({ store: f.store, fence, budget: budget() });
  assert.equal((await latest(f.store)).pointer.manifest.sha256, old.pointer.manifest.sha256);
});

test('maintenance acquired during immutable upload defeats an already-started writer final CAS', async (t) => {
  const f = await fixture(t);
  await f.save(null);
  const old = await latest(f.store);
  await writeFile(join(f.root, 'data/master.json'), '{"schemaVersion":1,"revision":2}');
  const originalPut = f.store.put;
  let fence;
  f.store.put = async function (key, bytes, etag) {
    await originalPut.call(this, key, bytes, etag);
    if (!fence && key.startsWith('collector/v2/objects/'))
      fence = await acquireObjectMaintenance({
        store: this,
        latest: old,
        token: 'd'.repeat(64),
        budget: budget(),
      });
  };
  await assert.rejects(f.save(old), /CAS conflict/);
  assert(fence);
  await assert.rejects(latest(f.store), /maintenance fence/);
  assert.equal(
    JSON.parse(f.store.blobs.get(objectLatestKey).bytes).manifest.sha256,
    old.pointer.manifest.sha256,
  );
  f.store.put = originalPut;
  await releaseObjectMaintenance({ store: f.store, fence, budget: budget() });
});
test('evicted real checkpoints become GC candidates while capture shared by retained roots stays protected', async (t) => {
  const f = await fixture(t),
    captureBytes = Buffer.from('shared immutable capture'),
    capturePath = `.local/event-collector/captures/sha256/${sha256(captureBytes)}`;
  await mkdir(join(f.root, '.local/event-collector/captures/sha256'), { recursive: true });
  await writeFile(join(f.root, capturePath), captureBytes);
  let state = null,
    first;
  for (let i = 0; i < 8; i++) {
    await writeFile(
      join(f.root, 'data/master.json'),
      JSON.stringify({ schemaVersion: 1, revision: i }),
    );
    await f.save(state, { now: at(i) });
    state = await latest(f.store);
    if (!first) first = state;
  }
  const sharedObject = first.manifest.files.find((f) => f.path === capturePath).object.key,
    oldMaster = first.manifest.files.find((f) => f.path === 'data/master.json').object.key;
  const plan = await planObjectGarbageCollection({
    store: f.store,
    latest: state,
    inventory: listing(f.store),
    budget: budget(),
    now: at(23),
  });
  assert(plan.candidates.some((f) => f.key === first.pointer.manifest.key));
  assert(plan.candidates.some((f) => f.key === oldMaster));
  assert(plan.protectedKeys.includes(sharedObject));
  assert(!plan.candidates.some((f) => f.key === sharedObject));
  for (const retained of state.manifest.retained)
    assert(plan.protectedKeys.includes(retained.manifest.key));
});

test('many small captures share one bounded upload pack; selected slices download that pack once', async (t) => {
  const f = await fixture(t),
    paths = [],
    contents = new Map();
  await mkdir(join(f.root, '.local/event-collector/captures/sha256'), { recursive: true });
  for (let i = 0; i < 50; i++) {
    const bytes = Buffer.from(`capture ${i}:` + 'x'.repeat(1000)),
      path = `.local/event-collector/captures/sha256/${sha256(bytes)}`;
    paths.push(path);
    contents.set(path, bytes);
    await writeFile(join(f.root, path), bytes);
  }
  const prepared = await prepareObjectUploads({ root: f.root });
  assert.equal(prepared.newObjectCount, 2);
  const captures = prepared.files.filter((f) => paths.includes(f.path));
  assert.equal(new Set(captures.map((f) => f.object.key)).size, 1);
  assert(captures.some((f) => f.offset > 0));
  await f.save(null);
  const state = await latest(f.store);
  f.store.reads.length = 0;
  const destination = join(f.parent, 'packed');
  await restoreObjectPaths({
    store: f.store,
    root: destination,
    latest: state,
    paths: [paths[2], paths[40]],
    validateMaster,
    budget: budget(),
  });
  assert.equal(f.store.reads.length, 1);
  for (const path of [paths[2], paths[40]])
    assert.deepEqual(await readFile(join(destination, path)), contents.get(path));
  const overlay = await prepareObjectUploads({ root: f.root, base: state });
  assert.equal(overlay.newObjectCount, 0);
  assert.deepEqual(overlay.files, prepared.files);
});
test('pack decoded size and new-object operation budget are enforced before writes', async (t) => {
  const f = await fixture(t);
  await mkdir(join(f.root, '.local/event-collector/captures/sha256'), { recursive: true });
  for (let i = 0; i < 3; i++) {
    const bytes = Buffer.alloc(3 * 1024 ** 2, i);
    await writeFile(join(f.root, '.local/event-collector/captures/sha256', sha256(bytes)), bytes);
  }
  const prepared = await prepareObjectUploads({ root: f.root });
  assert.equal(prepared.newObjectCount, 4);
  for (const file of prepared.files.filter((f) => f.path.includes('/captures/')))
    assert(file.object.decodedSize <= objectPolicy.packBytes);
  await assert.rejects(f.save(null, { maxNewObjects: 3 }), /operation budget exhausted/);
  assert.equal(f.store.writes.length, 0);
});
test('overlapping or unbounded packed ranges fail before content downloads', async (t) => {
  const f = await fixture(t);
  await mkdir(join(f.root, '.local/event-collector/captures/sha256'), { recursive: true });
  for (const text of ['first capture', 'second capture']) {
    const bytes = Buffer.from(text);
    await writeFile(join(f.root, '.local/event-collector/captures/sha256', sha256(bytes)), bytes);
  }
  await f.save(null);
  const state = await latest(f.store),
    capturePaths = state.manifest.files
      .filter((f) => f.path.includes('/captures/'))
      .map((f) => f.path);
  for (const kind of ['overlap', 'outside']) {
    const changed = repin(state, (m) => {
      const files = m.files.filter((f) => f.path.includes('/captures/'));
      files[1].offset = kind === 'overlap' ? files[0].offset : files[0].object.decodedSize;
    });
    f.store.reads.length = 0;
    await assert.rejects(
      restoreObjectPaths({
        store: f.store,
        root: join(f.parent, kind),
        latest: changed,
        paths: capturePaths,
        validateMaster,
        budget: budget(),
      }),
      /Overlapping|bounds/,
    );
    assert.equal(f.store.reads.length, 0);
  }
});

test('v2 absence does not authorize bootstrapping over active or differently reviewed legacy authority', async (t) => {
  const f = await fixture(t),
    legacyKey = 'collector/v1/latest.json',
    plan = 'd'.repeat(64);
  f.store.blobs.set(legacyKey, { bytes: Buffer.from('{"schemaVersion":1}'), etag: 'legacy' });
  await assert.rejects(f.save(null), /Legacy authority requires/);
  assert.equal(f.store.writes.length, 0);
  f.store.blobs.set(legacyKey, {
    bytes: Buffer.from(JSON.stringify({ schemaVersion: 1, retiredByV2: plan, retiredAt: at(0) })),
    etag: 'legacy-fenced',
  });
  await assert.rejects(
    f.save(null, { migrationPlanSha256: 'e'.repeat(64) }),
    /exact reviewed migration/,
  );
  assert.equal(f.store.writes.length, 0);
  await f.save(null, { migrationPlanSha256: plan });
  assert.equal((await latest(f.store)).manifest.sequence, 1);
});

test('physical object storage plateaus across 45 daily commits plus fenced GC while shared evidence survives', async (t) => {
  const f = await fixture(t);
  let clock = at(0),
    state = null,
    previousCapture;
  const originalPut = f.store.put;
  f.store.put = async function (key, bytes, etag) {
    await originalPut.call(this, key, bytes, etag);
    this.blobs.get(key).uploadedAt = clock;
  };
  f.store.inventory = async function () {
    return listing(this);
  };
  f.store.deleteReviewedObject = async function (key) {
    assert(
      /^collector\/(?:v2\/(?:objects\/[a-f0-9]{64}\.gz|manifests\/[a-f0-9]{64}\.json)|v1\/(?:archives\/[a-f0-9]{64}\.json\.gz|manifests\/[a-f0-9]{64}\.json))$/.test(
        key,
      ),
    );
    this.blobs.delete(key);
  };
  const folder = '.local/event-collector/captures/sha256';
  await mkdir(join(f.root, folder), { recursive: true });
  const shared = Buffer.from('still referenced future-event evidence'),
    sharedPath = `${folder}/${sha256(shared)}`;
  await writeFile(join(f.root, sharedPath), shared);
  const legacyArchive = `collector/v1/archives/${'e'.repeat(64)}.json.gz`,
    legacyMarker = 'collector/v1/latest.json';
  const rows = [];
  let sharedKey;
  for (let day = 0; day < 45; day++) {
    clock = at(day);
    const dayText = String(day).padStart(2, '0');
    await writeFile(
      join(f.root, 'data/master.json'),
      JSON.stringify({
        schemaVersion: 1,
        revision: day,
        upcomingEvent: 'one future event',
        run: dayText,
      }),
    );
    if (previousCapture) await rm(join(f.root, previousCapture));
    const bytes = Buffer.from(`current-run-${dayText}`),
      path = `${folder}/${sha256(bytes)}`;
    await writeFile(join(f.root, path), bytes);
    await f.save(state, { now: clock, removePaths: previousCapture ? [previousCapture] : [] });
    state = await latest(f.store);
    if (day === 0) {
      sharedKey = state.manifest.files.find((f) => f.path === sharedPath).object.key;
      f.store.blobs.set(legacyArchive, { bytes: Buffer.alloc(1000), uploadedAt: at(0) });
      f.store.blobs.set(legacyMarker, {
        bytes: Buffer.from(
          JSON.stringify({ retiredByV2: 'b'.repeat(64), retiredAt: at(0) }) + '\n',
        ),
        etag: 'retired-legacy',
        uploadedAt: at(0),
      });
    }
    const plan = await planObjectGarbageCollection({
      store: f.store,
      latest: state,
      inventory: await f.store.inventory(),
      budget: budget(),
      now: clock,
    });
    await applyObjectGarbageCollection({
      store: f.store,
      plan,
      reviewedPlanSha256: objectGarbageCollectionPlanSha256(plan),
      budget: budget(),
      token: sha256(Buffer.from(dayText)),
    });
    state = await latest(f.store);
    previousCapture = path;
    assert.equal(state.manifest.files.length, 3);
    assert(state.manifest.retained.length <= objectPolicy.previousCheckpoints);
    assert(f.store.blobs.has(sharedKey));
    assert(f.store.blobs.has(legacyMarker));
    if (day > objectPolicy.recoveryDays) assert(!f.store.blobs.has(legacyArchive));
    rows.push({ day, keys: f.store.blobs.size, bytes: await f.store.usedBytes() });
  }
  const tail = rows.filter((r) => r.day >= 25);
  assert.equal(
    new Set(tail.map((r) => r.keys)).size,
    1,
    'physical object count stabilizes after both retention windows',
  );
  assert(
    tail.every((r) => r.keys <= 50),
    'no lifetime checkpoint/object accumulation',
  );
  assert(
    Math.max(...tail.map((r) => r.bytes)) - Math.min(...tail.map((r) => r.bytes)) < 1024,
    'steady programme storage stays within serialization-size variation',
  );
  const destination = join(f.parent, 'steady-restore');
  await restoreObjectPaths({
    store: f.store,
    root: destination,
    latest: state,
    paths: ['data/master.json', sharedPath, previousCapture],
    validateMaster,
    budget: budget(),
  });
  assert.equal(JSON.parse(await readFile(join(destination, 'data/master.json'))).run, '44');
  assert.deepEqual(await readFile(join(destination, sharedPath)), shared);
});

test('manifest cache is per operation and store identity, copy-owned, bound-checked and wire-accounted', async () => {
  const bytes = Buffer.from('immutable manifest metadata'),
    key = `collector/v2/manifests/${sha256(bytes)}.json`;
  let firstReads = 0,
    otherReads = 0;
  const backendBytes = Buffer.from(bytes),
    first = {
      async get() {
        firstReads++;
        return { bytes: backendBytes, etag: 'immutable' };
      },
    },
    other = {
      async get() {
        otherReads++;
        return { bytes: Buffer.from(bytes), etag: 'other-store' };
      },
    };
  const b = new TransferBudget(bytes.length * 2);
  const received = await b.get(first, key, bytes.length, { useCache: true });
  received.bytes.fill('x');
  const cached = await b.get(first, key, bytes.length, { useCache: true });
  assert.deepEqual(cached.bytes, bytes);
  cached.bytes.fill('y');
  assert.deepEqual((await b.get(first, key, bytes.length, { useCache: true })).bytes, bytes);
  await assert.rejects(
    b.get(first, key, bytes.length - 1, { useCache: true }),
    /Cached manifest exceeds/,
  );
  assert.deepEqual((await b.get(other, key, bytes.length, { useCache: true })).bytes, bytes);
  assert.equal(firstReads, 1);
  assert.equal(otherReads, 1);
  assert.equal(b.summary().attempts, 2);
  assert.equal(b.summary().receivedBytes, bytes.length * 2);
  assert.equal(b.summary().manifestCacheHits, 2);
  const nextOperation = new TransferBudget(bytes.length);
  await nextOperation.get(other, key, bytes.length, { useCache: true });
  assert.equal(otherReads, 2);
  assert.equal(nextOperation.summary().manifestCacheHits, 0);
});
test('missing and corrupt immutable manifests never enter the cache; payload and authority reads always use wire', async (t) => {
  const f = await fixture(t);
  await f.save(null);
  const state = await latest(f.store),
    descriptor = state.pointer.manifest;
  const original = f.store.blobs.get(descriptor.key),
    b = budget();
  f.store.blobs.delete(descriptor.key);
  await assert.rejects(readLatestObjects(f.store, { budget: b }), /missing blob/);
  f.store.blobs.set(descriptor.key, { ...original, bytes: Buffer.alloc(descriptor.size, 'x') });
  await assert.rejects(readLatestObjects(f.store, { budget: b }), /hash mismatch/);
  f.store.blobs.set(descriptor.key, original);
  await readLatestObjects(f.store, { budget: b });
  await readLatestObjects(f.store, { budget: b });
  assert.equal(
    f.store.reads.filter((r) => r.key === descriptor.key).length,
    4,
    'one fixture read plus missing/corrupt/good wire reads',
  );
  assert.equal(b.summary().manifestCacheHits, 1);
  const object = state.manifest.files[0].object,
    before = f.store.reads.length;
  await b.get(f.store, object.key, object.size, { useCache: true });
  await b.get(f.store, object.key, object.size, { useCache: true });
  assert.equal(
    f.store.reads.length - before,
    2,
    'payload gzip reads stay cold even within the same operation',
  );
  const latestReads = f.store.reads.filter((r) => r.key === objectLatestKey);
  assert(latestReads.every((r) => r.options.useCache === false));
  assert.equal(
    latestReads.length,
    6,
    'bootstrap check, fixture read and four authenticated pointer reads all reach the store',
  );
});
test('cached manifests never hide a fresh stale-writer, maintenance or changed-pointer check', async (t) => {
  const f = await fixture(t);
  await f.save(null);
  const b = budget(),
    original = await readLatestObjects(f.store, { budget: b });
  await readLatestObjects(f.store, { budget: b });
  assert.equal(b.summary().manifestCacheHits, 1);
  await writeFile(join(f.root, 'data/master.json'), '{"schemaVersion":1,"revision":2}');
  await f.save(original);
  const changed = await readLatestObjects(f.store, { budget: b });
  assert.notEqual(changed.etag, original.etag);
  assert.equal(changed.manifest.sequence, 2);
  await assert.rejects(f.save(original, { budget: b }), /Stale/);
  const fence = await acquireObjectMaintenance({
    store: f.store,
    latest: changed,
    token: 'd'.repeat(64),
    budget: b,
  });
  await assert.rejects(readLatestObjects(f.store, { budget: b }), /maintenance fence/);
  await releaseObjectMaintenance({ store: f.store, fence, budget: b });
});
