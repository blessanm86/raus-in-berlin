// BLE150: offline final-code acceptance from an isolated original native capture.
// Usage: node acceptance/tempodrom-collector-replay.mjs CODE_ROOT ORIGINAL_NATIVE_DIR NEW_OUTPUT
import assert from 'node:assert/strict';
import { readFile, writeFile, readdir, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { Socket } from 'node:net';
const [codeRoot, originalDirectory, destination] = process.argv.slice(2);
assert(
  codeRoot && originalDirectory && destination,
  'code root, original native evidence and NEW output required',
);
const venue = 'venue:tempodrom',
  root = resolve(codeRoot),
  out = resolve(destination);
await mkdir(out, { recursive: false, mode: 0o700 });
const load = (path) => import(pathToFileURL(join(root, path)).href);
const { collect } = await load('apps/event-collector/dist/collector/collect.js');
const { productionRegistry: registry, productionAdapters: adapters } = await load(
  'apps/event-collector/dist/venues/registry.js',
);
const { SourceError } = await load('apps/event-collector/dist/sources/transport.js');
const hash = (b) => createHash('sha256').update(b).digest('hex');
const paths = (directory) => ({
  masterPath: join(directory, 'data/master.json'),
  reportDirectory: join(directory, 'data/runs'),
  captureDirectory: join(directory, 'captures'),
  ledgerDirectory: join(directory, 'ledgers'),
});
const codeBindings = [];
async function bind(directory) {
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, item.name);
    if (item.isDirectory()) await bind(path);
    else if (item.name.endsWith('.js'))
      codeBindings.push({ path, sha256: hash(await readFile(path)) });
  }
}
await bind(join(root, 'apps/event-collector/dist'));
await bind(join(root, 'packages/events/dist'));
const operatorSha256 = hash(await readFile(new URL(import.meta.url)));
const request = { venueIds: [venue], sourceMaxRequests: 12000, sourceRunTimeoutMs: 900000 };
const original = resolve(originalDirectory),
  livePaths = paths(join(original, 'live'));
const live = JSON.parse(await readFile(join(original, 'live-outcome.json')));
const nativeSummary = JSON.parse(await readFile(join(original, 'summary.json')));
assert(nativeSummary.passed);
assert.equal(nativeSummary.venue, venue);
live.committed = live.commitOutcome === 'committed';
live.master = JSON.parse(await readFile(livePaths.masterPath));
live.reportPath = join(livePaths.reportDirectory, hash(live.runId) + '.json');
for (const b of codeBindings)
  assert.equal(hash(await readFile(b.path)), b.sha256, 'Runtime changed during native capture');
