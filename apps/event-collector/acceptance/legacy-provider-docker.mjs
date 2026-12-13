import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createOfflineLegacyProviderRunner } from '../dist/maintenance/legacy-provider.js';
import { HOSTED_LEGACY_REPLAY_IMAGE } from '../dist/maintenance/isolation.js';
import { SourceTransport } from '../dist/sources/transport.js';
import { astraAdapter } from '../dist/venues/astra-kulturhaus/adapter.js';
import { HOME as ASTRA_HOME } from '../dist/venues/astra-kulturhaus/definition.js';
import { badehausAdapter } from '../dist/venues/badehaus/adapter.js';
import { biNuuAdapter } from '../dist/venues/bi-nuu/adapter.js';
import { columbiaTheaterAdapter } from '../dist/venues/columbia-theater/adapter.js';
import { columbiahalleAdapter } from '../dist/venues/columbiahalle/adapter.js';
import { DE, EN } from '../dist/venues/columbiahalle/definition.js';
import { comedyCafeAdapter } from '../dist/venues/comedy-cafe-berlin/adapter.js';
import {
  API,
  PROGRAMME,
  SOURCE as COMEDY_SOURCE,
} from '../dist/venues/comedy-cafe-berlin/definition.js';
import { gretchenAdapter } from '../dist/venues/gretchen/adapter.js';
import { heimathafenAdapter } from '../dist/venues/heimathafen-neukoelln/adapter.js';
import { API as WP, SOURCE as WP_SOURCE } from '../dist/venues/heimathafen-neukoelln/definition.js';
import { lidoAdapter } from '../dist/venues/lido/adapter.js';
import { privatclubAdapter } from '../dist/venues/privatclub/adapter.js';
import { schokoladenAdapter } from '../dist/venues/schokoladen/adapter.js';
import { CALENDAR, HOME } from '../dist/venues/schokoladen/definition.js';
import { runBatchCases } from './legacy-provider-batch-cases.mjs';
import { runCassiopeiaCases } from './legacy-provider-cassiopeia-cases.mjs';
import { runPfefferbergCases } from './legacy-provider-pfefferberg-cases.mjs';

// Both sides use real SourceTransport and saved fixture fetch. Only the explicitly
// faulted controls alter what an adapter emits.
const root = fileURLToPath(new URL('../../../', import.meta.url));
const esbuild = root + 'node_modules/.pnpm/esbuild@0.28.2/node_modules/esbuild/bin/esbuild';
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const saved = (path) => readFileSync(new URL(`../tests/fixtures/${path}`, import.meta.url), 'utf8');
const fixture = (path) => JSON.parse(saved(path));
const docker = (...args) =>
  execFileSync('/usr/bin/docker', ['--host', 'unix:///var/run/docker.sock', ...args], {
    encoding: 'utf8',
    timeout: 5000,
  });
const containers = () => docker('ps', '-aq', '--filter', 'label=ble-legacy-provider').trim();
const baselineContainers = containers();
const run = createOfflineLegacyProviderRunner();
assert.equal(execFileSync(esbuild, ['--version'], { encoding: 'utf8' }).trim(), '0.28.2');

// The direct adapter oracle above is intentionally outside this fresh-process host graph check.
const hostEntry = new URL('../dist/maintenance/legacy-provider.js', import.meta.url);
const venueRoot = new URL('../dist/venues/', import.meta.url).href;
const hostVenueModules = JSON.parse(
  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `
  import assert from 'node:assert/strict';
  import { registerHooks } from 'node:module';
  const venueRoot = ${JSON.stringify(venueRoot)};
  const venueModules = new Set();
  registerHooks({ resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context);
    if (resolved.url.startsWith(venueRoot)) {
      const path = resolved.url.slice(venueRoot.length);
      assert.match(path, /^[^/]+\\/definition\\.js$/, 'Non-definition venue import in offline host');
      venueModules.add(path);
    }
    return resolved;
  } });
  const { createOfflineLegacyProviderRunner } = await import(${JSON.stringify(hostEntry.href)});
  createOfflineLegacyProviderRunner();
  console.log(JSON.stringify([...venueModules].sort()));
`,
    ],
    { encoding: 'utf8', timeout: 5000 },
  ),
);
assert(hostVenueModules.includes('cassiopeia/definition.js'));
assert(hostVenueModules.includes('pfefferberg-theater/definition.js'));
console.log(JSON.stringify({ label: 'host-venue-imports', modules: hostVenueModules }));

