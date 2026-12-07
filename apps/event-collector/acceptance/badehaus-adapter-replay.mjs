/** Offline BLE-146 real adapter/SourceTransport replay only. Not collector/default-provider acceptance. */
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { Socket } from 'node:net';
import { badehausRegistry } from '../dist/venues/badehaus/definition.js';
import { collectBadehausSource } from '../dist/venues/badehaus/adapter.js';
import { semanticFacts, parseDetail, heading } from '../dist/venues/badehaus/normalize.js';
import { document } from '../dist/venues/badehaus/html.js';
import { SourceTransport } from '../dist/sources/transport.js';
const [rootArg, outArg] = process.argv.slice(2);
if (!rootArg || !outArg)
  throw Error('Usage: node badehaus-adapter-replay.mjs /absolute/audit-root /new/output-directory');
const root = resolve(rootArg),
  out = resolve(outArg);
await mkdir(out, { recursive: true });
// A mistakenly introduced network path must fail before a socket opens.
globalThis.fetch = async () => {
  throw Error('Offline adapter replay prohibits network');
};
Socket.prototype.connect = function () {
  throw Error('Offline adapter replay prohibits sockets');
};
const digest = (b) => createHash('sha256').update(b).digest('hex');
const saved = new Map();
const inputManifests = [];
for (const part of [
  'full-graph',
  'categories',
  'category-pagination',
  'quiz-category',
  'session-category',
]) {
  const path = join(root, part, 'manifest.json'),
    bytes = await readFile(path),
    m = JSON.parse(bytes);
  assert(m.complete);
  inputManifests.push({ path, bytes: bytes.length, sha256: digest(bytes) });
  for (const r of m.requests) {
    assert.equal(r.status, '200');
    assert.equal(r.curlExit, 0);
    for (const key of ['body', 'headers']) {
      const b = await readFile(join(root, part, r[key].path));
      assert.equal(b.length, r[key].bytes);
      assert.equal(digest(b), r[key].sha256);
    }
    saved.set(r.url, {
      body: await readFile(join(root, part, r.body.path)),
      sha256: r.body.sha256,
    });
  }
}
const stamp = '2026-10-30T01:09:12.136Z',
  source = badehausRegistry.sources[0],
  results = [],
  requests = [];

const repository = resolve(import.meta.dirname, '../../..');
const fixtures = JSON.parse(
  await readFile(
    join(repository, 'apps/event-collector/tests/fixtures/badehaus/manifest.json'),
    'utf8',
  ),
);
const cards = JSON.parse(
  await readFile(
    join(repository, 'apps/event-collector/tests/fixtures/badehaus/listing-cards.json'),
    'utf8',
  ),
);
for (const f of fixtures.entries) {
  const original = await readFile(f.sourceBody.path),
    projection = await readFile(join(repository, f.path));
  assert.equal(digest(original), f.sourceBody.sha256);
  assert.equal(original.length, f.sourceBody.bytes);
  assert.equal(digest(projection), f.sha256);
  const c = cards.find((c) => c.url === f.url);
  assert(c);
  const raw = /^(.*?UHR)/.exec(c.dateTimeLabel)[1];
  const evidence = {
    sourceId: source.id,
    runId: 'run:badehaus-projection-equivalence',
    url: f.url,
    captureHash: f.sourceBody.sha256,
    locator: 'same-original-evidence',
    excerpt: null,
  };
  const card = {
    url: f.url,
    title: c.title,
    ...heading(raw),
    raw,
    blurb: null,
    tickets: [],
    flags: [],
    evidence: [evidence],
  };
  assert.deepEqual(
    parseDetail(document(original), card, source, evidence, stamp),
    parseDetail(document(projection), card, source, evidence, stamp),
  );
}

