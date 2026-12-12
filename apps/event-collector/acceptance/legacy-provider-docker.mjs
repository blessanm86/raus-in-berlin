import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createOfflineLegacyProviderRunner } from '../dist/maintenance/legacy-provider.js';
import { HOSTED_LEGACY_REPLAY_IMAGE } from '../dist/maintenance/isolation.js';
import { SourceTransport } from '../dist/sources/transport.js';
import { columbiahalleAdapter } from '../dist/venues/columbiahalle/adapter.js';
import { DE, EN } from '../dist/venues/columbiahalle/definition.js';
import { gretchenAdapter } from '../dist/venues/gretchen/adapter.js';
import { privatclubAdapter } from '../dist/venues/privatclub/adapter.js';

// This witness runs the unchanged adapters with real SourceTransport on both sides.
// The only substitute is fetch: every URL must match the saved fixture graph.
const root = fileURLToPath(new URL('../../../', import.meta.url));
const esbuild = root + 'node_modules/.pnpm/esbuild@0.28.2/node_modules/esbuild/bin/esbuild';
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const fixture = (path) =>
  JSON.parse(readFileSync(new URL(`../tests/fixtures/${path}`, import.meta.url)));
const docker = (...args) =>
  execFileSync('/usr/bin/docker', ['--host', 'unix:///var/run/docker.sock', ...args], {
    encoding: 'utf8',
    timeout: 5000,
  });
const containers = () => docker('ps', '-aq', '--filter', 'label=ble-legacy-provider').trim();
const baselineContainers = containers();
const run = createOfflineLegacyProviderRunner();
assert.equal(execFileSync(esbuild, ['--version'], { encoding: 'utf8' }).trim(), '0.28.2');
console.log(
  JSON.stringify({
    engine: docker('version', '--format', '{{.Server.Version}}').trim(),
    image: HOSTED_LEGACY_REPLAY_IMAGE,
    hostNode: process.version,
  }),
);

const adapters = {
  columbiahalle: columbiahalleAdapter,
  gretchen: gretchenAdapter,
  privatclub: privatclubAdapter,
};
const bundles = Object.fromEntries(
  Object.keys(adapters).map((venue) => [
    venue,
    execFileSync(
      esbuild,
      [
        '--bundle',
        '--format=cjs',
        '--platform=node',
        '--target=node24',
        '--minify',
        '--keep-names',
        '--log-level=error',
        '--legal-comments=none',
        '--alias:@raus-in-berlin/events=./packages/events/src/index.ts',
        '--sourcefile=qualification.ts',
      ],
      {
        cwd: root,
        timeout: 15000,
        maxBuffer: 4 * 1024 * 1024,
        input: `
import { ${venue}Adapter } from './apps/event-collector/src/venues/${venue}/adapter.ts';
import { runLegacyProviderWorker } from './apps/event-collector/src/maintenance/legacy-provider-worker.ts';
runLegacyProviderWorker(${venue}Adapter).catch(() => { process.exitCode = 1; process.stdin.pause(); });
`,
      },
    ),
  ]),
);
const referenceTime = '2026-11-18T18:00:00.000Z';
const scope = { kind: 'all-published' };
const { programme, expected } = fixture('columbiahalle-audit/source-projections.json');
const columbia = new Map([
  [DE, programme.de],
  [EN, programme.en],
]);
const gre = 'https://www.gretchen-club.de/';
const club = 'https://privatclub-berlin.de/';
const page2 = club + 'events/2/';
const greCases = fixture('gretchen/cases.json');
const gretchen = (cases) =>
  `<!doctype html><html><body><div id="main"><div class="dates">${cases.map((c) => `<div class="gig"><div class="gig_top">${c.date}<span class="img">${c.badge.join('')}</span></div><div class="gig_main"><div class="scroll nano"><div class="text nano-content">${c.title}${c.rooms.join('')}${c.lineups.join('')}</div></div></div><p class="footer">${c.promoter}</p></div>`).join('')}</div></div><div id="footer"></div></body></html>`;