console.log(
  JSON.stringify({
    engine: docker('version', '--format', '{{.Server.Version}}').trim(),
    image: HOSTED_LEGACY_REPLAY_IMAGE,
    hostNode: process.version,
  }),
);

const adapters = {
  'astra-kulturhaus': astraAdapter,
  badehaus: badehausAdapter,
  'bi-nuu': biNuuAdapter,
  'columbia-theater': columbiaTheaterAdapter,
  columbiahalle: columbiahalleAdapter,
  'comedy-cafe-berlin': comedyCafeAdapter,
  gretchen: gretchenAdapter,
  'heimathafen-neukoelln': heimathafenAdapter,
  lido: lidoAdapter,
  privatclub: privatclubAdapter,
  schokoladen: schokoladenAdapter,
};
const exportNames = {
  'astra-kulturhaus': 'astra',
  'bi-nuu': 'biNuu',
  'columbia-theater': 'columbiaTheater',
  'comedy-cafe-berlin': 'comedyCafe',
  'heimathafen-neukoelln': 'heimathafen',
  'pfefferberg-theater': 'pfefferberg',
};
const bundleAdapter = (venue, adapter = 'adapter') =>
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
import { ${exportNames[venue] ?? venue}Adapter as adapter } from './apps/event-collector/src/venues/${venue}/adapter.ts';
import { runLegacyProviderWorker } from './apps/event-collector/src/maintenance/legacy-provider-worker.ts';
runLegacyProviderWorker(${adapter}).catch(() => { process.exitCode = 1; process.stdin.pause(); });
`,
    },
  );
const bundles = Object.fromEntries(
  Object.keys(adapters).map((venue) => [venue, bundleAdapter(venue)]),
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

const fixtureOptions = (runId, graph, requests, { failure, now } = {}) => ({
  runId,
  allowedHosts: [...new Set([...graph.keys()].map((url) => new URL(url).host))],
  fetch: async (url, options) => {
    assert(graph.has(url), 'unexpected route in fixture replay');
    requests.push([url, options.headers.accept]);
    const reply = graph.get(url);
    const { body, headers } =
      typeof reply === 'string'
        ? {
            body: reply,
            headers: { 'content-type': url === CALENDAR ? 'application/json' : 'text/html' },
          }
        : reply;
    return new Response(url === failure ? 'Controlled 503' : body, {
      status: url === failure ? 503 : (reply.status ?? 200),
      headers: url === failure && typeof reply !== 'string' ? undefined : headers,
    });
  },
  sleep: async () => {},
  recordedCaptureTime: () => referenceTime,
  now,
});
const fixtureTransport = (...args) => new SourceTransport(fixtureOptions(...args));

function checkSourceBudget(transport, requests, { sourceId, maxRequests }) {
  let shared;
  let deadline;
  return {
    async get(url, signal, budget, representation) {
      assert(budget);
      if (!shared) {
        shared = budget;
        deadline = budget.deadline;
        assert(Number.isFinite(deadline));
      }
      assert.equal(budget, shared);
      assert.equal(budget.deadline, deadline);
      assert.equal(budget.sourceId, sourceId);
      assert.equal(budget.remainingRequests, maxRequests - requests.length);
      try {
        return await transport.get(url, signal, budget, representation);
      } finally {
        assert.equal(budget.remainingRequests, maxRequests - requests.length);
      }
    },
  };
}

async function parity(
  venue,
  label,
  graph,
  {
    ids,
    failure,
    previous,
    expectRequests,
    expectTrace,
    expectBudget,
    disposition = 'accepted',
    rowDrops,
    bundle = bundles[venue],
    scope: requestedScope = scope,
    referenceTime: timestamp = referenceTime,
  },
) {
  const runId = `run:${venue}-${label}`;
  const directRequests = [],
    brokerRequests = [];
  const replay = (requests, now) => {
    const transport = fixtureTransport(runId, graph, requests, { failure, now });
    return expectBudget ? checkSourceBudget(transport, requests, expectBudget) : transport;
  };
  const direct = await adapters[venue].collect(
    { runId, scope: requestedScope },
    {
      transport: replay(directRequests, () => Date.parse(timestamp)),
      clock: () => timestamp,
      referenceTime: timestamp,
      ...(previous && { previous, previousSources: new Map([[previous.sourceId, previous]]) }),
    },
  );
  const { result, measurement } = await run({
    venue,
    bundle,
    runId,
    scope: requestedScope,
    referenceTime: timestamp,
    transport: replay(brokerRequests),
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
  if (expectTrace) assert.deepEqual(brokerRequests, expectTrace);
  assert.equal(
    result.disposition,
    disposition,
    `${venue} ${label}: ${result.sources[0].diagnostics.map((d) => d.code).join(', ')}`,
  );
  assert.equal(result.sources[0].requestCount, expectRequests);
  assert.equal(brokerRequests.length, expectRequests);
  if (disposition === 'quarantined') assert.deepEqual(result.acceptedPartitions, []);
  if (venue === 'schokoladen' && disposition === 'accepted')
    assert.deepEqual(result.acceptedPartitions, [
      { sourceId: 'source:schokoladen-programme', partitionId: 'source-programme' },
    ]);
  if (venue === 'comedy-cafe-berlin' && disposition === 'accepted')
    assert.deepEqual(result.acceptedPartitions, [
      { sourceId: COMEDY_SOURCE, partitionId: 'source-programme' },
    ]);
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
      ...(expectTrace && { trace: brokerRequests, acceptedPartitions: result.acceptedPartitions }),
      ...measurement,
    }),
  );
  return result.sources[0];
}

await runPfefferbergCases({ run, bundleAdapter, fixture, fixtureOptions, containers });
await runCassiopeiaCases({ run, bundleAdapter, fixture, fixtureOptions, containers });
await runBatchCases(parity, fixture, saved);

const astraVenue = 'astra-kulturhaus';
const astraScope = { kind: 'date-bounded', from: '2026-11-09', to: null };
const astraTime = '2026-11-09T18:00:00.000Z';
const astraRows = fixture('astra-audit/examples.json').cases.filter(({ captureId }) =>
  ['0016', '0017', '0018', '0019', '0020', '0021', '0022', '0023', '0028', '0029'].includes(
    captureId,
  ),
);
const astraMonth = ASTRA_HOME + '?month=11&year=2026';
const astraTail = ASTRA_HOME + '?coming=2026-12-01';
const requiredDetail = astraRows.find((row) => row.captureId === '0016');
const astraListing = (rows) => `<main class="page-content">
  <p>Explicit finite fixture subset</p>
  <nav class="month-filter__list"><a href="/">All</a><a href="/?month=11&amp;year=2026">November</a><a href="/?coming=2026-12-01">All later</a></nav>
  ${rows.map((row) => row.card.html).join('')}
