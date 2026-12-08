import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink, truncate } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import {
  inventory,
  readLatest,
  saveCheckpoint,
  restoreCheckpoint,
  sha256,
  limits,
  checkpointFileLimit,
  decodeCheckpointObject,
} from './store.mjs';
const sourceCommit = 'a'.repeat(40);
const validateMaster = (b) => {
  const m = JSON.parse(b);
  assert.equal(m.schemaVersion, 1);
};
function memory() {
  const blobs = new Map();
  let version = 0;
  return {
    blobs,
    failKey: null,
    async get(key) {
      return blobs.get(key) ?? null;
    },
    async put(key, bytes, etag) {
      if (key === this.failKey) throw Error('interrupted');
      assert.equal(blobs.get(key)?.etag ?? null, etag, 'CAS conflict');
      blobs.set(key, { bytes: Buffer.from(bytes), etag: String(++version) });
    },
    async usedBytes() {
      return [...blobs.values()].reduce((n, b) => n + b.bytes.length, 0);
    },
  };
}
async function fixture(t) {
  const parent = await mkdtemp(join(tmpdir(), 'checkpoint-test-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const root = join(parent, 'source');
  await mkdir(join(root, 'data'), { recursive: true });
  await writeFile(join(root, 'data/master.json'), '{"schemaVersion":1,"revision":1}');
  const store = memory();
  const save = (base) => saveCheckpoint({ root, store, base, sourceCommit, validateMaster });
  return { root, parent, store, save };
}
test('cold restore exact bytes; incremental update retains old checkpoint and content', async (t) => {
  const f = await fixture(t);
  const first = await f.save(null);
  const base = await readLatest(f.store);
  await writeFile(join(f.root, 'data/master.json'), '{"schemaVersion":1,"revision":2}');
  await f.save(base);
  const latest = await readLatest(f.store);
  assert.equal(latest.manifest.sequence, 2);
  assert.equal(latest.manifest.archives.length, 2);
  for (const [i, checkpoint] of [base, latest].entries()) {
    const root = join(f.parent, `restore${i}`);
    await restoreCheckpoint({ root, store: f.store, latest: checkpoint, validateMaster });
    assert.equal(JSON.parse(await readFile(join(root, 'data/master.json'))).revision, i + 1);
  }
  assert.ok(f.store.blobs.has(first.pointer.manifest.key));
});
test('stale restore token cannot replace a newer committed pointer', async (t) => {
  const f = await fixture(t);
  await f.save(null);
  const old = await readLatest(f.store);
  await f.save(old);
  const head = await readLatest(f.store);
  await assert.rejects(f.save(old), /Stale/);
  assert.equal((await readLatest(f.store)).etag, head.etag);
});
test('v1 remains restorable with additive metadata but refuses to overwrite it', async (t) => {
  const f = await fixture(t);
  await f.save(null);
  const old = await readLatest(f.store);
  const bytes = Buffer.from(JSON.stringify({ ...old.manifest, futureHint: 'newer' }));
  const digest = sha256(bytes),
    key = `collector/v1/manifests/${digest}.json`;
  await f.store.put(key, bytes, null);
  const pointerKey = 'collector/v1/latest.json';
  await f.store.put(
    pointerKey,
    Buffer.from(
      JSON.stringify({ schemaVersion: 1, manifest: { key, size: bytes.length, sha256: digest } }),
    ),
    old.etag,
  );
  const base = await readLatest(f.store),
    root = join(f.parent, 'old-reader');
  await restoreCheckpoint({ store: f.store, root, latest: base, validateMaster });
  assert.deepEqual(
    await readFile(join(root, 'data/master.json')),
    await readFile(join(f.root, 'data/master.json')),
  );
  const before = new Map(f.store.blobs);
  await assert.rejects(f.save(base), /unknown metadata/);
  assert.deepEqual(f.store.blobs, before);
});
test('interrupted pointer write keeps exact prior authority; retry safe', async (t) => {
  const f = await fixture(t);
  await f.save(null);
  const old = await readLatest(f.store);
  await writeFile(join(f.root, 'data/master.json'), '{"schemaVersion":1,"revision":2}');
  f.store.failKey = 'collector/v1/latest.json';
  await assert.rejects(f.save(old), /interrupted/);
  assert.equal((await readLatest(f.store)).etag, old.etag);
  f.store.failKey = null;
  await f.save(old);
  assert.equal((await readLatest(f.store)).manifest.sequence, 2);
});
test('quota stops before any write and never deletes old blobs', async (t) => {
  const f = await fixture(t);
  await f.save(null);
  const old = await readLatest(f.store);
  const keys = [...f.store.blobs.keys()];
  f.store.usedBytes = async () => limits.store;
  await assert.rejects(f.save(old), /headroom/);
  assert.deepEqual([...f.store.blobs.keys()], keys);
});
test('symlinks, unexpected secrets, locks and disappeared durable files fail closed', async (t) => {
  const f = await fixture(t);
  await f.save(null);
  const old = await readLatest(f.store);
  await symlink(join(f.root, 'data/master.json'), join(f.root, 'data/secret.json'));
  await assert.rejects(inventory(f.root), {
    message: 'Checkpoint inventory: "data/secret.json": not a regular file (symlink)',
  });
  await rm(join(f.root, 'data/secret.json'));
  const invalid = join(f.root, 'data/.env\nunexpected');
  await writeFile(invalid, 'credential');
  await assert.rejects(inventory(f.root), {
    message: 'Checkpoint inventory: "data/.env\\nunexpected": invalid path',
  });
  await rm(invalid);
  await mkdir(join(f.root, 'data/master.json.lock'));
  await assert.rejects(inventory(f.root), /lock/);
  await rm(join(f.root, 'data/master.json.lock'), { recursive: true });
  await rm(join(f.root, 'data/master.json'));
  await assert.rejects(f.save(old));
});
test('tampered archive, manifest traversal, missing objects and invalid master cannot materialize', async (t) => {
  const f = await fixture(t);
  await f.save(null);
  const latest = await readLatest(f.store);
  const d = latest.manifest.archives[0];
  const original = f.store.blobs.get(d.key);
  f.store.blobs.set(d.key, { ...original, bytes: Buffer.from('bad') });
  await assert.rejects(
    restoreCheckpoint({ store: f.store, latest, root: join(f.parent, 'tampered'), validateMaster }),
    /hash/,
  );
  f.store.blobs.set(d.key, original);
  const evil = structuredClone(latest);
  evil.manifest.files[0].path = '../escaped';
  await assert.rejects(
    restoreCheckpoint({
      store: f.store,
      latest: evil,
      root: join(f.parent, 'evil'),
      validateMaster,
    }),
    /inventory/,
  );
  const empty = gzipSync(JSON.stringify({ schemaVersion: 1, objects: [] }));
  const key = `collector/v1/archives/${sha256(empty)}.json.gz`;
  f.store.blobs.set(key, { bytes: empty });
  const missing = structuredClone(latest);
  missing.manifest.archives = [{ key, sha256: sha256(empty), size: empty.length }];
  await assert.rejects(
    restoreCheckpoint({
      store: f.store,
      latest: missing,
      root: join(f.parent, 'missing'),
      validateMaster,
    }),
    /Missing/,
  );
  await assert.rejects(
    restoreCheckpoint({
      store: f.store,
      latest,
      root: join(f.parent, 'bad-master'),
      validateMaster: () => {
        throw Error('schema');
      },
    }),
    /schema/,
  );
});
test('restore refuses an existing directory and CAS capture names are verified', async (t) => {
  const f = await fixture(t);
  await f.save(null);
  const latest = await readLatest(f.store);
  await assert.rejects(
    restoreCheckpoint({ store: f.store, latest, root: f.root, validateMaster }),
    /EEXIST/,
  );
  const path = join(f.root, '.local/event-collector/captures/sha256');
  await mkdir(path, { recursive: true });
  await writeFile(join(path, '0'.repeat(64)), 'wrong');
  await assert.rejects(f.save(latest), /CAS/);
});

// Capacity guards stay cheap: sparse files exercise stat-before-read, and oversized
// base64 ropes exercise length-before-allocation. Real140/141MB roundtrips are separately retained.
test('only masters and hash-matching backup rows qualify for the larger file allowance', async (t) => {
  assert.equal(limits.file, 128 * 1024 ** 2);
  assert.equal(limits.masterFile, 256 * 1024 ** 2);
  assert.equal(checkpointFileLimit('data/master.json'), limits.masterFile);
  assert.equal(
    checkpointFileLimit(`data/master.json.backup-${'a'.repeat(64)}.json`, 'a'.repeat(64)),
    limits.masterFile,
  );
  assert.throws(
    () => checkpointFileLimit(`data/master.json.backup-${'a'.repeat(64)}.json`, 'b'.repeat(64)),
    /backup hash/,
  );
  for (const path of [
    `data/runs/${'a'.repeat(64)}.json`,
    `.local/event-collector/captures/sha256/${'a'.repeat(64)}`,
    'data/master.json.extra',
  ])
    assert.equal(checkpointFileLimit(path), limits.file);
  const f = await fixture(t);
  await writeFile(join(f.root, `data/master.json.backup-${'a'.repeat(64)}.json`), 'wrong hash');
  await assert.rejects(inventory(f.root), /backup hash/);
});
test('oversized master is refused by stat before validation/read and oversized ordinary report stays128MiB', async (t) => {
  const f = await fixture(t);
  await truncate(join(f.root, 'data/master.json'), limits.masterFile + 1);
  let validations = 0;
  await assert.rejects(
    saveCheckpoint({
      ...f,
      base: null,
      sourceCommit,
      validateMaster: () => {
        validations++;
      },
    }),
    /oversized master/,
  );
  assert.equal(validations, 0);
  assert.equal(f.store.blobs.size, 0);
  await writeFile(join(f.root, 'data/master.json'), '{}');
  await mkdir(join(f.root, 'data/runs'));
  const report = join(f.root, 'data/runs', 'a'.repeat(64) + '.json');
  await writeFile(report, '');
  await truncate(report, limits.file + 1);
  await assert.rejects(inventory(f.root), {
    message: `Checkpoint inventory: "data/runs/${'a'.repeat(64)}.json": 134217729 bytes exceeds 134217728-byte limit`,
  });
  await rm(report);
  const cas = join(f.root, '.local/event-collector/captures/sha256');
  await mkdir(cas, { recursive: true });
  const body = join(cas, 'b'.repeat(64));
  await writeFile(body, '');
  await truncate(body, limits.file + 1);
  await assert.rejects(inventory(f.root), {
    message: `Checkpoint inventory: ".local/event-collector/captures/sha256/${'b'.repeat(64)}": 134217729 bytes exceeds 134217728-byte limit`,
  });
});
test('validated manifest admits large master rows but rejects large reports, mismatched backups and conflicting hash-size aliases before archive reads', async (t) => {
  const f = await fixture(t);
  await f.save(null);
  const latest = await readLatest(f.store),
    master = latest.manifest.files.find((f) => f.path === 'data/master.json');
  let gets = 0;
  const originalGet = f.store.get;
  f.store.get = async (...args) => {
    gets++;
    return originalGet.apply(f.store, args);
  };
  for (const [name, mutate] of [
    [
      'report',
      (m) =>
        m.files.push({
          path: `data/runs/${'b'.repeat(64)}.json`,
          sha256: 'b'.repeat(64),
          size: limits.file + 1,
        }),
    ],
    [
      'backup',
      (m) =>
        m.files.push({
          path: `data/master.json.backup-${'a'.repeat(64)}.json`,
          sha256: 'b'.repeat(64),
          size: 1,
        }),
    ],
    [
      'alias',
      (m) => {
        m.files[0].size = limits.file + 1;
        m.files.push({ path: `data/runs/${'b'.repeat(64)}.json`, sha256: master.sha256, size: 1 });
      },
    ],
  ]) {
    const changed = structuredClone(latest);
    mutate(changed.manifest);
    gets = 0;
    await assert.rejects(
      restoreCheckpoint({
        store: f.store,
        latest: changed,
        root: join(f.parent, name),
        validateMaster,
      }),
      /inventory|backup hash/,
    );
    assert.equal(gets, 0);
  }
  const admitted = structuredClone(latest);
  admitted.manifest.files[0].size = limits.file + 1;
  await assert.rejects(
    restoreCheckpoint({
      store: f.store,
      latest: admitted,
      root: join(f.parent, 'large-master-declared'),
      validateMaster,
    }),
    /size mismatch/,
  );
  assert(gets > 0, 'Large master row passes manifest gate, then actual bytes must still match');
});
test('unreferenced or oversized archive objects fail before base64 allocation; corrupt canonical encoding and hashes remain rejected', () => {
  const key = 'a'.repeat(64),
    other = 'b'.repeat(64);
  for (const [max, eligible] of [
    [limits.file, new Set([other])],
    [limits.masterFile, new Set([key])],
  ])
    assert.throws(
      () =>
        decodeCheckpointObject(
          { sha256: key, bytes: 'A'.repeat(4 * Math.ceil(max / 3) + 4) },
          eligible,
        ),
      /Corrupt/,
    );
  const good = Buffer.from('valid'),
    object = { sha256: sha256(good), bytes: good.toString('base64') };
  assert.deepEqual(decodeCheckpointObject(object), good);
  assert.throws(
    () => decodeCheckpointObject(object, new Set([object.sha256]), good.length + 1),
    /size mismatch/,
  );
  for (const bytes of ['YQ=', 'Y Q==', 'YQ===', '!!!!', Buffer.from('wrong').toString('base64')])
    assert.throws(() => decodeCheckpointObject({ ...object, bytes }), /Corrupt/);
});