const clubCases = fixture('privatclub/cases.json');
const privatclub = (id, next, previous) => {
  const row = clubCases.find((c) => c.id === id);
  return `<!doctype html><html><body><section class="programm"><div id="id_${row.id}" class="event_wrapper">${row.header}${row.detail}</div><script type="application/ld+json">${JSON.stringify([row.json])}</script><section class="footer"><div class="footer_nav">${previous ? `<a href="${previous}">Vorherige Events</a>` : ''}${next ? `<a href="${next}">Nächste Events</a>` : ''}</div></section></section></body></html>`;
};
const inventory = fixture('gretchen/audit-inventory.json');
const greGraph = new Map([[gre, gretchen(greCases)]]);
const clubGraph = new Map([
  [club, privatclub('21518', page2)],
  [page2, privatclub('21917', null, club)],
]);
// Match a measured historical programme's card count and input size. Missing fields are
// synthetic and the extra bytes are inert; this is sizing evidence, never native replay.
const representative = gretchen(
  inventory.map(({ id, date, rooms }) => {
    const original = greCases.find((row) => row.id === id);
    return (
      original ?? {
        date: `<span class="date">${date.replace(/\b\d{2}\.\d{2}\.\d{4}\b/, '<strong>$&</strong>')}</span>`,
        title: `<span class="title"><h2><a href="detail.php?id=${id}">Controlled programme ${id}</a></h2></span>`,
        rooms: rooms.map(
          (room) =>
            `<span class="box"><img alt="${room}" src="/css/images/${room.toLowerCase()}.svg"></span>`,
        ),
        lineups: [],
        badge: [],
        promoter: '<span class="promoter">Veranstalter*in: Gretchen</span>',
      }
    );
  }),
);
const sourceBytes = fixture('gretchen/manifest.json').sourceBytes;
const largeGraph = new Map([
  [
    gre,
    representative.replace(
      '</body>',
      `<!--${' '.repeat(sourceBytes - Buffer.byteLength(representative) - 7)}--></body>`,
    ),
  ],
]);

const fixtureTransport = (runId, graph, requests, { failure, now } = {}) =>
  new SourceTransport({
    runId,
    allowedHosts: [...new Set([...graph.keys()].map((url) => new URL(url).host))],
    fetch: async (url, options) => {
      assert(graph.has(url), 'unexpected route in fixture replay');
      requests.push([url, options.headers.accept]);
      return new Response(url === failure ? 'Controlled 503' : graph.get(url), {
        status: url === failure ? 503 : 200,
        headers: { 'content-type': 'text/html' },
      });
    },
    sleep: async () => {},
    recordedCaptureTime: () => referenceTime,
    now,
  });

async function parity(
  venue,
  label,
  graph,
  {
    ids,
    failure,
    previous,
    expectRequests,
    disposition = 'accepted',
    rowDrops,
    bundle = bundles[venue],
  },
) {
  const runId = `run:${venue}-${label}`;
  const directRequests = [],
    brokerRequests = [];
  const direct = await adapters[venue].collect(
    { runId, scope },
    {
      transport: fixtureTransport(runId, graph, directRequests, {
        failure,
        now: () => Date.parse(referenceTime),
      }),
      clock: () => referenceTime,
      referenceTime,
      ...(previous && { previous, previousSources: new Map([[previous.sourceId, previous]]) }),
    },
  );
  const { result, measurement } = await run({
    venue,
    bundle,
    runId,
    scope,
    referenceTime,
    transport: fixtureTransport(runId, graph, brokerRequests, { failure }),
    previous,
  });
  if (rowDrops !== undefined) {
    const observed = (candidate) => ({
      status: candidate.sources[0].status,
      rows: candidate.sources[0].observations.length,
      drops: candidate.sources[0].diagnostics
        .map((d) => d.code)
        .filter((code) => code.startsWith('row-dropped-')),
      disposition: candidate.disposition,
      reasons: candidate.reasons.map((d) => d.code),
      acceptedPartitions: candidate.acceptedPartitions,
    });
    const hostResult = observed(direct),
      dockerResult = observed(result);
    console.log(JSON.stringify({ venue, label, direct: hostResult, docker: dockerResult }));
    assert.deepEqual(hostResult, {
      status: 'success',
      rows: ids.length,
      drops: Array(rowDrops).fill('row-dropped-missing-date'),
      disposition,
      reasons: disposition === 'accepted' ? [] : ['row-drop-limit-exceeded'],
      acceptedPartitions:
        disposition === 'accepted'
          ? [{ sourceId: 'source:gretchen-programme', partitionId: 'source-programme' }]
          : [],
    });
    assert.deepEqual(dockerResult, hostResult, `${label}: Docker lost legacy gate parity`);
  }
  const serialized = JSON.stringify(result);
  assert.equal(
    digest(serialized),
    digest(JSON.stringify(direct)),
    `${venue} ${label}: serialized result mismatch`,
  );
  assert.deepEqual(brokerRequests, directRequests);
  assert.equal(
    result.disposition,
    disposition,
    `${venue} ${label}: ${result.sources[0].diagnostics.map((d) => d.code).join(', ')}`,
  );
  assert.equal(result.sources[0].requestCount, expectRequests);
  assert.equal(brokerRequests.length, expectRequests);
  if (ids)
    assert.deepEqual(
      result.sources[0].observations.map((row) => row.identity.nativePerformanceId).sort(),
      [...ids].sort(),
    );
  if (failure) {
    assert(
      result.sources[0].diagnostics.some(
        (d) =>
          d.code === 'transport-http-503' &&
          d.evidence.some((e) => e.url === failure && e.captureHash === digest('Controlled 503')),
      ),
    );
    assert.deepEqual(result.acceptedPartitions, []);
  }
  assert.equal(containers(), baselineContainers);
  console.log(
    JSON.stringify({
      venue,
      label,
      disposition,
      rows: result.sources[0].observations.length,
      resultBytes: Buffer.byteLength(serialized),
      resultHash: digest(serialized),
      bundleHash: digest(bundle),
      ...measurement,
    }),
  );
  return result.sources[0];
}

