// Disposable BLE-658 harness derived from the BLE-654 orb stress fixture. Do not merge.
import { serialize, deserialize, getHeapStatistics } from 'node:v8';
import assert from 'node:assert/strict';
import crypto, { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  home,
  response,
  row,
  syntheticBundle,
  syntheticTransition,
} from '../../../apps/event-collector/acceptance/fixtures/venue-machine.mjs';
import { emptyIdentityState } from '../../../apps/event-collector/dist/events/identity.js';
import { emptyLifecycleState } from '../../../apps/event-collector/dist/events/lifecycle-state.js';
import {
  adapter as so36,
  bundle,
} from '../../../apps/event-collector/dist/generated-venues/so36/so36-programme-v15/adapter.js';
import {
  combineGeneratedRegistry,
  createVenueAdapter,
} from '../../../apps/event-collector/dist/maintenance/venue-runtime.js';
import { exportPublicSnapshot } from '../../../apps/event-collector/dist/snapshot/export.js';
import { MasterSchema } from '../../../apps/event-collector/dist/storage/master.js';
import { reportPath } from '../../collection/object-paths.mjs';
import { runCollection } from '../../collection/run.mjs';
import {
  publishSnapshot,
  readPublicationPointer,
  readSnapshotPublication,
} from '../../collection/snapshot-publication.mjs';
import { captureRoot } from '../../checkpoints/retained-evidence.mjs';
import {
  sealFailedReplayInputs,
  readFailedReplayInputs,
  saveOfflineReplayCheckpoint,
} from '../../checkpoints/failed-replay.mjs';
import {
  objectLatestKey,
  objectPointerReadLimit,
  objectPolicy,
  objectPrefix,
  readLatestObjects,
  saveObjectCheckpoint,
  TransferBudget,
} from '../../checkpoints/objects.mjs';
import { limits, sha256 } from '../../checkpoints/store.mjs';

const syntheticKiB = (label, i) =>
  createHash('shake256', { outputLength: 1024 }).update(`${label}:${i}`).digest();
const fixture = async (path) => JSON.parse(await readFile(new URL(path, import.meta.url)));
const responses = (
  await fixture('../../../apps/event-collector/tests/fixtures/so36/programme-v1-replay.json')
).find((row) => row.id === 'unexpected-continuation').input.responses;
const day = 86400000,
  start = Date.parse('2026-10-19T18:00:00.000Z');
const at = (ms) => new Date(start + ms).toISOString();
const bodyPath = (bytes) => `${captureRoot}/sha256/${sha256(bytes)}`;
const budget = () => new TransferBudget(32 * 1024 ** 2);
const validateMaster = (bytes) => MasterSchema.parse(JSON.parse(bytes));
const files = (s) => s.manifest.files.map((f) => [f.path, f.sha256]);
const latest = (store) => readLatestObjects(store, { budget: budget() });
const context = (store, root, base, now, removePaths = [], extra = {}) => ({
  store,
  root,
  base,
  now,
  removePaths,
  validateMaster,
  sourceCommit: 'a'.repeat(40),
  budget: budget(),
  bootstrap: !base,
  compressManifest: true,
  ...extra,
});

