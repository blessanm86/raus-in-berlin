import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { MasterSchema, stableJson } from '../../apps/event-collector/dist/storage/master.js';
import {
  migrate,
  proposedMaster,
  registryDelta,
  registryHash,
  assertBase,
  milestoneThreeCandidateRegistry,
  milestoneThreeAdditionRegistry,
} from './registry-migration.mjs';
import { readLatest, saveCheckpoint, restoreCheckpoint, sha256 } from './store.mjs';
import ble211 from './migrations/ble211.json' with { type: 'json' };
import ble215 from './migrations/ble215.json' with { type: 'json' };
import ble248 from './migrations/ble248.json' with { type: 'json' };
import ble270 from './migrations/v2/BLE-270.json' with { type: 'json' };

// Reconstruct historical snapshots from the full archived registry and its predecessors,
// not live venue definitions. Each historical test checks the archived hashes and additions.
function registryBefore(target, { delta }) {
  const before = structuredClone(target);
  for (const change of delta) {
    const rows = before[change.collection];
    if (change.added) before[change.collection] = rows.filter((row) => row.id !== change.id);
    else rows.find((row) => row.id === change.id)[change.field] = change.before;
  }
  return before;
}

function appendedRegistry(before, target) {
  const addition = structuredClone(target);
  for (const key of ['venues', 'locations', 'sources', 'providers']) {
    addition[key] = target[key].slice(before[key].length);
  }
  return addition;
}

