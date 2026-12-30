import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto, { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import {
  home,
  response,
  row,
  syntheticBundle,
  syntheticTransition,
} from '../../apps/event-collector/acceptance/fixtures/venue-machine.mjs';
import { collect } from '../../apps/event-collector/dist/collector/collect.js';
import { emptyIdentityState } from '../../apps/event-collector/dist/events/identity.js';
import { emptyLifecycleState } from '../../apps/event-collector/dist/events/lifecycle-state.js';
import { createMaintenanceStore } from '../../apps/event-collector/dist/maintenance/candidates.js';
import {
  VenueBundleResponseSchema,
  VenueReplaySuiteSchema,
} from '../../apps/event-collector/dist/maintenance/venue-contract.js';
import { canonical, digest } from '../../apps/event-collector/dist/maintenance/venue-data.js';
import {
  adapter as so36,
  bundle,
} from '../../apps/event-collector/dist/generated-venues/so36/so36-programme-v15/adapter.js';
import {
  combineGeneratedRegistry,
  createVenueAdapter,
} from '../../apps/event-collector/dist/maintenance/venue-runtime.js';
import { exportPublicSnapshot } from '../../apps/event-collector/dist/snapshot/export.js';
import { SourceTransport } from '../../apps/event-collector/dist/sources/transport.js';
import { MasterSchema } from '../../apps/event-collector/dist/storage/master.js';
import { incidentSummary } from '../collection/diagnostics.mjs';
import { readIncidentRouting } from '../collection/incident-brief.mjs';
import { reportPath } from '../collection/object-paths.mjs';
import { retainOperationalState } from '../collection/retention-state.mjs';
import { runCollection } from '../collection/run.mjs';
import {
  publishSnapshot,
  readPublicationPointer,
  readSnapshotPublication,
  stageR2Release,
} from '../collection/snapshot-publication.mjs';
import { stageAgentSuccessor } from '../collection/stage-agent-successor.mjs';
import { captureRoot } from './retained-evidence.mjs';
import {
  sealFailedReplayInputs,
  readFailedReplayInputs,
  saveOfflineReplayCheckpoint,
} from './failed-replay.mjs';
import { readIncidentHandoff } from './incident-handoff.mjs';
import {
  objectLatestKey,
  objectPointerReadLimit,
  objectPolicy,
  objectPrefix,
  readLatestObjects,
  restoreObjectPaths,
  saveObjectCheckpoint,
  TransferBudget,
} from './objects.mjs';
import { limits, reportCaptureIndexPath, sha256 } from './store.mjs';

const fixture = async (path) => JSON.parse(await readFile(new URL(path, import.meta.url)));
const {
  master: { registry: fixtureRegistry },
} = await fixture('../../apps/event-collector/acceptance/fixtures/recovery-drill.json');
const responses = (
  await fixture('../../apps/event-collector/tests/fixtures/so36/programme-v1-replay.json')
).find((row) => row.id === 'unexpected-continuation').input.responses;
const urls = ['https://example.invalid/menu', 'https://example.invalid/feed'];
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

async function restore(store, root, base, paths, createRoot = true) {
  await restoreObjectPaths({
    store,
    root,
    latest: base,
    paths,
    createRoot,
    budget: budget(),
    validateMaster,
  });
}

async function retention(store, root, base, now) {
  const priorFiles = new Map(base ? files(base) : []);
  if (priorFiles.has(reportCaptureIndexPath))
    await restore(store, root, base, [reportCaptureIndexPath], false);
  return retainOperationalState({
    root,
    now,
    master: JSON.parse(await readFile(join(root, 'data/master.json'))),
    priorPaths: [...priorFiles.keys()],
    priorFiles,
    restoreMissing: (paths) => restore(store, root, base, paths, false),
  });
}

async function collectFixture({
  root,
  ms = 0,
  mode,
  sourceStatus = 'failed',
  neighbors = [],
  bodies = responses.map((r) => Buffer.from(r.body)),
}) {
  const registry = structuredClone(fixtureRegistry);
  const definition = registry.providers[0];
  if (['interleaved', 'unowned', 'foreign', 'swap'].includes(mode)) {
    registry.sources.push({ ...registry.sources[0], id: 'source:second', adapterVersion: '2' });
    definition.sourceIds.push('source:second');
  }
  const neighborAdapters = {};
  for (const [position, count] of neighbors) {
    const venueId = `venue:${position}`;
    const sourceId = `source:${position}`;
    const providerId = `provider:${position}`;
    const provider = {
      ...definition,
      id: providerId,
      venueId,
      sourceIds: [sourceId],
      locationIds: [],
    };
    registry.venues.push({
      ...registry.venues[0],
      id: venueId,
      aliases: [],
      name: position,
      locationIds: [],
    });
    registry.sources.push({
      ...registry.sources[0],
      id: sourceId,
      servedVenueIds: [venueId],
      servedLocationIds: [],
    });
    registry.providers.splice(position === 'before' ? 0 : registry.providers.length, 0, provider);
    neighborAdapters[providerId] = {
      definition: provider,
      async collect({ runId, scope }, { transport, clock }) {
        for (let i = 0; i < count; i++) await transport.get(urls[0]);
        const common = {
          schemaVersion: 1,
          runId,
          startedAt: clock(),
          finishedAt: clock(),
          requestedScope: scope,
        };
        const reasons = [
          { code: 'other-rejection', message: 'Unrelated test provider', evidence: [] },
        ];
        return {
          ...common,
          providerId,
          disposition: 'quarantined',
          health: 'failed',
          acceptedPartitions: [],
          reasons,
          sources: [
            {
              ...common,
              sourceId,
              adapterVersion: '1',
              status: 'failed',
              scopeComplete: false,
              scopeEvidence: [],
              requestCount: count,
              partitions: [],
              observations: [],
              diagnostics: reasons,
            },
          ],
        };
      },
    };
  }
  const { sourceIds } = definition;
  const paths = {
    masterPath: join(root, 'data/master.json'),
    reportDirectory: join(root, 'data/runs'),
    captureDirectory: join(root, captureRoot),
    ledgerDirectory: join(root, '.local/event-collector/budget-ledgers'),
  };
  for (const path of [dirname(paths.masterPath), ...Object.values(paths).slice(1)])
    await mkdir(path, { recursive: true });
  const clock = () => at(ms);
  let calls = 0;
  const originalSidecars = [];
  const result = await collect(
    { allPublished: true },
    {
      paths,
      registry,
      clock,
      allocateRunId: () => `run:failed-replay-${ms}`,
      captureReplayInputs: mode !== 'disabled',
      createRuntime({ runId, sourceRuntime }) {
        const transport = new SourceTransport({
          ...sourceRuntime,
          runId,
          captureRoot: paths.captureDirectory,
          allowedHosts: ['example.invalid'],
          now: () => start + ms,
          sleep: async () => {},
          async fetch(url) {
            const n = ++calls,
              i = urls.indexOf(url);
            assert(i >= 0, 'fixture never uses a live route');
            if (mode === 'retry' && n === 1) return new Response(null, { status: 503 });
            if (mode === 'redirect' && n === 1)
              return new Response(null, { status: 302, headers: { location: urls[1] } });
            if (mode === 'missing' && i === 0) throw Error('fixture response unavailable');
            return new Response(bodies[i], {
              status: ['terminal', 'swap'].includes(mode) && i === 1 ? 404 : 200,
              headers: {
                'content-type': responses[i].contentType,
                ...responses[i].safePaginationHeaders,
              },
            });
          },
        });
        return { clock, transport };
      },
      adapters: {
        ...neighborAdapters,
        [definition.id]: {
          definition,
          async collect({ runId, scope }, runtime) {
            const last = new Map();
            const returned = [];
            for (const [i, url] of urls.entries())
              for (const [s, id] of sourceIds.entries()) {
                const sourceId =
                  i === 0 && s === 0 && mode === 'unowned'
                    ? undefined
                    : i === 0 && s === 0 && mode === 'foreign'
                      ? 'source:foreign'
                      : id;
                const sourceBudget =
                  sourceIds.length > 1
                    ? { sourceId, remainingRequests: 10, deadline: start + ms + 60000 }
                    : undefined;
                try {
                  const res = await runtime.transport.get(
                    url,
                    undefined,
                    sourceBudget,
                    i ? 'json' : 'html',
                  );
                  if (mode === 'swap') returned.push(res.capture);
                  if (i === 1) last.set(id, res.capture.sha256);
                } catch (error) {
                  if (mode === 'swap') returned.push(error.capture);
                  if (i === 1 && error.capture) last.set(id, error.capture.sha256);
                }
              }
            if (mode === 'swap') {
              originalSidecars.push(...returned.map((capture) => basename(capture.provenancePath)));
              for (const [a, b] of [
                [returned[0], returned[1]],
                [returned[2], returned[3]],
              ]) {
                const original = { ...a };
                Object.assign(a, b);
                Object.assign(b, original);
              }
            }
            const sources = sourceIds.map((sourceId) => {
              const evidence = last.has(sourceId)
                ? [
                    {
                      sourceId,
                      runId,
                      url: urls[1],
                      captureHash: last.get(sourceId),
                      locator: 'Link',
                      excerpt: null,
                    },
                  ]
                : [];
              return {
                schemaVersion: 1,
                sourceId,
                adapterVersion: registry.sources.find((s) => s.id === sourceId).adapterVersion,
                runId,
                startedAt: clock(),
                finishedAt: clock(),
                requestedScope: scope,
                status: sourceStatus,
                scopeComplete: false,
                scopeEvidence: [],
                requestCount: ['retry', 'redirect', 'count'].includes(mode) ? 3 : 2,
                partitions: [],
                observations: [],
                diagnostics: [
                  {
                    code: 'unexpected-continuation',
                    message: 'Fixture continuation failure',
                    evidence,
                  },
                ],
              };
            });
            return {
              schemaVersion: 1,
              providerId: definition.id,
              runId,
              requestedScope: scope,
              startedAt: clock(),
              finishedAt: clock(),
              disposition: 'quarantined',
              health: 'failed',
              sources,
              acceptedPartitions: [],
              reasons: sources[0].diagnostics,
            };
          },
        },
      },
    },
  );
  assert.equal(result.committed, true, JSON.stringify(result.diagnostics));
  assert.equal(
    result.collection.results.find((p) => p.providerId === definition.id).sources.length,
    sourceIds.length,
  );
  return {
    result,
    paths,
    sealed: await sealFailedReplayInputs(result, paths.captureDirectory),
    bodies,
    originalSidecars,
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

test('cold handoff preserves a large selected prior without displacing a peer graph and holds stale routes', async (t) => {
  const scratch = await temp(t);
  const root = join(scratch, 'writer');
  const paths = {
    masterPath: join(root, 'data/master.json'),
    reportDirectory: join(root, 'data/runs'),
    captureDirectory: join(root, captureRoot),
    ledgerDirectory: join(root, '.local/event-collector/budget-ledgers'),
  };
  for (const path of [dirname(paths.masterPath), ...Object.values(paths).slice(1)])
    await mkdir(path, { recursive: true });
  const bundle = syntheticBundle();
  const peerBundle = JSON.parse(
    JSON.stringify(bundle)
      .replaceAll('synthetic', 'neighbor')
      .replaceAll('/programme', '/neighbor'),
  );
  const transition = (input, helpers) => {
    if (!Array.isArray(JSON.parse(input.response.body).rows))
      throw Error('invalid-calendar-layout');
    const out = syntheticTransition(input, helpers);
    for (const observation of out.page.observations) {
      observation.facts.description =
        'Berlin musicians perform a programme of contemporary chamber pieces in the main hall. ' +
        'The evening includes a short introduction by the ensemble and a conversation after the performance. Seating is unreserved.';
    }
    return out;
  };
  const adapter = createVenueAdapter(bundle, transition);
  const peer = createVenueAdapter(peerBundle, transition);
  const registry = combineGeneratedRegistry(
    { schemaVersion: 1, venues: [], locations: [], sources: [], providers: [] },
    [bundle, peerBundle],
  );
  const providerId = adapter.definition.id;
  const [sourceId] = adapter.definition.sourceIds;
  const priorBody = {
    rows: Array.from({ length: 270 }, (_, i) =>
      row(
        `concert-${i}`,
        `Concert ${i + 1}: Berlin chamber music in the main hall, a Sunday programme of contemporary compositions`,
      ),
    ),
  };
  const changedBody = { rows: null, layout: 'changed' };
  const peerBody = { rows: null, layout: 'neighbor changed' };
  const from = '2026-10-19';
  const collectOne = (ms, body) =>
    collect(
      { from, ...(ms === 0 && { venueIds: [adapter.definition.venueId] }) },
      {
        paths,
        registry,
        clock: () => at(ms),
        allocateRunId: () => `run:handoff-${ms}`,
        adapters: { [providerId]: adapter, [peer.definition.id]: peer },
        captureReplayInputs: true,
        createRuntime: ({ runId, sourceRuntime }) => ({
          transport: new SourceTransport({
            ...sourceRuntime,
            runId,
            captureRoot: paths.captureDirectory,
            allowedHosts: ['official.example'],
            now: () => start + ms,
            fetch: async (url) => Response.json(url === home ? body : peerBody),
          }),
        }),
      },
    );
  const prior = await collectOne(0, priorBody);
  assert.equal(prior.collection.results[0].disposition, 'accepted');
  const accepted = prior.collection.results[0].sources[0];
  const priorBytes = Buffer.byteLength(JSON.stringify(accepted));
  assert.equal(accepted.observations.length, 270);
  assert(
    priorBytes > 400_000 && priorBytes < 500_000,
    `Expected production-scale prior, got ${priorBytes} bytes`,
  );
  t.diagnostic(`270-observation synthetic prior: ${priorBytes} bytes`);
  const ordinaryStore = memory();
  await saveObjectCheckpoint(context(ordinaryStore, root, null, at(0)));
  const predecessor = await latest(ordinaryStore);
  const failed = await collectOne(1000, changedBody);
  assert.deepEqual(
    failed.collection.results.map((p) => p.disposition),
    ['quarantined', 'quarantined'],
  );
  const { runId } = failed;
  const proofTime = at(1000);
  await saveObjectCheckpoint(context(ordinaryStore, root, predecessor, proofTime));
  const ordinary = await latest(ordinaryStore);
  const later = await saveObjectCheckpoint(context(ordinaryStore, root, ordinary, at(2000)));
  const store = memory();
  const args = context(store, root, null, proofTime, [], { scratch });
  const pilot = { workflowRun: 1, installed: new Set([providerId, peer.definition.id]) };
  const saved = await saveOfflineReplayCheckpoint({
    ...args,
    sealed: await sealFailedReplayInputs(failed, paths.captureDirectory, args.sourceCommit, pilot),
  });
  assert.equal(saved.replayGraphs, 2);
  const restricted = await sealFailedReplayInputs(
    failed,
    paths.captureDirectory,
    args.sourceCommit,
    {
      ...pilot,
      installed: new Set([providerId]),
    },
  );
  assert.deepEqual(
    restricted.binding.graphs.map((g) => g.providerId),
    [providerId],
  );
  const oversize = memory();
  const oversizeContext = context(oversize, root, null, proofTime, [], { scratch });
  const huge = structuredClone(accepted);
  for (const observation of huge.observations)
    observation.facts.description = 'description '.repeat(300);
  assert(Buffer.byteLength(JSON.stringify(huge)) > 1024 ** 2);
  const oversized = await saveOfflineReplayCheckpoint({
    ...oversizeContext,
    sealed: await sealFailedReplayInputs(
      {
        ...failed,
        replayRequests: failed.replayRequests.map((r) =>
          r.providerId === providerId ? { ...r, previous: huge } : r,
        ),
      },
      paths.captureDirectory,
      args.sourceCommit,
    ),
  });
  assert.equal(oversized.replayGraphs, 2);
  const legacyStore = memory();
  const legacy = await saveOfflineReplayCheckpoint({
    ...context(legacyStore, root, null, proofTime),
    scratch,
    sealed: await sealFailedReplayInputs(failed, paths.captureDirectory),
  });
  await rm(root, { recursive: true });
  const origin = {
    workflowRun: 1,
    runId,
    headSha: args.sourceCommit,
    manifestSha256: saved.pointer.manifest.sha256,
  };
  const repository = { id: 20, full_name: 'blessanm86/raus-in-berlin' };
  const bot = { login: 'github-actions[bot]' };
  const runLine = (workflowRun) =>
    `Run: https://github.com/${repository.full_name}/actions/runs/${workflowRun}`;
  const getRouting = (comments = [], commentCount = comments.length) =>
    readIncidentRouting(
      1,
      1,
      async (path) => {
        if (path === 'actions/runs/1/attempts/1')
          return {
            id: 1,
            run_attempt: 1,
            path: '.github/workflows/collector.yml',
            head_branch: 'main',
            repository,
            head_repository: repository,
            head_sha: origin.headSha,
            conclusion: 'success',
            run_started_at: proofTime,
            updated_at: at(2000),
          };
        if (path === 'actions/runs/1/artifacts?name=collection-incidents-1')
          return {
            total_count: 1,
            artifacts: [
              {
                name: 'collection-incidents-1',
                size_in_bytes: 1000,
                expired: false,
                workflow_run: {
                  id: 1,
                  head_branch: 'main',
                  head_sha: origin.headSha,
                  repository_id: repository.id,
                  head_repository_id: repository.id,
                },
              },
            ],
          };
        if (path.startsWith('issues?'))
          return [adapter, peer].map(({ definition }, i) => ({
            number: i + 2,
            state: 'open',
            user: bot,
            comments: i === 0 ? commentCount : 0,
            labels: [{ name: 'incident' }, { name: definition.venueId }],
            created_at: at(1500),
            body: `<!-- collector-incident:${definition.id} -->\n${runLine(1)}\n\nCodes: layout.`,
          }));
        assert.equal(path, 'issues/2/comments?per_page=100');
        return comments;
      },
      async () =>
        JSON.stringify({
          ...incidentSummary(
            failed.collection,
            registry,
            undefined,
            undefined,
            undefined,
            failed.failedRequests,
          ),
          collectorRunId: runId,
        }),
    );
  const routing = await getRouting();
  const route = routing.routes.find((row) => row.providerId === providerId);
  assert.equal(route.routeAtRun, 'investigate-isolated');
  const handoff = (override) =>
    readIncidentHandoff({
      store,
      origin,
      routing,
      providerId,
      scratch,
      now: proofTime,
      budget: budget(),
      ...override,
    });
  const writes = store.puts.length;
  const { authorInput, verifier } = await handoff();
  await assert.rejects(
    handoff({
      origin: { ...origin, workflowRun: 19 },
      routing: { ...routing, run: 19 },
    }),
    /no pinned replay/,
  );
  assert.deepEqual(authorInput, {
    sourceId,
    scope: { kind: 'date-bounded', from, to: null },
    referenceTime: proofTime,
    diagnostic: 'invalid-calendar-layout',
    response: { url: home, contentType: 'application/json', body: JSON.stringify(changedBody) },
  });
  assert.deepEqual(verifier.input.previous, accepted);
  assert.equal(verifier.input.responses[0].representation, 'json');
  assert.equal(verifier.expectedFailure.diagnostics[0].code, 'invalid-calendar-layout');
  assert.equal(
    verifier.coldEvidenceHash,
    digest(
      canonical({
        input: verifier.input,
        expectedFailure: failed.collection.results.find((p) => p.providerId === providerId)
          .sources[0],
      }),
    ),
  );
  assert.equal(sha256(verifier.body), sha256(JSON.stringify(changedBody)));
  const peerInput = { providerId: peer.definition.id };
  const peerHandoff = await handoff(peerInput);
  assert.equal(peerHandoff.verifier.input.previous, null);
  assert.equal(sha256(peerHandoff.verifier.body), sha256(JSON.stringify(peerBody)));
  // The workflow summary carries the same run ID and route fields without a sealed binding.
  // A wrong reader would pick the current master's state or silently use null for both sources.
  const ordinaryOrigin = { ...origin, manifestSha256: ordinary.pointer.manifest.sha256 };
  const readOrdinary = (overrides) =>
    handoff({
      origin: ordinaryOrigin,
      store: ordinaryStore,
      checkpointKind: 'ordinary',
      now: at(2000),
      ...overrides,
    });
  await t.test(
    'ordinary checkpoint proves adapter previous and keeps accepted bytes separate',
    async () => {
      assert.equal(await recover(ordinaryStore, scratch, later, runId, 2000), null);
      const ordinaryWrites = ordinaryStore.puts.length;
      const exact = await readOrdinary();
      assert.deepEqual(exact.authorInput, authorInput);
      assert.deepEqual(exact.verifier.input.previous, accepted);
      assert.equal(exact.verifier.coldEvidenceHash, verifier.coldEvidenceHash);
      assert.deepEqual(
        exact.verifier.report,
        failed.collection.results.find((p) => p.providerId === providerId),
      );
      assert.deepEqual(exact.verifier.corroboration.report, prior.collection.results[0]);
      assert.deepEqual(exact.verifier.corroboration.outcome, accepted);
      assert.equal(exact.verifier.corroboration.body.toString(), JSON.stringify(priorBody));
      assert.deepEqual(await readOrdinary(peerInput), {
        ...peerHandoff,
        verifier: {
          ...peerHandoff.verifier,
          report: failed.collection.results.find((p) => p.providerId === peerInput.providerId),
        },
      });
      await assert.rejects(
        readOrdinary({
          origin: { ...ordinaryOrigin, manifestSha256: later.pointer.manifest.sha256 },
        }),
        /did not first commit/,
      );

      const reads = ordinaryStore.gets.length;
      const superseded = { ...route, current: { ...route.current, supersededByAcceptedRun: 2 } };
      await assert.rejects(
        readOrdinary({ routing: { ...routing, routes: [superseded] } }),
        /no current isolated route/,
      );
      assert.equal(ordinaryStore.gets.length, reads);

      const baseMaster = predecessor.manifest.files.find((f) => f.path === 'data/master.json');
      ordinaryStore.failGet = baseMaster.object.key;
      await assert.rejects(readOrdinary(peerInput), /GET failed/);
      ordinaryStore.failGet = null;
      ordinaryStore.changeAfterGet = baseMaster.object.key;
      await assert.rejects(readOrdinary(), /authority changed/);
      assert.equal(ordinaryStore.puts.length, ordinaryWrites);
    },
  );
  await t.test(
    'staging binds explicit null and accepted priors to their frozen graphs',
    async () => {
      const cas = createMaintenanceStore(join(scratch, '.local/event-collector/maintenance/stage'));
      for (const [baseline, cold] of [
        [bundle, (await readOrdinary()).verifier],
        [peerBundle, peerHandoff.verifier],
      ]) {
        const path = `tests/fixtures/${baseline.slug}/public.json`;
        const copy = structuredClone(baseline);
        copy.registry.providers[0].fixturePaths = [path];
        const bundleHash = await cas.save(VenueBundleResponseSchema, copy);
        const inputHash = await cas.put(canonical(cold.input));
        // Pin the incident at the staging boundary. These controls are never replayed:
        // even a valid cold graph must stop at the public fixture guard below.
        const cases = ['training', 'held-out', 'changed-layout', 'previous-good'].map((split) => ({
          id: split,
          split,
          productionGroup: split,
          inputHash: split === 'training' ? inputHash : '0'.repeat(64),
          expectation: { kind: 'value', value: { source: accepted, requests: [] } },
        }));
        const suiteHash = await cas.save(VenueReplaySuiteSchema, {
          schemaVersion: 1,
          kind: 'venue-graph-suite',
          bundleHash,
          cases,
        });
        const { previous, ...withoutPrior } = cold.input;
        const bytes = Buffer.from(
          JSON.stringify([
            {
              input: {
                ...withoutPrior,
                runId: 'run:public-lookalike',
                previous: null,
                responses: [{ ...cold.input.responses[0], body: cold.body.toString() }],
              },
            },
          ]),
        );
        const outputDirectory = join(scratch, `staged-${baseline.slug}`);
        const stage = (input) =>
          stageAgentSuccessor({
            store: cas,
            cold: { ...cold, input },
            proof: {
              baselineBundleHash: bundleHash,
              suiteHash,
              incidentId: 'training',
              coldEvidenceHash: cold.coldEvidenceHash,
            },
            candidateParser: copy.parser.code,
            approvedParserHash: digest(copy.parser.code),
            publicFixture: { path, bytes, sha256: digest(bytes) },
            repository: process.cwd(),
            outputDirectory,
          });
        await assert.rejects(stage(cold.input), /Public fixture must be separate/);
        await assert.rejects(stage(withoutPrior), /Cold graph must explicitly record its prior/);
        if (previous !== null) {
          await assert.rejects(
            stage({ ...withoutPrior, previous: null }),
            /Cold graph or prior differs/,
          );
          await assert.rejects(
            stage(
              JSON.parse(canonical(cold.input).replaceAll(previous.runId, 'run:different-prior')),
            ),
            /Cold graph or prior differs/,
          );
        }
        await assert.rejects(readFile(outputDirectory), { code: 'ENOENT' });
      }
    },
  );
  const oversizedInput = {
    store: oversize,
    origin: { ...origin, manifestSha256: oversized.pointer.manifest.sha256 },
  };
  await assert.rejects(handoff(oversizedInput), /prior is not an earlier exact-scope/);
  assert.deepEqual(await handoff({ ...oversizedInput, ...peerInput }), peerHandoff);
  await assert.rejects(
    handoff({ routing: { ...routing, collectorRunId: prior.runId } }),
    /pinned first attempt/,
  );
  for (const [body, time] of [
    [`${runLine(2)}\n\nCodes: layout.`, at(3000)],
    [`Provider accepted again.\n\n${runLine(2)}`, at(3000)],
    [`${runLine(2)}\n\nCodes: layout.`, at(1500)],
  ]) {
    const stale = await getRouting([
      { user: bot, created_at: time, body: `<!-- collector-run:2:1 -->\n${body}` },
    ]);
    const historical = stale.routes.find((row) => row.providerId === providerId);
    assert.equal(historical.routeAtRun, route.routeAtRun);
    assert.deepEqual(historical.current, { issue: 2, issueState: 'open' });
    await assert.rejects(handoff({ routing: stale }), /no current isolated route/);
  }
  await assert.rejects(handoff({ routing: await getRouting([], 1) }), /no current isolated route/);
  await assert.rejects(
    handoff({ routing: { ...routing, routes: [{ ...route, adapterVersion: 'other' }] } }),
    /exact reported source failure/,
  );
  await assert.rejects(
    handoff({
      store: legacyStore,
      origin: {
        ...origin,
        manifestSha256: legacy.pointer.manifest.sha256,
      },
    }),
    /no pinned replay with prior context/,
  );
  assert.equal(store.puts.length, writes);
});

test('cold replay retains a quarantined partial source only with complete direct responses', async (t) => {
  const scratch = await temp(t);
  for (const mode of ['missing', 'redirect']) {
    const { result, sealed } = await collectFixture({
      root: join(scratch, mode),
      sourceStatus: 'partial',
      mode,
    });
    assert.equal(result.collection.results[0].sources[0].status, 'partial');
    assert.equal(sealed, null, mode);
  }

  const root = join(scratch, 'direct');
  const store = memory();
  const { result, paths, bodies } = await collectFixture({ root, sourceStatus: 'partial' });
  // Keep the same valid report while crossing the former 4 MiB decoded limit.
  const report = Buffer.concat([
    await readFile(result.reportPath),
    Buffer.alloc(4 * 1024 ** 2, 32),
  ]);
  await writeFile(result.reportPath, report);
  const sealed = await sealFailedReplayInputs(result, paths.captureDirectory);
  assert(sealed, 'the valid detailed report fits the maintenance replay limit');
  assert.equal(result.collection.results[0].disposition, 'quarantined');
  assert.equal(result.collection.results[0].sources[0].status, 'partial');
  await retention(store, root, null, at(0));
  await assert.rejects(readFile(join(root, bodyPath(bodies[0]))), { code: 'ENOENT' });
  const saved = await saveOfflineReplayCheckpoint({
    ...context(store, root, null, at(0)),
    scratch,
    sealed,
  });
  assert.equal(saved.replayGraphs, 1);
  await rm(root, { recursive: true });
  const restored = await recover(store, scratch, saved, result.runId, 0);
  assert.deepEqual(
    restored.binding.graphs[0].requests.map((r) => r.slot),
    [0, 1],
  );
  for (const body of bodies) assert.deepEqual(restored.contents.get(bodyPath(body)), body);
  const cold = join(scratch, 'cold');
  await restore(store, cold, await latest(store), [reportPath(result.runId)]);
  assert.deepEqual(await readFile(join(cold, reportPath(result.runId))), report);
});

test('provider overflow is isolated and the binding admits only whole graphs within 32 slots', async (t) => {
  const scratch = await temp(t);
  for (const [label, neighbors, expected] of [
    [
      'overflow',
      [
        ['before', 33],
        ['after', 33],
      ],
      [['provider:fixture', 2]],
    ],
    [
      'exact',
      [['before', 30]],
      [
        ['provider:before', 30],
        ['provider:fixture', 2],
      ],
    ],
    ['one-slot-short', [['before', 31]], [['provider:before', 31]]],
  ]) {
    const { result, paths, sealed } = await collectFixture({
      root: join(scratch, label),
      neighbors,
    });
    assert(sealed, label);
    const { graphs } = sealed.binding;
    assert.deepEqual(
      graphs.map((g) => [g.providerId, g.requests.length]),
      expected,
      label,
    );
    assert.deepEqual(
      graphs.flatMap((g) => g.requests.map((r) => r.slot)),
      Array.from({ length: expected.reduce((sum, [, n]) => sum + n, 0) }, (_, i) => i),
    );
    if (label === 'exact') {
      const first = result.replayRequests[0].capture;
      const target = result.replayRequests.find((r) => r.providerId === 'provider:fixture');
      const original = target.capture;
      target.capture = first;
      assert.equal(await sealFailedReplayInputs(result, paths.captureDirectory), null, 'alias');
      target.capture = original;
      await rm(result.replayRequests[29].capture.provenancePath);
      const remaining = await sealFailedReplayInputs(result, paths.captureDirectory);
      assert.deepEqual(
        remaining.binding.graphs.map((g) => g.providerId),
        ['provider:fixture'],
      );
      assert.equal(remaining.contents.size, 4, 'no bytes from the rejected graph');
    }
  }
});

test('real capture slots bind identical responses to their source; unsafe or incomplete graphs stay optional', async (t) => {
  const parent = await temp(t);
  const interleaved = await collectFixture({
    root: join(parent, 'interleaved'),
    mode: 'interleaved',
  });
  const gs = interleaved.sealed.binding.graphs;
  assert.deepEqual(
    gs.map((g) => [g.sourceId, g.adapterVersion, g.requests.map((r) => r.slot)]),
    [
      ['source:programme', '1', [0, 2]],
      ['source:second', '2', [1, 3]],
    ],
  );
  assert.deepEqual(...gs.map((g) => g.requests.map((r) => r.bodySha256)));
  assert.notEqual(gs[0].requests[0].sidecar, gs[1].requests[0].sidecar);
  const terminal = await collectFixture({ root: join(parent, 'terminal'), mode: 'terminal' });
  assert.equal(
    JSON.parse(terminal.sealed.contents.get(terminal.sealed.binding.graphs[0].requests[1].sidecar))
      .status,
    404,
  );
  for (const mode of ['disabled', 'missing', 'unowned', 'foreign', 'retry', 'redirect', 'count']) {
    const { result, sealed } = await collectFixture({ root: join(parent, mode), mode });
    assert.equal(sealed, null, mode);
    assert.equal(result.summary.rejected, 1, mode);
    assert.equal(result.summary.accepted, 0, mode);
    if (mode === 'disabled') assert(!Object.hasOwn(result, 'replayRequests'));
  }
  await rm(terminal.result.replayRequests[0].capture.bodyPath);
  assert.equal(
    await sealFailedReplayInputs(terminal.result, terminal.paths.captureDirectory),
    null,
  );
});

test('adapter mutations cannot swap the original success or HTTP-error captures across sources', async (t) => {
  const parent = await temp(t);
  const { sealed, originalSidecars } = await collectFixture({
    root: join(parent, 'swap'),
    mode: 'swap',
  });
  assert.equal(new Set(originalSidecars).size, 4);
  assert.deepEqual(
    sealed.binding.graphs.map((g) => [
      g.sourceId,
      g.requests.map((r) => [
        r.slot,
        basename(r.sidecar),
        JSON.parse(sealed.contents.get(r.sidecar)).status,
      ]),
    ]),
    [
      [
        'source:programme',
        [
          [0, originalSidecars[0], 200],
          [2, originalSidecars[2], 404],
        ],
      ],
      [
        'source:second',
        [
          [1, originalSidecars[1], 200],
          [3, originalSidecars[3], 404],
        ],
      ],
    ],
  );
});

test('cold restore checks exact report, bytes, expiry, authority and pack budget; stock rollback matches ordinary control', async (t) => {
  const p = await temp(t),
    root = join(p, 'source'),
    ordinary = memory(),
    store = memory();
  const { result, sealed, bodies } = await collectFixture({ root });
  await retention(store, root, null, at(0));
  await assert.rejects(readFile(join(root, bodyPath(bodies[0]))), { code: 'ENOENT' });
  const reference = await saveObjectCheckpoint(context(ordinary, root, null, at(0)));
  const saved = await saveOfflineReplayCheckpoint({
    ...context(store, root, null, at(0)),
    scratch: p,
    sealed,
  });
  assert.equal(saved.replayGraphs, 1);
  assert.equal(saved.newObjectCount, reference.newObjectCount + 1);
  const payloadBudget = budget();
  const restored = await recover(store, p, saved, result.runId, 14 * day, payloadBudget);
  for (const body of bodies) assert.deepEqual(restored.contents.get(bodyPath(body)), body);
  for (const r of restored.binding.graphs[0].requests)
    assert.deepEqual(restored.contents.get(r.sidecar), await readFile(join(root, r.sidecar)));
  const pack = saved.manifest.files.find((f) => f.path === bodyPath(bodies[0])).object.key;
  t.diagnostic(
    `Fixture write: +${saved.writtenBytes - reference.writtenBytes} B, +1 object; cold read: ${payloadBudget.attempts} GETs / ${payloadBudget.receivedBytes} B`,
  );
  const reads = store.gets.length;
  assert.equal(await recover(store, p, saved, result.runId, 14 * day + 1), null);
  assert(!store.gets.slice(reads).includes(pack));
  const shortStart = store.gets.length;
  const exact =
    payloadBudget.receivedBytes -
    store.blobs.get(objectLatestKey).bytes.length +
    objectPointerReadLimit;
  await assert.rejects(
    recover(store, p, saved, result.runId, 0, new TransferBudget(exact - 1)),
    /Transfer budget exhausted/,
  );
  assert(!store.gets.slice(shortStart).includes(pack));
  assert(await recover(store, p, saved, result.runId, 0, new TransferBudget(exact)));
  const good = store.blobs.get(pack);
  const broken = Buffer.from(good.bytes);
  broken[0] ^= 1;
  store.blobs.set(pack, { ...good, bytes: broken });
  await assert.rejects(recover(store, p, saved, result.runId, 0), /hash mismatch/);
  store.blobs.set(pack, good);
  store.changeAfterGet = pack;
  await assert.rejects(recover(store, p, saved, result.runId, 0), /authority changed/);

  for (const [s, name] of [
    [store, 'rollback'],
    [ordinary, 'control'],
  ]) {
    const base = await latest(s),
      dest = join(p, name);
    await restore(s, dest, base, ['data/master.json']);
    const retained = await retention(s, dest, base, at(day));
    await saveObjectCheckpoint(context(s, dest, base, at(day), retained.removePaths));
  }
  const rollback = await latest(store);
  assert.deepEqual(files(rollback), files(await latest(ordinary)));
  assert.equal(await recover(store, p, rollback, result.runId, day), null);
  assert.equal(rollback.manifest.retained[0].manifest.sha256, saved.pointer.manifest.sha256);
  const cold = join(p, 'rollback-cold');
  await restore(
    store,
    cold,
    rollback,
    rollback.manifest.files.map((f) => f.path),
  );
  assert.deepEqual(
    await readFile(join(cold, reportPath(result.runId))),
    await readFile(result.reportPath),
  );
  assert.deepEqual(await readFile(join(cold, bodyPath(bodies[1]))), bodies[1]);
  const resumedRoot = join(p, 'resumed');
  await restore(store, resumedRoot, rollback, ['data/master.json']);
  const retained = await retention(store, resumedRoot, rollback, at(2 * day));
  const resumed = await saveOfflineReplayCheckpoint({
    ...context(store, resumedRoot, rollback, at(2 * day), retained.removePaths),
    scratch: p,
    sealed,
  });
  assert.equal(await recover(store, p, resumed, result.runId, 2 * day), null);
});

test('object and store pressure, broken staging and corrupt optional carry commit ordinary state only', async (t) => {
  const p = await temp(t),
    root = join(p, 'source');
  const { sealed, result } = await collectFixture({ root });
  await retention(null, root, null, at(0));
  const expected = memory();
  const reference = await saveObjectCheckpoint(context(expected, root, null, at(0)));
  for (const mode of ['byte', 'object', 'scratch', 'broken']) {
    const store = memory();
    if (mode === 'byte') store.reserved = limits.store - reference.writtenBytes - 64;
    const saved = await saveOfflineReplayCheckpoint({
      ...context(
        store,
        root,
        null,
        at(0),
        [],
        mode === 'object' ? { maxNewObjects: reference.newObjectCount } : {},
      ),
      scratch: mode === 'scratch' ? join(p, 'does-not-exist') : p,
      sealed: mode === 'broken' ? { ...sealed, contents: new Map() } : sealed,
    });
    assert(saved.replayFallback, mode);
    assert.equal(saved.replayGraphs, 0, mode);
    assert.equal(store.puts.length, expected.puts.length, mode);
    assert.equal(store.puts.filter((k) => k === objectLatestKey).length, 1, mode);
    assert.deepEqual(files(saved), files(reference), mode);
  }

  // Both an unacknowledged optional object and a manifest that landed before
  // its response was lost must leave the same ordinary checkpoint current.
  for (const failAt of ['objects', 'manifests']) {
    const store = memory();
    const put = store.put.bind(store);
    let failedKey;
    store.put = async (key, bytes, etag, options) => {
      if (options?.signal && key.startsWith(`${objectPrefix}${failAt}/`)) {
        failedKey = key;
        if (failAt === 'manifests') await put(key, bytes, etag);
        throw Error('Unconfirmed optional immutable write');
      }
      await put(key, bytes, etag);
    };
    const saved = await saveOfflineReplayCheckpoint({
      ...context(store, root, null, at(0)),
      scratch: p,
      sealed,
    });
    assert(failedKey, failAt);
    assert(!store.gets.includes(failedKey), failAt);
    assert.equal(store.pointerWrites.length, 1, failAt);
    assert.deepEqual(files(await latest(store)), files(reference), failAt);
    assert.equal(saved.replayGraphs, 0, failAt);
    assert.equal(saved.replayFallback, true, failAt);
    assert.equal(store.blobs.has(failedKey), failAt === 'manifests', failAt);
    assert.equal(await recover(store, p, saved, result.runId, 0), null, failAt);
  }

  const store = memory();
  const initial = await saveOfflineReplayCheckpoint({
    ...context(store, root, null, at(0)),
    scratch: p,
    sealed,
  });
  const base = await latest(store),
    nextRoot = join(p, 'next');
  await restore(store, nextRoot, base, ['data/master.json']);
  const retained = await retention(store, nextRoot, base, at(day));
  const extra = initial.manifest.files.find(
    (f) => f.path.startsWith('data/runs/') && !new Map(files(reference)).has(f.path),
  );
  store.failGet = extra.object.key;
  const next = await saveOfflineReplayCheckpoint({
    ...context(store, nextRoot, base, at(day), retained.removePaths),
    scratch: p,
  });
  assert(next.replayFallback);
  assert.equal(await recover(store, p, next, result.runId, day), null);
  assert.equal(
    next.manifest.files.find((f) => f.path === reportPath(result.runId)).sha256,
    sha256(await readFile(result.reportPath)),
  );

  const secondBase = await latest(store),
    secondRoot = join(p, 'second');
  await restore(store, secondRoot, secondBase, ['data/master.json']);
  const { sealed: secondSeal } = await collectFixture({ root: secondRoot, ms: 2 * day });
  const secondRetention = await retention(store, secondRoot, secondBase, at(2 * day));
  const beforePut = store.puts.length;
  store.failPut = objectLatestKey;
  await assert.rejects(
    saveOfflineReplayCheckpoint({
      ...context(store, secondRoot, secondBase, at(2 * day), secondRetention.removePaths),
      scratch: p,
      sealed: secondSeal,
    }),
    /PUT failed/,
  );
  assert.equal(store.puts.slice(beforePut).filter((k) => k === objectLatestKey).length, 1);
  assert.equal((await latest(store)).pointer.manifest.sha256, secondBase.pointer.manifest.sha256);

  // Each additional unshared report object consumes exactly one ordinary object slot.
  for (let i = reference.newObjectCount; i < objectPolicy.maxNewObjects; i++) {
    await writeFile(join(root, reportPath(`pressure:${i}`)), JSON.stringify({ fixture: i }));
  }
  const atCap = memory();
  const capped = await saveOfflineReplayCheckpoint({
    ...context(atCap, root, null, at(0)),
    scratch: p,
    sealed,
  });
  assert(capped.replayFallback);
  assert.equal(capped.newObjectCount, 100);
  assert.equal(atCap.puts.length, 102);
  assert.equal(await recover(atCap, p, capped, result.runId, 0), null);
  await writeFile(join(root, reportPath('pressure:ordinary-overflow')), '{}');
  const over = memory();
  await assert.rejects(
    saveOfflineReplayCheckpoint({ ...context(over, root, null, at(0)), scratch: p, sealed }),
    /New-object operation budget exhausted/,
  );
  assert.equal(over.puts.length, 0);
});

test('an ordinary report changed during an immutable PUT stops the enhanced save before the pointer PUT', async (t) => {
  const p = await temp(t),
    store = memory(),
    initial = join(p, 'initial'),
    root = join(p, 'next');
  await collectFixture({ root: initial });
  await retention(store, initial, null, at(0));
  await saveObjectCheckpoint(context(store, initial, null, at(0)));
  const base = await latest(store);
  await restore(store, root, base, ['data/master.json']);
  const { sealed, result } = await collectFixture({ root, ms: day });
  const retained = await retention(store, root, base, at(day));
  const put = store.put.bind(store),
    startPut = store.puts.length;
  let changed = false;
  store.put = async (key, bytes, etag) => {
    await put(key, bytes, etag);
    if (!changed && key !== objectLatestKey) {
      const before = await readFile(result.reportPath);
      await writeFile(result.reportPath, Buffer.concat([before, Buffer.from('\n')]));
      changed = true;
    }
  };
  const outcome = await saveOfflineReplayCheckpoint({
    ...context(store, root, base, at(day), retained.removePaths),
    scratch: p,
    sealed,
  }).then(
    () => 'save committed',
    (error) => error.message,
  );
  assert(changed, 'ordinary root changed after a real immutable PUT');
  assert.equal((await latest(store)).etag, base.etag, outcome);
  assert.match(outcome, /Ordinary staging changed during replay preparation/);
  const attempts = store.puts.slice(startPut);
  assert(!attempts.includes(objectLatestKey));
  assert.equal(attempts.length, new Set(attempts).size, 'no PUT retries');
});

test('dense rolling checkpoints retain newest complete graphs within the aggregate cap and expire without replay-only writes', async (t) => {
  const p = await temp(t),
    store = memory(),
    runs = [];
  for (let i = 0; i < 9; i++) {
    const base = await latest(store),
      root = join(p, `stage-${i}`),
      ms = i * day;
    if (base) await restore(store, root, base, ['data/master.json']);
    const { result, sealed, bodies } = await collectFixture({
      root,
      ms,
      bodies: [randomBytes(580000), randomBytes(7200)],
    });
    // Fill the same pack with ordinary evidence independently of the replay bundle.
    const large = randomBytes(3_600_000);
    const ordinary = bodyPath(large);
    const retained = await retention(store, root, base, at(ms));
    await writeFile(join(root, ordinary), large);
    const saved = await saveOfflineReplayCheckpoint({
      ...context(store, root, base, at(ms), retained.removePaths),
      scratch: p,
      sealed,
    });
    assert.equal(saved.replayGraphs, Math.min(i + 1, 7)); // Eight graphs exceed 4 MiB before the count cap.
    assert(saved.newObjectCount <= objectPolicy.maxNewObjects);
    const cold = await recover(store, p, saved, result.runId, ms);
    assert.deepEqual(cold.contents.get(bodyPath(bodies[0])), bodies[0]);
    const packed = saved.manifest.files.find((f) => f.path === bodyPath(bodies[0])).object;
    assert.equal(packed.key, saved.manifest.files.find((f) => f.path === ordinary).object.key);
    assert(packed.size > 4_000_000);
    runs.push(result.runId);
    if (i >= 7) assert.equal(await recover(store, p, saved, runs[i - 7], ms), null);
  }
  const base = await latest(store),
    dest = join(p, 'expired');
  await restore(store, dest, base, ['data/master.json']);
  const now = 22 * day + 1,
    retained = await retention(store, dest, base, at(now));
  const saved = await saveOfflineReplayCheckpoint({
    ...context(store, dest, base, at(now), retained.removePaths),
    scratch: p,
  });
  assert.equal(saved.replayGraphs, 0);
  assert.equal(await recover(store, p, saved, runs.at(-1), now), null);
  assert(
    saved.manifest.files.some((f) => f.path === reportPath(runs.at(-1))),
    'ordinary latest report survives optional expiry',
  );
});

test('only the opted-in weekly gate winner captures a generated parser failure', async (t) => {
  const scratch = await temp(t);
  // Replay the shape of Actions run 52699227531: first main dispatch by
  // blessanm86 (937065), weekly gate admitted, 08:00:20 Berlin one week earlier.
  const now = '2027-01-06T07:00:20.000Z';
  const healthy = syntheticBundle();
  // Use an active catalog ID with a disposable registry and synthetic parser/body.
  const providerId = 'provider:kulturhaus-insel-berlin';
  const rejected = JSON.parse(
    JSON.stringify(healthy)
      .replaceAll('synthetic', 'pilot-test')
      .replaceAll('provider:pilot-test', providerId)
      .replaceAll('/programme', '/pilot-test'),
  );
  const registry = combineGeneratedRegistry(
    { schemaVersion: 1, venues: [], locations: [], sources: [], providers: [] },
    [healthy, rejected],
  );
  const title = 'Accepted January concert';
  const privateBody = { rows: null, marker: 'test-private-replay-body' };
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    requests.push(url);
    assert([home, 'https://official.example/pilot-test'].includes(url));
    return Response.json(url === home ? { rows: [row('jan', title, '2027-01-15')] } : privateBody);
  });
  const log = t.mock.method(console, 'log', () => {});
  const seed = join(scratch, 'seed');
  await mkdir(join(seed, 'data'), { recursive: true });
  const seedStore = memory();
  const master = MasterSchema.parse({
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
  await writeFile(join(seed, 'data/master.json'), JSON.stringify(master));
  await saveObjectCheckpoint(context(seedStore, seed, null, '2027-01-05T08:00:00.000Z'));
  const empty = Buffer.from(JSON.stringify(exportPublicSnapshot(master, { now })));
  const provenance = Buffer.from(
    JSON.stringify({ sha256: sha256(empty), eventCount: 0, notices: 0 }),
  );
  await publishSnapshot(seedStore, null, empty, provenance, {
    bytes: empty,
    provenanceBytes: provenance,
  });
  const env = process.env;
  t.after(() => {
    process.env = env;
  });
  t.mock.timers.enable({ apis: ['Date'], now: new Date(now) });
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const loadServices = () => ({
    registry,
    clock: () => new Date().toISOString(),
    adapters: {
      [healthy.providerId]: createVenueAdapter(healthy, syntheticTransition),
      [providerId]: createVenueAdapter(rejected, () => {
        throw Error('invalid-calendar-layout');
      }),
    },
  });
  for (const variant of [
    'weekly-dispatch',
    'owner-dispatch',
    'native-fallback',
    'unset',
    'early',
    'expired',
    'other-week',
    'rerun',
    'sweep',
    'manual',
    'other-actor',
    'gate-loser',
    'wrong-input',
    'scoped',
    'retry',
  ]) {
    const store = memory();
    for (const entry of seedStore.blobs) store.blobs.set(...entry);
    const root = await mkdtemp(join(scratch, `${variant}-`));
    const event = join(root, 'event.json');
    const scoped = ['scoped', 'retry'].includes(variant);
    const schedule = ['native-fallback', 'sweep'].includes(variant);
    const capture = ['weekly-dispatch', 'owner-dispatch', 'native-fallback'].includes(variant);
    const retry = variant === 'retry' ? healthy.providerId : '';
    const venue = scoped ? healthy.registry.providers[0].venueId : '';
    await writeFile(
      event,
      JSON.stringify({
        inputs: {
          mode: 'collect-and-publish',
          vercel_weekly: ['manual', 'scoped', 'retry'].includes(variant) ? 'false' : 'true',
          ...(variant !== 'weekly-dispatch' && {
            venue,
            defer_publication: 'false',
            transient_retry_for: retry,
            baseline_fingerprint: '',
            baseline_note: '',
            expected_publication_key: variant === 'wrong-input' ? 'unexpected' : '',
          }),
        },
      }),
    );
    process.env = {
      PATH: env.PATH,
      HOME: env.HOME,
      RUNNER_TEMP: root,
      STORAGE_RETENTION_ACTIVE: 'true',
      GITHUB_ACTIONS: 'true',
      GITHUB_JOB: 'collect',
      GITHUB_REF: 'refs/heads/main',
      GITHUB_SHA: head,
      GITHUB_RUN_ATTEMPT: variant === 'rerun' ? '2' : '1',
      GITHUB_RUN_ID: '52699227531',
      GITHUB_EVENT_NAME: schedule ? 'schedule' : 'workflow_dispatch',
      GITHUB_EVENT_PATH: event,
      GITHUB_ACTOR:
        variant === 'retry'
          ? 'github-actions[bot]'
          : variant === 'other-actor'
            ? 'other-user'
            : 'blessanm86',
      GITHUB_ACTOR_ID: variant === 'other-actor' ? '12345' : '937065',
      COLLECTION_WEEKLY: variant === 'gate-loser' || variant === 'manual' || scoped ? '' : 'true',
      COLLECTION_SCHEDULE: schedule ? (variant === 'sweep' ? '30 14-22/2 * * 3' : '0 9 * * 3') : '',
      COLLECTION_VENUE: venue,
      COLLECTION_TRANSIENT_RETRY_FOR: retry,
      ...(variant !== 'unset' && { COLLECTION_FAILED_REPLAY_SLOT: '2027-01-06' }),
    };
    const clock =
      {
        early: '2027-01-06T06:59:59.999Z',
        expired: '2027-01-06T11:00:00.000Z',
        'other-week': '2027-01-13T07:00:20.000Z',
        'native-fallback': '2027-01-06T08:00:20.000Z',
      }[variant] ?? now;
    t.mock.timers.setTime(Date.parse(clock));
    requests.length = 0;
    log.mock.resetCalls();
    await assert.doesNotReject(runCollection({ loadServices, createStore: () => store }), variant);
    assert.deepEqual(
      requests.toSorted(),
      scoped ? [home] : ['https://official.example/pilot-test', home],
    );
    const summary = JSON.parse(await readFile(join(root, 'publication/summary.json')));
    const status = variant === 'scoped' ? 'publication-not-required' : 'candidate';
    assert.equal(summary.status, status, variant);
    const published = await readSnapshotPublication(store, await readPublicationPointer(store));
    assert.deepEqual(
      published.snapshot.events.map((event) => event.title),
      status === 'candidate' ? [title] : [],
    );
    const checkpoint = await latest(store);
    const manifestSha256 = checkpoint.pointer.manifest.sha256;
    const cold = await readFailedReplayInputs({
      store,
      scratch,
      now: clock,
      manifestSha256,
      runId: summary.runId,
      budget: budget(),
    });
    const counts = log.mock.calls.find(
      ({ arguments: [label] }) => label === 'Failed replay pilot:',
    );
    if (capture) {
      assert(counts, `${variant} must enter the pilot`);
      assert.deepEqual(JSON.parse(counts.arguments[1]), {
        sealed: 1,
        retained: 1,
        fallback: false,
      });
      assert.equal(cold.binding.workflowRun, 52699227531);
      assert.equal(cold.binding.sourceCommit, head);
      assert.deepEqual(
        cold.binding.graphs.map((g) => g.providerId),
        [providerId],
      );
      const incident = await readFile(join(root, 'collection-incidents/summary.json'), 'utf8');
      assert.equal(JSON.parse(incident).collectorRunId, cold.binding.runId);
      const release = join(root, 'release');
      await stageR2Release(store, release);
      const stagedProvenance = await readFile(
        join(release, 'events.public.provenance.json'),
        'utf8',
      );
      assert.equal(stagedProvenance, published.provenanceBytes.toString());
      assert(!Object.hasOwn(JSON.parse(stagedProvenance), 'checkpoint'));
      for (const output of [
        incident,
        stagedProvenance,
        JSON.stringify(log.mock.calls.map((call) => call.arguments)),
      ]) {
        assert(!output.includes(manifestSha256));
        assert(!output.includes(privateBody.marker));
      }
    } else {
      assert.equal(counts, undefined, variant);
      assert.equal(cold, null, variant);
      assert.equal(summary.checkpoint.sha256, manifestSha256, variant);
      const incident = JSON.parse(await readFile(join(root, 'collection-incidents/summary.json')));
      if (['unset', 'early', 'expired', 'other-week'].includes(variant)) {
        assert.match(summary.runId, /^run:/);
        assert.equal(incident.collectorRunId, summary.runId, variant);
      } else {
        assert(!Object.hasOwn(incident, 'collectorRunId'), variant);
      }
    }
  }
});

test('hosted orchestration preserves ordinary publication and cold-replays a pruned SO36 HTML response', async (t) => {
  const scratch = await temp(t);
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
  await writeFile(join(seed, 'data/master.json'), JSON.stringify(seedMaster));
  // Match the documented ~2.5 MB recovery-manifest scale with real hashed rows.
  // Only manifests and the few rooted object packs need to reside in the store.
  await mkdir(join(seed, captureRoot, 'sha256'), { recursive: true });
  for (let i = 0; i < 6_000; i++) {
    const bytes = Buffer.from(`historical-capture-${i}`);
    await writeFile(join(seed, bodyPath(bytes)), bytes);
  }
  const seedStore = memory();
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
    assert(written.pointer.manifest.size > 2_400_000 && written.pointer.manifest.size < 3_000_000);
    if (i === 5) await rm(join(seed, captureRoot), { recursive: true });
  }
  const seeded = await latest(seedStore);
  const oldest = seeded.manifest.retained.at(-1).manifest.key;
  const protectedPack = seeded.manifest.files.find(({ path }) => path.startsWith(captureRoot))
    .object.key;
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
  const originalPublication = await readPublicationPointer(seedStore);
  const originalCheckpoint = seedStore.blobs.get(objectLatestKey).bytes;

  const env = process.env;
  process.env = { PATH: env.PATH, HOME: env.HOME, STORAGE_RETENTION_ACTIVE: 'true' };
  t.after(() => {
    process.env = env;
  });
  t.mock.timers.enable({ apis: ['Date'], now: new Date(now) });
  // Equal run and revision IDs let the oracle compare exact ordinary bytes.
  // Namespace Docker isolate names so another test process can use the same fixture.
  const uuidPrefix = randomUUID().slice(0, 24);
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

  async function run(mode, reserved = 0, prior = seedStore) {
    const store = memory();
    for (const [key, value] of prior.blobs) store.blobs.set(key, value);
    store.reserved = reserved;
    if (mode === 'stale') {
      store.changeAfterGet = seeded.manifest.files.find(
        (f) => f.path === 'data/master.json',
      ).object.key;
    }
    if (mode === 'authority') {
      const put = store.put.bind(store);
      store.put = async (key, bytes, etag) => {
        if (key !== objectLatestKey) return put(key, bytes, etag);
        await put(key, bytes, etag);
        throw Error('Ambiguous checkpoint pointer response');
      };
    }
    if (mode === 'gc-stale') {
      const list = store.inventory.bind(store);
      store.inventory = async () => {
        const pointer = store.blobs.get(objectLatestKey);
        store.blobs.set(objectLatestKey, { ...pointer, etag: `${pointer.etag}:competing-fence` });
        return list();
      };
    }
    process.env.RUNNER_TEMP = await mkdtemp(join(scratch, `${mode}-`));
    const root = join(process.env.RUNNER_TEMP, 'collector-state');
    id = prior === seedStore ? 0 : 100;
    requests.length = 0;
    const before = performance.now();
    const execute = runCollection({
      loadServices: () => services,
      createStore: () => store,
      ...(mode !== 'stock' && {
        offlineReplay: {
          async sealFailedReplayInputs(result, captureDirectory) {
            if (mode === 'missing') await rm(join(root, html));
            return sealFailedReplayInputs(result, captureDirectory);
          },
          saveOfflineReplayCheckpoint,
        },
      }),
    });
    if (mode === 'authority')
      await assert.rejects(execute, /Ambiguous checkpoint pointer response/);
    else if (mode === 'stale') await assert.rejects(execute, /Stale object checkpoint writer/);
    else if (mode === 'gc-stale')
      await assert.rejects(execute, /Authority changed during garbage collection plan/);
    else if (mode === 'exhausted')
      await assert.rejects(execute, /Private storage headroom exhausted; no objects deleted/);
    else await execute;
    const ms = performance.now() - before;
    assert.deepEqual(requests.toSorted(), pages.map((p) => p.url).toSorted());
    const refused = ['stale', 'gc-stale', 'exhausted'].includes(mode);
    if (refused) {
      assert.deepEqual(store.blobs.get(objectLatestKey).bytes, originalCheckpoint);
      assert.deepEqual(store.puts, []);
      assert.deepEqual(store.deletes, []);
    } else if (mode === 'authority') {
      assert.notDeepEqual(store.blobs.get(objectLatestKey).bytes, originalCheckpoint);
      assert.equal(store.pointerWrites.length, 1);
      assert.deepEqual(store.deletes, []);
    }
    if (refused || mode === 'authority') {
      assert(!store.puts.some((key) => key.startsWith('public-programme/')));
      assert.deepEqual(await readPublicationPointer(store), originalPublication);
      return;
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
    await rm(root, { recursive: true }); // Cold replay cannot recover from local staging.
    return { store, checkpoint, report, failed, publication, summary, ms };
  }

  const stock = await run('stock');
  const enhanced = await run('replay');
  const compareOrdinary = (candidate, permitReplayFiles = false, control = stock) => {
    const baseline = new Map(files(control.checkpoint));
    assert.deepEqual(
      files(candidate.checkpoint).filter(([p]) => !permitReplayFiles || baseline.has(p)),
      [...baseline],
    );
    assert.deepEqual(candidate.report, control.report);
    assert.deepEqual(candidate.publication.bytes, control.publication.bytes);
    const publicFacts = ({ provenanceBytes }) => {
      // Provenance still truthfully pins the actual physical checkpoint and transfer counts.
      const {
        checkpoint,
        checkpointId,
        checkpointAddedBytes,
        checkpointWrittenBytes,
        garbageCollection,
        ...facts
      } = JSON.parse(provenanceBytes);
      return facts;
    };
    assert.deepEqual(publicFacts(candidate.publication), publicFacts(control.publication));
  };
  compareOrdinary(enhanced, true);
  for (const trial of [stock, enhanced]) {
    assert.deepEqual(trial.summary.garbageCollection, {
      deletedObjects: 2,
      deletedBytes: seedStore.blobs.get(oldest).bytes.length + orphan.length,
    });
    assert.deepEqual(trial.store.deletes.toSorted(), [oldest, orphanKey].toSorted());
    assert.deepEqual(
      trial.store.pointerWrites.map((p) => !!p.maintenance),
      [false, true, false],
    );
  }
  assert(!stock.checkpoint.manifest.files.some((f) => f.path === html));
  assert.equal(
    await recover(
      stock.store,
      scratch,
      stock.checkpoint,
      stock.summary.runId,
      Date.parse(now) - start,
    ),
    null,
  );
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
  const pack = enhanced.checkpoint.manifest.files.find((f) => f.path === html).object.key;
  const shortStart = enhanced.store.gets.length;
  const exact =
    coldBudget.receivedBytes -
    enhanced.store.blobs.get(objectLatestKey).bytes.length +
    objectPointerReadLimit;
  await assert.rejects(coldRead(new TransferBudget(exact - 1)), /Transfer budget exhausted/);
  assert(!enhanced.store.gets.slice(shortStart).includes(pack));
  enhanced.store.changeAfterGet = pack;
  await assert.rejects(coldRead(budget()), /Replay authority changed/);

  const pressure = await run(
    'pressure',
    limits.store - (await seedStore.usedBytes()) - stock.summary.checkpointWrittenBytes,
  );
  compareOrdinary(pressure);
  assert.equal(pressure.summary.checkpointWrittenBytes, stock.summary.checkpointWrittenBytes);
  assert.deepEqual(pressure.store.deletes.toSorted(), stock.store.deletes.toSorted());
  const needsReclaim = pressure.store.reserved + 1024;
  const reclaimed = await run('reclaim', needsReclaim);
  compareOrdinary(reclaimed);
  assert.deepEqual(
    reclaimed.store.pointerWrites.map((p) => !!p.maintenance),
    [true, false, false, true, false],
  );
  assert.deepEqual(
    reclaimed.store.pointerWrites.slice(0, 2).map((p) => p.manifest.sha256),
    Array(2).fill(seeded.pointer.manifest.sha256),
  );
  assert.deepEqual(reclaimed.store.deletes, [orphanKey, oldest]);
  await run('gc-stale', needsReclaim);
  // Before the save the oldest root is still retained, so only the 4 KiB orphan
  // qualifies. A shortfall of one more byte cannot take a fence or delete it.
  await run('exhausted', pressure.store.reserved + orphan.length + 1);
  compareOrdinary(await run('missing'));
  await run('stale');
  await run('authority');
  const rollback = await run('stock', 0, enhanced.store);
  const control = await run('stock', 0, stock.store);
  compareOrdinary(rollback, false, control);
  assert(rollback.store.blobs.has(pack), 'indexed recovery root protects the prior replay pack');
  assert.equal(
    await recover(
      rollback.store,
      scratch,
      rollback.checkpoint,
      enhanced.summary.runId,
      Date.parse(now) - start,
    ),
    null,
  );
  const ordinaryPaths = new Set(stock.checkpoint.manifest.files.map(({ path }) => path));
  const optionalPlainBytes = enhanced.checkpoint.manifest.files
    .filter(({ path }) => !ordinaryPaths.has(path))
    .reduce((size, f) => size + f.size, 0);
  t.diagnostic(
    JSON.stringify({
      scenario: 'hosted-offline-gc',
      seedManifestBytes: [seeded.pointer, ...seeded.manifest.retained].map((r) => r.manifest.size),
      stockMs: stock.ms,
      replayMs: enhanced.ms,
      checkpoints: [stock, enhanced, reclaimed].map(({ summary, store }) => ({
        readBytes: summary.transfer.receivedBytes,
        readAttempts: summary.transfer.attempts,
        writtenBytes: summary.checkpointWrittenBytes,
        immutableObjectPuts: store.puts.filter((key) => key.startsWith(`${objectPrefix}objects/`))
          .length,
        puts: store.puts.length,
        pointerWrites: store.pointerWrites.length,
        gc: summary.garbageCollection,
      })),
      optionalPlainBytes,
      coldReads: coldBudget.attempts,
      coldReadBytes: coldBudget.receivedBytes,
    }),
  );
});
