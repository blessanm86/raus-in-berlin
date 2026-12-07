/** BLE72: explicit bounded native source run, then exact saved graph with networking denied. */
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { Socket } from 'node:net';
import { createRequire } from 'node:module';
import { ProviderRegistrySchema, PublicSnapshotSchema } from '@raus-in-berlin/events';
import { collect } from '../dist/collector/collect.js';
import { MasterSchema } from '../dist/storage/master.js';
import { SourceError } from '../dist/sources/transport.js';
import { exportPublicSnapshot } from '../dist/snapshot/export.js';
import { createCollectorTelemetry } from '../dist/observability/telemetry.js';
import { SONNET_MODEL } from '../dist/events/classification/sonnet.js';
import { lidoRegistry as fragment } from '../dist/venues/lido/definition.js';
import { lidoAdapter } from '../dist/venues/lido/adapter.js';
import { heimathafenRegistry as heim } from '../dist/venues/heimathafen-neukoelln/definition.js';
import { heimathafenAdapter } from '../dist/venues/heimathafen-neukoelln/adapter.js';
const [mode, outArg, primaryArg, originalArg] = process.argv.slice(2);
assert(
  ['--native-and-replay', '--replay-only'].includes(mode),
  'Explicit native/replay mode required',
);
assert(outArg && primaryArg, 'NEW output and protected primary master path required');
const out = resolve(outArg),
  primary = resolve(primaryArg),
  root = resolve(import.meta.dirname, '../../..');
await mkdir(out, { recursive: false, mode: 0o700 });
const hash = (b) => createHash('sha256').update(b).digest('hex'),
  write = (name, value) =>
    writeFile(join(out, name + '.json'), JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
const paths = (d) => ({
  masterPath: join(d, 'data/master.json'),
  reportDirectory: join(d, 'data/runs'),
  captureDirectory: join(d, 'captures'),
  ledgerDirectory: join(d, 'ledgers'),
});
const primaryHash = async () => {
    try {
      return hash(await readFile(primary));
    } catch (e) {
      if (e.code === 'ENOENT') return null;
      throw e;
    }
  },
  primaryBefore = await primaryHash();
const bindings = [];
async function bind(dir) {
  for (const f of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, f.name);
    if (f.isDirectory()) await bind(p);
    else if (f.name.endsWith('.js')) bindings.push({ path: p, sha256: hash(await readFile(p)) });
  }
}
await bind(join(root, 'apps/event-collector/dist'));
await bind(join(root, 'packages/events/dist'));
await write('runtime-bindings', bindings);
const { InMemorySpanExporter } = createRequire(import.meta.url)('@opentelemetry/sdk-trace'),
  exporter = new InMemorySpanExporter(),
  telemetry = createCollectorTelemetry({
    enabled: true,
    providerIds: [lidoAdapter.definition.id, heimathafenAdapter.definition.id],
    spanExporter: exporter,
  });
let modelCalls = 0;
const classification = {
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
};
const request = { venueIds: ['venue:lido'], sourceMaxRequests: 128, sourceRunTimeoutMs: 240000 },
  adapters = { [lidoAdapter.definition.id]: lidoAdapter };
const run = async (req, services) => {
  const result = await collect(req, { ...services, classification, telemetry });
  await telemetry.flush();
  return result;
};
let original, native, nativePaths;
if (mode === '--native-and-replay') {
  original = out;
  nativePaths = paths(join(out, 'native'));
  native = await run(request, {
    registry: fragment,
    adapters,
    paths: nativePaths,
    clock: () => new Date().toISOString(),
    allocateRunId: () => `run:lido-native-${randomUUID()}`,
  });
  await write('native-outcome', { ...native, master: undefined });
  assert(native.committed);
  assert.equal(native.summary.accepted, 1);
  assert.equal(native.summary.rejected, 0);
  assert.equal(native.summary.identityReviews, 0);
  MasterSchema.parse(native.master);
} else {
  assert(originalArg, 'Original native evidence required');
  original = resolve(originalArg);
  nativePaths = paths(join(original, 'native'));
  native = JSON.parse(await readFile(join(original, 'native-outcome.json')));
  native.master = MasterSchema.parse(JSON.parse(await readFile(nativePaths.masterPath)));
  assert.equal(native.summary.accepted, 1);
  assert.equal(native.summary.rejected, 0);
}
const stamp = native.collection.startedAt,
  saved = new Map();
