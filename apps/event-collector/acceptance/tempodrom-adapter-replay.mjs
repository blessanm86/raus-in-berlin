/** BLE149 offline genuine adapter/SourceTransport proof only; no default or full collector acceptance. */
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { Socket } from 'node:net';
import { pathToFileURL } from 'node:url';
const [rootArg, outArg, incumbentArg] = process.argv.slice(2);
assert(
  rootArg && outArg,
  'Usage: node tempodrom-adapter-replay.mjs /audit-root /new-output [/built-incumbent-worktree]',
);
const root = resolve(rootArg),
  out = resolve(outArg);
globalThis.fetch = async () => {
  throw Error('Offline proof forbids network');
};
Socket.prototype.connect = function () {
  throw Error('Offline proof forbids socket');
};
const repository = resolve(incumbentArg ?? resolve(import.meta.dirname, '../../..'));
const compiled = (path) => pathToFileURL(join(repository, 'apps/event-collector/dist', path));
const { tempodromRegistry } = await import(compiled('venues/tempodrom/definition.js'));
const { collectTempodromSource, createTempodromParser } = await import(
  compiled('venues/tempodrom/adapter.js')
);
const { semanticFacts } = await import(compiled('venues/tempodrom/normalize.js'));
const { SourceTransport } = await import(compiled('sources/transport.js'));
await mkdir(out, { recursive: false });
const digest = (b) => createHash('sha256').update(b).digest('hex'),
  saved = new Map(),
  manifests = [];
for (const stage of ['root', 'navigation', 'details', 'filter', 'ical', 'history-2026-10-31']) {
  const path = join(root, stage, 'manifest.json'),
    bytes = await readFile(path),
    m = JSON.parse(bytes);
  assert(m.complete ?? m.acquisitionComplete);
  manifests.push({
    path,
    bytes: bytes.length,
    sha256: digest(bytes),
    startedAt: m.startedAt,
    finishedAt: m.finishedAt,
    requests: m.requests.length,
  });
  for (const r of m.requests) {
    assert.equal(r.status, '200');
    assert.equal(r.curlExit, 0);
    for (const key of ['body', 'headers']) {
      const b = await readFile(join(root, stage, r[key].path));
      assert.equal(b.length, r[key].bytes);
      assert.equal(digest(b), r[key].sha256);
    }
    assert(!saved.has(r.url));
    saved.set(r.url, await readFile(join(root, stage, r.body.path)));
  }
}
const source = tempodromRegistry.sources[0],
  stamp = new Date().toISOString(),
  results = [],
  requests = [];
const fixture = JSON.parse(
    await readFile(join(repository, 'apps/event-collector/tests/fixtures/tempodrom/manifest.json')),
  );
const fixturePage = (url, body, sha) => ({
  url,
  status: 200,
  contentType: 'text/html',
  body,
  attempts: 1,
  capture: {
    sha256: sha,
    bodyPath: '/ignored/equivalence',
    provenancePath: '/ignored/equivalence-proof',
  },
});
const original = createTempodromParser(source, 'run:tempodrom-equivalence', stamp),
  projection = createTempodromParser(source, 'run:tempodrom-equivalence', stamp);
const legacyAuditRoot =
  '/Users/bmathew/Desktop/repos/was-geht-berlin/.local/event-collector/audit/tempodrom-2026-10-30/';
const auditPath = (p) =>
  p.startsWith(legacyAuditRoot) ? join(root, p.slice(legacyAuditRoot.length)) : p;
const rawRoot = await readFile(auditPath(fixture.programme.sourceBody.path)),
  projectedRoot = await readFile(join(repository, fixture.programme.path));