// Keep native links, card structure, and all other saved fields. Removing three dates
// from 15 cards reaches exactly 20%; removing one more crosses only the percentage cap.
const rowDropCases = greCases.slice(0, 15);
for (const [label, missing, disposition] of [
  ['row-drop-at-limit', ['3516', '3622', '3614'], 'accepted'],
  ['row-drop-over-limit', ['3516', '3622', '3614', '3547'], 'quarantined'],
]) {
  const programme = rowDropCases.map((row) =>
    missing.includes(row.id) ? { ...row, date: '' } : row,
  );
  await parity('gretchen', label, new Map([[gre, gretchen(programme)]]), {
    expectRequests: 1,
    ids: rowDropCases.map((row) => row.id).filter((id) => !missing.includes(id)),
    rowDrops: missing.length,
    disposition,
  });
}

for (const [venue, graph, ids, failAt, requests] of [
  ['columbiahalle', columbia, expected.map((x) => String(x.nativeId)), EN, 2],
  ['gretchen', greGraph, greCases.map((x) => x.id), gre, 1],
  ['privatclub', clubGraph, ['21518', '21917'], page2, 2],
]) {
  const pass = await parity(venue, 'complete', graph, { ids, expectRequests: requests });
  const repeat = await parity(venue, 'prior', graph, {
    ids,
    expectRequests: requests,
    previous: pass,
  });
  const identity = (outcome) =>
    outcome.observations.map((row) => [row.id, row.identity, row.payloadHash]);
  assert.deepEqual(identity(repeat), identity(pass));
  const failed = await parity(venue, 'required-request-failed', graph, {
    failure: failAt,
    previous: pass,
    expectRequests: requests + 2,
    disposition: 'quarantined',
  });
  if (venue !== 'gretchen')
    assert(
      failed.observations.length > 0,
      'late failure must retain earlier rows without promoting them',
    );
}
let large;
for (let i = 1; i <= 3; i++)
  large = await parity('gretchen', `routine-size-${i}`, largeGraph, {
    ids: inventory.map((x) => x.id),
    expectRequests: 1,
  });
const drop = await parity('gretchen', 'count-drop', greGraph, {
  previous: large,
  expectRequests: 1,
  disposition: 'quarantined',
});
assert(drop.diagnostics.some((d) => d.code === 'count-drop-review'));

const prefix = (source) => Buffer.concat([Buffer.from(source + '\n'), bundles.gretchen]);
const overrideOutcome = (transform) =>
  prefix(`
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = (line, ...args) => {
    if (line.startsWith('{"type":"result"')) {
      const frame = JSON.parse(line);
      (${transform.toString()})(frame.sources[0]);
      line = JSON.stringify(frame) + '\\n';
    }
    return write(line, ...args);
  };
`);
const tenCases = greCases.slice(0, 10);
const tenGraph = new Map([[gre, gretchen(tenCases)]]);
const ten = await parity('gretchen', 'baseline-ten', tenGraph, {
  ids: tenCases.map((c) => c.id),
  expectRequests: 1,
});
const seven = tenCases.slice(0, 7);
await parity('gretchen', 'count-at-70-percent', new Map([[gre, gretchen(seven)]]), {
  previous: ten,
  ids: seven.map((c) => c.id),
  expectRequests: 1,
});
const optionalClockLoss = tenCases.map((row) =>
  row.id === '3516' ? { ...row, date: row.date.replace('Show: 20.30', '') } : row,
);
const optional = await parity(
  'gretchen',
  'optional-clock-loss',
  new Map([[gre, gretchen(optionalClockLoss)]]),
  { previous: ten, ids: tenCases.map((c) => c.id), expectRequests: 1 },
);
assert(optional.diagnostics.some((d) => d.code === 'optional-field-loss'));

