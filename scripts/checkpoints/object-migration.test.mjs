import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { MasterSchema, stableJson } from '../../apps/event-collector/dist/storage/master.js';
import { productionRegistry } from '../../apps/event-collector/dist/venues/registry.js';
import { readLatest, saveCheckpoint, sha256 } from './store.mjs';
import {
  readLatestObjects,
  restoreObjectPaths,
  saveObjectCheckpoint,
  TransferBudget,
} from './objects.mjs';
import { migrateObjectStorage } from './object-migration.mjs';
import { validateMaster } from './master.mjs';
const sourceCommit = 'a'.repeat(40),
  now = '2026-11-19T12:00:00.000Z';
function memory() {
  const blobs = new Map();
  let version = 0;
  return {
    blobs,
    writes: 0,
    failPointer: false,
    async get(k) {
      return blobs.get(k) ?? null;
    },
    async put(k, b, e) {
      if (this.failPointer && k === 'collector/v2/latest.json') throw Error('interrupted');
      assert.equal(blobs.get(k)?.etag ?? null, e, 'CAS conflict');
      blobs.set(k, { bytes: Buffer.from(b), etag: String(++version) });
      this.writes++;
    },
    async usedBytes() {
      return [...blobs.values()].reduce((n, b) => n + b.bytes.length, 0);
    },
  };
}
async function fixture(t) {
  const parent = await mkdtemp(join(tmpdir(), 'object-migration-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const root = join(parent, 'seed');
  await mkdir(join(root, 'data'), { recursive: true });
  const master = MasterSchema.parse({
    schemaVersion: 1,
    revision: 1,
    registry: productionRegistry,
    venues: productionRegistry.venues,
    locations: productionRegistry.locations,
    sourceOccurrences: [],
    occurrences: [],
    revisions: [],
    runs: [],
    identity: { schemaVersion: 1, assignments: [], overrides: [], claims: [], redirects: [] },
    lifecycle: { schemaVersion: 1, observations: [], archive: [] },
  });
  const bytes = Buffer.from(stableJson(master));
  await writeFile(join(root, 'data/master.json'), bytes);
  const store = memory();
  await saveCheckpoint({
    root,
    store,
    base: null,
    sourceCommit,
    validateMaster: (b) => MasterSchema.parse(JSON.parse(b)),
  });
  const base = await readLatest(store);
  return {
    store,
    parent,
    sourceCommit,
    now,
    expectedLegacyManifestSha256: base.pointer.manifest.sha256,
    expectedLegacyMasterSha256: sha256(bytes),
  };
}
const budget = () => new TransferBudget(64 * 1024 ** 2);
test('v2 cold restore uses the v1 master reader without normalizing additive metadata', async (t) => {
  const f = await fixture(t),
    seed = join(f.parent, 'seed');
  const path = 'data/master.json';
  const known = JSON.parse(await readFile(join(seed, path)));
  for (const [name, patch, rejection] of [
    ['same-version', {}, null],
    ['new-master-version', { schemaVersion: 2 }, /schemaVersion/],
    ['malformed-revision', { revision: '1' }, /revision/],
    [
      'nested-addition',
      { lifecycle: { ...known.lifecycle, futureHint: true } },
      /lifecycle.*futureHint/s,
    ],
    [
      'dangling-dependency',
      {
        upcomingCountReferences: [
          {
            providerId: 'provider:unknown',
            sourceId: 'source:unknown',
            runId: 'run:unknown',
            counts: 1,
          },
        ],
      },
      /registered provider\/source pair/,
    ],
  ]) {
    // Synthetic newer writer. Pin the exact bytes with the real checkpoint writer,
    // but do not let the reader under test act as the fixture's schema oracle.
    const bytes = Buffer.from(
      JSON.stringify({ ...known, ...patch }).replace(/}$/, ', "futureHint": 9007199254740993 }\n'),
    );
    await writeFile(join(seed, path), bytes);
    const store = memory();
    await saveObjectCheckpoint({
      store,
      root: seed,
      base: null,
      bootstrap: true,
      sourceCommit,
      now,
      budget: budget(),
      validateMaster: (b) => assert.deepEqual(b, bytes),
    });
    const latest = await readLatestObjects(store, { budget: budget() });
    const root = join(f.parent, name);
    const restore = () =>
      restoreObjectPaths({ store, root, latest, paths: [path], validateMaster, budget: budget() });
    if (rejection) {
      await assert.rejects(restore, rejection);
      await assert.rejects(readFile(join(root, path)), { code: 'ENOENT' });
    } else {
      assert.equal((await restore()).schemaVersion, 2);
      assert.equal(latest.manifest.files[0].sha256, sha256(bytes));
      const restored = await readFile(join(root, path));
      assert.deepEqual(restored, bytes);
      assert.deepEqual(await validateMaster(restored), known);
    }
  }
});
test('migration plan writes nothing; exact apply fences legacy and cold-verifies selected v2 master', async (t) => {
  const f = await fixture(t);
  const writes = f.store.writes;
  const planned = await migrateObjectStorage({
    ...f,
    root: join(f.parent, 'plan'),
    budget: budget(),
  });
  assert.equal(f.store.writes, writes);
  assert.equal(planned.storeWrites, 0);
  const applied = await migrateObjectStorage({
    ...f,
    root: join(f.parent, 'apply'),
    budget: budget(),
    mode: 'apply',
    reviewedPlanSha256: planned.planSha256,
  });
  assert.equal(applied.verifiedMasterSha256, planned.plan.nextMasterSha256);
  assert.equal(
    sha256(await readFile(join(f.parent, 'apply-verified/data/master.json'))),
    planned.plan.nextMasterSha256,
  );
  await assert.rejects(readLatest(f.store), /retired/);
  assert.equal((await readLatestObjects(f.store, { budget: budget() })).manifest.schemaVersion, 2);
});
test('wrong pins, plan hash and exhausted budget never mutate authority', async (t) => {
  const f = await fixture(t);
  const writes = f.store.writes;
  for (const [key, value] of [
    ['expectedLegacyManifestSha256', '0'.repeat(64)],
    ['expectedLegacyMasterSha256', '0'.repeat(64)],
  ])
    await assert.rejects(
      migrateObjectStorage({ ...f, [key]: value, root: join(f.parent, key), budget: budget() }),
      /pins/,
    );
  await assert.rejects(
    migrateObjectStorage({
      ...f,
      root: join(f.parent, 'wrong'),
      budget: budget(),
      mode: 'apply',
      reviewedPlanSha256: '0'.repeat(64),
    }),
    /reviewed plan/,
  );
  await assert.rejects(
    migrateObjectStorage({ ...f, root: join(f.parent, 'budget'), budget: new TransferBudget(1) }),
    /budget/,
  );
  assert.equal(f.store.writes, writes);
});
test('interrupted v2 pointer leaves legacy fenced and exact reviewed apply can resume', async (t) => {
  const f = await fixture(t);
  const planned = await migrateObjectStorage({
    ...f,
    root: join(f.parent, 'plan'),
    budget: budget(),
  });
  f.store.failPointer = true;
  await assert.rejects(
    migrateObjectStorage({
      ...f,
      root: join(f.parent, 'interrupted'),
      budget: budget(),
      mode: 'apply',
      reviewedPlanSha256: planned.planSha256,
    }),
    /interrupted/,
  );
  assert.equal(
    JSON.parse(f.store.blobs.get('collector/v1/latest.json').bytes).retiredByV2,
    planned.planSha256,
  );
  await assert.rejects(readLatest(f.store), /fenced/);
  f.store.failPointer = false;
  const result = await migrateObjectStorage({
    ...f,
    root: join(f.parent, 'resume'),
    budget: budget(),
    mode: 'apply',
    reviewedPlanSha256: planned.planSha256,
  });
  assert.equal(result.planSha256, planned.planSha256);
});