assert.equal(digest(rawRoot), fixture.programme.sourceBody.sha256);
assert.equal(digest(projectedRoot), fixture.programme.sha256);
original.parse(fixturePage(source.entryUrls[0], rawRoot, fixture.programme.sourceBody.sha256));
projection.parse(
  fixturePage(source.entryUrls[0], projectedRoot, fixture.programme.sourceBody.sha256),
);
for (const f of fixture.entries) {
  const raw = await readFile(auditPath(f.sourceBody.path)),
    projected = await readFile(join(repository, f.path));
  assert.equal(digest(raw), f.sourceBody.sha256);
  assert.equal(raw.length, f.sourceBody.bytes);
  assert.equal(digest(projected), f.sha256);
  const a = original.parse(fixturePage(f.url, raw, f.sourceBody.sha256)),
    b = projection.parse(fixturePage(f.url, projected, f.sourceBody.sha256));
  assert.deepEqual(a, b, 'Original/projection mismatch ' + f.url);
}
for (let i = 0; i < 2; i++) {
  const runId = `run:tempodrom-adapter-replay-${i}`,
    requested = [];
  const transport = new SourceTransport({
    runId,
    allowedHosts: source.allowedHosts,
    captureRoot: join(out, 'captures'),
    maxRequests: 200,
    maxBytes: 5242880,
    runTimeoutMs: 300000,
    now: () => Date.parse(stamp),
    fetch: async (input) => {
      const url = String(input);
      assert(saved.has(url), 'Missing saved source ' + url);
      requested.push(url);
      return new Response(saved.get(url), {
        status: 200,
        headers: { 'content-type': 'text/html; charset=UTF-8' },
      });
    },
  });
  const result = await collectTempodromSource({ runId, scope: { kind: 'all-published' } }, source, {
    transport,
    clock: () => stamp,
  });
  results.push(result);
  requests.push(requested);
  await writeFile(join(out, `source-${i}.json`), JSON.stringify(result, null, 2) + '\n', {
    flag: 'wx',
  });
}
for (const r of results) {
  assert.equal(r.status, 'success', JSON.stringify(r.diagnostics));
  assert(r.scopeComplete);
  assert.equal(r.observations.length, 213);
  assert.equal(r.requestCount, 155);
  assert.equal(new Set(r.observations.map((o) => o.identity.occurrenceKey)).size, 213);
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
assert.deepEqual(requests[0], requests[1]);
const rows = results[0].observations;
const production = (needle) => rows.filter((o) => o.eventUrl.includes(needle));
assert.equal(production('roncalli_weihnachtscircus').length, 35);
assert.equal(production('holiday_on_ice').length, 25);
assert.equal(production('marillion_').length, 2);
for (const needle of ['snooker_', 'berlin_salsacongress']) {
  const [r] = production(needle);
  assert.equal(r.facts.schedule.show.localTime, null);
  assert.equal(r.facts.schedule.end.resolution, 'date_only');
  assert.equal(r.facts.schedule.end.instant, null);
}
const [old] = production('the_elvis_story_2026'),
  [next] = production('the_elvis_story_2027');
assert.equal(old.facts.kind, 'notice');
assert.equal(old.facts.lifecycle, 'rescheduled');
assert.equal(next.facts.lifecycle, 'scheduled');
assert.notEqual(old.identity.occurrenceKey, next.identity.occurrenceKey);
assert(
  old.facts.notices.some(
    (n) => n.kind === 'reschedule' && n.priorSchedule.show.localDate === '2026-11-17',
  ),
);
for (const [part, date, clock] of [
  ['jenke_von_wilmsdorff_2026', '2026-04-11', '20:00'],
  ['lune_2026', '2026-04-23', '19:30'],
]) {
  const [r] = production(part);
  assert.equal(r.facts.lifecycle, 'rescheduled');
  assert.equal(r.facts.kind, 'notice');
  assert.equal(r.facts.schedule.show.localDate, date);
  assert.equal(r.facts.schedule.show.localTime, clock);
  assert(r.evidence.some((e) => e.locator === 'published-parent-history-link'));
}
const artifacts = [];
for (const name of ['source-0.json', 'source-1.json']) {
  const path = join(out, name),
    b = await readFile(path);
  artifacts.push({ path, bytes: b.length, sha256: digest(b) });
}
const summary = {
  kind: 'tempodrom-offline-adapter-replay-v1',
  replayedAt: new Date().toISOString(),
  referenceTime: stamp,
  sourceCaptureScope:
    'Five original Oct30 staged audit batches plus exactly two linked-history Oct31 captures; non-atomic, no new programme-root health refresh',
  inputManifests: manifests,
  status: 'passed',
  sourceOccurrences: 213,
  requestsPerRun: requests.map((r) => r.length),
  semanticIdentityPayloadStable: true,
  originalProjectionEquivalenceCount: fixture.entries.length,
  modelCalls: 0,
  networkCalls: 0,
  fullCollectorAcceptance: false,
  defaultRegistryEnabled: false,
  artifacts,
};
await writeFile(join(out, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', { flag: 'wx' });
process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