for (let i = 0; i < 2; i++) {
  const runId = `run:badehaus-adapter-replay-${i}`,
    requested = [];
  const transport = new SourceTransport({
    runId,
    allowedHosts: source.allowedHosts,
    captureRoot: join(out, 'captures'),
    maxRequests: 160,
    maxBytes: 5_242_880,
    runTimeoutMs: 180000,
    now: () => Date.parse(stamp),
    fetch: async (input) => {
      const url = String(input),
        r = saved.get(url);
      assert(r, `No saved response for ${url}`);
      requested.push(url);
      return new Response(r.body, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=UTF-8' },
      });
    },
  });
  const result = await collectBadehausSource({ runId, scope: { kind: 'all-published' } }, source, {
    clock: () => stamp,
    transport,
  });
  await writeFile(join(out, `source-${i}.json`), JSON.stringify(result, null, 2) + '\n', {
    flag: 'wx',
  });
  results.push(result);
  requests.push(requested);
}
for (const r of results) {
  assert.equal(r.status, 'success', JSON.stringify(r.diagnostics));
  assert(r.scopeComplete);
  assert.equal(r.observations.length, 84);
  assert.equal(new Set(r.observations.map((o) => o.identity.nativePerformanceId)).size, 84);
  assert.equal(r.requestCount, 94);
}
const semantic = (r) =>
  r.observations
    .map((o) => ({
      id: o.id,
      identity: o.identity,
      payloadHash: o.payloadHash,
      facts: semanticFacts(o.facts),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
assert.deepEqual(semantic(results[0]), semantic(results[1]));
assert.deepEqual([...requests[0]].sort(), [...requests[1]].sort());
const byId = new Map(results[0].observations.map((o) => [o.identity.nativePerformanceId, o]));
for (const [id, show, doors] of [
  ['4973', '19:30', '19:00'],
  ['5029', '20:00', '19:00'],
  ['4924', '19:30', '19:00'],
  ['5004', '20:00', '19:30'],
  ['5039', null, '23:30'],
  ['5043', '23:30', null],
  ['5028', '20:00', null],
  ['5011', null, null],
]) {
  assert.equal(byId.get(id).facts.schedule.show?.localTime ?? null, show, id + ' show');
  assert.equal(byId.get(id).facts.schedule.doors?.localTime ?? null, doors, id + ' doors');
}
for (const id of ['4948', '5001', '4935']) {
  const o = byId.get(id);
  assert.equal(o.facts.schedule.show.localTime, null);
  assert.equal(o.facts.schedule.doors, null);
  assert(
    o.facts.notices.some(
      (n) => n.kind === 'other' && n.text.startsWith('Published schedule conflict:'),
    ),
  );
}
assert.equal(byId.get('4720').facts.lifecycle, 'cancelled');
assert.equal(byId.get('5030').facts.lifecycle, 'unknown');
assert(
  byId.get('5030').facts.notices.some((n) => n.kind === 'other' && n.text.includes('verschoben')),
);
const artifacts = [];
for (const name of ['source-0.json', 'source-1.json']) {
  const path = join(out, name),
    b = await readFile(path);
  artifacts.push({ path, bytes: b.length, sha256: digest(b) });
}
const summary = {
  kind: 'badehaus-offline-adapter-replay-v1',
  sourceCaptureDate: '2026-10-30',
  replayedAt: new Date().toISOString(),
  referenceTime: stamp,
  inputManifests,
  sourceStatus: results[0].status,
  scopeComplete: true,
  observations: 84,
  requestsPerRun: requests.map((x) => x.length),
  semanticIdentityPayloadStable: true,
  fieldMatrixPassed: true,
  originalProjectionEquivalenceCount: fixtures.entries.length,
  diagnosticCodes: results[0].diagnostics.map((d) => d.code),
  networkCalls: 0,
  modelCalls: 0,
  defaultRegistryEnabled: false,
  fullCollectorAcceptance: false,
  artifacts,
};
await writeFile(join(out, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', { flag: 'wx' });
process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
