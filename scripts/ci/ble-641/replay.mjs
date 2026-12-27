// Fixture and checkpoint assertions adapted from the retained BLE-636 pilot.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { takeCoverage } from 'node:v8';
import { digest, selectLegacy, verify } from './bundle.mjs';

const [mode, checkout, product, anchor, output] = process.argv.slice(2);
assert(['direct', 'guest', 'missing', 'identity'].includes(mode));
const [root, bundleDir, out] = [checkout, product, output].map((v) => resolve(v));
assert.equal(process.cwd(), root);
const bundle = await verify(root, bundleDir, anchor);
const load = (name) => import(pathToFileURL(join(root, 'apps/event-collector/dist', `${name}.js`)));
let unexpectedFetch = 0;
globalThis.fetch = () => {
  unexpectedFetch++;
  throw Error('Fixture-only replay');
};
const { defaultServices, defaultRegistry } = await load('cli/config');
const { HOME, SOURCE, columbiaTheaterRegistry } = await load('venues/columbia-theater/definition');
const definition = columbiaTheaterRegistry.providers[0];
let brokerCalls = 0,
  measurement,
  brokerBegan,
  firstFetchMs;
let services;
if (mode === 'direct') services = await defaultServices();
else {
  const { createOfflineLegacyProviderRunner } = await load('maintenance/legacy-provider');
  const run = createOfflineLegacyProviderRunner();
  const adapter = {
    definition,
    async collect({ runId, scope }, runtime) {
      brokerCalls++;
      brokerBegan = performance.now();
      const response = await run({
        venue: 'columbia-theater',
        bundle,
        runId,
        scope,
        referenceTime: runtime.referenceTime,
        previous: runtime.previous,
        transport: runtime.transport,
        signal: runtime.signal,
      });
      measurement = response.measurement;
      return response.result;
    },
  };
  services = await defaultServices(() => selectLegacy(root, adapter));
  assert.equal(services.adapters[definition.id], adapter);
}
assert.deepEqual(services.registry, await defaultRegistry());
assert.deepEqual(services.providerRuntimeFailures, {});
assert.deepEqual(
  Object.keys(services.adapters).sort(),
  services.registry.providers.map((v) => v.id).sort(),
);
if (mode === 'identity') {
  takeCoverage(); // Isolate coverage for selection before the separately labeled direct oracle.
  const direct = await defaultServices();
  assert.deepEqual(services.paths, direct.paths);
  assert.deepEqual(services.registry, direct.registry);
  assert.deepEqual(services.providerRuntimeFailures, direct.providerRuntimeFailures);
  assert.deepEqual(Object.keys(services.adapters), Object.keys(direct.adapters));
  const different = Object.keys(direct.adapters).filter(
    (id) => direct.adapters[id] !== services.adapters[id],
  );
  assert.deepEqual(different, [definition.id]);
  assert.deepEqual(
    services.adapters[definition.id].definition,
    direct.adapters[definition.id].definition,
  );
  console.log(
    JSON.stringify({
      mode,
      different,
      sameAdapterObjects: Object.keys(direct.adapters).length - 1,
      sameRegistry: true,
      samePaths: true,
      unexpectedFetch,
    }),
  );
  process.exit(0);
}

const { collect } = await load('collector/collect');
const { SourceTransport } = await load('sources/transport');
const { validateMaster } = await import(
  pathToFileURL(join(root, 'scripts/checkpoints/master.mjs'))
);
const json = async (file) => JSON.parse(await readFile(file));
const fixture = (name) =>
  json(join(root, 'apps/event-collector/tests/fixtures/columbia-theater', name + '.json'));