const historicalFifteen = registryBefore(ble270.target, ble270);
const historicalTen = registryBefore(historicalFifteen, ble248);
const historicalEight = registryBefore(historicalTen, ble215);
const commit = 'a'.repeat(40);
function memory() {
  const blobs = new Map();
  let version = 0;
  return {
    blobs,
    writes: 0,
    async get(k) {
      return blobs.get(k) ?? null;
    },
    async put(k, b, etag) {
      assert.equal(blobs.get(k)?.etag ?? null, etag, 'CAS conflict');
      blobs.set(k, { bytes: Buffer.from(b), etag: String(++version) });
      this.writes++;
    },
    async usedBytes() {
      return [...blobs.values()].reduce((n, b) => n + b.bytes.length, 0);
    },
  };
}
async function fixture(t) {
  const parent = await mkdtemp(join(tmpdir(), 'registry-review-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const root = join(parent, 'seed');
  await mkdir(join(root, 'data/runs'), { recursive: true });
  const input = JSON.parse(
    await readFile(
      new URL(
        '../../apps/event-collector/acceptance/fixtures/recovery-drill.json',
        import.meta.url,
      ),
    ),
  );
  const master = MasterSchema.parse({ ...input.master, revision: 2 });
  const bytes = Buffer.from(stableJson(master));
  await writeFile(join(root, 'data/master.json'), bytes);
  await writeFile(
    join(root, 'data/runs', sha256('synthetic-report') + '.json'),
    'explicit synthetic retained report',
  );
  const target = structuredClone(master.registry);
  target.sources[0].adapterVersion = 'reviewed-v2';
  target.providers[0].coverageContractVersion = 'reviewed-v2';
  target.locations.push({
    ...target.locations[0],
    id: 'location:offsite',
    name: 'Explicit synthetic offsite',
    venueId: null,
    address: null,
    parentLocationId: null,
  });
  target.sources[0].servedLocationIds.push('location:offsite');
  const store = memory();
  await saveCheckpoint({
    store,
    root,
    base: null,
    sourceCommit: commit,
    validateMaster: (b) => MasterSchema.parse(JSON.parse(b)),
  });
  const base = await readLatest(store);
  const contract = {
    ticket: 'synthetic-only',
    checkpointSequence: 1,
    checkpointId: base.manifest.checkpointId,
    manifestSha256: base.pointer.manifest.sha256,
    masterSha256: sha256(bytes),
    masterRevision: 2,
    oldRegistrySha256: registryHash(master.registry),
    newRegistrySha256: registryHash(target),
    delta: registryDelta(master.registry, target),
  };
  return { parent, root, master, target, store, base, contract };
}
test('plan is cloud read-only; reviewed apply preserves every history field, immutable file and exact old bytes through cold restore', async (t) => {
  const f = await fixture(t);
  const writes = f.store.writes;
  const plan = await migrate({
    ...f,
    root: join(f.parent, 'plan'),
    mode: 'plan',
    sourceCommit: commit,
  });
  assert.equal(f.store.writes, writes);
  assert.equal(plan.eventChanges, 0);
  assert.equal(plan.nextRevision, 3);
  const applied = await migrate({
    ...f,
    root: join(f.parent, 'apply'),
    mode: 'apply-reviewed',
    reviewedMasterSha256: plan.plannedMasterSha256,
    sourceCommit: commit,
  });
  assert.equal(applied.sequence, 2);
  assert.equal(applied.coldRestoreVerified, true);
  const latest = await readLatest(f.store);
  for (const old of f.base.manifest.files.filter((p) => p.path !== 'data/master.json'))
    assert.deepEqual(
      latest.manifest.files.find((p) => p.path === old.path),
      old,
    );
  const bytes = await readFile(join(f.parent, 'apply-verified/data/master.json'));
  const result = MasterSchema.parse(JSON.parse(bytes));
  assert.equal(result.revision, 3);
  assert.equal(sha256(bytes), plan.plannedMasterSha256);
  for (const key of Object.keys(f.master).filter(
    (k) => !['registry', 'venues', 'locations', 'revision'].includes(k),
  ))
    assert.equal(stableJson(result[key]), stableJson(f.master[key]), key);
  assert.equal(
    sha256(
      await readFile(
        join(f.parent, `apply-verified/data/master.json.backup-${f.contract.masterSha256}.json`),
      ),
    ),
    f.contract.masterSha256,
  );
  await restoreCheckpoint({
    store: f.store,
    root: join(f.parent, 'old-restore'),
    latest: f.base,
    validateMaster: (b) => assert.equal(sha256(b), f.contract.masterSha256),
  });
  await assert.rejects(
    migrate({
      ...f,
      root: join(f.parent, 'again'),
      mode: 'apply-reviewed',
      reviewedMasterSha256: plan.plannedMasterSha256,
      sourceCommit: commit,
    }),
    /authority changed/,
  );
});
test('stale checkpoint pins, wrong plan hash and changed target stop before any cloud write', async (t) => {
  const f = await fixture(t),
    writes = f.store.writes;
  for (const key of ['checkpointSequence', 'checkpointId', 'manifestSha256', 'masterSha256']) {
    const bad = { ...f.contract, [key]: key === 'checkpointSequence' ? 9 : '0'.repeat(64) };
    assert.throws(() => assertBase(f.base, bad), /authority changed/);
  }
  await assert.rejects(
    migrate({
      ...f,
      root: join(f.parent, 'wrong-plan'),
      mode: 'apply-reviewed',
      reviewedMasterSha256: '0'.repeat(64),
      sourceCommit: commit,
    }),
    /exact reviewed plan/,
  );
  const changed = structuredClone(f.target);
  changed.sources[0].maxRequests++;
  await assert.rejects(
    migrate({
      ...f,
      target: changed,
      root: join(f.parent, 'changed-target'),
      mode: 'plan',
      sourceCommit: commit,
    }),
    /target registry differs/,
  );
  assert.equal(f.store.writes, writes);
  assert.equal((await readLatest(f.store)).etag, f.base.etag);
});
test('registry/revision/delta drift and existing location edits fail closed; old run registry remains unchanged', async (t) => {
  const f = await fixture(t);
  assert.throws(
    () => proposedMaster({ ...f.master, revision: 3 }, f.contract, f.target),
    /old registry or revision/,
  );
  assert.throws(
    () => proposedMaster(f.master, { ...f.contract, delta: [] }, f.target),
    /delta differs/,
  );
  const changed = structuredClone(f.target);
  changed.locations[0].name = 'Unreviewed rename';
  const contract = {
    ...f.contract,
    newRegistrySha256: registryHash(changed),
    delta: registryDelta(f.master.registry, changed),
  };
  assert.throws(
    () => proposedMaster(f.master, contract, changed),
    /Existing venue\/location changed/,
  );
  const proposal = proposedMaster(f.master, f.contract, f.target);
  assert.deepEqual(proposal.runs, f.master.runs);
  assert.notDeepEqual(proposal.runs[0].registry, proposal.registry);
});
test('committed BLE-194 target binds exactly the merged four repairs and only three nullable offsites', async () => {
  const c = JSON.parse(await readFile(new URL('./migrations/ble194.json', import.meta.url)));
  // Freeze historical review evidence without making future source PRs depend on changing this one-use contract.
  assert.equal(
    c.newRegistrySha256,
    '1c0d7fa06656edee0873a4c7099ea03abd2faca703d74ccac96ff29e22e7a684',
  );
  assert.equal(c.checkpointSequence, 2);
  assert.equal(c.masterRevision, 2);
  assert.deepEqual(
    c.delta.filter((d) => d.added).map((d) => d.id),
    ['location:kesselhaus-modus', 'location:kesselhaus-astra', 'location:badehaus-offsite-binuu'],
  );
  assert(
    c.delta
      .filter((d) => d.added)
      .every((d) => d.added.venueId === null && d.added.address === null),
  );
  assert.equal(c.delta.filter((d) => d.field === 'coverageContractVersion').length, 4);
});

test('Tempodrom-only addition plans read-only and cold-restores with every existing event/history field unchanged', async (t) => {
  const f = await fixture(t);
  const { tempodromRegistry: addition } =
    await import('../../apps/event-collector/dist/venues/tempodrom/definition.js');
  const target = {
    schemaVersion: 1,
    ...Object.fromEntries(
      ['venues', 'locations', 'sources', 'providers'].map((k) => [
        k,
        [...f.master.registry[k], ...addition[k]],
      ]),
    ),
  };
  const contract = {
    ...f.contract,
    ticket: 'BLE-211',
    kind: 'tempodrom-addition-v1',
    newRegistrySha256: registryHash(target),
    additionRegistrySha256: registryHash(addition),
    delta: registryDelta(f.master.registry, target),
  };
  const writes = f.store.writes,
    plan = await migrate({
      ...f,
      target,
      contract,
      root: join(f.parent, 'addition-plan'),
      mode: 'plan',
      sourceCommit: commit,
    });
  assert.equal(f.store.writes, writes);
  assert.equal(plan.eventChanges, 0);
  const applied = await migrate({
    ...f,
    target,
    contract,
    root: join(f.parent, 'addition-apply'),
    mode: 'apply-reviewed',
    reviewedMasterSha256: plan.plannedMasterSha256,
    sourceCommit: commit,
  });
  assert(applied.coldRestoreVerified);
  assert.equal(applied.backupSha256, contract.masterSha256);
  const next = JSON.parse(
    await readFile(join(f.parent, 'addition-apply-verified/data/master.json')),
  );
  for (const key of Object.keys(f.master).filter(
    (k) => !['registry', 'venues', 'locations', 'revision'].includes(k),
  ))
    assert.equal(stableJson(next[key]), stableJson(f.master[key]), key);
  assert.equal(next.registry.providers.at(-1).id, 'provider:tempodrom');
  assert.equal(next.locations.at(-1).venueId, 'venue:tempodrom');
  // Rebinding hashes/delta cannot turn this narrow handler into an arbitrary admission path.
  const rebind = (target) => ({
    ...contract,
    newRegistrySha256: registryHash(target),
    delta: registryDelta(f.master.registry, target),
  });
  for (const collection of ['venues', 'locations', 'sources', 'providers']) {
    const changed = structuredClone(target);
    changed[collection][0].name = 'Changed existing metadata';
    assert.throws(
      () => proposedMaster(f.master, rebind(changed), changed),
      /differs from accepted Tempodrom fragment/,
    );
  }
  const renamed = structuredClone(target);
  renamed.locations.at(-1).name = 'Unaccepted room';
  assert.throws(() => proposedMaster(f.master, rebind(renamed), renamed), /differs from accepted/);
  assert.throws(
    () => proposedMaster(f.master, { ...contract, ticket: 'BLE-999' }, target),
    /Unreviewed provider addition/,
  );
  assert.throws(
    () => proposedMaster(f.master, { ...contract, additionRegistrySha256: '0'.repeat(64) }, target),
    /Unreviewed provider addition/,
  );
  assert.throws(
    () => proposedMaster(f.master, { ...contract, kind: 'arbitrary-addition' }, target),
    /Unknown migration kind/,
  );
  const { kind, additionRegistrySha256, ...legacy } = contract;
  assert.throws(() => proposedMaster(f.master, legacy, target), /identity changed/);
});
test('committed BLE-211 adds only the accepted Tempodrom fragment and preserves Astra offsite identity', () => {
  const c = ble211;
  const target = historicalEight;
  const before = registryBefore(target, c);
  const addition = appendedRegistry(before, target);
  assert.equal(registryHash(before), c.oldRegistrySha256);
  assert.equal(registryHash(target), c.newRegistrySha256);
  assert.equal(registryHash(addition), c.additionRegistrySha256);
  assert.deepEqual(registryDelta(before, target), c.delta);
  assert.equal(c.checkpointSequence, 4);
  assert.equal(c.masterRevision, 4);
  assert.equal(c.delta.length, 5);
  assert(c.delta.every((d) => d.added));
  assert.deepEqual(
    target.locations.find((l) => l.id === 'location:astra-offsite-tempodrom'),
    before.locations.find((l) => l.id === 'location:astra-offsite-tempodrom'),
  );
  assert.equal(target.providers.length, 8);
  assert.equal(before.providers.length, 7);
});

async function milestoneTwoFixture(t) {
  const f = await fixture(t);
  const {
    milestoneTwoBaseRegistry: before,
    milestoneTwoCandidateRegistry: target,
    milestoneTwoAdditionRegistry: addition,
  } = await import('../../apps/event-collector/dist/venues/milestone-two-candidate.js');
  // Explicit synthetic retained event/run history mapped to two real registered Heimathafen room IDs.
  const replacements = new Map([
    ['venue:fixture', before.venues[0].id],
    ['source:programme', before.sources[0].id],
    ['provider:fixture', before.providers[0].id],
    ['location:hall', before.venues[0].locationIds[0]],
    ['location:studio', before.venues[0].locationIds[1]],
  ]);
  const mapped = (value) =>
    typeof value === 'string'
      ? (replacements.get(value) ?? value)
      : Array.isArray(value)
        ? value.map(mapped)
        : value && typeof value === 'object'
          ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapped(v)]))
          : value;
  const master = MasterSchema.parse({
      ...mapped(f.master),
      registry: before,
      venues: before.venues,
      locations: before.locations,
    }),
    root = join(f.parent, 'm2-seed');
  await mkdir(join(root, 'data/runs'), { recursive: true });
  const bytes = Buffer.from(stableJson(master));
  await writeFile(join(root, 'data/master.json'), bytes);
  await writeFile(
    join(root, 'data/runs', sha256('m2-synthetic-history') + '.json'),
    'Explicit synthetic preserved history',
  );
  const store = memory();
  await saveCheckpoint({
    store,
    root,
    base: null,
    sourceCommit: commit,
    validateMaster: (b) => MasterSchema.parse(JSON.parse(b)),
  });
  const base = await readLatest(store);
  const contract = {
    ticket: 'BLE-215',
    kind: 'milestone-two-additions-v1',
    checkpointSequence: 1,
    checkpointId: base.manifest.checkpointId,
    manifestSha256: base.pointer.manifest.sha256,
    masterSha256: sha256(bytes),
    masterRevision: master.revision,
    oldRegistrySha256: registryHash(before),
    newRegistrySha256: registryHash(target),
    additionRegistrySha256: registryHash(addition),
    delta: registryDelta(before, target),
  };
  return { ...f, root, master, target, addition, store, base, contract, before };
}
test('ten-provider plan stays compatible/read-only; exact simulated activation apply preserves nonempty history and cold-restores old bytes', async (t) => {
  const f = await milestoneTwoFixture(t);
  assert(f.master.sourceOccurrences.length > 0 && f.master.runs.length > 0);
  const writes = f.store.writes;
  const plan = await migrate({
    ...f,
    root: join(f.parent, 'm2-plan'),
    mode: 'plan',
    sourceCommit: commit,
  });
  assert.equal(f.store.writes, writes);
  assert.equal(plan.eventChanges, 0);
  assert.equal(plan.registryDelta.length, 9);
  const applied = await migrate({
    ...f,
    root: join(f.parent, 'm2-apply'),
    mode: 'apply-reviewed',
    activeRegistry: f.target,
    reviewedMasterSha256: plan.plannedMasterSha256,
    sourceCommit: commit,
  });
  assert(applied.coldRestoreVerified);
  assert.equal(applied.backupSha256, f.contract.masterSha256);
  const next = JSON.parse(await readFile(join(f.parent, 'm2-apply-verified/data/master.json')));
  for (const key of Object.keys(f.master).filter(
    (k) => !['registry', 'venues', 'locations', 'revision'].includes(k),
  ))
    assert.equal(stableJson(next[key]), stableJson(f.master[key]), key);
  assert.equal(next.registry.providers.length, 10);
  assert.equal(next.revision, f.master.revision + 1);
});
test('premature ten-provider apply is refused before any store read or write', async (t) => {
  const f = await milestoneTwoFixture(t);
  let calls = 0;
  const store = {
    async get() {
      calls++;
      throw Error('Must not touch cloud');
    },
    async put() {
      calls++;
      throw Error('Must not touch cloud');
    },
  };
  await assert.rejects(
    migrate({
      ...f,
      store,
      activeRegistry: f.before,
      root: join(f.parent, 'premature'),
      mode: 'apply-reviewed',
      reviewedMasterSha256: 'a'.repeat(64),
      sourceCommit: commit,
    }),
    /activation must match/,
  );
  await assert.rejects(
    migrate({
      ...f,
      store,
      target: undefined,
      activeRegistry: f.before,
      root: join(f.parent, 'premature-default-target'),
      mode: 'apply-reviewed',
      reviewedMasterSha256: 'a'.repeat(64),
      sourceCommit: commit,
    }),
    /activation must match/,
  );
  assert.equal(calls, 0);
});
test('M2 admission cannot be rebound to arbitrary/changed/reordered additions or edited existing rows', async (t) => {
  const f = await milestoneTwoFixture(t),
    rebind = (target) => ({
      ...f.contract,
      newRegistrySha256: registryHash(target),
      delta: registryDelta(f.master.registry, target),
    });
  for (const collection of ['venues', 'locations', 'sources', 'providers']) {
    const changed = structuredClone(f.target);
    changed[collection][0].name = 'Unreviewed existing edit';
    assert.throws(() => proposedMaster(f.master, rebind(changed), changed), /differ from accepted/);
    const added = structuredClone(f.target);
    added[collection].at(-1).name = 'Unaccepted addition metadata';
    assert.throws(() => proposedMaster(f.master, rebind(added), added), /differ from accepted/);
    const reordered = structuredClone(f.target);
    reordered[collection].reverse();
    assert.throws(
      () => proposedMaster(f.master, rebind(reordered), reordered),
      /differ from accepted/,
    );
  }
  assert.throws(
    () => proposedMaster(f.master, { ...f.contract, ticket: 'BLE-999' }, f.target),
    /Unreviewed milestone-two/,
  );
  assert.throws(
    () =>
      proposedMaster(f.master, { ...f.contract, additionRegistrySha256: '0'.repeat(64) }, f.target),
    /Unreviewed milestone-two/,
  );
  const { kind, additionRegistrySha256, ...legacy } = f.contract;
  assert.throws(
    () => proposedMaster(f.master, legacy, f.target),
    /identity changed|must not invent/,
  );
});
test('committed BLE215 review retains exactly the historical nine-row addition and ten-provider candidate', () => {
  const c = ble215;
  const before = historicalEight;
  const target = historicalTen;
  const addition = appendedRegistry(before, target);
  assert.equal(before.providers.length, 8);
  assert.equal(target.providers.length, 10);
  assert.equal(c.checkpointSequence, 6);
  assert.equal(c.masterRevision, 6);
  assert.equal(c.oldRegistrySha256, registryHash(before));
  assert.equal(c.newRegistrySha256, registryHash(target));
  assert.equal(c.additionRegistrySha256, registryHash(addition));
  assert.deepEqual(c.delta, registryDelta(before, target));
  assert.equal(c.delta.length, 9);
  assert(c.delta.every((d) => d.added));
  assert.deepEqual(
    c.delta.filter((d) => d.collection === 'providers').map((d) => d.id),
    ['provider:columbiahalle', 'provider:comedy-cafe-berlin'],
  );
});

