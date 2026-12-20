import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { defaultRegistry } from '../../apps/event-collector/dist/cli/config.js';
import { MasterSchema, stableJson } from '../../apps/event-collector/dist/storage/master.js';
import { report } from '../../apps/event-collector/tests/fixtures/storage-domain.ts';
import { reportPath } from '../collection/object-paths.mjs';
import {
  projectLegacyCutover,
  registryDelta,
  registryHash,
  reviewedRegistryChange,
} from './registry-delta.mjs';
import { migrateRegistryV2 } from './registry-migration-v2.mjs';
import { transitionCheckpointEncoding } from './encoding-transition.mjs';
import { runIsolatedEncodingOperator } from './isolated-encoding-operator.mjs';
import { runIsolatedR2EncodingOperator } from './isolated-encoding-r2.mjs';
import { PrivateStoreCompareAndSwapConflict } from './conflict.mjs';
import { immutableObjectCache } from './object-cache.mjs';
import {
  legacyObjectLatestKey,
  objectLatestKey,
  objectPointerReadLimit,
  readLatestObjects,
  restoreObjectPaths,
  saveObjectCheckpoint,
  TransferBudget,
} from './objects.mjs';
import { privateR2Store } from './r2.mjs';
import { limits, readLatest, sha256 } from './store.mjs';

const ticket = 'BLE-123';
const seedTime = '2026-11-25T12:00:00.000Z';
const referenceTime = '2026-11-26T12:00:00.000Z';
const limit = 32 * 1024 ** 2;
const capture = Buffer.from('preserved synthetic capture');
const capturePath = `.local/event-collector/captures/sha256/${sha256(capture)}`;
const ledgerPath = '.local/event-collector/budget-ledgers/synthetic.json';
const masterPath = 'data/master.json';
const git = (cwd, ...args) =>
  execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    .toString()
    .trim();

test('legacy acceptance stages a version-only projection at the incumbent registry slots', () => {
  const predecessor = structuredClone(report.registry);
  const offsiteId = 'location:fixture-offsite';
  predecessor.locations.push({
    ...predecessor.locations[0],
    id: offsiteId,
    venueId: null,
    parentLocationId: null,
  });
  predecessor.sources[0].servedLocationIds.push(offsiteId);
  const neighbor = (prefix) =>
    JSON.parse(
      JSON.stringify(predecessor).replace(/(venue|location|provider|source):/g, `$1:${prefix}-`),
    );
  const left = neighbor('left');
  const right = neighbor('right');
  const before = { schemaVersion: 1 };
  for (const key of ['venues', 'locations', 'sources', 'providers'])
    before[key] = [...left[key], ...predecessor[key], ...right[key]];

  const candidate = structuredClone(predecessor);
  candidate.providers[0].coverageContractVersion = 'generated-v1';
  candidate.sources[0].adapterVersion = 'generated-hash';
  const projected = projectLegacyCutover(before, candidate, 'provider:fixture');
  assert.deepEqual(projected.predecessor, predecessor);
  const expected = structuredClone(before);
  expected.providers[1].coverageContractVersion = 'generated-v1';
  expected.sources[1].adapterVersion = 'generated-hash';
  assert.deepEqual(projected.after, expected);
  assert.equal(projected.registry.oldRegistrySha256, registryHash(before));
  assert.equal(projected.registry.newRegistrySha256, registryHash(expected));
  assert.equal(projectLegacyCutover(before, candidate, 'provider:left-fixture'), null);
  const shared = structuredClone(before);
  shared.sources[0].servedLocationIds.push(offsiteId);
  assert.equal(projectLegacyCutover(shared, candidate, 'provider:fixture'), null);
  candidate.sources[0].maxRequests -= 1;
  assert.equal(projectLegacyCutover(before, candidate, 'provider:fixture'), null);
});

test('automatic registry adoption requires a forward chain and an exact owned predecessor', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'reviewed-successor-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const root = pathToFileURL(directory + '/');
  const policy = new URL('scripts/model-policy/venues/', root);
  await mkdir(policy, { recursive: true });
  const transitions = [];
  const catalog = [];
  const graphs = [];
  const helperClosureHash = 'a'.repeat(64);
  const providerId = 'provider:fixture';
  for (const n of [1, 2, 3]) {
    const version = `fixture-v${n}`;
    const promotionHash = String(n).repeat(64);
    const registry = structuredClone(report.registry);
    registry.providers[0].coverageContractVersion = version;
    registry.sources[0].adapterVersion = version;
    const bundle = { providerId, registry, slug: 'fixture', version };
    const bundleHash = sha256(JSON.stringify(JSON.parse(stableJson(bundle))));
    const replacesPromotionHash = catalog.at(-1)?.promotionHash;
    transitions.push({
      origin: 'agent',
      packages: [{ slug: 'fixture', version, bundleHash, promotionHash, replacesPromotionHash }],
    });
    catalog.push({ slug: 'fixture', version, providerId, promotionHash, active: n === 3 });
    const path = new URL(`apps/event-collector/dist/generated-venues/fixture/${version}/`, root);
    await mkdir(path, { recursive: true });
    await writeFile(new URL('bundle.json', path), JSON.stringify(bundle));
    await writeFile(
      new URL('installation.json', path),
      JSON.stringify({ bundleHash, promotionHash, helperClosureHash }),
    );
    const projected = structuredClone(registry);
    projected.sources[0].adapterVersion = sha256(
      `["provider:fixture","${version}","${helperClosureHash}"]`,
    );
    graphs.push(projected);
  }
  const policyFile = new URL('fixture.json', policy);
  const writePolicy = () =>
    writeFile(policyFile, JSON.stringify({ schemaVersion: 2, transitions }));
  await writePolicy();

  const [first, middle, latest] = graphs;
  for (const [fromIndex, before] of [first, middle].entries()) {
    const result = await reviewedRegistryChange(before, latest, catalog, root);
    assert.deepEqual(result, {
      providerIds: [providerId],
      rowCounts: { venues: 0, locations: 0, sources: 0, providers: 0 },
      oldRegistrySha256: registryHash(before),
      newRegistrySha256: registryHash(latest),
      successors: [
        {
          providerId,
          fromPromotionHash: catalog[fromIndex].promotionHash,
          toPromotionHash: catalog[2].promotionHash,
        },
      ],
    });
  }
  const staleCatalog = [catalog[0], { ...catalog[1], active: true }];
  assert.equal(await reviewedRegistryChange(latest, middle, staleCatalog, root), null);
  const mismatched = structuredClone(first);
  mismatched.sources[0].adapterVersion = middle.sources[0].adapterVersion;
  assert.equal(await reviewedRegistryChange(mismatched, latest, catalog, root), null);
  const altered = structuredClone(latest);
  altered.sources[0].maxRequests++;
  assert.equal(await reviewedRegistryChange(first, altered, catalog, root), null);

  const addition = JSON.parse(
    JSON.stringify(report.registry).replace(
      /(venue|location|provider|source):([\w-]+)/g,
      '$1:new-$2',
    ),
  );
  const mixed = { ...latest };
  for (const key of ['venues', 'locations', 'sources', 'providers'])
    mixed[key] = [...latest[key], ...addition[key]];
  const mixedCatalog = [...catalog, { active: true, providerId: 'provider:new-fixture' }];
  const combined = await reviewedRegistryChange(first, mixed, mixedCatalog, root);
  assert.deepEqual(combined?.providerIds, ['provider:new-fixture', providerId]);
  assert.deepEqual(combined.rowCounts, { venues: 1, locations: 2, sources: 1, providers: 1 });
  assert.equal(await reviewedRegistryChange(first, mixed, catalog, root), null);

  delete transitions[2].packages[0].replacesPromotionHash;
  await writePolicy();
  assert.equal(await reviewedRegistryChange(first, latest, catalog, root), null);
});

function memoryStore() {
  let version = 0;
  const blobs = new Map();
  const reads = [];
  const writes = [];
  const heads = [];
  return {
    blobs,
    reads,
    writes,
    heads,
    async get(key, maxBytes) {
      reads.push(key);
      const blob = blobs.get(key) ?? null;
      assert.ok(!blob || blob.bytes.length <= maxBytes);
      return blob;
    },
    async head(key) {
      heads.push(key);
      const bytes = blobs.get(key)?.bytes;
      return bytes ? { size: bytes.length } : null;
    },
    async put(key, bytes, etag) {
      await this.beforePut?.(key);
      assert.equal(blobs.get(key)?.etag ?? null, etag, 'CAS conflict');
      blobs.set(key, { bytes: Buffer.from(bytes), etag: `"${++version}"` });
      writes.push(key);
    },
    async usedBytes() {
      return [...blobs.values()].reduce((sum, blob) => sum + blob.bytes.length, 0);
    },
    async usedBytesWithRescanHeadroom() {
      return this.usedBytes();
    },
    async inventory() {
      return [...blobs].map(([key, { bytes }]) => ({
        key,
        size: bytes.length,
        uploadedAt: seedTime,
      }));
    },
  };
}