for (const file of await readdir(
  join(nativePaths.captureDirectory, 'runs', native.runId.slice(4)),
)) {
  const provenancePath = join(nativePaths.captureDirectory, 'runs', native.runId.slice(4), file),
    p = JSON.parse(await readFile(provenancePath)),
    bodyPath = join(nativePaths.captureDirectory, 'sha256', p.sha256),
    body = await readFile(bodyPath);
  assert.equal(hash(body), p.sha256);
  assert.equal(body.length, p.bytes);
  assert.equal(p.status, 200);
  assert.equal(p.requestAccept, 'text/html');
  assert(!saved.has(p.requestedUrl));
  saved.set(p.requestedUrl, { p, body, bodyPath, provenancePath });
}
const order = native.collection.results[0].sources[0].partitions[0].visitedUrls;
assert.equal(order.length, saved.size);
assert(saved.size > 0 && saved.size <= 64);
assert(new URL(order.at(-1)).pathname.startsWith('/events/'));
await write('native-index', {
  runId: native.runId,
  startedAt: stamp,
  finishedAt: native.collection.finishedAt,
  urls: order,
  captures: [...saved.values()].map(({ p }) => ({
    url: p.requestedUrl,
    finalUrl: p.finalUrl,
    sha256: p.sha256,
    bytes: p.bytes,
    capturedAt: p.capturedAt,
    requestAccept: p.requestAccept,
    attempts: p.attempts,
  })),
});
// No later step may fall back to live transport, even if a saved URL/body is missing.
globalThis.fetch = async () => {
  throw Error('Offline acceptance forbids fetch');
};
Socket.prototype.connect = function () {
  throw Error('Offline acceptance forbids sockets');
};
let failURL = null,
  control = false,
  variant = null,
  runtimeCalls = 0,
  prefix = 0,
  deliveries = 0;
const ALEX = 'https://www.lido-berlin.de/events/2027-02-14-alex-sampson',
  ALEX2 = ALEX + '-1';
const heimEvents = JSON.parse(
    await readFile(
      join(root, 'apps/event-collector/tests/fixtures/heimathafen-audit/official-records.json'),
    ),
  ),
  heimTerms = JSON.parse(
    await readFile(
      join(root, 'apps/event-collector/tests/fixtures/heimathafen-audit/official-terms.json'),
    ),
  );