async function milestoneThreeFixture(t) {
  const f = await fixture(t);
  const { milestoneThreeBaseRegistry: before } =
    await import('../../apps/event-collector/dist/venues/milestone-three-candidate.js');
  const target = milestoneThreeCandidateRegistry,
    addition = milestoneThreeAdditionRegistry;
  // Explicit synthetic retained event/run history mapped to two real registered Heimathafen room IDs.
  const replacements = new Map([
    ['venue:fixture', before.venues[0].id],
    ['source:programme', before.sources[0].id],
    ['provider:fixture', before.providers[0].id],
    ['location:hall', before.venues[0].locationIds[0]],
    ['location:studio', before.venues[0].locationIds[1]],
  ]);
  const mapped = (value) =>
    typeof value === 'string'
      ? (replacements.get(value) ?? value)
      : Array.isArray(value)
        ? value.map(mapped)
        : value && typeof value === 'object'
          ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapped(v)]))
          : value;
  const master = MasterSchema.parse({
      ...mapped(f.master),
      registry: before,
      venues: before.venues,
      locations: before.locations,
    }),
    root = join(f.parent, 'm3-seed');
  await mkdir(join(root, 'data/runs'), { recursive: true });
  const bytes = Buffer.from(stableJson(master));
  await writeFile(join(root, 'data/master.json'), bytes);
  await writeFile(
    join(root, 'data/runs', sha256('m3-synthetic-history') + '.json'),
    'Explicit synthetic preserved history',
  );
  const store = memory();
  await saveCheckpoint({
    store,
    root,
    base: null,
    sourceCommit: commit,
    validateMaster: (b) => MasterSchema.parse(JSON.parse(b)),
  });
  const base = await readLatest(store);
  const contract = {
    ticket: 'BLE-248',
    kind: 'milestone-three-additions-v1',
    checkpointSequence: 1,
    checkpointId: base.manifest.checkpointId,
    manifestSha256: base.pointer.manifest.sha256,
    masterSha256: sha256(bytes),
    masterRevision: master.revision,
    oldRegistrySha256: registryHash(before),
    newRegistrySha256: registryHash(target),
    additionRegistrySha256: registryHash(addition),
    delta: registryDelta(before, target),
  };
  return { ...f, root, master, target, addition, store, base, contract, before };
}
test('fifteen-provider plan stays compatible/read-only; exact simulated activation apply preserves nonempty history and cold-restores old bytes', async (t) => {
  const f = await milestoneThreeFixture(t);
  assert(f.master.sourceOccurrences.length > 0 && f.master.runs.length > 0);
  const writes = f.store.writes;
  const plan = await migrate({
    ...f,
    root: join(f.parent, 'm3-plan'),
    mode: 'plan',
    sourceCommit: commit,
  });
  assert.equal(f.store.writes, writes);
  assert.equal(plan.eventChanges, 0);
  assert.equal(plan.registryDelta.length, 27);
  const applied = await migrate({
    ...f,
    root: join(f.parent, 'm3-apply'),
    mode: 'apply-reviewed',
    activeRegistry: f.target,
    reviewedMasterSha256: plan.plannedMasterSha256,
    sourceCommit: commit,
  });
  assert(applied.coldRestoreVerified);
  assert.equal(applied.backupSha256, f.contract.masterSha256);
  const next = JSON.parse(await readFile(join(f.parent, 'm3-apply-verified/data/master.json')));
  for (const key of Object.keys(f.master).filter(
    (k) => !['registry', 'venues', 'locations', 'revision'].includes(k),
  ))
    assert.equal(stableJson(next[key]), stableJson(f.master[key]), key);
  assert.equal(next.registry.providers.length, 15);
  assert.equal(next.revision, f.master.revision + 1);
});
test('premature fifteen-provider apply is refused before any store read or write', async (t) => {
  const f = await milestoneThreeFixture(t);
  let calls = 0;
  const store = {
    async get() {
      calls++;
      throw Error('Must not touch cloud');
    },
    async put() {
      calls++;
      throw Error('Must not touch cloud');
    },
  };
  await assert.rejects(
    migrate({
      ...f,
      store,
      activeRegistry: f.before,
      root: join(f.parent, 'premature'),
      mode: 'apply-reviewed',
      reviewedMasterSha256: 'a'.repeat(64),
      sourceCommit: commit,
    }),
    /activation must match/,
  );
  await assert.rejects(
    migrate({
      ...f,
      store,
      target: undefined,
      activeRegistry: f.before,
      root: join(f.parent, 'premature-default-target'),
      mode: 'apply-reviewed',
      reviewedMasterSha256: 'a'.repeat(64),
      sourceCommit: commit,
    }),
    /activation must match/,
  );
  assert.equal(calls, 0);
});
test('M3 admission cannot be rebound to arbitrary/changed/reordered additions or edited existing rows', async (t) => {
  const f = await milestoneThreeFixture(t),
    rebind = (target) => ({
      ...f.contract,
      newRegistrySha256: registryHash(target),
      delta: registryDelta(f.master.registry, target),
    });
  for (const collection of ['venues', 'locations', 'sources', 'providers']) {
    const changed = structuredClone(f.target);
    changed[collection][0].name = 'Unreviewed existing edit';
    assert.throws(() => proposedMaster(f.master, rebind(changed), changed), /differ from accepted/);
    const added = structuredClone(f.target);
    added[collection].at(-1).name = 'Unaccepted addition metadata';
    assert.throws(() => proposedMaster(f.master, rebind(added), added), /differ from accepted/);
    const reordered = structuredClone(f.target);
    reordered[collection].reverse();
    assert.throws(
      () => proposedMaster(f.master, rebind(reordered), reordered),
      /differ from accepted/,
    );
  }
  assert.throws(
    () => proposedMaster(f.master, { ...f.contract, ticket: 'BLE-999' }, f.target),
    /Unreviewed milestone-three/,
  );
  assert.throws(
    () =>
      proposedMaster(f.master, { ...f.contract, additionRegistrySha256: '0'.repeat(64) }, f.target),
    /Unreviewed milestone-three/,
  );
  const { kind, additionRegistrySha256, ...legacy } = f.contract;
  assert.throws(
    () => proposedMaster(f.master, legacy, f.target),
    /identity changed|must not invent/,
  );
});