const rows = await fixture('cases');
const withMove = rows.slice();
withMove.splice(
  rows.findIndex((row) => row.id === '27826'),
  0,
  await fixture('lido-relocation'),
);
const ids = [
  '27927',
  '27814',
  '27576',
  '28044',
  '28175',
  '28176',
  '27515',
  '28148',
  '27826',
  '28040',
  '28126',
  '27721',
  '28356',
].sort();
const stamp = '2026-11-18T18:00:00.000Z';
const body = (items) =>
  `<!doctype html><html><head><link rel="canonical" href="${HOME}"></head><body><section class="events">${items.map((v) => v.card).join('')}</section><footer class="site-footer"></footer><script>const events = ${JSON.stringify(items.map((v) => v.selected))};</script></body></html>`;
const seedDir = join(out, 'direct', 'complete');
const cases =
  mode === 'missing' ? ['image-missing'] : ['complete', 'repeat', 'ambiguous-move', 'required-503'];
const docker = (...args) =>
  execFileSync('/usr/bin/docker', ['--host', 'unix:///var/run/docker.sock', ...args], {
    encoding: 'utf8',
    timeout: 30000,
    env: { PATH: '/usr/bin:/bin', HOME: '/nonexistent', DOCKER_CONFIG: '/nonexistent' },
  }).trim();
const containers = () =>
  docker('ps', '-a', '--filter', 'label=ble-legacy-provider', '--format', '{{.Names}}');