</main>`;
const astraGraph = new Map([
  [ASTRA_HOME, astraListing(astraRows)],
  [astraMonth, astraListing(astraRows.filter((row) => row.captureId === '0028'))],
  [astraTail, astraListing(astraRows.filter((row) => !['0016', '0028'].includes(row.captureId)))],
  [
    requiredDetail.url,
    `<main class="page-content">${requiredDetail.fragments.map((f) => f.html).join('')}</main>`,
  ],
]);
const astraTrace = [...astraGraph.keys()].map((url) => [url, 'text/html']);
const astraRequest = { venue: astraVenue, scope: astraScope, referenceTime: astraTime };
const runAstra = (label, options = {}, trace = astraTrace) =>
  parity(astraVenue, label, astraGraph, {
    ...astraRequest,
    expectRequests: trace.length,
    expectTrace: trace,
    ...options,
  });
const rowIdentity = ({ id, identity, payloadHash }) => [id, identity, payloadHash];
const astraPrior = await runAstra('complete');
assert.equal(astraPrior.scopeComplete, true);
assert.deepEqual(
  astraPrior.observations.map((row) => row.identity.occurrenceKey).sort(),
  astraRows
    .filter((row) => row !== requiredDetail)
    .map((row) => row.url)
    .sort(),
);
const astraAgain = await runAstra('prior', { previous: astraPrior });
assert.deepEqual(
  astraAgain.observations.map(rowIdentity),
  astraPrior.observations.map(rowIdentity),
);
const failedAstra = await runAstra(
  'required-detail-503',
  {
    previous: astraPrior,
    failure: requiredDetail.url,
    disposition: 'quarantined',
  },
  [...astraTrace, astraTrace.at(-1), astraTrace.at(-1)],
);
assert.equal(failedAstra.scopeComplete, false);
assert.deepEqual(
  failedAstra.observations.map(rowIdentity),
  astraPrior.observations.map(rowIdentity),
);

// Disable only the guest's baseline comparison to exercise the independent host check.
const astraWithoutGuestBaseline = bundleAdapter(
  astraVenue,
  `{
  ...adapter,
  collect(request, services) { return adapter.collect(request, { ...services, previousSources: undefined }); },
}`,
);
await runAstra('host-baseline-control', {
  previous: astraPrior,
  bundle: astraWithoutGuestBaseline,
});
for (const [label, change] of [
  [
    'changed-row-id',
    (row) => {
      row.id = 'observation:controlled-other-astra-id';
    },
  ],
  [
    'changed-key-strength',
    (row) => {
      row.identity.keyStrength = 'fallback';
    },
  ],
  [
    'lost-notice',
    (row) =>
      row.facts.notices.push({
        kind: 'cancellation',
        text: 'Abgesagt',
        priorSchedule: null,
        priorLocationIds: [],
        replacementOccurrenceId: null,
        evidence: row.evidence,
      }),
  ],
]) {
  const previous = structuredClone(astraPrior);
  change(previous.observations[0]);
  const quarantined = await runAstra(label, { previous, disposition: 'quarantined' });
  assert(quarantined.diagnostics.some((d) => d.code === 'upcoming-required-fact-loss-review'));
  const runId = `run:astra-host-${label}`;
  const requests = [];
  await assert.rejects(
    run({
      ...astraRequest,
      runId,
      previous,
      bundle: astraWithoutGuestBaseline,
      transport: fixtureTransport(runId, astraGraph, requests),
    }),
    { code: 'invalid-outcome' },
  );
  assert.deepEqual(requests, astraTrace);
  assert.equal(containers(), baselineContainers);
  console.log(
    JSON.stringify({
      venue: astraVenue,
      label: `host-${label}`,
      code: 'invalid-outcome',
      trace: requests,
      removed: true,
    }),
  );
}

const comedy = fixture('comedy-cafe-berlin-audit/source-projections.json');
const comedyVenue = 'comedy-cafe-berlin';
const comedyTime = '2026-11-16T07:12:27.496Z';
const comedyScope = (from) => ({ kind: 'date-bounded', from, to: null });
const datedAPI = (previousDay) =>
  `${API}?per_page=25&starts_after=${previousDay}+00%3A00%3A00&strict_dates=true`;
const comedyFirst = datedAPI('2026-11-15');
const comedySecond = comedyFirst + '&page=2';
const echoBase = `${API}/?per_page=25&status=publish&starts_after=2026-11-15+01%3A00%3A00`;
const comedyPage = (rows, page = 1, total = 8) => ({
  body: JSON.stringify({
    events: rows,
    total,
    total_pages: total > 25 ? 2 : 1,
    rest_url: echoBase + '&page=' + page,
    ...(total > 25 && page === 1 ? { next_rest_url: echoBase + '&page=2' } : {}),
  }),
  headers: { 'content-type': 'application/json' },
});
const comedyGraph = new Map([
  [comedyFirst, comedyPage(comedy.apiRows)],
  [PROGRAMME, comedy.programme],
]);
const runComedy = (label, graph, urls, options = {}) =>
  parity(comedyVenue, label, graph, {
    scope: comedyScope('2026-11-16'),
    referenceTime: comedyTime,
    expectRequests: urls.length,
    expectTrace: urls.map((url) => [url, url === PROGRAMME ? 'text/html' : 'application/json']),
    ...options,
  });
const comedyIds = comedy.expected.map((row) => row.nativeId);
const comedyRoutes = [comedyFirst, PROGRAMME];
const comedyPrior = await runComedy('complete', comedyGraph, comedyRoutes, { ids: comedyIds });
const comedyRepeat = await runComedy('prior', comedyGraph, comedyRoutes, {
  ids: comedyIds,
  previous: comedyPrior,
});
assert.deepEqual(
  comedyRepeat.observations.map(rowIdentity),
  comedyPrior.observations.map(rowIdentity),
);

// Pad page 1 with previous-day overlap rows, keeping the expected upcoming inventory unchanged.
const overlap = Array.from({ length: 18 }, (_, i) => {
  const id = 900000 + i;
  const globalId = `www.comedycafeberlin.com?id=${id}`;
  return {
    ...comedy.apiRows[0],
    id,
    global_id: globalId,
    global_id_lineage: [globalId],
    url: new URL(`/event/overlap-${id}/`, API).href,
    start_date: '2026-11-15 20:00:00',
    end_date: '2026-11-15 21:00:00',
    utc_start_date: '2026-11-15 19:00:00',
    utc_end_date: '2026-11-15 20:00:00',
  };
});
const paginated = new Map(comedyGraph)
  .set(comedyFirst, comedyPage([...overlap, ...comedy.apiRows.slice(0, 7)], 1, 26))
  .set(comedySecond, comedyPage(comedy.apiRows.slice(7), 2, 26));
await runComedy('strict-api-pagination', paginated, [comedyFirst, comedySecond, PROGRAMME], {
  ids: comedyIds,
});

for (const [label, referenceTime, scopeStart, previousDay] of [
  ['access-refusal', comedyTime, '2026-11-16', '2026-11-15'],
  // Berlin is on March 30 while UTC is still on March 29; 24 elapsed hours would land on March 28 locally.
  ['spring-dst-refusal', '2026-03-29T22:30:00Z', '2026-03-30', '2026-03-29'],
  // Berlin is still on October 25. Both a fixed UTC+2 clock and using scope.from would give the wrong day.
  ['fall-dst-refusal', '2026-10-25T22:30:00Z', '2026-10-26', '2026-10-24'],
]) {
  const url = datedAPI(previousDay);
  const body = 'Controlled access refusal';
  const refused = await runComedy(label, new Map([[url, { body, status: 403 }]]), [url], {
    scope: comedyScope(scopeStart),
    referenceTime,
    disposition: 'quarantined',
    ids: [],
  });
  assert(
    refused.diagnostics.some(
      (d) =>
        d.code === 'transport-http-403' &&
        d.evidence.some((e) => e.url === url && e.captureHash === digest(body)),
    ),
  );
}

// BLE-549's held-out projections are four performances, including three dates of
// one recurring production. They are not a complete native catalogue capture.
const schokoFixture = 'schokoladen-audit/';
const manifest = fixture(schokoFixture + 'heldout-manifest.json');
const feedBody = saved(schokoFixture + 'heldout-feed.json');
const htmlBody = saved(schokoFixture + 'heldout-programme.html');
assert.equal(digest(feedBody), manifest.fixtureSHA256['heldout-feed.json']);
assert.equal(digest(htmlBody), manifest.fixtureSHA256['heldout-programme.html']);
const schokoGraph = new Map([
  [CALENDAR, feedBody],
  [HOME, htmlBody],
]);
const schoko = (label, graph, urls, options = {}) =>
  parity('schokoladen', label, graph, {
    expectRequests: urls.length,
    // The incumbent leaves representation unset for both JSON and HTML; the
    // broker must preserve transport negotiation, not force an HTML-only Accept.
    expectTrace: urls.map((url) => [url, 'application/json,text/html,text/plain;q=0.9']),
    ...options,
  });
const schokoRoutes = [CALENDAR, HOME];
const schokoPrior = await schoko('complete', schokoGraph, schokoRoutes);
const performances = (outcome) =>
  outcome.observations
    .map((row) => [row.identity.productionId, row.facts.schedule.show.localDate])
    .sort();
const expectedPerformances = [
  ...manifest.expected.production12Dates.map((date) => ['12', date]),
  ['8017', manifest.expected.foodDate],
];
assert.deepEqual(performances(schokoPrior), expectedPerformances);
assert.equal(new Set(schokoPrior.observations.map((row) => row.identity.occurrenceKey)).size, 4);
const identity = (outcome) =>
  outcome.observations.map((row) => [row.id, row.identity, row.payloadHash]);
const schokoRepeat = await schoko('prior', schokoGraph, schokoRoutes, { previous: schokoPrior });
assert.deepEqual(identity(schokoRepeat), identity(schokoPrior));

const feed = JSON.parse(feedBody);
const duplicate = await schoko(
  'exact-feed-duplicate',
  new Map(schokoGraph).set(CALENDAR, JSON.stringify([...feed, feed[0]])),
  schokoRoutes,
  { previous: schokoPrior },
);
assert.equal(duplicate.partitions[0].duplicateCount, 1);
assert.deepEqual(identity(duplicate), identity(schokoPrior));

const omitted = fixture(schokoFixture + 'silent-omission.json');
const reducedFeed = JSON.stringify(
  feed.filter(({ id, date }) => id !== omitted.productionId || date !== omitted.date),
);
const cards = htmlBody.split(/(?=^<div class="event">)/m);
assert.equal(cards.length, 4);
const reducedHtml = cards
  .filter((card) => !card.includes(`data-event-date="${omitted.date}"`))
  .join('');
const expectedRemaining = expectedPerformances.slice(0, 3);
const inventoryMismatch = new Map(schokoGraph).set(CALENDAR, reducedFeed);
const agreed = await schoko(
  'agreed-exclusion',
  new Map(inventoryMismatch).set(HOME, reducedHtml),
  schokoRoutes,
  { previous: schokoPrior },
);
assert.deepEqual(performances(agreed), expectedRemaining);
const mismatch = await schoko('feed-only-discrepancy', inventoryMismatch, schokoRoutes, {
  previous: schokoPrior,
  disposition: 'quarantined',
});
assert.deepEqual(performances(mismatch), expectedRemaining);
assert(mismatch.diagnostics.some((d) => d.code === 'calendar-programme-inventory-mismatch'));

const schokoNext = HOME + '?page=2';
const pagedGraph = new Map(schokoGraph)
  .set(HOME, cards[0] + '<a href="?page=2" rel="next">Next</a>')
  .set(schokoNext, cards.slice(1).join(''));
const paged = await schoko('paginated-complete', pagedGraph, [...schokoRoutes, schokoNext], {
  previous: schokoPrior,
});
assert.deepEqual(identity(paged), identity(schokoPrior));
const late = await schoko(
  'second-page-503',
  pagedGraph,
  [...schokoRoutes, schokoNext, schokoNext, schokoNext],
  {
    failure: schokoNext,
    previous: schokoPrior,
    disposition: 'quarantined',
  },
);
assert.deepEqual(performances(late), [expectedPerformances[0]]);
const early = await schoko('calendar-503', schokoGraph, [CALENDAR, CALENDAR, CALENDAR], {
  failure: CALENDAR,
  previous: schokoPrior,
  disposition: 'quarantined',
});
assert.deepEqual(performances(early), []);

// Keep saved posts and their terms intact. Context-only posts and unused terms fill
// page 1 so every endpoint must read a second page. This is not a native WP dump.
const wpFixture = 'heimathafen-audit/';
const wpManifest = fixture(wpFixture + 'heldout-manifest.json');
const wpRecords = fixture(wpFixture + 'heldout-records.json');
const wpTerms = fixture(wpFixture + 'heldout-terms.json');
const filler = (count, fields) =>
  Array.from({ length: count }, (_, i) => ({ ...fields, id: 900000 + i }));
const wpUrl = (kind, page) => `${WP}${kind}?per_page=100&page=${page}`;
const wpKinds = ['events_cat', 'events_tag', 'events'];
const wpGraph = new Map();
for (const kind of wpKinds) {
  const rows =
    kind === 'events'
      ? [
          ...filler(98, {
            events_cat: [],
            events_tag: [],
            acf: { event_performances: false, event_note: '', event_text_fields: false },
          }),
          ...wpRecords,
        ]
      : [
          ...filler(100, { name: `${kind} fixture padding` }),
          ...wpTerms.filter((t) => t.taxonomy === kind),
        ];
  for (const page of [1, 2]) {
    wpGraph.set(wpUrl(kind, page), {
      body: JSON.stringify(page === 1 ? rows.slice(0, 100) : rows.slice(100)),
      headers: {
        'content-type': 'application/json',
        'X-WP-Total': String(rows.length),
        'X-WP-TotalPages': '2',
        Link: `<${WP}${kind}?page=${page === 1 ? 2 : 1}&per_page=100>; rel="${page === 1 ? 'next' : 'prev'}"`,
      },
    });
  }
}
const wpRoutes = [1, 2].flatMap((page) => wpKinds.map((kind) => wpUrl(kind, page)));
const wp = (label, graph, urls, options = {}) =>
  parity('heimathafen-neukoelln', label, graph, {
    expectRequests: urls.length,
    expectTrace: urls.map((url) => [url, 'application/json,text/html,text/plain;q=0.9']),
    ...options,
  });
const wpPrior = await wp('paginated-complete', wpGraph, wpRoutes);
const wpIdentity = (rows) => rows.map((row) => [row.productionId, row.occurrenceKey]).sort();
assert.deepEqual(
  wpIdentity(wpPrior.observations.map((row) => row.identity)),
  wpIdentity(wpManifest.expectations),
);
const wpProof = (e, url) =>
  e.sourceId === WP_SOURCE && e.url === url && e.captureHash === digest(wpGraph.get(url).body);
for (const row of wpPrior.observations)
  for (const url of wpRoutes)
    assert(
      row.evidence.some((e) => wpProof(e, url)),
      `missing inventory receipt: ${url}`,
    );
const wpPriorSnapshot = JSON.stringify(wpPrior);
const wpRepeat = await wp('paginated-prior', wpGraph, wpRoutes, { previous: wpPrior });
assert.deepEqual(identity(wpRepeat), identity(wpPrior));

const wpLast = wpUrl('events', 2);
for (const [label, url, header, value, code] of [
  [
    'missing-count',
    wpUrl('events_cat', 2),
    'X-WP-Total',
    undefined,
    'missing-or-invalid-pagination-totals',
  ],
  [
    'missing-pages',
    wpUrl('events_tag', 2),
    'X-WP-TotalPages',
    undefined,
    'missing-or-invalid-pagination-totals',
  ],
  ['contradictory-pages', wpLast, 'X-WP-TotalPages', '1', 'inconsistent-page-total'],
  ['changed-count', wpLast, 'X-WP-Total', '102', 'inventory-changed-or-repeated-page'],
]) {
  const reply = wpGraph.get(url);
  const headers = { ...reply.headers };
  if (value === undefined) delete headers[header];
  else headers[header] = value;
  const rejected = await wp(label, new Map(wpGraph).set(url, { ...reply, headers }), wpRoutes, {
    previous: wpPrior,
    disposition: 'quarantined',
  });
  assert.deepEqual(rejected.observations, []);
  assert.equal(rejected.scopeComplete, false);
  assert(
    rejected.diagnostics.some((d) => d.code === code && d.evidence.some((e) => wpProof(e, url))),
  );
}
const wpOutage = await wp('last-page-503', wpGraph, [...wpRoutes, wpLast, wpLast], {
  previous: wpPrior,
  failure: wpLast,
  disposition: 'quarantined',
});
assert.deepEqual(wpOutage.observations, []);
assert.equal(wpOutage.scopeComplete, false);
assert.equal(JSON.stringify(wpPrior), wpPriorSnapshot);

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
for (const [label, scope, referenceTime = astraTime] of [
  ['historical-berlin-day', astraScope, '2026-11-09T23:30:00.000Z'],
  ['future-start', { ...astraScope, from: '2026-11-10' }],
  ['unbounded-start', { ...astraScope, from: null, to: '2026-11-30' }],
  ['bounded-end', { ...astraScope, to: '2026-11-30' }],
  ['all-published', { kind: 'all-published' }],
]) {
  await assert.rejects(
    run({
      ...astraRequest,
      runId: 'run:astra-scope',
      scope,
      referenceTime,
      bundle: bundles[astraVenue],
      transport: noFetch,
    }),
    { code: 'unsupported-scope' },
  );
  assert.equal(containers(), baselineContainers);
  console.log(
    JSON.stringify({ venue: astraVenue, label, code: 'unsupported-scope', removed: true }),
  );
}
async function rejection(label, code, body, transport = noFetch, signal) {
  await assert.rejects(run({ ...request, bundle: Buffer.from(body), transport, signal }), { code });
  assert.equal(containers(), baselineContainers);
  console.log(JSON.stringify({ label, code, removed: true }));
}
for (const [label, url, representation = 'json'] of [
  ['wrong-first-day', datedAPI('2026-11-14')],
  ['wrong-first-page-size', comedyFirst.replace('per_page=25', 'per_page=50')],
  ['missing-first-strict-dates', comedyFirst.replace('&strict_dates=true', '')],
  ['first-request-skips-page', comedySecond],
  ['wrong-first-representation', comedyFirst, 'html'],
]) {
  await assert.rejects(
    run({
      venue: comedyVenue,
      runId: 'run:comedy-first-request',
      scope: comedyScope('2026-11-16'),
      referenceTime: comedyTime,
      bundle: Buffer.from(sent({ ...firstGet, sourceId: COMEDY_SOURCE, url, representation })),
      transport: noFetch,
    }),
    { code: 'protocol' },
  );
  assert.equal(containers(), baselineContainers);
  console.log(JSON.stringify({ venue: comedyVenue, label, code: 'protocol', removed: true }));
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