test('committed BLE248 retains the verified authority and its exact reviewed fifteen-provider target', () => {
  const c = ble248;
  const before = historicalTen;
  const target = historicalFifteen;
  const addition = appendedRegistry(before, target);
  assert.equal(before.providers.length, 10);
  assert.equal(target.providers.length, 15);
  assert.equal(c.checkpointSequence, 11);
  assert.equal(c.masterRevision, 11);
  assert.equal(c.oldRegistrySha256, registryHash(before));
  assert.equal(c.newRegistrySha256, registryHash(target));
  assert.equal(c.additionRegistrySha256, registryHash(addition));
  assert.deepEqual(c.delta, registryDelta(before, target));
  assert.equal(c.delta.length, 27);
  assert(c.delta.every((d) => d.added));
  assert.deepEqual(
    c.delta.filter((d) => d.collection === 'providers').map((d) => d.id),
    [
      'provider:lido',
      'provider:privatclub',
      'provider:columbia-theater',
      'provider:bi-nuu',
      'provider:gretchen',
    ],
  );
  for (const collection of ['venues', 'locations', 'sources', 'providers'])
    assert.deepEqual(target[collection].slice(0, before[collection].length), before[collection]);
});

test('Lido locale v2 replaces only reviewed candidate version fields and refuses stale v1 target pins', async (t) => {
  function withLidoV1(target) {
    const legacy = structuredClone(target);
    legacy.sources.find((s) => s.id === 'source:lido-programme').adapterVersion =
      'lido-rails-listing-v1';
    legacy.providers.find((p) => p.id === 'provider:lido').coverageContractVersion =
      'lido-rails-listing-v1';
    return legacy;
  }
  assert.equal(
    registryHash(withLidoV1(historicalFifteen)),
    '20474587898f2d12e2647a4bafde96fb6cc4d83b3519df630989321699c35884',
  );
  const f = await milestoneThreeFixture(t),
    legacy = withLidoV1(f.target);
  assert.deepEqual(registryDelta(legacy, f.target), [
    {
      collection: 'sources',
      id: 'source:lido-programme',
      field: 'adapterVersion',
      before: 'lido-rails-listing-v1',
      after: 'lido-rails-listing-v2',
    },
    {
      collection: 'providers',
      id: 'provider:lido',
      field: 'coverageContractVersion',
      before: 'lido-rails-listing-v1',
      after: 'lido-rails-listing-v2',
    },
  ]);
  assert.equal(f.contract.delta.length, 27);
  assert.throws(
    () => proposedMaster(f.master, f.contract, legacy),
    /Configured target registry differs from review/,
  );
  const stale = {
    ...f.contract,
    newRegistrySha256: registryHash(legacy),
    additionRegistrySha256: '234014fa91011aca4c7cf482f92e868998a18a2565501074091dead3bf2643bf',
    delta: registryDelta(f.before, legacy),
  };
  assert.throws(
    () => proposedMaster(f.master, stale, legacy),
    /Unreviewed milestone-three provider additions/,
  );
});
