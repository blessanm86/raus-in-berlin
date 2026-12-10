import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { expect, it, onTestFinished, vi } from 'vitest';
import { type ProviderResult } from '@raus-in-berlin/events';
import {
  expectedObservation,
  expectedValue,
  home,
  response,
  row,
  scenarios,
  syntheticBundle,
  syntheticTransition,
} from '../acceptance/fixtures/venue-machine.mjs';
import { defaultServices } from '../src/cli/config.js';
import { collect } from '../src/collector/collect.js';
import { DetailedReportSchema } from '../src/collector/report.js';
import { generatedProviders } from '../src/generated-venues/index.js';
import { createMaintenanceStore } from '../src/maintenance/candidates.js';
import {
  replayInstalledProvider,
  replayInstalledProviderSuite,
} from '../src/maintenance/provider-replay.js';
import { VenueBundleResponseSchema } from '../src/maintenance/venue-contract.js';
import { canonical, digest } from '../src/maintenance/venue-data.js';
import { createVenueAdapter, generatedVenueRegistry } from '../src/maintenance/venue-runtime.js';
import { gateProviders } from '../src/sources/gate-providers.js';
import { summarizeRun } from '../src/storage/master.js';
import { fifteenProviderFixture } from './helpers/fifteen-provider-fixture.js';

