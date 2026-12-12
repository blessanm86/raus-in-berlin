/** BLE-147 full saved-source collector acceptance. No live mode, credentials, paid calls or production paths. */
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Socket } from 'node:net';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { productionRegistry as currentProductionRegistry } from '../dist/venues/registry.js';
import { productionAdapters } from '../dist/venues/adapters.js';
import { ProviderRegistrySchema } from '@raus-in-berlin/events';
import { heimathafenRegistry } from '../dist/venues/heimathafen-neukoelln/definition.js';
import { schokoladenRegistry } from '../dist/venues/schokoladen/definition.js';
import { cassiopeiaRegistry } from '../dist/venues/cassiopeia/definition.js';
import { pfefferbergRegistry } from '../dist/venues/pfefferberg-theater/definition.js';
import { kesselhausRegistry } from '../dist/venues/kesselhaus/definition.js';
import { badehausRegistry } from '../dist/venues/badehaus/definition.js';
// Dated six-provider proof, independent of later production registry additions.
const fragments = [
  heimathafenRegistry,
  schokoladenRegistry,
  cassiopeiaRegistry,
  pfefferbergRegistry,
  kesselhausRegistry,
  badehausRegistry,
];
const productionRegistry = ProviderRegistrySchema.parse({
  schemaVersion: 1,
  venues: fragments.flatMap((p) => p.venues),
  locations: fragments.flatMap((p) => p.locations),
  sources: fragments.flatMap((p) => p.sources),
  providers: fragments.flatMap((p) => p.providers),
});
import { collect } from '../dist/collector/collect.js';
import { SourceTransport } from '../dist/sources/transport.js';
import { writePublicSnapshot } from '../dist/snapshot/write.js';
import { exportPublicSnapshot } from '../dist/snapshot/export.js';
import { createCollectorTelemetry } from '../dist/observability/telemetry.js';
import { semanticFacts } from '../dist/venues/badehaus/normalize.js';
import { SONNET_MODEL } from '../dist/events/classification/sonnet.js';
const { InMemorySpanExporter } = createRequire(import.meta.url)('@opentelemetry/sdk-trace');
const [input, outArg] = process.argv.slice(2);
if (!input || !outArg)
  throw Error('Usage: node badehaus-acceptance.mjs /absolute/audit-root /new/acceptance-output');
const root = resolve(input),
  out = resolve(outArg),
  repository = resolve(import.meta.dirname, '../../..');
await mkdir(out, { recursive: false });
globalThis.fetch = async () => {
  throw Error('Offline acceptance prohibits network');
};
Socket.prototype.connect = function () {
  throw Error('Offline acceptance prohibits sockets');
};
const digest = (b) => createHash('sha256').update(b).digest('hex');
const artifact = async (path) => {
  const b = await readFile(path);
  return { path, bytes: b.length, sha256: digest(b) };
};
const saved = new Map(),
  inputs = [];
for (const part of [
  'full-graph',
  'categories',
  'category-pagination',
  'quiz-category',
  'session-category',
]) {
  const path = join(root, part, 'manifest.json'),
    m = JSON.parse(await readFile(path, 'utf8'));
  assert(m.complete);
  inputs.push({
    ...(await artifact(path)),
    startedAt: m.startedAt,
    finishedAt: m.finishedAt,
    requests: m.requests.length,
  });
  for (const r of m.requests) {
    assert.equal(r.status, '200');
    assert.equal(r.curlExit, 0);
    for (const name of ['body', 'headers']) {
      const b = await readFile(join(root, part, r[name].path));
      assert.equal(b.length, r[name].bytes);
      assert.equal(digest(b), r[name].sha256);
    }
    saved.set(r.url, {
      body: await readFile(join(root, part, r.body.path)),
      sha256: r.body.sha256,
    });
  }
}
const stamp = new Date(inputs[0].startedAt).toISOString();
const old = structuredClone(productionRegistry);
old.venues = old.venues.filter((v) => v.id !== 'venue:badehaus');
old.locations = old.locations.filter((v) => v.venueId !== 'venue:badehaus');
old.sources = old.sources.filter((s) => s.id !== 'source:badehaus-programme');
old.providers = old.providers.filter((p) => p.id !== 'provider:badehaus');
assert.equal(old.providers.length, 5);
assert.equal(productionRegistry.providers.length, 6);
const loadFixture = async (name) =>
  JSON.parse(
    await readFile(
      join(repository, 'apps/event-collector/tests/fixtures/heimathafen-audit', name),
      'utf8',
    ),
  );