async function temp(t) {
  const parent = await mkdtemp(join(tmpdir(), 'failed-replay-test-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  return parent;
}

function memory() {
  let version = 0;
  const blobs = new Map(),
    gets = [],
    puts = [];
  return {
    blobs,
    gets,
    puts,
    pointerWrites: [],
    deletes: [],
    reserved: 0,
    failGet: null,
    failPut: null,
    changeAfterGet: null,
    async get(key, max) {
      gets.push(key);
      if (key === this.failGet) throw Error('optional GET failed');
      const value = blobs.get(key);
      assert((value?.bytes.length ?? 0) <= max);
      if (key === this.changeAfterGet) {
        this.changeAfterGet = null;
        const pointer = blobs.get(objectLatestKey);
        blobs.set(objectLatestKey, { ...pointer, etag: String(++version) });
      }
      return value ?? null;
    },
    async put(key, bytes, etag) {
      puts.push(key);
      assert.equal(blobs.get(key)?.etag ?? null, etag);
      if (key === this.failPut) throw Error('PUT failed');
      if (key === objectLatestKey) this.pointerWrites.push(JSON.parse(bytes));
      blobs.set(key, {
        bytes: Buffer.from(bytes),
        etag: `${++version}:${sha256(bytes)}`,
        uploadedAt: new Date().toISOString(),
      });
    },
    async usedBytes() {
      return (
        this.reserved + [...blobs.values()].reduce((total, value) => total + value.bytes.length, 0)
      );
    },
    async inventory() {
      return [...blobs].map(([key, item]) => ({
        key,
        size: item.bytes.length,
        uploadedAt: item.uploadedAt,
      }));
    },
    async deleteReviewedObject(key) {
      assert(
        JSON.parse(blobs.get(objectLatestKey).bytes).maintenance,
        'delete must hold the real writer fence',
      );
      assert(blobs.delete(key));
      this.deletes.push(key);
    },
  };
}

const recover = (store, scratch, saved, runId, ms, b = budget()) =>
  readFailedReplayInputs({
    store,
    scratch,
    runId,
    now: at(ms),
    manifestSha256: saved.pointer.manifest.sha256,
    budget: b,
  });

test('hosted orchestration preserves ordinary publication and cold-replays a pruned SO36 HTML response', async (t) => {
  const config = JSON.parse(process.env.STRESS_CONFIG);
  const scratch = await temp(t);
  const phase = (mode, root = scratch) =>
    console.error(
      'STRESS_PHASE',
      JSON.stringify({
        pid: process.pid,
        root,
        mode,
        sequence: config.sequence,
        heapLimit: getHeapStatistics().heap_size_limit,
      }),
    );
  const healthy = syntheticBundle();
  const registry = combineGeneratedRegistry(
    { schemaVersion: 1, venues: [], locations: [], sources: [], providers: [] },
    [bundle, healthy],
  );
  const survivor = createVenueAdapter(healthy, syntheticTransition);
  const now = '2026-12-05T13:53:58.000Z';
  const title = 'Unrelated accepted programme';
  const pages = [...responses, response(home, { rows: [row('control', title, '2026-12-07')] })];
  const html = bodyPath(responses[0].body);
  const services = {
    registry,
    clock: () => now,
    adapters: { [so36.definition.id]: so36, [survivor.definition.id]: survivor },
  };
  const seedStore = memory();
  if (config.seed) {
    phase('seed');
    const seed = join(scratch, 'seed');
    await mkdir(join(seed, 'data'), { recursive: true });
    const seedMaster = MasterSchema.parse({
      schemaVersion: 1,
      revision: 1,
      registry,
      venues: registry.venues,
      locations: registry.locations,
      runs: [],
      sourceOccurrences: [],
      occurrences: [],
      revisions: [],
      identity: emptyIdentityState(),
      lifecycle: emptyLifecycleState(),
    });
    // Byte-shaped synthetic history. Actual historical run rows remain schema-checked,
    // but their long diagnostic payloads are synthetic, not representative venue history.
    const historicalTemplate = (
      await fixture('../../../apps/event-collector/acceptance/fixtures/recovery-drill.json')
    ).master.runs[0];
    const historicalCapture = Buffer.from('synthetic historical programme response');
    await mkdir(join(seed, 'data/runs'), { recursive: true });
    await mkdir(join(seed, captureRoot, 'sha256'), { recursive: true });
    await writeFile(join(seed, bodyPath(historicalCapture)), historicalCapture);
    const targetMaster = config.masterBytes ?? 273389433;
    let size = Buffer.byteLength(JSON.stringify(seedMaster));
    for (let i = 0; i < 12; i++) {
      const run = structuredClone(historicalTemplate);
      const when = new Date(Date.parse(now) - (12 - i) * day).toISOString();
      const id = `run:stress-history-${i}`;
      const remap = (v) => {
        if (Array.isArray(v)) for (const x of v) remap(x);
        else if (v && typeof v === 'object') {
          for (const k of Object.keys(v)) {
            if (k === 'runId') v[k] = id;
            else if (k === 'captureHash') v[k] = sha256(historicalCapture);
            else if (['startedAt', 'finishedAt'].includes(k)) v[k] = when;
            else remap(v[k]);
          }
        }
      };
      remap(run);
      const target = Math.floor((targetMaster * (i + 1)) / 12);
      const diagnostics = run.results[0].sources[0].diagnostics;
      size += Buffer.byteLength(JSON.stringify(run)) + 1;
      while (size < target) {
        const text = syntheticKiB(`master-${i}`, diagnostics.length).toString('base64');
        const row = {
          code: 'synthetic-stress',
          message: text.repeat(30).slice(0, Math.max(1, target - size - 60)),
          evidence: [],
        };
        diagnostics.push(row);
        size += Buffer.byteLength(JSON.stringify(row)) + 1;
      }
      seedMaster.runs.push(run);
      await writeFile(
        join(seed, reportPath(id)),
        JSON.stringify({
          schemaVersion: 1,
          committed: true,
          commitOutcome: 'committed',
          diagnostics: [],
          collection: {
            ...run,
            results: run.results.map((p) => ({
              ...p,
              sources: p.sources.map(({ observationCount, ...source }) => ({
                ...source,
                observations: [],
              })),
            })),
          },
          summary: {
            requestedProviders: ['provider:fixture'],
            accepted: 1,
            rejected: 0,
            additions: 0,
            updates: 0,
            missing: 0,
            stale: 0,
            identityReviews: 0,
            classificationPending: 0,
            classificationUnknown: 0,
            accountingPending: 0,
            modelNeeded: 0,
            knownCoverageGaps: [],
          },
          classifications: [],
          attempts: [],
          retainedCandidates: [],
          quarantinedIdentities: [],
          rejectedCandidates: [],
          reconciliationDiagnostics: [],
        }),
      );
    }
    {
      const bytes = JSON.stringify(seedMaster);
      assert(Math.abs(bytes.length - targetMaster) < 1_000);
      await writeFile(join(seed, 'data/master.json'), bytes);
      console.error(
        'STRESS_SEED',
        JSON.stringify({ pid: process.pid, scratch, masterBytes: bytes.length }),
      );
    }
    seedMaster.runs.length = 0; // Only the already-written checkpoint needs the serialized history.
    // Match the documented ~2.5 MB recovery-manifest scale with real hashed rows.
    // Only manifests and the few rooted object packs need to reside in the store.
    await mkdir(join(seed, captureRoot, 'sha256'), { recursive: true });
    for (let i = 0; i < 6_000; i++) {
      const bytes = syntheticKiB('capture', i);
      await writeFile(join(seed, bodyPath(bytes)), bytes);
    }

    for (let i = 5; i > 0; i--) {
      const written = await saveObjectCheckpoint(
        context(
          seedStore,
          seed,
          await latest(seedStore),
          new Date(Date.parse(now) - i * day).toISOString(),
          [],
          { compressManifest: false },
        ),
      );
      assert(
        written.pointer.manifest.size > 2_400_000 && written.pointer.manifest.size < 3_000_000,
      );
      if (i === 5) {
        await rm(join(seed, captureRoot), { recursive: true });
        await rm(join(seed, 'data/runs'), { recursive: true });
      }
    }
    const seeded = await latest(seedStore);
    const orphan = Buffer.alloc(4096, 42);
    const orphanKey = `${objectPrefix}objects/${sha256(orphan)}.gz`;
    for (const [key, value] of seedStore.blobs)
      seedStore.blobs.set(key, { ...value, uploadedAt: seeded.manifest.createdAt });
    await seedStore.put(orphanKey, orphan, null);
    seedStore.blobs.get(orphanKey).uploadedAt = seeded.manifest.createdAt;
    const empty = Buffer.from(JSON.stringify(exportPublicSnapshot(seedMaster, { now })));
    const provenance = Buffer.from(
      JSON.stringify({ sha256: sha256(empty), eventCount: 0, notices: 0 }),
    );
    await publishSnapshot(seedStore, null, empty, provenance, {
      bytes: empty,
      provenanceBytes: provenance,
    });
    await writeFile(config.state, serialize(seedStore.blobs));
    return;
  }
  for (const [key, row] of deserialize(await readFile(config.state))) seedStore.blobs.set(key, row);
  const seeded = await latest(seedStore);
  console.error(
    'STRESS_SEED',
    JSON.stringify({
      pid: process.pid,
      scratch,
      masterBytes: seeded.manifest.files.find((f) => f.path === 'data/master.json').size,
    }),
  );
  const protectedPack = seeded.manifest.files.find(({ path }) => path.startsWith(captureRoot))
    .object.key;
  const originalPublication = await readPublicationPointer(seedStore);
  const originalCheckpoint = seedStore.blobs.get(objectLatestKey).bytes;

  const env = process.env;
  process.env = {
    PATH: env.PATH,
    HOME: env.HOME,
    TMPDIR: scratch,
    STORAGE_RETENTION_ACTIVE: 'true',
  };
  t.after(() => {
    process.env = env;
  });
  t.mock.timers.enable({ apis: ['Date'], now: new Date(now) });
  // Equal run and revision IDs let the oracle compare exact ordinary bytes.
  // Namespace Docker isolate names so another test process can use the same fixture.
  const uuidPrefix = config.prefix;
  let id;
  const uuid = t.mock.method(
    crypto,
    'randomUUID',
    () => `${uuidPrefix}${String(++id).padStart(12, '0')}`,
  );
  syncBuiltinESMExports();
  t.after(() => {
    uuid.mock.restore();
    syncBuiltinESMExports();
  });
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    requests.push(url);
    const page = pages.find((page) => page.url === url);
    assert(page, `Unexpected offline fetch: ${url}`);
    return new Response(page.body, {
      status: page.status,
      headers: {
        'content-type': page.contentType,
        ...page.safePaginationHeaders,
      },
    });
  });
  t.mock.method(console, 'log', () => {});

  if (config.mode === 'verify') {
    const prior = JSON.parse(await readFile(config.priorReceipt));
    process.env.COLLECTION_MODE = 'verify-state';
    process.env.RUNNER_TEMP = await mkdtemp(join(scratch, 'verify-'));
    phase('verify');
    const start = performance.now();
    await runCollection({ loadServices: () => services, createStore: () => seedStore });
    const result = JSON.parse(
      await readFile(join(process.env.RUNNER_TEMP, 'publication/summary.json')),
    );
    assert.equal(result.status, 'verified');
    assert.equal(result.lastCollectionDiagnostics.reportSha256, prior.report);
    assert.equal(result.checkpointSequence, seeded.manifest.sequence);
    assert(result.transfer.reservedBytes <= 32 * 1024 ** 2);
    assert.deepEqual(seedStore.puts, []);
    assert.deepEqual(seedStore.deletes, []);
    assert.deepEqual(requests, []);
    console.error(
      'STRESS_RESULT',
      JSON.stringify({
        mode: 'verify',
        ms: performance.now() - start,
        transfer: result.transfer,
        writes: 0,
        fetches: 0,
      }),
    );
    return;
  }

  async function run(mode) {
    const store = memory();
    for (const [key, value] of seedStore.blobs) store.blobs.set(key, value);
    const startUsed = await store.usedBytes();
    if (mode === 'stale') {
      store.changeAfterGet = seeded.manifest.files.find(
        (f) => f.path === 'data/master.json',
      ).object.key;
    }
    process.env.RUNNER_TEMP = await mkdtemp(join(scratch, `${mode}-`));
    const root = join(process.env.RUNNER_TEMP, 'collector-state');
    id = config.sequence === 1 ? 0 : 100;
    requests.length = 0;
    phase(mode, process.env.RUNNER_TEMP);
    const before = performance.now();
    const execute = runCollection({
      loadServices: () => services,
      createStore: () => store,
      ...(mode !== 'stock' && {
        offlineReplay: {
          sealFailedReplayInputs,
          saveOfflineReplayCheckpoint,
        },
      }),
    });
    if (mode === 'stale') await assert.rejects(execute, /Stale object checkpoint writer/);
    else await execute;
    const ms = performance.now() - before;
    assert.deepEqual(requests.toSorted(), pages.map((p) => p.url).toSorted());
    if (mode === 'stale') {
      assert.deepEqual(store.blobs.get(objectLatestKey).bytes, originalCheckpoint);
      assert.deepEqual(store.puts, []);
      assert.deepEqual(store.deletes, []);
      assert.deepEqual(await readPublicationPointer(store), originalPublication);
      console.error(
        'STRESS_RESULT',
        JSON.stringify({ mode, ms, writes: 0, deletes: 0, unchangedPublication: true }),
      );
      return null;
    }
    const summary = JSON.parse(
      await readFile(join(process.env.RUNNER_TEMP, 'publication/summary.json')),
    );
    assert.equal(summary.status, 'candidate');
    assert.equal(summary.collection.accepted, 1);
    assert.equal(summary.collection.rejected, 1);
    assert.equal(summary.paidModelCalls, 0);
    assert(summary.transfer.reservedBytes <= objectPolicy.collectionReadBytes);
    const checkpoint = await latest(store);
    assert(checkpoint.manifest.retained.every(({ objects }) => objects?.captures && objects.other));
    assert(!checkpoint.pointer.maintenance);
    assert(store.blobs.has(protectedPack));
    assert(
      store.puts.filter((key) => key.startsWith(`${objectPrefix}objects/`)).length <=
        objectPolicy.maxNewObjects,
    );
    assert((await store.usedBytes()) <= limits.store);
    const publication = await readSnapshotPublication(store, await readPublicationPointer(store));
    assert.deepEqual(
      publication.snapshot.events.map((event) => event.title),
      [title],
    );
    await assert.rejects(readFile(join(root, html)), { code: 'ENOENT' });
    const report = await readFile(join(root, reportPath(summary.runId)));
    const failed = JSON.parse(report).collection.results.find(
      (p) => p.providerId === so36.definition.id,
    );
    assert.equal(failed.disposition, 'quarantined');
    assert(failed.sources[0].diagnostics.some(({ code }) => code === 'so36-unexpected-pagination'));
    console.error(
      'STRESS_RESULT',
      JSON.stringify({
        mode,
        sequence: config.sequence,
        ms,
        master: checkpoint.manifest.files.find((f) => f.path === 'data/master.json'),
        gc: summary.garbageCollection,
        transfer: summary.transfer,
        written: summary.checkpointWrittenBytes,
        startUsed,
        endUsed: await store.usedBytes(),
        objectPuts: store.puts.filter((key) => key.startsWith(`${objectPrefix}objects/`)).length,
        pointerWrites: store.pointerWrites.length,
      }),
    );
    await rm(root, { recursive: true }); // Cold replay cannot recover from local staging.
    return { store, checkpoint, report, failed, publication, summary, ms };
  }

  const outcome = await run(config.mode);
  if (!outcome) return;
  if (config.nextState) await writeFile(config.nextState, serialize(outcome.store.blobs));
  let coldStats = null;
  if (config.mode.startsWith('replay')) {
    const enhanced = outcome;
    const coldRead = (b) =>
      readFailedReplayInputs({
        store: enhanced.store,
        scratch,
        runId: enhanced.summary.runId,
        now,
        manifestSha256: enhanced.checkpoint.pointer.manifest.sha256,
        budget: b,
      });
    const coldBudget = budget();
    const coldStart = performance.now();
    const cold = await coldRead(coldBudget);
    assert(cold, 'the hosted run committed a replay binding before its source bytes were pruned');
    assert.equal(cold.binding.reportSha256, sha256(enhanced.report));
    assert.deepEqual(cold.contents.get(html), Buffer.from(responses[0].body));
    assert.deepEqual(
      cold.binding.graphs.map(({ providerId, requests }) => [
        providerId,
        requests.map(({ slot }) => slot),
      ]),
      [['provider:so36', [0, 1]]],
    );
    const graph = cold.binding.graphs[0];
    let slot = 0;
    const replayed = await so36.collect(
      { runId: cold.binding.runId, scope: enhanced.failed.requestedScope },
      {
        clock: () => now,
        transport: {
          async get(url, _signal, sourceBudget, representation) {
            const request = graph.requests[slot++];
            const native = JSON.parse(cold.contents.get(request.sidecar));
            assert.equal(url, native.requestedUrl);
            assert.equal(representation, slot === 1 ? 'html' : 'json');
            sourceBudget.remainingRequests--;
            return {
              ...native,
              url: native.finalUrl,
              body: cold.contents.get(`${captureRoot}/sha256/${request.bodySha256}`),
              capture: { sha256: request.bodySha256 },
            };
          },
        },
      },
    );
    assert.equal(slot, 2);
    assert.deepEqual(replayed, enhanced.failed);
    assert.equal(requests.length, pages.length, 'cold replay did not fetch from any source');
    coldStats = { ...coldBudget.summary(), ms: performance.now() - coldStart };
    if (config.priorReceipt) {
      const previous = JSON.parse(await readFile(config.priorReceipt));
      assert(enhanced.store.blobs.has(previous.pack));
      assert.equal(
        await recover(
          enhanced.store,
          scratch,
          enhanced.checkpoint,
          previous.runId,
          Date.parse(now) - start,
        ),
        null,
      );
      const pack = enhanced.checkpoint.manifest.files.find((f) => f.path === html).object.key;
      const reads = enhanced.store.gets.length;
      const exact =
        coldBudget.receivedBytes -
        enhanced.store.blobs.get(objectLatestKey).bytes.length +
        objectPointerReadLimit;
      await assert.rejects(coldRead(new TransferBudget(exact - 1)), /Transfer budget exhausted/);
      assert(!enhanced.store.gets.slice(reads).includes(pack));
      enhanced.store.changeAfterGet = pack;
      await assert.rejects(coldRead(budget()), /Replay authority changed/);
      console.error(
        'STRESS_CONTROL',
        JSON.stringify({ shortBudgetBeforePayload: true, changedAuthorityRejected: true }),
      );
    }
  } else {
    assert.equal(
      await recover(
        outcome.store,
        scratch,
        outcome.checkpoint,
        outcome.summary.runId,
        Date.parse(now) - start,
      ),
      null,
    );
  }
  const {
    checkpoint,
    checkpointId,
    checkpointAddedBytes,
    checkpointWrittenBytes,
    garbageCollection,
    ...publicFacts
  } = JSON.parse(outcome.publication.provenanceBytes);
  await writeFile(
    config.receipt,
    JSON.stringify({
      files: files(outcome.checkpoint),
      report: sha256(outcome.report),
      snapshot: sha256(outcome.publication.bytes),
      publicFacts,
      runId: outcome.summary.runId,
      pack: outcome.checkpoint.manifest.files.find((f) => f.path === html)?.object.key,
      gc: outcome.summary.garbageCollection,
      fence: outcome.store.pointerWrites.map((p) => !!p.maintenance),
      deletes: outcome.store.deletes,
      transfer: outcome.summary.transfer,
      written: outcome.summary.checkpointWrittenBytes,
      coldStats,
    }),
  );
});