// Corrupt only the guest result; all transport receipts come from the real run.
// Both frames claim source success and would promote a partition without the host check.
const baselineProbes = [];
for (const [label, graph, previous, bundle] of [
  [
    'false-success-count-drop',
    greGraph,
    large,
    overrideOutcome((outcome) => {
      const assert = require('node:assert/strict');
      const [partition] = outcome.partitions;
      assert.equal(outcome.observations.length, 17);
      assert.equal(outcome.status, 'partial');
      assert(outcome.diagnostics.some((d) => d.code === 'count-drop-review'));
      outcome.status = 'success';
      outcome.scopeComplete = partition.complete = true;
      outcome.scopeEvidence = partition.terminationEvidence;
      outcome.diagnostics = outcome.diagnostics.filter((d) => d.code !== 'count-drop-review');
      partition.warnings = partition.warnings.filter((d) => d.code !== 'count-drop-review');
    }),
  ],
  [
    'false-success-required-location-loss',
    tenGraph,
    ten,
    overrideOutcome((outcome) => {
      const assert = require('node:assert/strict');
      assert.equal(outcome.status, 'success');
      assert.equal(outcome.observations.length, 10);
      const row = outcome.observations.find((item) => item.identity.nativePerformanceId === '3516');
      assert(row.facts.locationIds.length > 0);
      assert.deepEqual(row.facts.notices, []);
      row.facts.locationIds = [];
      row.payloadHash = require('node:crypto')
        .createHash('sha256')
        .update(JSON.stringify({ facts: row.facts }))
        .digest('hex');
    }),
  ],
]) {
  const runId = `run:${label}`,
    requests = [];
  const observed = await run({
    venue: 'gretchen',
    runId,
    scope,
    referenceTime,
    previous,
    bundle,
    transport: fixtureTransport(runId, graph, requests),
  }).then(
    ({ result }) => ({
      disposition: result.disposition,
      sourceStatus: result.sources[0].status,
      rows: result.sources[0].observations.length,
      acceptedPartitions: result.acceptedPartitions,
    }),
    (error) => ({ code: error.code }),
  );
  assert.equal(requests.length, 1);
  assert.equal(containers(), baselineContainers);
  console.log(JSON.stringify({ label, priorRows: previous.observations.length, ...observed }));
  baselineProbes.push(observed);
}
assert.deepEqual(baselineProbes, [{ code: 'invalid-outcome' }, { code: 'invalid-outcome' }]);

const hostOnly = 'BLE548_SYNTHETIC_HOST_ONLY';
process.env[hostOnly] = 'fixture sentinel';
try {
  await parity('gretchen', 'container-controls', greGraph, {
    expectRequests: 1,
    bundle: prefix(`
      {
        const assert = require('node:assert/strict');
        const fs = require('node:fs');
        assert.equal(process.versions.node, '24.22.0');
        assert.equal(process.getuid(), 65534);
        assert.equal(process.env.${hostOnly}, undefined);
        assert(Object.values(require('node:os').networkInterfaces()).flat().every(i => i.internal));
        assert.throws(() => fs.writeFileSync('/input/blocked', 'x'), { code: 'EROFS' });
        assert.equal(fs.existsSync('/var/run/docker.sock'), false);
        assert.equal(fs.readFileSync('/sys/fs/cgroup/memory.max', 'utf8').trim(), '268435456');
        assert.equal(fs.readFileSync('/sys/fs/cgroup/memory.swap.max', 'utf8').trim(), '0');
        assert.equal(fs.readFileSync('/sys/fs/cgroup/pids.max', 'utf8').trim(), '32');
        const [quota, period] = fs.readFileSync('/sys/fs/cgroup/cpu.max', 'utf8').trim().split(' ');
        assert.equal(Number(quota) / Number(period), 1);
      }
    `),
  });
} finally {
  delete process.env[hostOnly];
}