const heim = await loadFixture('official-records.json'),
  terms = await loadFixture('official-terms.json');
let sequence = 0,
  modelCalls = 0,
  runtimeCalls = 0,
  failBadehaus = false;
const wire = [],
  exporter = new InMemorySpanExporter(),
  telemetry = createCollectorTelemetry({
    enabled: true,
    providerIds: productionRegistry.providers.map((p) => p.id),
    spanExporter: exporter,
  });
const paths = (directory) => ({
  masterPath: join(directory, 'master.json'),
  reportDirectory: join(directory, 'runs'),
  captureDirectory: join(directory, 'captures'),
  ledgerDirectory: join(directory, 'ledgers'),
});
function services(directory, registry = productionRegistry) {
  return {
    registry,
    adapters: productionAdapters,
    clock: () => stamp,
    allocateRunId: () => `run:badehaus-accept-${++sequence}`,
    paths: paths(directory),
    telemetry,
    classification: {
      settings: {
        model: SONNET_MODEL,
        allowedProviders: ['Anthropic'],
        reasoningEffort: 'medium',
        temperature: 0,
        maxOutputTokens: 3500,
        maxPromptBytes: 100000,
        maxResponseBytes: 100000,
        timeoutMs: 60000,
      },
      language: null,
      fetcher: async () => {
        modelCalls++;
        throw Error('Models forbidden');
      },
    },
    createRuntime: (c) => {
      runtimeCalls++;
      return {
        clock: () => stamp,
        transport: new SourceTransport({
          runId: c.runId,
          allowedHosts: [...new Set(registry.sources.flatMap((s) => s.allowedHosts))],
          captureRoot: paths(directory).captureDirectory,
          ...c.sourceRuntime,
          now: () => Date.parse(stamp),
          sleep: async () => {},
          fetch: async (input) => {
            const url = new URL(String(input));
            wire.push({ runId: c.runId, url: url.href });
            if (url.hostname === 'badehaus-berlin.com') {
              if (
                failBadehaus &&
                url.pathname === '/events/categories/concert/' &&
                url.searchParams.get('pno') === '3'
              )
                return new Response('OFFLINE_BADEHAUS_PRIVATE_FAILURE', {
                  status: 503,
                  headers: { 'content-type': 'text/html' },
                });
              const savedResponse = saved.get(url.href);
              assert(savedResponse, 'Uncaptured Badehaus route ' + url.href);
              return new Response(savedResponse.body, {
                headers: { 'content-type': 'text/html; charset=UTF-8' },
              });
            }
            assert.equal(
              url.hostname,
              'heimathafen-neukoelln.de',
              'Mixed check permits only the explicit Heimathafen subset',
            );
            const kind = url.pathname.split('/').at(-1),
              values = kind === 'events' ? heim : terms.filter((t) => t.taxonomy === kind);
            const page = Number(url.searchParams.get('page') ?? '1'),
              size = Number(url.searchParams.get('per_page') ?? '100');
            return Response.json(values.slice((page - 1) * size, page * size), {
              headers: {
                'x-wp-total': String(values.length),
                'x-wp-totalpages': String(Math.max(1, Math.ceil(values.length / size))),
              },
            });
          },
        }),
      };
    },
  };
}
const sourceSemantics = (master) =>
  master.sourceOccurrences
    .map((o) => ({
      id: o.id,
      identity: o.identity,
      payloadHash: o.payloadHash,
      facts: semanticFacts(o.facts),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
const canonicalSemantics = (master) =>
  master.occurrences
    .map((o) => ({
      id: o.id,
      aliases: o.aliases,
      sourceOccurrenceIds: o.sourceOccurrenceIds,
      facts: semanticFacts(o.facts),
      classification: o.classification,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
const badehausCanonical = (master) => {
  const ids = new Set(
    master.sourceOccurrences
      .filter((o) => o.identity.sourceId === 'source:badehaus-programme')
      .map((o) => o.id),
  );
  return master.occurrences
    .filter((o) => o.sourceOccurrenceIds.some((id) => ids.has(id)))
    .map((o) => ({
      id: o.id,
      aliases: o.aliases,
      sourceOccurrenceIds: o.sourceOccurrenceIds,
      facts: semanticFacts(o.facts),
      provenance: o.provenance,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
};
const publicLinks = (master, ids) =>
  exportPublicSnapshot(master, { now: stamp })
    .events.filter((e) => ids.has(e.id))
    .map((e) => ({
      id: e.id,
      sourceLinks: e.sourceLinks,
      ticketUrls: e.ticketUrls,
      provenance: e.provenance,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
const successful = async (request) => {
  const result = await collect(request.request, request.services);
  assert(result.committed);
  assert.equal(result.exitCode, 2);
  assert.equal(result.summary.identityReviews, 0);
  await telemetry.flush();
  return result;
};
const fullServices = services(join(out, 'full'));
const first = await successful({
  request: { allPublished: true, venueIds: ['venue:badehaus'] },
  services: fullServices,
});
assert.equal(first.summary.accepted, 1);
assert.equal(first.master.sourceOccurrences.length, 84);
const second = await successful({
  request: { allPublished: true, venueIds: ['venue:badehaus'] },
  services: fullServices,
});
assert.deepEqual(sourceSemantics(first.master), sourceSemantics(second.master));
assert.deepEqual(canonicalSemantics(first.master), canonicalSemantics(second.master));
assert.equal(second.master.revision, 2);
assert.equal(second.master.occurrences.length, 84);
assert(second.summary.classificationPending > 0);
assert.equal(wire.filter((r) => r.runId === first.runId).length, 94);
assert.equal(wire.filter((r) => r.runId === second.runId).length, 94);
const snapshot = exportPublicSnapshot(second.master, { now: stamp });
await writePublicSnapshot({
  masterPath: fullServices.paths.masterPath,
  outputPath: join(out, 'public.json'),
  now: stamp,
});
assert.deepEqual(JSON.parse(await readFile(join(out, 'public.json'), 'utf8')), snapshot);
for (const id of ['4948', '5001', '4935']) {
  const o = second.master.sourceOccurrences.find((o) => o.identity.nativePerformanceId === id);
  assert(o);
  assert.equal(o.facts.schedule.show.localTime, null);
  assert.equal(o.facts.schedule.doors, null);
  assert(
    o.facts.notices.some(
      (n) => n.kind === 'other' && n.text.startsWith('Published schedule conflict:'),
    ),
  );
  const c = second.master.occurrences.find((c) => c.sourceOccurrenceIds.includes(o.id));
  assert(c);
  assert.equal(c.facts.schedule.show.localTime, null);
  assert(c.facts.notices.some((n) => n.kind === 'other'));
  const publicEvent = snapshot.events.find((e) => e.id === c.id);
  assert(publicEvent);
  assert.equal(publicEvent.schedule.show.localTime, null);
  assert.equal(publicEvent.schedule.doors, null);
  assert(
    publicEvent.notices.some(
      (n) => n.kind === 'other' && n.text.startsWith('Published schedule conflict:'),
    ),
  );
}
const cancelled = second.master.sourceOccurrences.find(
  (o) => o.identity.nativePerformanceId === '4720',
);
assert.equal(cancelled.facts.lifecycle, 'cancelled');
const cancelledCanonical = second.master.occurrences.find((o) =>
  o.sourceOccurrenceIds.includes(cancelled.id),
);
assert(snapshot.events.some((e) => e.id === cancelledCanonical.id && e.lifecycle === 'cancelled'));
const ruleTagCount = second.master.occurrences.reduce(
  (n, o) =>
    n +
    (o.classification?.ruleTags.eventTypes.length ?? 0) +
    (o.classification?.ruleTags.musicGenres.length ?? 0),
  0,
);
assert(ruleTagCount > 0);
assert(second.master.occurrences.every((o) => o.classification?.validationState === 'pending'));
const masterBefore = await readFile(fullServices.paths.masterPath),
  reportsBefore = await readdir(fullServices.paths.reportDirectory);
const dry = await collect(
  { allPublished: true, venueIds: ['venue:badehaus'], dryRun: true },
  fullServices,
);
assert(!dry.committed);
assert.equal(dry.reportPath, null);
assert(dry.summary.modelNeeded > 0);
assert.deepEqual(await readFile(fullServices.paths.masterPath), masterBefore);
assert.deepEqual(await readdir(fullServices.paths.reportDirectory), reportsBefore);
await telemetry.flush();
const mixedServices = services(join(out, 'mixed'));
const mixedFirst = await successful({
  request: { allPublished: true, venueIds: ['venue:badehaus', 'venue:heimathafen-neukoelln'] },
  services: mixedServices,
});
assert.equal(mixedFirst.summary.accepted, 2);
const prior = mixedFirst.master.sourceOccurrences.filter(
  (o) => o.identity.sourceId === 'source:badehaus-programme',
);
failBadehaus = true;
const mixedFailed = await successful({
  request: { allPublished: true, venueIds: ['venue:badehaus', 'venue:heimathafen-neukoelln'] },
  services: mixedServices,
});
assert.equal(mixedFailed.summary.accepted, 1);
assert.equal(mixedFailed.summary.rejected, 1);
assert.deepEqual(
  mixedFailed.master.sourceOccurrences.filter(
    (o) => o.identity.sourceId === 'source:badehaus-programme',
  ),
  prior,
);
assert.deepEqual(badehausCanonical(mixedFailed.master), badehausCanonical(mixedFirst.master));
const badeIds = new Set(badehausCanonical(mixedFirst.master).map((o) => o.id));
assert.deepEqual(publicLinks(mixedFailed.master, badeIds), publicLinks(mixedFirst.master, badeIds));
const retained = mixedFailed.master.occurrences.filter((o) => badeIds.has(o.id));
assert.equal(retained.length, 84);
assert(retained.every((o) => o.freshness.state === 'stale'));
const rejected = mixedFailed.collection.results.find((p) => p.providerId === 'provider:badehaus');
assert.equal(rejected.disposition, 'quarantined');
assert(rejected.sources[0].observations.length > 0);
assert.equal(
  mixedFailed.collection.results.find((p) => p.providerId === 'provider:heimathafen-neukoelln')
    .disposition,
  'accepted',
);
failBadehaus = false;
const oldServices = services(join(out, 'old-registry'), old);
await successful({
  request: { allPublished: true, venueIds: ['venue:heimathafen-neukoelln'] },
  services: oldServices,
});
const previous = await readFile(oldServices.paths.masterPath),
  requestsBefore = wire.length,
  runtimesBefore = runtimeCalls;
const refused = await collect(
  { allPublished: true, venueIds: ['venue:badehaus'] },
  { ...oldServices, registry: productionRegistry },
);
assert.equal(refused.exitCode, 1);
assert(!refused.committed);
assert.equal(wire.length, requestsBefore);
assert.equal(runtimeCalls, runtimesBefore);
assert.deepEqual(await readFile(oldServices.paths.masterPath), previous);
await telemetry.flush();
assert.equal(modelCalls, 0);
for (const s of [fullServices, mixedServices, oldServices])
  assert(!(await readdir(resolve(s.paths.masterPath, '..'))).includes('ledgers'));
const spans = exporter.getFinishedSpans().map((s) => ({
  name: s.name,
  attributes: s.attributes,
  events: s.events,
  traceId: s.spanContext().traceId,
  spanId: s.spanContext().spanId,
}));
assert(!JSON.stringify(spans).includes('OFFLINE_BADEHAUS_PRIVATE_FAILURE'));
for (const stage of [
  'run',
  'provider',
  'fetch',
  'discovery',
  'extraction',
  'validation',
  'reconciliation',
  'classification',
  'master',
  'report',
])
  assert(
    spans.some((s) => s.name === 'collector.' + stage),
    stage,
  );
await writeFile(join(out, 'traces.json'), JSON.stringify(spans, null, 2) + '\n');
await telemetry.shutdown();
const results = {
  full: {
    firstRunId: first.runId,
    secondRunId: second.runId,
    accepted: second.summary.accepted,
    exitCode: second.exitCode,
    sourceOccurrences: 84,
    canonicalOccurrences: 84,
    identityReviews: 0,
    classificationPending: second.summary.classificationPending,
    ruleTagCount,
    distinctClassificationInputs: new Set(
      second.master.occurrences.map((o) => o.classification.inputHash),
    ).size,
    sourceSemanticsStable: true,
    canonicalFactsAndIdentitiesStable: true,
    sourceRequests: [94, 94],
    report: second.reportPath,
  },
  snapshot: {
    events: snapshot.events.length,
    notices: snapshot.notices.length,
    cancellationRetained: true,
    conflictsRetained: true,
  },
  dryRun: {
    runId: dry.runId,
    exitCode: dry.exitCode,
    masterAndReportsUnchanged: true,
    modelNeeded: dry.summary.modelNeeded,
  },
  mixed: {
    scope:
      'Complete saved Badehaus graph plus explicitly synthetic Heimathafen official-field subset, not full Heimathafen acceptance',
    acceptedBefore: 2,
    acceptedAfterFailure: 1,
    rejectedAfterFailure: 1,
    priorBadehausRowsPreserved: 84,
    canonicalFactsIdsAndSourceLinksPreserved: true,
    canonicalStaleCount: 84,
    lateFailure: 'Concert taxonomy pno3',
    failedCandidateRows: mixedFailed.collection.results.find(
      (p) => p.providerId === 'provider:badehaus',
    ).sources[0].observations.length,
  },
  registryCompatibility: {
    oldProviders: 5,
    newProviders: 6,
    exitCode: refused.exitCode,
    refusedBeforeRuntimeOrSourceIO: true,
    oldMasterUnchanged: true,
  },
  telemetry: {
    exportedSpans: spans.length,
    diagnostics: telemetry.diagnostics(),
    counts: Object.fromEntries(
      [...new Set(spans.map((s) => s.name))].map((name) => [
        name,
        spans.filter((s) => s.name === name).length,
      ]),
    ),
    backendExports: 0,
  },
};
const summary = {
  kind: 'badehaus-full-collector-acceptance-v1',
  replayedAt: new Date().toISOString(),
  referenceTime: stamp,
  sourceCaptureDate: '2026-10-30',
  captureScope:
    'Five staged non-atomic audit batches; reused unchanged, no new live health refresh',
  inputManifests: inputs,
  results,
  networkCalls: 0,
  modelCalls,
  paidApproval: false,
  productionStateTouched: false,
  historicalRegistryProviders: productionRegistry.providers.map((p) => p.id),
  currentProductionRegistryProviders: currentProductionRegistry.providers.map((p) => p.id),
  artifacts: [],
};
for (const path of [
  fullServices.paths.masterPath,
  first.reportPath,
  second.reportPath,
  join(out, 'public.json'),
  join(out, 'traces.json'),
  mixedServices.paths.masterPath,
  mixedFirst.reportPath,
  mixedFailed.reportPath,
  oldServices.paths.masterPath,
])
  summary.artifacts.push(await artifact(path));
await writeFile(join(out, 'acceptance.json'), JSON.stringify(summary, null, 2) + '\n', {
  flag: 'wx',
});
process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