const controlled = join(out, 'controlled-responses');
await mkdir(controlled);
function replay(directory, registry = fragment, selected = adapters) {
  return {
    registry,
    adapters: selected,
    paths: paths(directory),
    clock: () => stamp,
    allocateRunId: () => `run:lido-replay-${randomUUID()}`,
    createRuntime: ({ sourceRuntime, runId }) => {
      runtimeCalls++;
      let used = 0;
      return {
        clock: () => stamp,
        transport: {
          async get(url, signal, budget, representation) {
            deliveries++;
            if (signal?.aborted) throw new SourceError('aborted', 'controlled-replay-abort');
            if (url === failURL)
              throw new SourceError('http', 'controlled-late-required-failure', 503);
            const value = saved.get(url);
            if (value) {
              const { p } = value;
              assert.equal(representation, 'html');
              let body = value.body,
                capture = {
                  sha256: p.sha256,
                  bodyPath: value.bodyPath,
                  provenancePath: value.provenancePath,
                };
              const selectedVariant = control ? 'semantic-clock' : variant;
              if (selectedVariant) {
                let text = body.toString();
                if (new URL(url).pathname === '/') {
                  if (control)
                    text = text.replace(/<article\b[\s\S]*?<\/article>/g, (card) => {
                      if (!card.includes('href="/events/2026-11-20-cassia"')) return card;
                      const changed = card.replaceAll('>20:00</div>', '>20:15</div>');
                      assert.notEqual(changed, card, 'Selected CASSIA clock mutation must fire');
                      return changed;
                    });
                  if (variant === 'alias-a-only' || variant === 'alias-b-only') {
                    const removed = variant === 'alias-a-only' ? ALEX2 : ALEX;
                    text = text.replace(/<article\b[\s\S]*?<\/article>/g, (card) =>
                      card.includes('href="' + new URL(removed).pathname + '"') ? '' : card,
                    );
                  }
                }
                if (control && url === 'https://www.lido-berlin.de/events/2026-11-20-cassia') {
                  let selected = 0;
                  text = text.replace(/<header\b[\s\S]*?<\/header>/g, (header) => {
                    if (!/^<header[^>]*class="event-ticket(?:[ "])/.test(header)) return header;
                    selected++;
                    const changed = header.replaceAll('>20:00</div>', '>20:15</div>');
                    assert.notEqual(
                      changed,
                      header,
                      'Required selected CASSIA detail clock mutation must fire',
                    );
                    return changed;
                  });
                  assert.equal(selected, 1, 'One selected CASSIA detail header required');
                }
                if (url === ALEX2 && variant === 'distinct-performance')
                  text = text.replaceAll('22350938', '22350939');
                if (url === ALEX2 && variant === 'missing-proof')
                  text = text.replace(
                    /https:\/\/www\.eventim\.de\/noapp\/event\/alex-sampson-the-nonstop-flight-tour-lido-22350938\/[^"\s<]*/g,
                    'https://example.test/unproved-performance',
                  );
                body = Buffer.from(text);
                if (hash(body) !== p.sha256) {
                  const directory = join(controlled, selectedVariant);
                  await mkdir(directory, { recursive: true });
                  const sha256 = hash(body),
                    bodyPath = join(directory, sha256 + '.html'),
                    provenancePath = join(directory, hash(JSON.stringify([url, runId])) + '.json');
                  try {
                    await writeFile(bodyPath, body, { flag: 'wx' });
                  } catch (error) {
                    if (error.code !== 'EEXIST') throw error;
                    assert.equal(hash(await readFile(bodyPath)), sha256);
                  }
                  await writeFile(
                    provenancePath,
                    JSON.stringify(
                      {
                        kind: 'controlled semantic modification, not a fresh source response',
                        variant: selectedVariant,
                        runId,
                        requestedUrl: url,
                        originalSha256: p.sha256,
                        originalCapturedAt: p.capturedAt,
                        sha256,
                        originalProvenance: value.provenancePath,
                      },
                      null,
                      2,
                    ) + '\n',
                    { flag: 'wx' },
                  );
                  capture = { sha256, bodyPath, provenancePath };
                }
              }

              used += p.attempts;
              assert(used <= sourceRuntime.maxRequests);
              if (budget) {
                assert(budget.remainingRequests >= p.attempts);
                budget.remainingRequests -= p.attempts;
              }
              if (failURL) prefix++;
              return {
                url: p.finalUrl,
                status: p.status,
                contentType: p.contentType,
                body,
                attempts: p.attempts,
                capture,
                safePaginationHeaders: p.safePaginationHeaders,
              };
            }
            const u = new URL(url);
            assert.equal(
              u.hostname,
              'heimathafen-neukoelln.de',
              'Only explicit synthetic unrelated-provider subset allowed',
            );
            const kind = u.pathname.split('/').at(-1),
              values =
                kind === 'events' ? heimEvents : heimTerms.filter((t) => t.taxonomy === kind),
              page = Number(u.searchParams.get('page') ?? 1),
              size = Number(u.searchParams.get('per_page') ?? 100),
              body = Buffer.from(JSON.stringify(values.slice((page - 1) * size, page * size)));
            if (budget) budget.remainingRequests--;
            return {
              url,
              status: 200,
              contentType: 'application/json',
              body,
              attempts: 1,
              safePaginationHeaders: {
                'x-wp-total': String(values.length),
                'x-wp-totalpages': String(Math.max(1, Math.ceil(values.length / size))),
              },
              capture: {
                sha256: hash(body),
                bodyPath: '/controlled/heimathafen-official-field-subset',
                provenancePath: '/controlled/heimathafen-subset',
              },
            };
          },
        },
      };
    },
  };
}
const semantic = (f) => ({ ...f, notices: f.notices.map(({ evidence, ...notice }) => notice) }),
  sources = (m) =>
    m.sourceOccurrences
      .map((o) => ({
        id: o.id,
        identity: o.identity,
        payloadHash: o.payloadHash,
        facts: semantic(o.facts),
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  canonical = (m) =>
    m.occurrences
      .map((o) => ({
        id: o.id,
        aliases: o.aliases,
        sourceOccurrenceIds: o.sourceOccurrenceIds,
        facts: semantic(o.facts),
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
const accepted = (r) => {
  assert(r.committed);
  assert.equal(r.summary.accepted, 1);
  assert.equal(r.summary.rejected, 0);
  MasterSchema.parse(r.master);
};
const services = replay(join(out, 'replay')),
  first = await run(request, services),
  second = await run(request, services);
accepted(first);
accepted(second);
assert.deepEqual(sources(native.master), sources(first.master));
assert.deepEqual(sources(first.master), sources(second.master));
assert.deepEqual(canonical(first.master), canonical(second.master));
const snapshot = PublicSnapshotSchema.parse(exportPublicSnapshot(second.master, { now: stamp }));
assert(
  !snapshot.events.some((e) => ['OATHBREAKER', 'SOUTH ARCADE', 'NICHTSEATTLE'].includes(e.title)),
);
assert(
  second.master.sourceOccurrences.some(
    (o) =>
      o.eventUrl.endsWith('/0024-11-26-glaive') && o.facts.schedule.show.localDate === '2026-11-24',
  ),
);
assert(second.master.sourceOccurrences.some((o) => o.eventUrl.endsWith('/2027-11-13-laura-cox')));
await write('public', snapshot);
const beforeRows = sources(second.master);
failURL = order.at(-1);
prefix = 0;
const failed = await run(request, services);
assert(failed.committed);
assert.equal(prefix, saved.size - 1);
assert.equal(failed.summary.accepted, 0);
assert.equal(failed.summary.rejected, 1);
assert.equal(failed.summary.missing, 0);
assert.deepEqual(sources(failed.master), beforeRows);
assert.deepEqual(canonical(failed.master), canonical(second.master));
const lateURL = failURL,
  lateSuccessfulPrefix = prefix;
failURL = null;
const beforeBytes = await readFile(services.paths.masterPath),
  beforeReports = await readdir(services.paths.reportDirectory);
const dry = await run({ ...request, dryRun: true }, services);
assert.equal(dry.committed, false);
assert.equal(dry.reportPath, null);
assert.deepEqual(await readFile(services.paths.masterPath), beforeBytes);
assert.deepEqual(await readdir(services.paths.reportDirectory), beforeReports);
const controls = replay(join(out, 'semantic-control')),
  controlBefore = await run(request, controls);
accepted(controlBefore);
control = true;
const controlAfter = await run(request, controls);
control = false;
accepted(controlAfter);
const old = controlBefore.master.sourceOccurrences.find((o) =>
    o.eventUrl.endsWith('/2026-11-20-cassia'),
  ),
  changed = controlAfter.master.sourceOccurrences.find((o) =>
    o.eventUrl.endsWith('/2026-11-20-cassia'),
  );
assert.equal(old.id, changed.id);
assert.equal(old.identity.occurrenceKey, changed.identity.occurrenceKey);
assert.equal(changed.facts.schedule.show.localTime, '20:15');
assert.notEqual(old.payloadHash, changed.payloadHash);
await write('semantic-control', {
  kind: 'controlled original CASSIA show-clock change, not a fresh capture',
  beforePayload: old.payloadHash,
  afterPayload: changed.payloadHash,
  sourceId: old.id,
});
// Reuse the complete original graph to prove alias memory across successive accepted source baselines.
const aliasServices = replay(join(out, 'alias-control')),
  aliasFirst = await run(request, aliasServices);
accepted(aliasFirst);
const aliasOriginal = aliasFirst.master.sourceOccurrences.find((o) =>
  o.identity.aliases.includes(ALEX2),
);
assert(aliasOriginal);
const aliasCanonical = aliasFirst.master.occurrences.find((o) =>
  o.sourceOccurrenceIds.includes(aliasOriginal.id),
);
assert(aliasCanonical);
const aliasSteps = [];
let aliasLast = aliasFirst;
for (const only of ['alias-a-only', 'alias-b-only']) {
  variant = only;
  const next = await run(request, aliasServices);
  variant = null;
  accepted(next);
  assert.equal(next.summary.missing, 0);
  assert.equal(next.summary.identityReviews, 0);
  assert.equal(next.master.sourceOccurrences.length, aliasFirst.master.sourceOccurrences.length);
  assert.equal(next.master.occurrences.length, aliasFirst.master.occurrences.length);
  const observation = next.master.sourceOccurrences.find((o) => o.id === aliasOriginal.id);
  assert(observation);
  assert.deepEqual(
    new Set([observation.identity.occurrenceKey, ...observation.identity.aliases]),
    new Set([ALEX, ALEX2]),
  );
  assert(
    next.master.occurrences
      .find((o) => o.id === aliasCanonical.id)
      .sourceOccurrenceIds.includes(aliasOriginal.id),
  );
  const urls = next.collection.results[0].sources[0].partitions[0].visitedUrls;
  assert(
    !urls.includes(ALEX) && !urls.includes(ALEX2),
    'A single known listing-complete alias does not require optional identity-detail fetches',
  );
  aliasSteps.push({
    variant: only,
    sourceId: observation.id,
    canonicalId: aliasCanonical.id,
    requests: urls.length,
    sourceKey: observation.identity.occurrenceKey,
  });
  aliasLast = next;
}
const distinctServices = replay(join(out, 'distinct-performances'));
variant = 'distinct-performance';
const distinct = await run(request, distinctServices);
variant = null;
accepted(distinct);
const sameSlot = distinct.master.sourceOccurrences.filter(
  (o) => o.facts.title.toLowerCase() === 'alex sampson',
);
assert.equal(sameSlot.length, 2);
assert.equal(new Set(sameSlot.map((o) => o.id)).size, 2);
assert.equal(
  distinct.master.sourceOccurrences.length,
  aliasFirst.master.sourceOccurrences.length + 1,
);
const guardedAlias = [];
for (const rejectedVariant of ['missing-proof', 'distinct-performance']) {
  variant = rejectedVariant;
  const rejected = await run(request, aliasServices);
  variant = null;
  assert(rejected.committed);
  assert.equal(rejected.summary.accepted, 0);
  assert.equal(rejected.summary.rejected, 1);
  assert.equal(rejected.summary.missing, 0);
  assert.deepEqual(sources(rejected.master), sources(aliasLast.master));
  assert.deepEqual(canonical(rejected.master), canonical(aliasLast.master));
  guardedAlias.push({
    variant: rejectedVariant,
    accepted: 0,
    falseMissing: 0,
    factsIdentityPreserved: true,
    diagnostics: rejected.collection.results.flatMap((r) =>
      r.sources.flatMap((s) => s.diagnostics.map((d) => d.code)),
    ),
  });
}
await write('alias-control', {
  kind: 'controlled original full-graph variants, no fresh source requests',
  steps: aliasSteps,
  differentAuthenticatedPerformanceIdsRemainDistinct: true,
  guardedAlias,
});
const fragments = [fragment, heim],
  mixedRegistry = ProviderRegistrySchema.parse({
    schemaVersion: 1,
    venues: fragments.flatMap((f) => f.venues),
    locations: fragments.flatMap((f) => f.locations),
    sources: fragments.flatMap((f) => f.sources),
    providers: fragments.flatMap((f) => f.providers),
  }),
  mixed = replay(join(out, 'mixed'), mixedRegistry, {
    ...adapters,
    [heimathafenAdapter.definition.id]: heimathafenAdapter,
  }),
  both = { ...request, venueIds: ['venue:lido', 'venue:heimathafen-neukoelln'] };
const mixedFirst = await run(both, mixed);
assert.equal(mixedFirst.summary.accepted, 2);
failURL = lateURL;
const mixedFailed = await run(both, mixed);
failURL = null;
assert.equal(mixedFailed.summary.accepted, 1);
assert.equal(mixedFailed.summary.rejected, 1);
assert.equal(
  mixedFailed.collection.results.find((r) => r.providerId === heimathafenAdapter.definition.id)
    .disposition,
  'accepted',
);
const guard = replay(join(out, 'guard'), heim, {
    [heimathafenAdapter.definition.id]: heimathafenAdapter,
  }),
  guardFirst = await run({ venueIds: ['venue:heimathafen-neukoelln'] }, guard);
assert.equal(guardFirst.summary.accepted, 1);
const guardBytes = await readFile(guard.paths.masterPath),
  runtimeBefore = runtimeCalls,
  deliveriesBefore = deliveries,
  refused = await run(both, { ...guard, registry: mixedRegistry, adapters: mixed.adapters });
assert.equal(refused.exitCode, 1);
assert.equal(refused.committed, false);
assert.equal(runtimeCalls, runtimeBefore);
assert.equal(deliveries, deliveriesBefore);
assert.deepEqual(await readFile(guard.paths.masterPath), guardBytes);
for (const b of bindings)
  assert.equal(hash(await readFile(b.path)), b.sha256, 'Runtime changed during acceptance');
assert.equal(await primaryHash(), primaryBefore);
assert.equal(modelCalls, 0);
for (const p of [
  nativePaths,
  services.paths,
  controls.paths,
  aliasServices.paths,
  distinctServices.paths,
  mixed.paths,
  guard.paths,
]) {
  try {
    assert.equal((await readdir(p.ledgerDirectory)).length, 0);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
}
await write('telemetry', {
  kind: 'bounded in-memory telemetry, not coverage or backend proof',
  spans: exporter.getFinishedSpans().length,
  diagnostics: telemetry.diagnostics(),
});
await telemetry.shutdown();
const summary = {
  kind: 'lido-native-and-exact-saved-graph-source-acceptance-v1',
  passed: true,
  verifiedAt: new Date().toISOString(),
  sourceCapturedAt: stamp,
  nativeRunId: native.runId,
  nativeResponses: saved.size,
  nativeWireAttempts: [...saved.values()].reduce((n, { p }) => n + p.attempts, 0),
  datedNovember18AuditExpectedResponses: 11,
  sourceOccurrences: second.master.sourceOccurrences.length,
  canonicalOccurrences: second.master.occurrences.length,
  publicEvents: snapshot.events.length,
  classificationPending: second.summary.classificationPending,
  identityReviews: second.summary.identityReviews,
  sourceScope: 'All published types from frozen Berlin calendar date onward, no forward horizon',
  sameNativeRepresentation: true,
  repeatSourceCanonicalFactsAndHashesStable: true,
  semanticChangeChangesFingerprint: true,
  sequentialAliasSurvivorsStable: true,
  differentTicketPerformancesRemainDistinct: true,
  aliasProofLossAndSplitWithheld: true,
  lateFailure: {
    url: lateURL,
    successfulPrefix: lateSuccessfulPrefix,
    priorFactsSourceLinksIdentityPreserved: true,
    falseMissing: failed.summary.missing,
  },
  mixed: {
    acceptedBefore: 2,
    acceptedAfter: 1,
    rejectedAfter: 1,
    limits:
      'Original complete Lido graph plus explicitly synthetic Heimathafen official-field subset; not fresh Heimathafen acceptance',
  },
  dryRunUncommitted: true,
  registryMismatchRefusedBeforeRuntime: true,
  offlineNetworkCalls: 0,
  modelCalls,
  productionStateTouched: false,
  primaryMasterSha256: primaryBefore,
  operatorSha256: hash(await readFile(new URL(import.meta.url))),
  runtimeBindingsSha256: hash(await readFile(join(out, 'runtime-bindings.json'))),
  originalNativeRuntimeBindingsSha256: hash(
    await readFile(join(original, 'runtime-bindings.json')),
  ),
  originalNativeEvidence: original,
  artifacts: [],
};
for (const p of [
  nativePaths.masterPath,
  join(original, 'native-outcome.json'),
  services.paths.masterPath,
  first.reportPath,
  second.reportPath,
  failed.reportPath,
  join(out, 'public.json'),
  join(out, 'semantic-control.json'),
  join(out, 'alias-control.json'),
  mixedFailed.reportPath,
  guard.paths.masterPath,
]) {
  const b = await readFile(p);
  summary.artifacts.push({ path: p, bytes: b.length, sha256: hash(b) });
}
await write('summary', summary);
console.log(JSON.stringify({ ...summary, artifacts: undefined }));