const summary = {
  venue,
  operatorSha256,
  codeBindings,
  sourceReferenceTime: live.collection?.startedAt,
  liveStartedAt: live.collection?.startedAt,
  liveFinishedAt: live.collection?.finishedAt,
  liveRunId: live.runId,
  liveSummary: live.summary,
  originalNativeSummarySha256: hash(await readFile(join(original, 'summary.json'))),
  originalNativeCodeBindings: nativeSummary.codeBindings,
  modelCalls: 0,
  liveAccepted: live.summary.accepted,
  passed: false,
};
await writeFile(join(out, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
assert(live.committed && live.commitOutcome === 'committed');
assert.equal(live.summary.accepted, 1);
assert.equal(live.summary.rejected, 0);
const stamp = live.collection.startedAt,
  saved = new Map();
let originalAttempts = 0;
for (const file of await readdir(join(livePaths.captureDirectory, 'runs', live.runId.slice(4)))) {
  const provenancePath = join(livePaths.captureDirectory, 'runs', live.runId.slice(4), file);
  const p = JSON.parse(await readFile(provenancePath));
  const bodyPath = join(livePaths.captureDirectory, 'sha256', p.sha256);
  const body = await readFile(bodyPath);
  assert.equal(hash(body), p.sha256);
  assert.equal(body.length, p.bytes);
  assert.equal(p.status, 200);
  originalAttempts += p.attempts;
  if (saved.has(p.requestedUrl))
    assert.equal(
      saved.get(p.requestedUrl).p.sha256,
      p.sha256,
      'Repeated URL revisions require explicit replay adjudication',
    );
  saved.set(p.requestedUrl, { p, body, bodyPath, provenancePath });
}
assert(saved.size > 0);
globalThis.fetch = async () => {
  throw Error('Offline acceptance forbids network');
};
Socket.prototype.connect = function () {
  throw Error('Offline acceptance forbids sockets');
};
let failURL = null,
  fakeCalls = 0,
  successfulAfterFailureEnabled = 0;
const replayDirectory = join(out, 'replay'),
  replayPaths = paths(replayDirectory);
const runtime = ({ runId, sourceRuntime }) => {
  let used = 0;
  return {
    clock: () => stamp,
    transport: {
      get: async (url, signal, budget, representation) => {
        fakeCalls++;
        if (signal?.aborted) throw new SourceError('aborted', 'Replay cancelled');
        if (url === failURL)
          throw new SourceError('http', 'Explicit offline late-source failure', 503);
        const value = saved.get(url);
        if (failURL) successfulAfterFailureEnabled++;
        assert(value, 'Missing saved URL; no network fallback: ' + url);
        const { p, body, bodyPath, provenancePath } = value;
        const accept =
          representation === 'html'
            ? 'text/html'
            : representation === 'json'
              ? 'application/json'
              : 'application/json,text/html,text/plain;q=0.9';
        assert.equal(
          p.requestAccept,
          accept,
          'Replay must match native live request representation',
        );
        used += p.attempts;
        assert(used <= sourceRuntime.maxRequests);
        if (budget) {
          assert(budget.remainingRequests >= p.attempts);
          assert(budget.deadline > Date.parse(stamp));
          assert(budget.allowedHosts.includes(new URL(p.finalUrl).hostname));
          budget.remainingRequests -= p.attempts;
        }
        return {
          url: p.finalUrl,
          status: p.status,
          contentType: p.contentType,
          body,
          attempts: p.attempts,
          capture: { sha256: p.sha256, bodyPath, provenancePath },
          safePaginationHeaders: p.safePaginationHeaders,
        };
      },
    },
  };
};
const services = {
  registry,
  adapters,
  paths: replayPaths,
  clock: () => stamp,
  allocateRunId: () => `run:repair-replay-${randomUUID()}`,
  createRuntime: runtime,
};
const first = await collect(request, services),
  second = await collect(request, services);
for (const result of [first, second]) {
  assert(result.committed);
  assert.equal(result.summary.accepted, 1);
  assert.equal(result.summary.rejected, 0);
}
const semanticFacts = (f) => ({ ...f, notices: f.notices.map(({ evidence, ...n }) => n) });
const sourceFacts = (m) =>
  m.sourceOccurrences
    .map((o) => ({
      id: o.id,
      identity: o.identity,
      facts: semanticFacts(o.facts),
      payloadHash: o.payloadHash,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
const canonicalFacts = (m) =>
  m.occurrences
    .map((o) => ({
      id: o.id,
      aliases: o.aliases,
      sourceOccurrenceIds: o.sourceOccurrenceIds,
      facts: semanticFacts(o.facts),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
assert.deepEqual(sourceFacts(first.master), sourceFacts(second.master));
assert.deepEqual(sourceFacts(live.master), sourceFacts(first.master));
assert.deepEqual(canonicalFacts(first.master), canonicalFacts(second.master));
failURL = [...saved.values()].sort((a, b) => a.p.capturedAt.localeCompare(b.p.capturedAt)).at(-1)
  .p.requestedUrl;
const failed = await collect(request, services);
assert(failed.committed);
assert.equal(
  successfulAfterFailureEnabled,
  saved.size - 1,
  'Failure must follow all earlier native source deliveries',
);
assert.equal(failed.summary.accepted, 0);
assert.equal(failed.summary.rejected, 1);
assert.equal(failed.summary.missing, 0);
assert.deepEqual(canonicalFacts(failed.master), canonicalFacts(second.master));
const failedReplayURL = failURL;
failURL = null;
const dry = await collect({ ...request, dryRun: true }, services);
assert.equal(dry.summary.accepted, 1);
assert.equal(dry.committed, false);
assert.equal(dry.reportPath, null);
const publicSnapshot = (
  await load('apps/event-collector/dist/snapshot/export.js')
).exportPublicSnapshot(second.master, { now: stamp });
for (const b of codeBindings)
  assert.equal(hash(await readFile(b.path)), b.sha256, 'Runtime changed during replay');
Object.assign(summary, {
  passed: true,
  originalResponses: saved.size,
  originalWireAttempts: originalAttempts,
  stableSourceIdentities: first.master.sourceOccurrences.length,
  stableCanonicalIdentities: first.master.occurrences.length,
  publicEvents: publicSnapshot.events.length,
  offlineSourceDeliveries: fakeCalls,
  offlineNetworkCalls: 0,
  sameOriginalRequestRepresentation: true,
  repeatIdentityAndFactsStable: true,
  dryRunUncommitted: true,
  lateFailurePreservedFacts: true,
  successfulDeliveriesBeforeFailure: successfulAfterFailureEnabled,
  failedReplayURL,
  masterSha256: hash(await readFile(replayPaths.masterPath)),
  liveReportSha256: hash(await readFile(live.reportPath)),
  captureHashes: [...saved.values()].map((v) => ({
    url: v.p.requestedUrl,
    sha256: v.p.sha256,
    requestAccept: v.p.requestAccept,
    originalCapturedAt: v.p.capturedAt,
  })),
});
await writeFile(join(out, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
await writeFile(join(out, 'public.json'), JSON.stringify(publicSnapshot, null, 2) + '\n');
console.log(
  JSON.stringify({
    ...summary,
    captureHashes: undefined,
    codeBindings: undefined,
    originalNativeCodeBindings: undefined,
  }),
);