if (mode !== 'direct') {
  const { HOSTED_LEGACY_REPLAY_IMAGE: image } = await load('maintenance/isolation');
  const sock = await stat('/var/run/docker.sock');
  assert(sock.isSocket() && sock.uid === process.getuid());
  assert.equal(containers(), '');
  const info = {
    uid: process.getuid(),
    socketUid: sock.uid,
    daemon: docker('version', '--format', '{{.Server.Version}}'),
    image,
  };
  if (mode === 'missing') {
    assert.throws(
      () => docker('image', 'inspect', image),
      (e) => e.status === 1 && /No such image/i.test(e.stderr),
    );
  } else {
    assert.equal(
      docker('image', 'inspect', '--format', '{{.Os}}/{{.Architecture}}', image),
      'linux/amd64',
    );
  }
  console.log(JSON.stringify(info));
}
for (const label of cases) {
  const dir = join(out, mode, label);
  const paths = {
    masterPath: join(dir, 'master.json'),
    reportDirectory: join(dir, 'reports'),
    captureDirectory: join(dir, 'captures'),
    ledgerDirectory: join(dir, 'ledgers'),
  };
  await mkdir(dir, { recursive: true });
  if (label !== 'complete') {
    await cp(join(seedDir, 'master.json'), paths.masterPath);
    await cp(join(seedDir, 'reports'), paths.reportDirectory, { recursive: true });
  }
  const trace = [];
  const status = label === 'required-503' ? 503 : 200;
  const payload =
    status === 503 ? 'Controlled 503' : body(label === 'ambiguous-move' ? withMove : rows);
  const runId = `run:ble-639-${label}`;
  const createRuntime = ({ sourceRuntime }) => ({
    clock: () => stamp,
    transport: new SourceTransport({
      ...sourceRuntime,
      runId,
      captureRoot: paths.captureDirectory,
      allowedHosts: columbiaTheaterRegistry.sources[0].allowedHosts,
      now: () => Date.parse(stamp),
      recordedCaptureTime: () => stamp,
      async fetch(url, options) {
        if (mode === 'guest') firstFetchMs ??= Math.round(performance.now() - brokerBegan);
        trace.push({ url, method: options.method ?? 'GET', accept: options.headers.accept });
        assert.equal(url, HOME);
        assert.notEqual(mode, 'missing', 'No fixture may be read if Docker cannot start');
        return new Response(payload, { status, headers: { 'content-type': 'text/html' } });
      },
    }),
  });
  measurement = undefined;
  firstFetchMs = undefined;
  const began = performance.now();
  const result = await collect(
    {
      venueIds: [definition.venueId],
      from: '2026-11-18',
      sourceMaxRequests: 12000,
      sourceRunTimeoutMs: 900000,
    },
    { ...services, paths, createRuntime, allocateRunId: () => runId, clock: () => stamp },
  );
  assert(result.committed && result.reportPath);
  const stored = await json(paths.masterPath);
  const report = await json(result.reportPath);
  await validateMaster(await readFile(paths.masterPath), {
    writable: true,
    registry: services.registry,
  });
  assert.deepEqual(stored, result.master);
  assert.deepEqual(report.collection, result.collection);
  const [outcome] = report.collection.results;
  const payloadHash = digest(payload);
  assert.deepEqual(
    trace,
    Array.from({ length: mode === 'missing' ? 0 : status === 503 ? 3 : 1 }, () => ({
      url: HOME,
      method: 'GET',
      accept: 'text/html',
    })),
  );
  assert.equal(stored.occurrences.length, 13);
  if (mode === 'missing' || status === 503) {
    assert.equal(outcome.disposition, 'quarantined');
    assert.deepEqual(outcome.acceptedPartitions, []);
    const confirmed = ({ sourceOccurrences, occurrences, identity, revisions }) => ({
      sourceOccurrences,
      occurrences: occurrences.map(({ freshness, ...o }) => o),
      identity,
      revisions,
    });
    assert.deepEqual(confirmed(stored), confirmed(await json(join(seedDir, 'master.json'))));
    assert.equal(result.summary.stale, 13);
    assert.equal(result.summary.missing, 0);
    assert(
      stored.lifecycle.observations.every((o) => o.health === 'stale' && o.missingSince === null),
    );
    if (mode === 'missing')
      assert.equal(outcome.reasons[0].code, 'legacy-provider-isolation-unavailable');
    else
      assert(
        outcome.sources[0].diagnostics.some(
          (d) =>
            d.code === 'transport-http-503' &&
            d.evidence.some((e) => e.captureHash === payloadHash),
        ),
      );
  } else {
    assert.equal(outcome.disposition, 'accepted');
    assert.deepEqual(outcome.acceptedPartitions, [
      { sourceId: SOURCE, partitionId: 'source-programme' },
    ]);
    const [source] = outcome.sources;
    assert.deepEqual(source.observations.map((v) => v.identity.nativePerformanceId).sort(), ids);
    assert(source.observations.every((v) => v.evidence.some((e) => e.captureHash === payloadHash)));
    if (label === 'ambiguous-move')
      assert(source.diagnostics.some((d) => d.code === 'row-dropped-unresolved-relocation'));
  }
  if (mode === 'guest') {
    assert(Number.isFinite(firstFetchMs) && measurement?.attachedMs > 0);
    const directDir = join(out, 'direct', label);
    const direct = await json(join(directDir, 'reports', digest(runId) + '.json'));
    assert.deepEqual(report.collection, direct.collection);
    assert.deepEqual(report.summary, direct.summary);
    const master = await json(join(directDir, 'master.json'));
    assert.deepEqual(stored.sourceOccurrences, master.sourceOccurrences);
    const facts = (m) => m.occurrences.map(({ id, ...o }) => o);
    if (label === 'complete') assert.deepEqual(facts(stored), facts(master));
    else
      for (const field of ['occurrences', 'identity', 'lifecycle', 'revisions'])
        assert.deepEqual(stored[field], master[field]);
  }
  const summary = {
    mode,
    label,
    elapsedMs: Math.round(performance.now() - began),
    firstFetchMs,
    measurement,
    brokerCalls,
    disposition: outcome.disposition,
    reasons: outcome.reasons.map((v) => v.code),
    acceptedPartitions: outcome.acceptedPartitions.length,
    priorFacts: stored.occurrences.length,
    stale: result.summary.stale,
    missing: result.summary.missing,
    trace,
    unexpectedFetch,
  };
  await writeFile(join(dir, 'case.json'), JSON.stringify(summary, null, 2) + '\n');
  console.log(JSON.stringify(summary));
}
assert.equal(brokerCalls, mode === 'direct' ? 0 : cases.length);
assert.equal(unexpectedFetch, 0);
if (mode !== 'direct') assert.equal(containers(), '');