async function fixture(
  t,
  {
    withMonarch = false,
    largeCheckpoint = false,
    compressManifest = false,
    scheduled = false,
  } = {},
) {
  const parent = await mkdtemp(join(tmpdir(), 'registry-v2-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const cwd = join(parent, 'repository');
  const directory = join(cwd, 'scripts/checkpoints/migrations/v2');
  await mkdir(directory, { recursive: true });
  git(cwd, 'init', '-q');
  git(cwd, 'config', 'user.name', 'Synthetic Fixture');
  git(cwd, 'config', 'user.email', 'fixture@example.test');
  git(cwd, 'config', 'commit.gpgsign', 'false');
  // Executing this reviewed-but-inactive source would fail even the positive control.
  await writeFile(join(cwd, 'inactive.mjs'), 'throw Error("Candidate source executed");\n');
  git(cwd, 'add', 'inactive.mjs');
  git(cwd, 'commit', '-qm', 'Accepted inactive code');
  const targetCodeCommit = git(cwd, 'rev-parse', 'HEAD');
  const input = JSON.parse(
    await readFile(
      new URL(
        '../../apps/event-collector/acceptance/fixtures/recovery-drill.json',
        import.meta.url,
      ),
    ),
  );
  if (withMonarch) {
    addGeneratedGraph(input.master.registry, 'monarch');
    input.master.venues = input.master.registry.venues;
    input.master.locations = input.master.registry.locations;
  }
  if (largeCheckpoint) {
    // Deterministic high-entropy fixture data yields an approximately 6.6 MB gzip master.
    input.master.sourceOccurrences[0].facts.description = createHash('shake256', {
      outputLength: 6_500_000,
    })
      .update('registry transfer test')
      .digest('base64');
  }
  if (scheduled) {
    const registry = await defaultRegistry();
    Object.assign(input.master, {
      registry,
      venues: registry.venues,
      locations: registry.locations,
      sourceOccurrences: [],
      occurrences: [],
      revisions: [],
      runs: [],
    });
  }
  const master = MasterSchema.parse({ ...input.master, revision: 7 });
  const target = structuredClone(master.registry);
  const source = target.sources[0];
  const provider = target.providers[0];
  const delta = [
    {
      collection: 'sources',
      id: source.id,
      field: 'adapterVersion',
      before: source.adapterVersion,
      after: 'fixture-v2',
    },
    {
      collection: 'providers',
      id: provider.id,
      field: 'coverageContractVersion',
      before: provider.coverageContractVersion,
      after: 'fixture-v2',
    },
  ];
  source.adapterVersion = 'fixture-v2';
  provider.coverageContractVersion = 'fixture-v2';
  const review = {
    schemaVersion: 1,
    ticket,
    targetCodeCommit,
    target,
    delta,
    oldRegistrySha256: registryHash(master.registry),
    newRegistrySha256: registryHash(target),
  };
  async function commitReview(contract) {
    const bytes = stableJson(contract);
    await writeFile(join(directory, `${ticket}.json`), bytes);
    git(cwd, 'add', 'scripts');
    git(cwd, 'commit', '--allow-empty', '-qm', 'Registry review');
    return { operatorCommit: git(cwd, 'rev-parse', 'HEAD'), reviewSha256: sha256(bytes) };
  }
  const pins = await commitReview(review);
  const store = memoryStore();
  const seed = join(parent, 'seed');
  const detailedPath = reportPath(input.detailed.collection.runId);
  for (const [path, data] of [
    [masterPath, stableJson(master)],
    [detailedPath, stableJson(input.detailed)],
    [capturePath, capture],
    [ledgerPath, '{}'],
  ]) {
    await mkdir(dirname(join(seed, path)), { recursive: true });
    await writeFile(join(seed, path), data);
  }
  const validateMaster = (bytes) => MasterSchema.parse(JSON.parse(bytes));
  await saveObjectCheckpoint({
    store,
    root: seed,
    base: null,
    bootstrap: true,
    sourceCommit: targetCodeCommit,
    validateMaster,
    now: seedTime,
    budget: new TransferBudget(limit),
    compressManifest,
  });
  if (largeCheckpoint) {
    // Grow the authenticated inventory without materializing thousands of files.
    const { pointer, manifest } = await readLatestObjects(store, {
      budget: new TransferBudget(limit),
    });
    const ledger = manifest.files.find(({ path }) => path === ledgerPath);
    for (let i = 0; i < 21_240; i++) {
      manifest.files.push({
        ...ledger,
        path: `.local/event-collector/budget-ledgers/${String(i).padStart(10, '0')}.json`,
      });
    }
    manifest.files.sort((a, b) => a.path.localeCompare(b.path));
    const bytes = Buffer.from(JSON.stringify(manifest) + '\n');
    const digest = sha256(bytes);
    const key = pointer.manifest.key.replace(pointer.manifest.sha256, digest);
    await store.put(key, bytes, null);
    pointer.manifest = { key, sha256: digest, size: bytes.length };
    await store.put(
      objectLatestKey,
      Buffer.from(JSON.stringify(pointer) + '\n'),
      store.blobs.get(objectLatestKey).etag,
    );
  }
  const base = await readLatestObjects(store, { budget: new TransferBudget(limit) });
  const authority = {
    manifestSha256: base.pointer.manifest.sha256,
    masterSha256: sha256(stableJson(master)),
    masterRevision: 7,
  };
  let count = 0;
  const migrate = (overrides) =>
    migrateRegistryV2({
      cwd,
      store,
      root: join(parent, `migration-${++count}`),
      ticket,
      ...pins,
      authority,
      referenceTime,
      mode: 'plan',
      budget: new TransferBudget(limit),
      ...overrides,
    });
  store.reads.length = 0;
  store.writes.length = 0;
  return {
    base,
    store,
    master,
    review,
    pins,
    authority,
    cwd,
    parent,
    seed,
    migrate,
    detailedPath,
    commitReview,
    validateMaster,
  };
}

async function encodingFixture(t, { historical = false, ...options } = {}) {
  const f = await fixture(t, options);
  let base = f.base;
  if (historical) {
    await saveObjectCheckpoint({
      store: f.store,
      root: f.seed,
      base,
      sourceCommit: f.pins.operatorCommit,
      now: seedTime,
      validateMaster: f.validateMaster,
      budget: new TransferBudget(limit),
      indexRecovery: true,
    });
    base = await readLatestObjects(f.store, { budget: new TransferBudget(limit) });
  }
  const authority = {
    manifestSha256: base.pointer.manifest.sha256,
    etagSha256: sha256(base.etag),
    masterSha256: f.authority.masterSha256,
    registrySha256: registryHash(f.master.registry),
  };
  f.store.reads.length = 0;
  f.store.writes.length = 0;
  const transition = (name, options = {}) =>
    transitionCheckpointEncoding({
      store: f.store,
      root: join(f.parent, name),
      mode: 'plan',
      operatorCommit: f.pins.operatorCommit,
      referenceTime,
      authority,
      writerWindowSha256: sha256('synthetic writer window'),
      loadScheduledRegistry: async () => f.master.registry,
      ...options,
    });
  const apply = (plan, options = {}) =>
    transition('apply', {
      mode: 'apply',
      reviewedPlanSha256: plan.planSha256,
      writerWindowConfirmed: true,
      ...options,
    });
  return { ...f, base, authority, transition, apply };
}

async function isolatedEncodingFixture(t, options) {
  const f = await encodingFixture(t, options);
  git(f.cwd, 'update-ref', 'refs/remotes/origin/main', f.pins.operatorCommit);
  const scratchParent = join(f.parent, 'scratch');
  await mkdir(scratchParent, { mode: 0o700 });
  const window = {
    opensAt: '2026-11-26T11:00:00.000Z',
    expiresAt: '2026-11-26T13:00:00.000Z',
    exclusionSha256: sha256('synthetic writer exclusion evidence'),
  };
  let clock = Date.parse('2026-11-26T12:10:00.000Z');
  const run = (input) =>
    runIsolatedEncodingOperator({
      cwd: f.cwd,
      mode: 'plan',
      operatorCommit: f.pins.operatorCommit,
      referenceTime,
      window,
      authority: f.authority,
      scratchParent,
      store: f.store,
      loadScheduledRegistry: async () => f.master.registry,
      now: () => clock,
      ...input,
    });
  const approve = ({ planSha256 }) => ({
    planSha256,
    approvedAt: '2026-11-26T12:15:00.000Z',
  });
  const oldPointer = await f.store.get(objectLatestKey, objectPointerReadLimit);
  f.store.reads.length = 0;
  return {
    ...f,
    clockAt: (time) => (clock = Date.parse(time)),
    scratchParent,
    window,
    run,
    approve,
    oldPointer,
    current: () => f.store.get(objectLatestKey, objectPointerReadLimit),
  };
}

test('isolated R2 encoding plan uses only the explicitly supplied temporary credential', async (t) => {
  const f = await isolatedEncodingFixture(t, { scheduled: true });
  t.mock.method(Date, 'now', () => Date.parse('2026-11-26T12:20:00.000Z'));
  const connection = {
    accountId: 'a'.repeat(32),
    bucket: 'synthetic-session-bucket',
    accessKeyId: 'offline-temp-id',
    secretAccessKey: 'offline-temp-key',
    sessionToken: 'offline-session-token+/=',
  };
  const requests = [];
  let denied = false;
  const response = (statusCode, bytes, etag) => ({
    response: {
      statusCode,
      headers: { 'content-length': String(bytes.length), ...(etag && { etag }) },
      body: Readable.from([bytes]),
    },
  });
  const requestHandler = {
    async handle({ method, path, query, headers }) {
      const list = query['list-type'] === '2';
      requests.push({ method, list, headers });
      if (denied)
        return response(
          403,
          Buffer.from(
            `<Error><Code>AccessDenied</Code><Message>${connection.sessionToken}</Message></Error>`,
          ),
        );
      if (list) {
        const entries = [...f.store.blobs].map(
          ([key, { bytes }]) =>
            `<Contents><Key>${key}</Key><Size>${bytes.length}</Size><LastModified>${seedTime}</LastModified></Contents>`,
        );
        return response(
          200,
          Buffer.from(
            `<ListBucketResult><IsTruncated>false</IsTruncated>${entries.join('')}</ListBucketResult>`,
          ),
        );
      }
      const key = decodeURIComponent(path.slice(`/${connection.bucket}/`.length));
      const { bytes, etag } = f.store.blobs.get(key);
      return response(200, bytes, etag);
    },
    destroy() {},
  };
  const run = (input) =>
    runIsolatedR2EncodingOperator(
      {
        connection,
        mode: 'plan',
        cwd: f.cwd,
        operatorCommit: f.pins.operatorCommit,
        referenceTime,
        window: f.window,
        scratchParent: f.scratchParent,
        authority: f.authority,
        ...input,
      },
      { requestHandler },
    );
  const noCredential = /offline-temp-|offline-session-token/;
  const plan = await run();
  assert.equal(plan.stage, 'planned');
  assert.doesNotMatch(JSON.stringify(plan), noCredential);
  assert.deepEqual(
    requests.map(({ method }) => method),
    Array(5).fill('GET'),
  );
  assert.deepEqual(
    requests.map(({ list }) => list),
    [false, false, false, true, false],
  );
  for (const { headers } of requests.splice(0)) {
    assert.match(headers.authorization, /Credential=offline-temp-id\//);
    assert.equal(headers['x-amz-security-token'], connection.sessionToken);
    assert.match(headers.authorization, /SignedHeaders=[^,]*\bx-amz-security-token\b/);
  }

  const invalid = /stopped at connection \(CAS not-attempted\)/;
  for (const sessionToken of [undefined, null, 0, '', ' ', 'token\n'])
    await assert.rejects(run({ connection: { ...connection, sessionToken } }), invalid);
  await assert.rejects(run({ mode: 'apply', approval: f.approve(plan) }), invalid);
  assert.deepEqual(requests, []);

  denied = true;
  await assert.rejects(run(), (error) => {
    assert.doesNotMatch(error.message + JSON.stringify(error), noCredential);
    assert.equal(error.cause, undefined);
    assert.equal(error.evidence.cas, 'not-attempted');
    return true;
  });
  assert.deepEqual(
    requests.map(({ method, list }) => [method, list]),
    [['GET', false]],
  );
  assert.deepEqual(await readdir(f.scratchParent), []);
});

test('isolated encoding rejects stale, historical, mismatched and dirty checkout pins before storage', async (t) => {
  const f = await isolatedEncodingFixture(t);
  const head = f.pins.operatorCommit;
  const older = git(f.cwd, 'rev-parse', 'HEAD^');
  const denied = { evidence: { stage: 'checkout', cas: 'not-attempted' } };
  await assert.rejects(f.run({ operatorCommit: older }), denied);
  await assert.rejects(f.run({ operatorCommit: 'a'.repeat(40) }), denied);
  git(f.cwd, 'checkout', '-q', '--detach', older);
  await assert.rejects(f.run({ operatorCommit: older }), denied);
  git(f.cwd, 'checkout', '-q', '--detach', head);
  await writeFile(join(f.cwd, 'untracked.mjs'), '// dirty');
  await assert.rejects(f.run(), denied);
  assert.deepEqual(f.store.reads, []);
  assert.deepEqual(f.store.writes, []);
  assert.deepEqual(await readdir(f.scratchParent), []);
});

test('isolated encoding plans read-only and requires separate exact in-window approval', async (t) => {
  const f = await isolatedEncodingFixture(t);
  const closed = { evidence: { stage: 'window', cas: 'not-attempted' } };
  await assert.rejects(f.run({ window: undefined }), closed);
  f.clockAt(f.window.expiresAt);
  await assert.rejects(f.run(), closed);
  assert.deepEqual(f.store.reads, []);
  f.clockAt('2026-11-26T12:10:00.000Z');
  const plan = await f.run();
  assert.equal(plan.stage, 'planned');
  const approval = f.approve(plan);
  const unapproved = { evidence: { stage: 'approval', cas: 'not-attempted' } };
  await assert.rejects(f.run({ mode: 'apply' }), unapproved);
  await assert.rejects(f.run({ mode: 'apply', approval }), unapproved, 'approval is in the future');
  f.clockAt('2026-11-26T12:20:00.000Z');
  const stale = /stopped at review \(CAS not-attempted\)/;
  await assert.rejects(
    f.run({ mode: 'apply', approval: { ...approval, planSha256: 'b'.repeat(64) } }),
    stale,
  );
  await assert.rejects(
    f.run({ mode: 'apply', approval, referenceTime: '2026-11-26T12:00:01.000Z' }),
    stale,
  );
  await assert.rejects(
    f.run({
      mode: 'apply',
      approval,
      window: { ...f.window, expiresAt: '2026-11-26T13:01:00.000Z' },
    }),
    stale,
  );
  f.clockAt(f.window.expiresAt);
  await assert.rejects(f.run({ mode: 'apply', approval }), closed);
  assert.deepEqual(await f.current(), f.oldPointer);
  assert.deepEqual(f.store.writes, []);
  assert.deepEqual(await readdir(f.scratchParent), []);

  f.clockAt('2026-11-26T12:20:00.000Z');
  const applied = await f.run({ mode: 'apply', approval });
  assert.equal(applied.stage, 'verified');
  assert.equal(applied.cas, 'committed');
  assert.equal(applied.planSha256, plan.planSha256);
  const latest = await readLatestObjects(f.store, { budget: new TransferBudget(limit) });
  assert.match(latest.pointer.manifest.key, /\.json\.gz$/);
  assert.deepEqual(latest.manifest.files, f.base.manifest.files);
  assert.deepEqual(latest.manifest.retained[0].manifest, f.base.pointer.manifest);
  assert.deepEqual(f.store.writes, [latest.pointer.manifest.key, objectLatestKey]);
  assert.deepEqual(await readdir(f.scratchParent), []);
  t.diagnostic(
    `control: plan=${applied.planSha256}; CAS=${applied.cas}; ETag ${f.oldPointer.etag} -> ${latest.etag}`,
  );
});

test('isolated encoding expiry after immutable upload leaves old checkpoint current', async (t) => {
  const f = await isolatedEncodingFixture(t);
  const plan = await f.run();
  const approval = f.approve(plan);
  f.clockAt('2026-11-26T12:20:00.000Z');
  const target = plan.plan.result.descriptor;
  const put = f.store.put.bind(f.store);
  f.store.put = async (key, bytes, etag) => {
    await put(key, bytes, etag);
    if (key === target.key) f.clockAt(f.window.expiresAt);
  };
  await assert.rejects(f.run({ mode: 'apply', approval }), (error) => {
    assert.equal(error.evidence.stage, 'write-window');
    assert.equal(error.evidence.blockedWrite, 'pointer-cas');
    assert.equal(error.evidence.cas, 'not-attempted');
    assert.equal(error.evidence.planSha256, plan.planSha256);
    return true;
  });
  assert.deepEqual(f.store.writes, [target.key]);
  assert.equal(sha256(f.store.blobs.get(target.key).bytes), target.wireSha256);
  const current = await f.current();
  assert.deepEqual(current, f.oldPointer);
  assert.deepEqual(await readdir(f.scratchParent), []);
  t.diagnostic(
    `expired at ${f.window.expiresAt} after immutable upload (wire SHA-256 ${target.wireSha256}); pointer writes=0; ETag ${current.etag}; pointer SHA-256 ${sha256(current.bytes)}`,
  );
});

test('isolated encoding does not retry or rewind when pointer CAS response is lost', async (t) => {
  const f = await isolatedEncodingFixture(t);
  const plan = await f.run();
  f.clockAt('2026-11-26T12:20:00.000Z');
  const put = f.store.put.bind(f.store);
  const attempted = [];
  f.store.put = async (key, bytes, etag) => {
    attempted.push(key);
    await put(key, bytes, etag);
    if (key === objectLatestKey) throw Error('sensitive synthetic storage response');
  };
  await assert.rejects(f.run({ mode: 'apply', approval: f.approve(plan) }), (error) => {
    assert.equal(error.message, 'Isolated encoding operator stopped at pointer-cas (CAS unknown)');
    assert.equal(error.cause, undefined);
    assert.deepEqual(Object.keys(error.evidence).sort(), [
      'cas',
      'planSha256',
      'stage',
      'transfer',
    ]);
    return true;
  });
  const target = plan.plan.result.descriptor;
  assert.deepEqual(attempted, [target.key, objectLatestKey]);
  const current = await readLatestObjects(f.store, { budget: new TransferBudget(limit) });
  assert.notEqual(current.etag, f.oldPointer.etag);
  assert.deepEqual(current.pointer.manifest, target);
  assert.deepEqual(current.manifest.retained[0].manifest, f.base.pointer.manifest);
  assert.deepEqual(await readdir(f.scratchParent), []);
  t.diagnostic(
    `lost CAS response: reported unknown; pointer attempts=1; cold read found ${target.sha256} at ETag ${current.etag}`,
  );
});

test('isolated R2 encoding signs explicit requests and bounds writes across apply outcomes', async (t) => {
  for (const outcome of ['committed', 'expired', 'lost-response']) {
    await t.test(outcome, async (t) => {
      const f = await isolatedEncodingFixture(t, { scheduled: true });
      const blobs = f.store.blobs;
      blobs.set('unrelated/receipt', { bytes: Buffer.alloc(137) });
      const usedBytes = await f.store.usedBytes();
      let clock = Date.parse('2026-11-26T12:20:00.000Z');
      t.mock.method(Date, 'now', () => clock);
      const connection = {
        accountId: 'a'.repeat(32),
        bucket: 'synthetic-encoding-bucket',
        accessKeyId: 'offline-synthetic-id',
        secretAccessKey: 'offline-synthetic-secret',
      };
      const requests = [];
      const response = (statusCode, bytes = Buffer.alloc(0), headers = {}) => ({
        response: {
          statusCode,
          headers: { 'content-length': String(bytes.length), ...headers },
          body: Readable.from([bytes]),
        },
      });
      async function run(input = {}) {
        const { connection: target = connection } = input;
        let destroyed = 0;
        const requestHandler = {
          async handle({ method, hostname, path, headers, body, query }) {
            const prefix = `/${target.bucket}`;
            assert.equal(hostname, `${target.accountId}.eu.r2.cloudflarestorage.com`);
            assert.match(headers.authorization, /Credential=offline-synthetic-id\//);
            assert.ok(path.startsWith(`${prefix}/`), 'path-style access stays in the named bucket');
            const key = decodeURIComponent(path.slice(prefix.length + 1));
            const blob = blobs.get(key);
            if (method === 'GET' && query['list-type'] === '2') {
              requests.push(['LIST']);
              const entries = [...blobs].map(
                ([name, { bytes }]) =>
                  `<Contents><Key>${name}</Key><Size>${bytes.length}</Size><LastModified>${seedTime}</LastModified></Contents>`,
              );
              return response(
                200,
                Buffer.from(
                  `<ListBucketResult><IsTruncated>false</IsTruncated><KeyCount>${entries.length}</KeyCount>${entries.join('')}</ListBucketResult>`,
                ),
              );
            }
            if (method === 'GET') {
              requests.push(['GET', key]);
              return blob
                ? response(200, blob.bytes, { etag: blob.etag })
                : response(404, Buffer.from('<Error><Code>NoSuchKey</Code></Error>'));
            }
            requests.push([method, key, headers['if-none-match'], headers['if-match']]);
            assert.equal(method, 'PUT');
            assert.equal(blob ? headers['if-match'] : headers['if-none-match'], blob?.etag ?? '*');
            blobs.set(key, { bytes: Buffer.from(body), etag: `"${sha256(body)}"` });
            if (outcome === 'expired' && key !== objectLatestKey)
              clock = Date.parse(f.window.expiresAt);
            if (outcome === 'lost-response' && key === objectLatestKey)
              throw Object.assign(Error('private backend detail'), { code: 'ECONNRESET' });
            return response(200);
          },
          destroy() {
            destroyed++;
          },
        };
        try {
          return await runIsolatedR2EncodingOperator(
            {
              connection,
              cwd: f.cwd,
              operatorCommit: f.pins.operatorCommit,
              referenceTime,
              window: f.window,
              scratchParent: f.scratchParent,
              authority: f.authority,
              mode: 'plan',
              ...input,
            },
            { requestHandler },
          );
        } finally {
          assert.equal(destroyed, input.connection === null ? 0 : 1);
          assert.deepEqual(await readdir(f.scratchParent), []);
        }
      }

      const plan = await run();
      assert.equal(plan.stage, 'planned');
      assert.deepEqual(plan.r2Usage.operations, { get: 4, head: 0, put: 0, list: 1, delete: 0 });
      assert.equal(plan.quota.usedBytes, usedBytes);
      assert.deepEqual(
        requests.map(([method]) => method),
        ['GET', 'GET', 'GET', 'LIST', 'GET'],
      );
      const target = plan.plan.result.descriptor;
      const approval = f.approve(plan);
      const apply = { mode: 'apply', approval };
      requests.length = 0;
      if (outcome === 'committed') {
        await assert.rejects(run({ connection: null }), {
          evidence: {
            stage: 'connection',
            cas: 'not-attempted',
            quota: { limitBytes: limits.store },
          },
        });
        await assert.rejects(
          run({ ...apply, approval: { ...approval, planSha256: 'a'.repeat(63) } }),
          /stopped at approval/,
        );
        assert.deepEqual(requests, []);
        await assert.rejects(
          run({ ...apply, connection: { ...connection, bucket: 'another-synthetic-bucket' } }),
          /stopped at review/,
        );
        assert.ok(requests.every(([method]) => method === 'GET'));
        requests.length = 0;
      }
      let evidence;
      if (outcome === 'committed') {
        evidence = await run(apply);
        assert.equal(evidence.stage, 'verified');
        assert.equal(evidence.cas, 'committed');
      } else {
        await assert.rejects(run(apply), (error) => {
          assert.equal(error.cause, undefined);
          assert.doesNotMatch(
            JSON.stringify(error) + error.message,
            /private backend detail|offline-synthetic|synthetic-encoding-bucket/,
          );
          evidence = error.evidence;
          assert.equal(evidence.stage, outcome === 'expired' ? 'write-window' : 'pointer-cas');
          assert.equal(evidence.cas, outcome === 'expired' ? 'not-attempted' : 'unknown');
          return true;
        });
      }
      const expected = [['PUT', target.key, '*', undefined]];
      if (outcome !== 'expired')
        expected.push(['PUT', objectLatestKey, undefined, f.oldPointer.etag]);
      assert.deepEqual(
        requests.filter(([method]) => method !== 'GET' && method !== 'LIST'),
        expected,
      );
      assert.equal(evidence.planSha256, plan.planSha256);
      assert.equal(evidence.r2Usage.operations.put, expected.length);
      assert.equal(evidence.quota.usedBytes, usedBytes);
      assert.equal(sha256(blobs.get(target.key).bytes), target.wireSha256);
      const current = await f.current();
      if (outcome === 'expired') assert.deepEqual(current, f.oldPointer);
      else assert.deepEqual(JSON.parse(current.bytes).manifest, target);
      t.diagnostic(`${evidence.stage}, CAS ${evidence.cas}, ${expected.length} conditional PUTs`);
    });
  }
});

function mockEncodingR2(blobs, { readOnly = false, priorFailures = 0, coldPageSize = 2 } = {}) {
  const requests = [];
  let committed = false;
  const serviceError = (httpStatusCode) =>
    Object.assign(Error(), { $metadata: { httpStatusCode } });
  const store = privateR2Store({
    bucket: 'synthetic',
    readOnly,
    client: {
      async send({ constructor: { name }, input }) {
        requests.push([name, input.Key]);
        const blob = blobs.get(input.Key);
        switch (name) {
          case 'GetObjectCommand':
            if (!blob) throw serviceError(404);
            return {
              ETag: blob.etag,
              ContentLength: blob.bytes.length,
              Body: Readable.from([blob.bytes]),
            };
          case 'ListObjectsV2Command': {
            if (priorFailures > 0) {
              priorFailures--;
              throw serviceError(503);
            }
            const start = Number(input.ContinuationToken ?? 0);
            const end = start + (committed ? coldPageSize : 2);
            const IsTruncated = end < blobs.size;
            return {
              IsTruncated,
              ...(IsTruncated && { NextContinuationToken: String(end) }),
              Contents: [...blobs.keys()]
                .sort()
                .slice(start, end)
                .map((key) => ({
                  Key: key,
                  Size: blobs.get(key).bytes.length,
                  LastModified: new Date(seedTime),
                })),
            };
          }
          case 'PutObjectCommand': {
            if (blob ? input.IfMatch !== blob.etag : input.IfNoneMatch !== '*')
              throw serviceError(412);
            blobs.set(input.Key, { bytes: input.Body, etag: `"${sha256(input.Body)}"` });
            if (input.Key === objectLatestKey) committed = true;
            return {};
          }
          default:
            assert.fail(name);
        }
      },
    },
  });
  return { store, requests };
}

test('read-only R2 plan captures exact authority with one manifest GET and rechecks latest', async (t) => {
  const f = await encodingFixture(t);
  const blobs = f.store.blobs;
  blobs.set('unrelated/receipt', { bytes: Buffer.alloc(137) });
  const { store, requests } = mockEncodingR2(blobs, { readOnly: true });
  const result = await f.transition('readonly-plan', { authority: undefined, store });
  assert.equal(result.stage, 'planned');
  const { manifestSha256, ...pins } = f.authority;
  assert.deepEqual(result.plan.authority, { descriptor: f.base.pointer.manifest, ...pins });
  assert.equal(result.plan.authority.descriptor.sha256, manifestSha256);
  assert.equal(result.storeUsedBytes, await f.store.usedBytes());
  const masterKey = f.base.manifest.files.find(({ path }) => path === masterPath).object.key;
  assert.deepEqual(
    requests.filter(([name]) => name === 'GetObjectCommand').map(([, key]) => key),
    [objectLatestKey, f.base.pointer.manifest.key, masterKey, objectLatestKey],
  );
  assert.equal(store.usage().operations.put + store.usage().operations.delete, 0);

  const { store: next, requests: driftRequests } = mockEncodingR2(blobs, { readOnly: true });
  await assert.rejects(
    f.transition('drifted-plan', {
      authority: undefined,
      store: {
        get: next.get,
        async usedBytesWithRescanHeadroom() {
          const used = await next.usedBytesWithRescanHeadroom();
          blobs.get(objectLatestKey).etag = '"changed-revision"';
          return used;
        },
      },
    }),
    /at authority-recheck \(CAS not-attempted\)/,
  );
  assert.equal(driftRequests.filter(([, key]) => key === f.base.pointer.manifest.key).length, 1);
});

test('R2 transition shares its hard LIST cap across quota and cold GC', async (t) => {
  for (const [scenario, rows, priorFailures, coldPageSize, attempts, stage, cas] of [
    ['exactly 100 attempts', 98, 1, 2, 100, 'verified', 'committed'],
    ['reserve for one new row', 100, 0, 2, 50, 'save', 'not-attempted'],
    ['count prior failed attempts', 98, 2, 2, 51, 'save', 'not-attempted'],
    ['later scan needs more pages', 98, 1, 1, 100, 'cold-gc-plan', 'committed'],
  ])
    await t.test(scenario, async (t) => {
      const f = await encodingFixture(t);
      const blobs = f.store.blobs;
      while (blobs.size < 98) blobs.set(`other/${blobs.size}`, { bytes: Buffer.alloc(1) });
      const reader = mockEncodingR2(blobs, { readOnly: true }).store;
      const plan = await f.transition('plan', { authority: undefined, store: reader });
      while (blobs.size < rows) blobs.set(`other/${blobs.size}`, { bytes: Buffer.alloc(1) });
      const { store, requests } = mockEncodingR2(blobs, { priorFailures, coldPageSize });
      for (let i = 0; i < priorFailures; i++)
        await assert.rejects(store.usedBytes(), /Private R2 inventory failed/);

      const { authority } = plan.plan;
      const options = {
        store,
        authority: { ...authority, manifestSha256: authority.descriptor.sha256 },
      };
      const target = plan.plan.result.descriptor.key;
      const committed = cas === 'committed';
      if (stage === 'verified') {
        const result = await f.apply(plan, options);
        assert.equal(result.stage, stage);
        assert.equal(result.cas, cas);
      } else {
        await assert.rejects(f.apply(plan, options), (error) => {
          assert.equal(error.evidence.stage, stage);
          assert.equal(error.evidence.cas, cas);
          assert.deepEqual(error.evidence.proposed, plan.plan.result.descriptor);
          assert.match(
            error.cause.message,
            committed ? /r2-list-budget-exceeded/ : /Insufficient R2 LIST headroom/,
          );
          return true;
        });
      }
      assert.deepEqual(
        requests.filter(([name]) => name === 'PutObjectCommand').map(([, key]) => key),
        committed ? [target, objectLatestKey] : [],
      );
      assert.equal(requests.filter(([name]) => name === 'ListObjectsV2Command').length, attempts);
      assert.equal(
        JSON.parse(blobs.get(objectLatestKey).bytes).manifest.key,
        committed ? target : f.base.pointer.manifest.key,
      );
    });
});

test('encoding-only transition replays the exact plan, verifies an orphan conflict and cold-restores mixed roots', async (t) => {
  const f = await encodingFixture(t, { historical: true });
  await f.store.put(legacyObjectLatestKey, Buffer.from('{}'), null);
  f.store.writes.length = 0;
  const plan = await f.transition('plan');
  assert.deepEqual(await f.transition('repeat'), plan);
  assert.deepEqual(plan.plan.verificationPaths, [masterPath, f.detailedPath]);
  assert.deepEqual(f.store.writes, []);
  const target = plan.plan.result.descriptor.key;
  // Simulate the immutable upload succeeding just before its acknowledgement is lost.
  const put = f.store.put.bind(f.store);
  f.store.put = async (key, bytes, etag) => {
    await put(key, bytes, etag);
    if (key === target) throw Error('Lost immutable upload response');
  };
  const existingKeys = [...f.store.blobs.keys()];
  const requests = [];
  const get = f.store.get.bind(f.store);
  f.store.get = (key, maxBytes) => {
    requests.push({ key, maxBytes });
    return get(key, maxBytes);
  };
  f.store.reads.length = 0;
  const applied = await f.apply(plan);
  assert.equal(applied.cas, 'committed');
  assert.equal(applied.stage, 'verified');
  assert.deepEqual(applied.plan, plan.plan);
  assert.deepEqual(f.store.writes, [target, objectLatestKey]);
  assert.deepEqual([...f.store.blobs.keys()], [...existingKeys, target]);
  const reads = f.store.reads.slice();
  const gcRequests = requests.slice(-applied.transfer.gc.attempts);
  assert.equal(
    reads.filter((key) => key === target).length,
    3,
    'conflict, cold verification and cold GC each GET the target',
  );
  assert.equal(reads.filter((key) => key === f.base.pointer.manifest.key).length, 2);
  const historical = f.base.manifest.retained[0];
  assert(historical.objects, 'older root carries an index, but cold GC must read the full body');
  assert(reads.includes(historical.manifest.key));
  const latest = await readLatestObjects(f.store, { budget: new TransferBudget(limit) });
  assert.deepEqual(latest.pointer.manifest, plan.plan.result.descriptor);
  assert.deepEqual(latest.manifest.files, f.base.manifest.files);
  assert.deepEqual(latest.manifest.retained, [
    { manifest: f.base.pointer.manifest, createdAt: seedTime },
    historical,
  ]);
  for (const path of plan.plan.verificationPaths)
    assert.deepEqual(
      await readFile(join(f.parent, 'apply/verified', path)),
      await readFile(join(f.seed, path)),
    );
  assert(gcRequests.some(({ key }) => key === legacyObjectLatestKey));
  assert.equal(
    gcRequests.reduce((sum, { maxBytes }) => sum + maxBytes, 0),
    plan.plan.estimates.gcGetBytes,
    'the reviewed GC estimate covers the requested bounds with a V1 listing',
  );
  for (const phase of ['preparation', 'verification', 'gc']) {
    assert.equal(applied.transfer[phase].maxBytes, plan.plan.limits[`${phase}GetBytes`]);
    assert.ok(applied.transfer[phase].receivedBytes <= plan.plan.estimates[`${phase}GetBytes`]);
  }
  await assert.rejects(
    f.apply(plan, { root: join(f.parent, 'replay') }),
    /at authority \(CAS not-attempted\)/,
  );
});

test('encoding-only apply stops for missing approval, authority drift, a stale review or quota drift', async (t) => {
  const f = await encodingFixture(t);
  const plan = await f.transition('plan');
  await assert.rejects(f.apply(plan, { authority: undefined }), /at context \(CAS not-attempted\)/);
  await assert.rejects(
    f.apply(plan, { writerWindowConfirmed: false }),
    /at context \(CAS not-attempted\)/,
  );
  await assert.rejects(
    f.apply(plan, { authority: { ...f.authority, etagSha256: sha256('stale') } }),
    /at authority \(CAS not-attempted\)/,
  );
  await assert.rejects(
    f.apply(plan, { loadScheduledRegistry: async () => f.review.target }),
    /at master \(CAS not-attempted\)/,
  );
  await assert.rejects(
    f.apply(plan, { referenceTime: '2026-11-26T12:00:00.001Z' }),
    /at review \(CAS not-attempted\)/,
  );
  f.store.usedBytes = async () => limits.store - plan.plan.estimates.additionalStoreBytes + 1;
  await assert.rejects(
    f.apply(plan, { root: join(f.parent, 'quota') }),
    /at save \(CAS not-attempted\)/,
  );
  assert.deepEqual(f.store.writes, []);
  assert.equal(f.store.blobs.get(objectLatestKey).etag, f.base.etag);
});

test('encoding-only plan preflights the entire cold verification read before a large report GET', async (t) => {
  const f = await encodingFixture(t);
  const manifest = structuredClone(f.base.manifest);
  const report = manifest.files.find(({ path }) => path === f.detailedPath);
  report.object.size = limit - 1;
  const bytes = Buffer.from(JSON.stringify(manifest) + '\n');
  const digest = sha256(bytes);
  const key = `collector/v2/manifests/${digest}.json`;
  const pointer = Buffer.from(
    JSON.stringify({ schemaVersion: 2, manifest: { key, sha256: digest, size: bytes.length } }),
  );
  await f.store.put(key, bytes, null);
  await f.store.put(objectLatestKey, pointer, f.base.etag);
  const etag = f.store.blobs.get(objectLatestKey).etag;
  f.store.writes.length = 0;
  await assert.rejects(
    f.transition('too-large', {
      authority: { ...f.authority, manifestSha256: digest, etagSha256: sha256(etag) },
    }),
    (error) => error.evidence.stage === 'preflight' && /Transfer budget/.test(error.cause.message),
  );
  assert(!f.store.reads.includes(report.object.key));
  assert.deepEqual(f.store.writes, []);
});

test('encoding-only failure evidence distinguishes interruption before, during and after CAS', async (t) => {
  for (const [fault, stage, cas, committed] of [
    ['immutable', 'save', 'not-attempted', false],
    ['conflict', 'pointer-cas', 'rejected', false],
    ['lost-response', 'pointer-cas', 'unknown', true],
    ['corrupt-report', 'cold-verification', 'committed', true],
    ['missing-root', 'cold-gc-plan', 'committed', true],
    ['authority-drift', 'cold-gc-plan', 'committed', true],
  ])
    await t.test(fault, async (t) => {
      const f = await encodingFixture(t, { historical: true });
      const plan = await f.transition('plan');
      const target = plan.plan.result.descriptor.key;
      const reportKey = f.base.manifest.files.find(({ path }) => path === f.detailedPath).object
        .key;
      if (fault === 'authority-drift') {
        const inventory = f.store.inventory.bind(f.store);
        f.store.inventory = async () => {
          f.store.blobs.get(objectLatestKey).etag = 'concurrent-authority-revision';
          return inventory();
        };
      }
      const put = f.store.put.bind(f.store);
      f.store.put = async (key, bytes, etag) => {
        if (fault === 'immutable' && key === target) throw Error('Interrupted upload');
        if (fault === 'conflict' && key === objectLatestKey)
          throw new PrivateStoreCompareAndSwapConflict();
        await put(key, bytes, etag);
        if (key === objectLatestKey) {
          if (fault === 'lost-response') throw Error('Lost CAS acknowledgement');
          if (fault === 'corrupt-report') f.store.blobs.get(reportKey).bytes.fill(0);
          if (fault === 'missing-root')
            f.store.blobs.delete(f.base.manifest.retained[0].manifest.key);
        }
      };
      await assert.rejects(f.apply(plan), (error) => {
        assert.equal(error.evidence.stage, stage);
        assert.equal(error.evidence.cas, cas);
        assert.deepEqual(error.evidence.proposed, plan.plan.result.descriptor);
        if (fault === 'authority-drift')
          assert.match(error.cause.message, /Authority changed during garbage collection plan/);
        return true;
      });
      const pointer = JSON.parse(f.store.blobs.get(objectLatestKey).bytes);
      assert.equal(pointer.manifest.key, committed ? target : f.base.pointer.manifest.key);
      assert.deepEqual(
        f.store.writes,
        committed ? [target, objectLatestKey] : fault === 'immutable' ? [] : [target],
      );
    });
});

test('the registry operator receipt names the failed check without recording input values', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'registry-receipt-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const cwd = fileURLToPath(new URL('../../', import.meta.url));
  const invalidReference = 'not-a-time-private-fixture-value';
  const result = spawnSync(
    process.execPath,
    [fileURLToPath(new URL('./registry-migration-v2.mjs', import.meta.url))],
    {
      cwd,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        RUNNER_TEMP: scratch,
        GITHUB_REF: 'refs/heads/main',
        GITHUB_SHA: git(cwd, 'rev-parse', 'HEAD'),
        REGISTRY_ALLOW_LIVE: 'true',
        REGISTRY_MODE: 'plan',
        REGISTRY_REFERENCE_TIME: invalidReference,
      },
    },
  );
  assert.equal(result.status, 1, result.stderr);
  const raw = await readFile(join(scratch, 'migration-summary', 'summary.json'), 'utf8');
  const receipt = JSON.parse(raw);
  assert.equal(receipt.status, 'stopped');
  assert.equal(receipt.failedCheck, 'reference-time');
  assert.equal(receipt.transfer.maxBytes, 56 * 1024 ** 2);
  assert.equal(receipt.transfer.attempts, 0);
  assert.ok(!raw.includes(invalidReference));
  assert.ok(!raw.includes('outside the 48-hour review window'));
});

test('reviewed inactive registry apply changes exactly the two version fields and one revision and selectively verifies', async (t) => {
  const f = await fixture(t);
  const { plan, planSha256 } = await f.migrate();
  assert.deepEqual(f.store.writes, []);
  assert.deepEqual(plan.verificationPaths, [masterPath, f.detailedPath]);
  assert.equal(plan.targetCodeCommit, f.review.targetCodeCommit);
  assert.deepEqual(
    plan.delta.map((row) => row.field),
    ['adapterVersion', 'coverageContractVersion'],
  );
  // Plan was reviewed cold; warm immutable entries must not alter its signed inputs.
  f.store.objectCache = immutableObjectCache(join(f.parent, 'cache'), 'synthetic cache credential');
  for (const key of [
    f.base.pointer.manifest.key,
    ...f.base.manifest.files
      .filter(({ path }) => [masterPath, f.detailedPath].includes(path))
      .map(({ object }) => object.key),
  ])
    await f.store.objectCache.write(key, f.store.blobs.get(key).bytes);
  const applied = await f.migrate({ mode: 'apply', reviewedPlanSha256: planSha256 });
  assert.equal(applied.coldRestoreVerified, true);
  assert.equal(f.store.writes.length, 3);
  assert.equal(f.store.writes.at(-1), objectLatestKey);
  assert.ok(
    applied.transfer.receivedBytes <= plan.initialGetBytes + plan.estimate.remainingGetBytes,
  );
  const latest = await readLatestObjects(f.store, { budget: new TransferBudget(limit) });
  assert.equal(latest.manifest.sequence, 2);
  assert.deepEqual(latest.manifest.retained[0].manifest, f.base.pointer.manifest);
  const selected = latest.manifest.files.filter((file) =>
    [masterPath, f.detailedPath].includes(file.path),
  );
  assert.equal(
    plan.estimate.coldPayloadBytes,
    selected.reduce((sum, file) => sum + f.store.blobs.get(file.object.key).bytes.length, 0),
  );
  const reportKey = selected.find((file) => file.path === f.detailedPath).object.key;
  const masterKey = selected.find((file) => file.path === masterPath).object.key;
  assert.equal(
    f.store.reads.filter((key) => key === reportKey).length,
    2,
    'Plan and apply preflight read the report; cold verification only checks metadata',
  );
  assert(!f.store.reads.includes(masterKey), 'Cold verification reuses the newly uploaded master');
  assert.deepEqual(
    new Set(f.store.heads),
    new Set([latest.pointer.manifest.key, masterKey, reportKey]),
  );
  for (const file of f.base.manifest.files.filter((file) => file.path !== masterPath)) {
    assert.deepEqual(
      latest.manifest.files.find((next) => next.path === file.path),
      file,
    );
    if (file.path !== f.detailedPath) assert.ok(!f.store.reads.includes(file.object.key));
  }
  const expected = structuredClone(f.master);
  expected.revision = 8;
  expected.registry.sources[0].adapterVersion = 'fixture-v2';
  expected.registry.providers[0].coverageContractVersion = 'fixture-v2';
  const newBytes = await readFile(join(f.parent, 'migration-2/verified', masterPath));
  assert.deepEqual(JSON.parse(newBytes), expected);
  assert.equal(sha256(newBytes), plan.result.masterSha256);
  await restoreObjectPaths({
    store: f.store,
    root: join(f.parent, 'recover'),
    latest: f.base,
    paths: [masterPath],
    validateMaster: (bytes) => assert.equal(sha256(bytes), f.authority.masterSha256),
    budget: new TransferBudget(limit),
  });
  await assert.rejects(
    f.migrate({ mode: 'apply', reviewedPlanSha256: planSha256 }),
    /authority changed/,
  );
  await assert.rejects(readLatest(f.store), /[Vv]2/);
});

test('a cold compressed registry migration replays the exact reviewed manifest and transfer estimate', async (t) => {
  const f = await fixture(t, { compressManifest: true });
  const { plan, planSha256 } = await f.migrate();
  for (let attempt = 0; attempt < 8; attempt++) {
    const repeat = await f.migrate();
    assert.deepEqual(repeat.plan, plan);
    assert.equal(repeat.planSha256, planSha256);
  }
  const later = await f.migrate({ referenceTime: '2026-11-26T12:00:00.001Z' });
  assert.notEqual(later.plan.result.checkpointId, plan.result.checkpointId);
  await assert.rejects(
    f.migrate({ mode: 'apply', reviewedPlanSha256: later.planSha256 }),
    /exact reviewed plan/,
  );
  assert.deepEqual(f.store.writes, []);

  const applied = await f.migrate({ mode: 'apply', reviewedPlanSha256: planSha256 });
  const latest = await readLatestObjects(f.store, { budget: new TransferBudget(limit) });
  assert.deepEqual(applied.plan, plan);
  assert.equal(applied.planSha256, planSha256);
  assert.equal(applied.coldRestoreVerified, true);
  assert.match(latest.pointer.manifest.key, /\.json\.gz$/);
  assert.deepEqual(latest.pointer.manifest, plan.result.manifest);
  assert.equal(latest.manifest.checkpointId, plan.result.checkpointId);
  assert.notEqual(latest.manifest.checkpointId, f.base.manifest.checkpointId);
  assert.deepEqual(latest.manifest.retained[0].manifest, f.base.pointer.manifest);
  assert.equal(
    plan.estimate.manifestBytes,
    f.store.blobs.get(latest.pointer.manifest.key).bytes.length,
  );
  assert.ok(
    applied.transfer.receivedBytes <= plan.initialGetBytes + plan.estimate.remainingGetBytes,
  );
});

test('unadmitted or tampered reviews, changed code, stale pins and unexpected source changes stop before writes', async (t) => {
  const f = await fixture(t);
  const { planSha256 } = await f.migrate();
  f.store.reads.length = 0;
  await assert.rejects(f.migrate({ ticket: '../any' }), /ticket and review hash/);
  await assert.rejects(f.migrate({ reviewSha256: '0'.repeat(64) }), /review hash differs/);
  await assert.rejects(f.migrate({ ticket: 'BLE-999' }), /absent from the exact operator commit/);
  assert.deepEqual(f.store.reads, []);
  const drift = await f.commitReview(f.review);
  await assert.rejects(
    f.migrate({ ...drift, mode: 'apply', reviewedPlanSha256: planSha256 }),
    /exact reviewed plan/,
  );
  for (const [key, value, pattern] of [
    ['manifestSha256', '0'.repeat(64), /authority changed/],
    ['masterSha256', '0'.repeat(64), /authority changed/],
    ['masterRevision', 8, /master revision differs/],
  ])
    await assert.rejects(f.migrate({ authority: { ...f.authority, [key]: value } }), pattern);
  const inconsistent = structuredClone(f.review);
  inconsistent.target.sources[0].maxRequests += 1;
  inconsistent.newRegistrySha256 = registryHash(inconsistent.target);
  await assert.rejects(f.migrate(await f.commitReview(inconsistent)), /delta differs/);
  const removal = structuredClone(f.review);
  removal.target.sources = [];
  removal.newRegistrySha256 = registryHash(removal.target);
  await assert.rejects(f.migrate(await f.commitReview(removal)), /removal requires/);
  const untrustedCode = { ...f.review, targetCodeCommit: '0'.repeat(40) };
  await assert.rejects(
    f.migrate(await f.commitReview(untrustedCode)),
    /outside the accepted operator ancestry/,
  );
  const injected = { ...f.review, target: { ...f.review.target, occurrences: [] } };
  injected.newRegistrySha256 = registryHash(injected.target);
  await assert.rejects(f.migrate(await f.commitReview(injected)), (error) =>
    error.issues?.some(
      (issue) => issue.code === 'unrecognized_keys' && issue.keys.includes('occurrences'),
    ),
  );
  const report = f.base.manifest.files.find((file) => file.path === f.detailedPath);
  const original = f.store.blobs.get(report.object.key);
  f.store.blobs.set(report.object.key, { ...original, bytes: Buffer.alloc(original.bytes.length) });
  await assert.rejects(
    f.migrate({ mode: 'apply', reviewedPlanSha256: planSha256 }),
    /hash mismatch/,
  );
  assert.deepEqual(f.store.writes, []);
});

test('a reviewed offsite location can be inserted without changing the order of retained locations', async (t) => {
  const f = await fixture(t);
  const target = structuredClone(f.master.registry);
  const originalIds = target.locations.map((row) => row.id);
  assert(originalIds.length >= 2);
  const added = {
    ...target.locations[0],
    id: 'location:offsite',
    name: 'Reviewed offsite',
    venueId: null,
    parentLocationId: null,
    address: null,
  };
  target.locations.splice(1, 0, added);
  const source = target.sources[0];
  const before = [...source.servedLocationIds];
  source.servedLocationIds.push(added.id);
  const review = {
    ...f.review,
    target,
    newRegistrySha256: registryHash(target),
    delta: [
      { collection: 'locations', id: added.id, added },
      {
        collection: 'sources',
        id: source.id,
        field: 'servedLocationIds',
        before,
        after: source.servedLocationIds,
      },
    ],
  };

  const pins = await f.commitReview(review);
  const planned = await f.migrate(pins);
  const applied = await f.migrate({
    ...pins,
    mode: 'apply',
    reviewedPlanSha256: planned.planSha256,
  });
  assert.equal(applied.coldRestoreVerified, true);
  const restored = JSON.parse(await readFile(join(f.parent, 'migration-2/verified', masterPath)));
  assert.deepEqual(
    restored.registry.locations.map((row) => row.id),
    [originalIds[0], added.id, ...originalIds.slice(1)],
  );

  const reordered = structuredClone(target);
  [reordered.locations[0], reordered.locations[2]] = [
    reordered.locations[2],
    reordered.locations[0],
  ];
  const reversed = await fixture(t);
  const changed = {
    ...reversed.review,
    target: reordered,
    newRegistrySha256: registryHash(reordered),
    delta: review.delta,
  };
  await assert.rejects(
    reversed.migrate(await reversed.commitReview(changed)),
    /Registry identities must stay in order/,
  );
});

test('a complete reviewed provider addition must be inactive in both plan and apply', async (t) => {
  const f = await fixture(t);
  const venueId = 'venue:new-fixture';
  const locationId = 'location:new-room';
  const sourceId = 'source:new-programme';
  const providerId = 'provider:new-fixture';
  async function reviewAddition(state) {
    const target = structuredClone(f.master.registry);
    const additions = {
      venues: {
        ...target.venues[0],
        id: venueId,
        name: 'New synthetic venue',
        aliases: [],
        locationIds: [locationId],
      },
      locations: { ...target.locations[0], id: locationId, venueId },
      sources: {
        ...target.sources[0],
        id: sourceId,
        servedVenueIds: [venueId],
        servedLocationIds: [locationId],
      },
      providers: {
        ...target.providers[0],
        id: providerId,
        venueId,
        sourceIds: [sourceId],
        locationIds: [locationId],
        state,
      },
    };
    const delta = Object.entries(additions).map(([collection, added]) => {
      target[collection].push(added);
      return { collection, id: added.id, added };
    });
    MasterSchema.parse({
      ...f.master,
      registry: target,
      venues: target.venues,
      locations: target.locations,
    });
    return {
      target,
      pins: await f.commitReview({
        ...f.review,
        target,
        delta,
        newRegistrySha256: registryHash(target),
      }),
    };
  }
  const enabled = await reviewAddition('enabled');
  await assert.rejects(
    f.migrate(enabled.pins),
    /Adding an enabled provider requires separately reviewed activation/,
  );
  await assert.rejects(
    f.migrate({ ...enabled.pins, mode: 'apply', reviewedPlanSha256: '0'.repeat(64) }),
    /Adding an enabled provider requires separately reviewed activation/,
  );
  assert.deepEqual(f.store.writes, []);

  const disabled = await reviewAddition('disabled');
  const { planSha256 } = await f.migrate(disabled.pins);
  assert.deepEqual(f.store.writes, []);
  const applied = await f.migrate({
    ...disabled.pins,
    mode: 'apply',
    reviewedPlanSha256: planSha256,
  });
  assert.equal(applied.coldRestoreVerified, true);
  const stored = JSON.parse(await readFile(join(f.parent, 'migration-4/verified', masterPath)));
  assert.deepEqual(stored, {
    ...f.master,
    revision: 8,
    registry: disabled.target,
    venues: disabled.target.venues,
    locations: disabled.target.locations,
  });
});

function addGeneratedGraph(target, slug) {
  const venueId = `venue:${slug}`,
    locationId = `location:${slug}`,
    sourceId = `source:${slug}`;
  target.venues.push({
    ...target.venues[0],
    id: venueId,
    aliases: [],
    locationIds: [locationId],
    state: 'enabled',
  });
  target.locations.push({
    ...target.locations[0],
    id: locationId,
    venueId,
    parentLocationId: null,
  });
  target.sources.push({
    ...target.sources[0],
    id: sourceId,
    servedVenueIds: [venueId],
    servedLocationIds: [locationId],
  });
  target.providers.push({
    ...target.providers[0],
    id: `provider:${slug}`,
    venueId,
    sourceIds: [sourceId],
    locationIds: [locationId],
    state: 'enabled',
  });
}

test('reviewed activation adds a second generated graph beside Monarch and refuses drift and broader changes', async (t) => {
  const f = await fixture(t, { withMonarch: true });
  const generated = 'apps/event-collector/src/generated-venues';
  const activation = { providerId: 'provider:next-venue', promotionHash: '1'.repeat(64) };
  const cwd = join(f.parent, 'repository');
  const addCatalog = async (binding, order) => {
    const slug = binding.providerId.slice('provider:'.length);
    const path = `${generated}/${slug}/catalog.json`;
    await mkdir(dirname(join(cwd, path)), { recursive: true });
    await writeFile(
      join(cwd, path),
      JSON.stringify({ order, rows: [{ ...binding, slug, version: 'v1', active: true }] }),
    );
    git(cwd, 'add', path);
  };
  await addCatalog({ providerId: 'provider:monarch', promotionHash: '3'.repeat(64) }, 0);
  await addCatalog(activation, 1);
  git(cwd, 'commit', '-qm', 'Accepted generated provider');
  const targetCodeCommit = git(cwd, 'rev-parse', 'HEAD');

  const target = structuredClone(f.master.registry);
  addGeneratedGraph(target, 'next-venue');
  const reviewAddition = (registry, binding = activation) =>
    f.commitReview({
      ...f.review,
      target: registry,
      newRegistrySha256: registryHash(registry),
      delta: registryDelta(f.master.registry, registry),
      targetCodeCommit,
      activation: binding,
    });
  const pins = await reviewAddition(target);
  await assert.rejects(
    f.migrate({ ...pins, loadTargetRegistry: () => f.master.registry }),
    /scheduled registry defaults/,
  );
  const wrongAdmission = await reviewAddition(target, {
    ...activation,
    promotionHash: '2'.repeat(64),
  });
  await assert.rejects(
    f.migrate({ ...wrongAdmission, loadTargetRegistry: () => target }),
    /matching active admitted generated provider/,
  );
  assert.deepEqual(f.store.reads, []);
  for (const mutate of [
    (registry) => {
      registry.venues.find((row) => row.id === 'venue:monarch').name = 'Unexpected Monarch delta';
    },
    (registry) => {
      registry.providers.push({ ...registry.providers.at(-1), id: 'provider:extra' });
    },
    (registry) => {
      registry.providers.at(-1).state = 'disabled';
    },
  ]) {
    const broadened = structuredClone(target);
    mutate(broadened);
    const changed = await reviewAddition(broadened);
    await assert.rejects(
      f.migrate({ ...changed, loadTargetRegistry: () => broadened }),
      /exactly one enabled provider and its new registry graph/,
    );
  }
  await addCatalog({ providerId: 'provider:other-venue', promotionHash: '4'.repeat(64) }, 2);
  git(cwd, 'commit', '-qm', 'Another active provider absent from stored registry');
  const multiple = structuredClone(target);
  addGeneratedGraph(multiple, 'other-venue');
  const multiplePins = await f.commitReview({
    ...f.review,
    target: multiple,
    newRegistrySha256: registryHash(multiple),
    delta: registryDelta(f.master.registry, multiple),
    targetCodeCommit: git(cwd, 'rev-parse', 'HEAD'),
    activation,
  });
  await assert.rejects(
    f.migrate({ ...multiplePins, loadTargetRegistry: () => multiple }),
    /Every other active generated provider must already exist/,
  );

  const exact = { ...pins, loadTargetRegistry: () => target };
  const { plan, planSha256 } = await f.migrate(exact);
  assert.deepEqual(plan.activation, activation);
  await assert.rejects(
    f.migrate({ ...exact, mode: 'apply', reviewedPlanSha256: '0'.repeat(64) }),
    /exact reviewed plan/,
  );
  assert.deepEqual(f.store.writes, []);
  const applied = await f.migrate({ ...exact, mode: 'apply', reviewedPlanSha256: planSha256 });
  assert.equal(applied.coldRestoreVerified, true);
  const latest = await readLatestObjects(f.store, { budget: new TransferBudget(limit) });
  assert.deepEqual(latest.manifest.retained[0].manifest, f.base.pointer.manifest);
  assert.deepEqual(
    latest.manifest.files.filter((file) => file.path !== masterPath),
    f.base.manifest.files.filter((file) => file.path !== masterPath),
  );
  const expected = {
    ...f.master,
    revision: 8,
    registry: target,
    venues: target.venues,
    locations: target.locations,
  };
  assert.equal(plan.result.masterSha256, sha256(stableJson(expected)));
  assert.equal(
    latest.manifest.files.find((file) => file.path === masterPath).sha256,
    plan.result.masterSha256,
  );

  const catalog = `${generated}/next-venue/catalog.json`;
  await writeFile(join(cwd, catalog), '[]');
  git(cwd, 'add', catalog);
  git(cwd, 'commit', '-qm', 'Later collector change');
  const drift = await reviewAddition(target);
  f.store.reads.length = 0;
  await assert.rejects(
    f.migrate({ ...drift, loadTargetRegistry: () => target }),
    /collector code differs/i,
  );
  assert.deepEqual(f.store.reads, []);
});

test('registry migration can preflight and cold-verify a checkpoint with 14.4 MB of initial reads', async (t) => {
  const f = await fixture(t, { largeCheckpoint: true });
  const oldBudget = new TransferBudget(limit);
  await assert.rejects(f.migrate({ budget: oldBudget }), /budget exhausted before download/);
  const { attempts, receivedBytes } = oldBudget.summary();
  assert.equal(attempts, 3);
  assert.ok(receivedBytes >= 14_100_000 && receivedBytes <= 14_700_000, String(receivedBytes));
  assert.deepEqual(f.store.writes, []);

  const maxBytes = 56 * 1024 ** 2;
  const { plan, planSha256 } = await f.migrate({ budget: new TransferBudget(maxBytes) });
  assert.ok(plan.initialGetBytes + plan.estimate.remainingGetBytes > limit);
  const applied = await f.migrate({
    mode: 'apply',
    reviewedPlanSha256: planSha256,
    budget: new TransferBudget(maxBytes),
  });
  assert.equal(applied.coldRestoreVerified, true);
  assert.equal(applied.transfer.maxBytes, maxBytes);
});

test('the GET ceiling includes all cold payloads and failed upload conflict reads remain charged', async (t) => {
  const f = await fixture(t);
  const { plan } = await f.migrate();
  const { uploadBytes, manifestBytes, coldPayloadBytes } = plan.estimate;
  const exact =
    plan.initialGetBytes +
    3 * objectPointerReadLimit +
    uploadBytes +
    manifestBytes +
    coldPayloadBytes;
  const { planSha256 } = await f.migrate({ budget: new TransferBudget(exact) });
  let failedCheck;
  await assert.rejects(
    f.migrate({
      mode: 'apply',
      reviewedPlanSha256: '0'.repeat(64),
      budget: new TransferBudget(exact - 1),
      onCheck(check) {
        failedCheck = check;
      },
    }),
    /budget exhausted/,
  );
  assert.equal(failedCheck, 'transfer-preflight');
  assert.deepEqual(f.store.writes, []);
  const budget = new TransferBudget(exact);
  f.store.beforePut = (key) => {
    if (key.includes('/manifests/')) throw Error('Interrupted manifest upload');
  };
  const get = f.store.get;
  f.store.get = async (key, maxBytes) => {
    if (key.includes('/manifests/') && !f.store.blobs.has(key))
      throw Error('Interrupted conflict verification');
    return get(key, maxBytes);
  };
  await assert.rejects(
    f.migrate({ mode: 'apply', reviewedPlanSha256: planSha256, budget }),
    /Interrupted conflict verification/,
  );
  assert.equal(budget.summary().unknownBytesUpperBound, plan.estimate.manifestBytes);
  assert.equal(
    budget.summary().reservedBytes - budget.summary().receivedBytes,
    plan.estimate.manifestBytes,
  );
  assert.equal(
    (await readLatestObjects(f.store, { budget: new TransferBudget(limit) })).etag,
    f.base.etag,
  );
  f.store.beforePut = undefined;
  f.store.get = get;
  const put = f.store.put.bind(f.store);
  let competingManifest;
  f.store.put = async (key, bytes, etag) => {
    if (key.includes('/manifests/')) {
      competingManifest = key;
      await put(key, bytes, etag);
    }
    return put(key, bytes, etag);
  };
  const priorReads = f.store.reads.length;
  const applied = await f.migrate({
    mode: 'apply',
    reviewedPlanSha256: planSha256,
    budget: new TransferBudget(exact),
  });
  assert.equal(applied.coldRestoreVerified, true);
  assert.equal(f.store.writes.filter((key) => key.includes('/objects/')).length, 1);
  assert.equal(
    f.store.reads.slice(priorReads).filter((key) => key === competingManifest).length,
    1,
  );
});

test('a pointer CAS loss preserves competing authority and the old checkpoint stays recoverable', async (t) => {
  const f = await fixture(t);
  const { planSha256 } = await f.migrate();
  f.store.beforePut = (key) => {
    if (key === objectLatestKey)
      f.store.blobs.set(key, { ...f.store.blobs.get(key), etag: 'competing-writer' });
  };
  await assert.rejects(
    f.migrate({ mode: 'apply', reviewedPlanSha256: planSha256 }),
    /CAS conflict/,
  );
  assert.ok(!f.store.writes.includes(objectLatestKey));
  const latest = await readLatestObjects(f.store, { budget: new TransferBudget(limit) });
  assert.equal(latest.etag, 'competing-writer');
  assert.deepEqual(latest.pointer, f.base.pointer);
  await restoreObjectPaths({
    store: f.store,
    root: join(f.parent, 'recover-after-cas'),
    latest,
    paths: [masterPath],
    validateMaster: (bytes) => assert.equal(sha256(bytes), f.authority.masterSha256),
    budget: new TransferBudget(limit),
  });
  await assert.rejects(
    f.migrate({ mode: 'apply', reviewedPlanSha256: planSha256 }),
    /exact reviewed plan/,
  );
});

test('a failed cold payload read leaves the committed checkpoint and its predecessor recoverable', async (t) => {
  const f = await fixture(t);
  const { planSha256 } = await f.migrate();
  const budget = new TransferBudget(limit);
  const get = f.store.get;
  f.store.get = async (key, maxBytes) => {
    if (f.store.writes.includes(objectLatestKey) && key === f.store.writes[0])
      throw Error('Cold master read interrupted');
    return get(key, maxBytes);
  };
  await assert.rejects(
    f.migrate({ mode: 'apply', reviewedPlanSha256: planSha256, budget }),
    /Cold master read interrupted/,
  );
  assert.equal(budget.failedAttempts, 1);
  f.store.get = get;
  const latest = await readLatestObjects(f.store, { budget: new TransferBudget(limit) });
  assert.equal(latest.manifest.sequence, 2);
  assert.deepEqual(latest.manifest.retained[0].manifest, f.base.pointer.manifest);
  const writes = f.store.writes.length;
  await assert.rejects(
    f.migrate({ mode: 'apply', reviewedPlanSha256: planSha256 }),
    /authority changed/,
  );
  assert.equal(f.store.writes.length, writes);
});