const sent = (frame) =>
  `process.stdin.once('data', () => process.stdout.write(${JSON.stringify(JSON.stringify(frame) + '\n')}));`;
const firstGet = {
  type: 'get',
  id: 1,
  sourceId: 'source:gretchen-programme',
  url: gre,
  representation: 'html',
};
const request = { venue: 'gretchen', runId: 'run:boundary', scope, referenceTime };
const noFetch = {
  get() {
    assert.fail('worker must not fetch');
  },
};
async function rejection(label, code, body, transport = noFetch, signal) {
  await assert.rejects(run({ ...request, bundle: Buffer.from(body), transport, signal }), { code });
  assert.equal(containers(), baselineContainers);
  console.log(JSON.stringify({ label, code, removed: true }));
}
const matchingTransport = () =>
  new SourceTransport({
    runId: request.runId,
    allowedHosts: [new URL(gre).host],
    fetch: async (url) => {
      assert.equal(url, gre);
      return new Response(greGraph.get(url), { headers: { 'content-type': 'text/html' } });
    },
  });
await rejection(
  'forged-capture',
  'invalid-outcome',
  prefix(`
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = (line, ...args) => {
    if (line.startsWith('{"type":"result"')) {
      const frame = JSON.parse(line);
      frame.sources[0].observations[0].evidence[0].captureHash = 'a'.repeat(64);
      line = JSON.stringify(frame) + '\\n';
    }
    return write(line, ...args);
  };
`),
  matchingTransport(),
);
const redirectRequests = [];
const redirectTarget = 'https://unlisted.invalid/';
const redirected = await run({
  ...request,
  bundle: bundles.gretchen,
  transport: new SourceTransport({
    runId: request.runId,
    // The run allows the second host; the broker's narrower source budget must still deny it.
    allowedHosts: [new URL(gre).host, new URL(redirectTarget).host],
    fetch: async (url) => {
      redirectRequests.push(url);
      return new Response(null, { status: 302, headers: { location: redirectTarget } });
    },
  }),
});
assert.deepEqual(redirectRequests, [gre]);
assert.equal(redirected.result.disposition, 'quarantined');
assert(redirected.result.sources[0].diagnostics.some((d) => d.code === 'transport-policy'));
assert.equal(containers(), baselineContainers);
console.log(
  JSON.stringify({
    label: 'cross-source-redirect-denied',
    requestCount: redirectRequests.length,
    removed: true,
  }),
);
const wait = 'setInterval(() => {}, 100);';
await rejection('malformed', 'protocol', String.raw`process.stdout.write('not JSON\n');` + wait);
await rejection(
  'wrong-source',
  'protocol',
  sent({ ...firstGet, sourceId: 'source:privatclub-programme' }) + wait,
);
await rejection('out-of-order', 'protocol', sent({ ...firstGet, id: 2 }) + wait);
await rejection(
  'foreign-host',
  'protocol',
  sent({ ...firstGet, url: 'https://unlisted.invalid/' }) + wait,
);
await rejection(
  'unframed-output',
  'frame-cap',
  `process.stdout.write('x'.repeat(8*1024*1024+1));` + wait,
);
await rejection('compute-watchdog', 'compute-time-cap', wait);
await rejection(
  'oom',
  'worker-exit',
  'let data=[]; for(;;) data.push(Buffer.alloc(32*1024*1024,1));',
);

const cancel = new AbortController();
let started = 0,
  stopped = 0;
function hangingTransport(onStart) {
  return new SourceTransport({
    runId: request.runId,
    allowedHosts: [new URL(gre).host],
    fetch: async (_url, { signal }) => {
      started++;
      onStart();
      return await new Promise((_, reject) =>
        signal.addEventListener(
          'abort',
          () => {
            stopped++;
            reject(signal.reason);
          },
          { once: true },
        ),
      );
    },
  });
}
await rejection(
  'parent-abort-in-flight',
  'cancelled',
  sent(firstGet) + wait,
  hangingTransport(() => setImmediate(() => cancel.abort())),
  cancel.signal,
);
await rejection(
  'worker-exit-in-flight',
  'worker-exit',
  `${sent(firstGet)} setTimeout(() => process.exit(42), 300);`,
  hangingTransport(() => {}),
);
assert.equal(started, 2);
assert.equal(stopped, 2);