async function evidenceStore() {
  const directory = await mkdtemp(join(tmpdir(), 'ble-343-test-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  return createMaintenanceStore(join(directory, '.local/event-collector/maintenance/fixture'));
}

it('replays each active legacy provider by ID against its native fixture run', async () => {
  const http = vi
    .spyOn(globalThis, 'fetch')
    .mockRejectedValue(new Error('offline fixture: no live fetch'));
  onTestFinished(() => http.mockRestore());
  const store = await evidenceStore();
  const fixture = await fifteenProviderFixture();
  const installed = await defaultServices();
  const generatedIds = new Set(
    generatedProviders.filter((row) => row.active).map((row) => row.providerId),
  );
  const legacy = installed.registry.providers.filter((row) => !generatedIds.has(row.id));
  const run = await collect({ venueIds: legacy.map(({ venueId }) => venueId) }, fixture.services);
  expect(run.summary.accepted).toBe(legacy.length);
  const reportBytes = await readFile(run.reportPath!);
  const report = DetailedReportSchema.parse(JSON.parse(reportBytes.toString('utf8')));
  const reportHash = await store.put(reportBytes);
  const captureDirectory = fixture.services.paths.captureDirectory;
  const sidecarDirectory = join(captureDirectory, 'runs', run.runId!.slice(4));
  const sidecars = new Map();
  for (const name of await readdir(sidecarDirectory)) {
    const bytes = await readFile(join(sidecarDirectory, name));
    const sidecar = JSON.parse(bytes.toString('utf8'));
    expect(sidecars.has(sidecar.requestedUrl)).toBe(false);
    sidecars.set(sidecar.requestedUrl, {
      sidecarHash: await store.put(bytes),
      bodyHash: await store.put(await readFile(join(captureDirectory, 'sha256', sidecar.sha256))),
    });
  }
  expect(report.collection.results.map((row) => row.providerId).sort()).toEqual(
    legacy.map((row) => row.id).sort(),
  );
  expect(
    Object.keys(installed.adapters)
      .filter((id) => !generatedIds.has(id))
      .sort(),
  ).toEqual(legacy.map((row) => row.id).sort());
  for (const provider of legacy) {
    const hosts = installed.registry.sources
      .filter((s) => provider.sourceIds.includes(s.id))
      .flatMap((s) => s.allowedHosts);
    const responses = fixture.fetch.mock.calls
      .map(([url]) => String(url))
      .filter((url) => hosts.includes(new URL(url).host))
      .map((url) => sidecars.get(url));
    const graphHash = await store.put(canonical({ reportHash, responses }));
    const replay = await replayInstalledProvider(store, provider.id, graphHash, installed);
    expect(replay.passed, provider.id).toBe(true);
  }
  expect(http).not.toHaveBeenCalled();
}, 60_000);

async function generatedSuite() {
  const store = await evidenceStore();
  const bundle = VenueBundleResponseSchema.parse(syntheticBundle());
  bundle.contract.sources[0]!.detailTriggers.push({
    id: 'required-detail',
    when: 'Listing links the required detail',
  });
  const adapter = createVenueAdapter(bundle, (input, helpers) => {
    const { state, page } = syntheticTransition(input, helpers);
    return {
      state,
      page:
        page.links.length === 0
          ? page
          : {
              ...page,
              termination: 'source-end',
              links: page.links.map((link: { url: string; representation: 'json' }) => ({
                ...link,
                kind: 'detail',
                reason: 'required-detail',
              })),
            },
    };
  });
  const detailRow = row('detail', 'Same detail across accepted runs');
  const detail = response(`${home}/detail`, { rows: [detailRow] });
  const acceptedScenario = (id: string, title: string) => {
    const listingRow = row('listing', title);
    const listing = response(home, { rows: [listingRow], next: detail.url });
    const responses = [listing, detail];
    const expected = expectedValue(responses, [
      expectedObservation(detailRow, detail),
      expectedObservation(listingRow, listing),
    ]);
    const proof = expectedValue([listing], []).source.scopeEvidence;
    expected.source.scopeEvidence = proof;
    expected.source.partitions[0]!.terminationEvidence = proof;
    return { id, responses, expected };
  };
  const { providerId } = bundle;
  const registry = generatedVenueRegistry(bundle);
  const { adapterVersion } = registry.sources[0]!;
  const services = { registry, adapters: { [providerId]: adapter } };
  const runtime = { maxRequests: 8, runTimeoutMs: 10_000 };
  const saved = [];
  for (const [index, scenario] of [
    acceptedScenario('held', 'Earlier listing'),
    acceptedScenario('previous', 'Later listing'),
    scenarios()[2]!,
  ].entries()) {
    const referenceTime = `2026-11-20T1${index}:00:00.000Z`;
    const runId = `run:fixture-${scenario.id}`;
    const source = JSON.parse(
      JSON.stringify(scenario.expected.source)
        .replaceAll('run:graph', runId)
        .replaceAll('2026-11-20T10:00:00.000Z', referenceTime),
    );
    source.adapterVersion = adapterVersion;
    const outcome = gateProviders({
      registry,
      runId,
      scope: source.requestedScope,
      startedAt: referenceTime,
      finishedAt: referenceTime,
      sources: [source],
    })[0]!;
    const collection = {
      schemaVersion: 1,
      runId,
      startedAt: referenceTime,
      finishedAt: referenceTime,
      registry,
      results: [outcome],
    };
    const putReport = (result: ProviderResult, finishedAt = referenceTime) =>
      store.save(DetailedReportSchema, {
        schemaVersion: 1,
        committed: true,
        commitOutcome: 'committed',
        sourceRuntime: runtime,
        diagnostics: [],
        collection: { ...collection, finishedAt, results: [result] },
        summary: {
          requestedProviders: [providerId],
          accepted: index < 2 ? 1 : 0,
          rejected: index < 2 ? 0 : 1,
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
      });
    const reportHash = await putReport(outcome);
    const sidecars = scenario.responses.map((response) => ({
      requestedUrl: response.url,
      finalUrl: response.url,
      requestAccept: 'application/json',
      status: response.status,
      contentType: response.contentType,
      attempts: 1,
      safePaginationHeaders: {},
      capturedAt: referenceTime,
      sourceRuntime: runtime,
      runId,
      sha256: response.captureHash,
      bytes: Buffer.byteLength(response.body),
    }));
    const responses = await Promise.all(
      scenario.responses.map(async (response, i) => ({
        sidecarHash: await store.put(canonical(sidecars[i])),
        bodyHash: await store.put(response.body),
      })),
    );
    const graph = { reportHash, responses };
    saved.push({
      outcome,
      putReport,
      sidecars,
      graph,
      summary: summarizeRun(collection),
      graphHash: await store.put(canonical(graph)),
    });
  }
  const [held, good, failed] = saved;
  const failing = {
    runId: failed!.outcome.runId,
    url: failed!.sidecars[0]!.finalUrl,
    captureHash: failed!.graph.responses[0]!.bodyHash,
    status: 'verified',
  };
  const dossier = {
    schemaVersion: 1,
    key: digest(JSON.stringify([failing.runId, providerId])),
    providerId,
    runId: failing.runId,
    disposition: 'quarantined',
    sources: [{ sourceId: 'source:synthetic', adapterVersion, captures: [{ failing }] }],
  };
  const history = [failed!.summary, held!.summary, good!.summary]; // Store order is not recency order.
  const suite = {
    schemaVersion: 1,
    providerId,
    previousGood: good!.graphHash,
    heldOut: held!.graphHash,
    changedLayout: failed!.graphHash,
    dossierHash: await store.put(canonical(dossier)),
    authorityHash: await store.put(canonical(history)),
  };
  return { store, services, suite, dossier, history, held: held!, good: good! };
}

it('replays each matched sidecar time independently of the replay clock', async () => {
  const { store, services, suite, good } = await generatedSuite();
  const timestamps = ['2026-11-20T11:00:01.000Z', '2026-11-20T11:00:03.000Z'];
  const graphHash = await store.put(
    canonical({
      reportHash: await good.putReport(good.outcome, '2026-11-20T11:00:04.000Z'),
      responses: await Promise.all(
        good.graph.responses.map(async (response, i) => ({
          ...response,
          sidecarHash: await store.put(
            canonical({ ...good.sidecars[i], capturedAt: timestamps[i] }),
          ),
        })),
      ),
    }),
  );
  const adapter = services.adapters[suite.providerId]!;
  const observed: (string | undefined)[] = [];
  const replay = await replayInstalledProvider(store, suite.providerId, graphHash, {
    ...services,
    adapters: {
      [suite.providerId]: {
        ...adapter,
        collect(request, context) {
          return adapter.collect(request, {
            ...context,
            transport: {
              async get(...args) {
                const response = await context.transport.get(...args);
                observed.push(response.capturedAt);
                return response;
              },
            },
          });
        },
      },
    },
  });
  expect(replay.passed).toBe(true);
  expect(observed).toEqual(timestamps);
});

it('replays independent accepted runs with an unchanged detail and binds training to the failing dossier', async () => {
  const { store, suite, dossier, held, good, services } = await generatedSuite();
  expect(held.graph.responses[1]!.bodyHash).toBe(good.graph.responses[1]!.bodyHash);
  expect(held.graph.responses[1]!.sidecarHash).not.toBe(good.graph.responses[1]!.sidecarHash);
  const replay = await replayInstalledProviderSuite(
    store,
    await store.put(canonical(suite)),
    services,
  );
  expect([replay.previousGood.passed, replay.heldOut.passed, replay.changedLayout.passed]).toEqual([
    true,
    true,
    true,
  ]);
  expect(replay.trainingCaptureHashes).toEqual([
    dossier.sources[0]!.captures[0]!.failing.captureHash,
  ]);
  const wrongVersion = {
    ...services,
    registry: {
      ...services.registry,
      sources: services.registry.sources.map((source) => ({ ...source, adapterVersion: 'v1' })),
    },
  };
  await expect(
    replayInstalledProvider(store, suite.providerId, good.graphHash, wrongVersion),
  ).rejects.toThrow('does not match an enabled provider');
  const overlap = { ...suite, heldOut: suite.previousGood };
  await expect(
    replayInstalledProviderSuite(store, await store.put(canonical(overlap)), services),
  ).rejects.toThrow('distinct earlier accepted run');
  dossier.sources[0]!.captures[0]!.failing.status = 'not-retained';
  const missing = { ...suite, dossierHash: await store.put(canonical(dossier)) };
  await expect(
    replayInstalledProviderSuite(store, await store.put(canonical(missing)), services),
  ).rejects.toThrow('verified failing dossier');
});

it('refuses a dossier training body in held-out even under a different run and URL', async () => {
  const { store, suite, dossier, held, services } = await generatedSuite();
  const bodyHash = dossier.sources[0]!.captures[0]!.failing.captureHash;
  const bytes = (await store.blob(bodyHash)).length;
  const sidecarHash = await store.put(canonical({ ...held.sidecars[1], sha256: bodyHash, bytes }));
  const heldOut = await store.put(
    canonical({ ...held.graph, responses: [held.graph.responses[0], { bodyHash, sidecarHash }] }),
  );
  await expect(
    replayInstalledProviderSuite(
      store,
      await store.put(canonical({ ...suite, heldOut })),
      services,
    ),
  ).rejects.toThrow('Held-out graph contains a dossier training capture');
});

it('refuses to fall back from the last accepted run or substitute its detailed report', async () => {
  const { store, suite, history, good, held, services } = await generatedSuite();
  const later = JSON.parse(
    JSON.stringify(good.summary)
      .replaceAll(good.summary.runId, 'run:latest-without-graph')
      .replaceAll('2026-11-20T11:00:00.000Z', '2026-11-20T11:30:00.000Z'),
  );
  const newerHistory = await store.put(canonical([later, ...history]));
  const stale = await store.put(canonical({ ...suite, authorityHash: newerHistory }));
  await expect(replayInstalledProviderSuite(store, stale, services)).rejects.toThrow(
    'latest accepted run in retained authority',
  );

  const differentReport = await good.putReport(good.outcome, '2026-11-20T11:01:00.000Z');
  const changedGraph = await store.put(canonical({ ...good.graph, reportHash: differentReport }));
  const substituted = await store.put(canonical({ ...suite, previousGood: changedGraph }));
  await expect(replayInstalledProviderSuite(store, substituted, services)).rejects.toThrow(
    'latest accepted run in retained authority',
  );

  const heldReport = await held.putReport(held.outcome, '2026-11-20T10:01:00.000Z');
  const heldOut = await store.put(canonical({ ...held.graph, reportHash: heldReport }));
  await expect(
    replayInstalledProviderSuite(
      store,
      await store.put(canonical({ ...suite, heldOut })),
      services,
    ),
  ).rejects.toThrow('distinct earlier accepted run in retained authority');
});

it('checks both the compressed evidence digest and the original report digest', async () => {
  const { store, suite, held, good, services } = await generatedSuite();
  const { reportHash } = good.graph;
  const compressedReportHash = await store.put(gzipSync(await store.blob(reportHash)));
  const valid = await store.put(canonical({ ...good.graph, compressedReportHash }));
  expect(await replayInstalledProvider(store, suite.providerId, valid, services)).toMatchObject({
    passed: true,
  });

  const substituted = await store.put(gzipSync(await store.blob(held.graph.reportHash)));
  const invalid = await store.put(canonical({ ...good.graph, compressedReportHash: substituted }));
  await expect(replayInstalledProvider(store, suite.providerId, invalid, services)).rejects.toThrow(
    'Decoded report does not match',
  );
});

it('refuses an explicit recorded redirect without executing the installed adapter or weakening evidence checks', async () => {
  const { store, suite, good, services } = await generatedSuite();
  const collect = vi.spyOn(services.adapters[suite.providerId]!, 'collect');
  const [first, terminal] = good.graph.responses;
  const redirect = {
    ...first!,
    sidecarHash: await store.put(canonical({ ...good.sidecars[0], status: 302 })),
  };
  const redirectGraph = await store.put(
    canonical({ ...good.graph, responses: [redirect, terminal] }),
  );
  const replay = (graph: string) =>
    replayInstalledProvider(store, suite.providerId, graph, services);
  await expect(replay(redirectGraph)).rejects.toMatchObject({
    code: 'replay-redirect-unsupported',
  });
  const redirectSuite = await store.put(canonical({ ...suite, previousGood: redirectGraph }));
  await expect(replayInstalledProviderSuite(store, redirectSuite, services)).rejects.toMatchObject({
    code: 'replay-redirect-unsupported',
  });

  const missing = await store.put(canonical({ ...good.graph, responses: [redirect] }));
  await expect(replay(missing)).rejects.toThrow('does not match an enabled provider');
  const mismatched = await store.put(
    canonical({ ...good.graph, responses: [redirect, { ...terminal, bodyHash: first!.bodyHash }] }),
  );
  await expect(replay(mismatched)).rejects.toThrow('does not match the direct one-attempt graph');
  const changedUrl = {
    ...first!,
    sidecarHash: await store.put(
      canonical({ ...good.sidecars[0], finalUrl: good.sidecars[1]!.finalUrl }),
    ),
  };
  const changeOnly = await store.put(
    canonical({ ...good.graph, responses: [changedUrl, terminal] }),
  );
  await expect(replay(changeOnly)).rejects.toThrow('does not match the direct one-attempt graph');
  const wrongRole = await store.put(canonical({ ...suite, heldOut: redirectGraph }));
  await expect(replayInstalledProviderSuite(store, wrongRole, services)).rejects.toThrow(
    'distinct earlier accepted run',
  );
  expect(collect).not.toHaveBeenCalled();
});

it('rejects reordered and missing graph responses and detects a wrong fact in an accepted report', async () => {
  const { store, suite, held, good, services } = await generatedSuite();
  const reordered = await store.put(
    canonical({ ...held.graph, responses: held.graph.responses.toReversed() }),
  );
  await expect(
    replayInstalledProvider(store, suite.providerId, reordered, services),
  ).rejects.toThrow('request order, representation or closure');
  const missing = await store.put(
    canonical({ ...held.graph, responses: held.graph.responses.slice(0, 1) }),
  );
  await expect(replayInstalledProvider(store, suite.providerId, missing, services)).rejects.toThrow(
    'does not match an enabled provider',
  );
  const mismatchedAccept = await store.put(
    canonical({ ...held.sidecars[0], requestAccept: 'text/html' }),
  );
  const representation = await store.put(
    canonical({
      ...held.graph,
      responses: [
        { ...held.graph.responses[0], sidecarHash: mismatchedAccept },
        held.graph.responses[1],
      ],
    }),
  );
  await expect(
    replayInstalledProvider(store, suite.providerId, representation, services),
  ).rejects.toThrow('request order, representation or closure');
  const wrong = structuredClone(good.outcome);
  wrong.sources[0]!.observations[0]!.facts.title =
    'Wrong title with the same row count and identity';
  const drifted = await store.put(
    canonical({ ...good.graph, reportHash: await good.putReport(wrong) }),
  );
  expect(await replayInstalledProvider(store, suite.providerId, drifted, services)).toMatchObject({
    passed: false,
  });
});
