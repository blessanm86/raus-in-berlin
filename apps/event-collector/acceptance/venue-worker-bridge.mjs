// Explicit offline qualification: synthetic SDK/source replies + real pinned OS isolation.
// Never discovered by ordinary tests; no paid key, source, Blob, Git or production operation.
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, lstat, cp, copyFile, symlink } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createMaintenanceStore, canonical } from '../dist/maintenance/candidates.js';
import { orchestrateVenueWorker } from '../dist/maintenance/venue-worker.js';
import {
  freezeVenueReplaySuite,
  replayVenueBundle,
  VenueReplayReportSchema,
} from '../dist/maintenance/venue-replay.js';
import {
  reviewVenueInstallation,
  planVenueInstallation,
  simulateVenueInstallation,
  applyVenueInstallation,
  VenuePromotionSchema,
  InstallationPlanSchema,
} from '../dist/maintenance/venue-install.js';
import { ProviderRegistrySchema } from '../../../packages/events/dist/index.js';
import { syntheticWorker, scenarios, scenarioInput, now } from './fixtures/venue-machine.mjs';
const args = new Map();
for (let i = 2; i < process.argv.length; i += 2) {
  assert(process.argv[i]?.startsWith('--') && process.argv[i + 1]);
  assert(!args.has(process.argv[i]));
  args.set(process.argv[i], process.argv[i + 1]);
}
const required = (name) => {
  const value = args.get(name);
  assert(value, 'Missing ' + name);
  return value;
};
const root = resolve(required('--store'));
assert(root.includes('/.local/event-collector/maintenance/'));
await mkdir(root, { recursive: true });
const output = join(root, 'qualification.json');
try {
  await lstat(output);
  throw Error('Use a fresh qualification store; do not overwrite evidence');
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
const store = createMaintenanceStore(root),
  summary = {
    schemaVersion: 1,
    kind: 'synthetic-venue-worker-qualification',
    origin: 'synthetic',
    openRouterCalls: 0,
    liveSourceRequests: 0,
    blobOperations: 0,
    productionEligible: false,
    automaticActivation: false,
  };
try {
  const worker = await syntheticWorker({ orchestrateVenueWorker, store, root });
  summary.workerReportHash = worker.result.reportHash;
  assert.equal(worker.result.report.status, 'ready-for-validation');
  summary.syntheticModelReplies = worker.modelCalls;
  summary.syntheticSourceReplies = worker.sourceCalls;
  const cases = [];
  for (const scenario of scenarios())
    cases.push({
      id: scenario.id,
      split: scenario.split,
      productionGroup: scenario.productionGroup,
      inputHash: await store.put(canonical(scenarioInput(scenario))),
      expectation: { kind: 'value', value: scenario.expected },
    });
  const suiteHash = await freezeVenueReplaySuite(store, {
    schemaVersion: 1,
    kind: 'venue-graph-suite',
    bundleHash: worker.result.report.bundleHash,
    cases,
  });
  summary.suiteHash = suiteHash;
  const runtime = JSON.parse(await readFile(required('--runtime'), 'utf8'));
  const replayHash = await replayVenueBundle(store, {
    bundleHash: worker.result.report.bundleHash,
    suiteHash,
    compilerDirectory: required('--compiler'),
    isolation: runtime,
  });
  summary.replayHash = replayHash;
  const replay = await store.load(replayHash, VenueReplayReportSchema);
  summary.outcome = replay.outcome;
  summary.cases = replay.results;
  assert.equal(replay.outcome, 'passed', 'Exact isolated full graph must pass');
  const baselineRegistryHash = await store.save(ProviderRegistrySchema, {
    schemaVersion: 1,
    venues: [],
    locations: [],
    sources: [],
    providers: [],
  });
  const promotionHash = await reviewVenueInstallation(store, {
    workerReportHash: worker.result.reportHash,
    replayHash,
    baselineRegistryHash,
    previous: { kind: 'new-provider' },
    review: {
      reviewer: 'SYNTHETIC-HARNESS',
      kind: 'simulation',
      reviewedAt: '2026-11-20T10:00:00.000Z',
      evidenceHash: await store.put(
        'Independent synthetic graph expectations, not live venue acceptance.',
      ),
      reason: 'Synthetic bootstrap/installation test only; never production authorization.',
      attestation:
        'I reviewed this exact worker output, source contract, full graph replay, registry baseline and installation bytes.',
    },
  });
  const promotion = await store.load(promotionHash, VenuePromotionSchema);
  assert.equal(promotion.productionEligible, false);
  summary.promotionHash = promotionHash;
  const planHash = await planVenueInstallation(store, promotionHash, []),
    plan = await store.load(planHash, InstallationPlanSchema);
  assert.equal(plan.productionEligible, false);
  summary.planHash = planHash;
  const installation = await simulateVenueInstallation(
    store,
    planHash,
    join(root, 'simulation-checkout'),
  );
  summary.installation = installation;
  summary.installedFileCount = plan.files.length;
  assert.equal(installation.active, true);
  const generated = join(root, 'simulation-checkout/apps/event-collector/src/generated-venues');
  assert.deepEqual(JSON.parse(await readFile(join(generated, 'catalog.json'), 'utf8')), [
    {
      slug: 'synthetic',
      version: 'v1',
      providerId: 'provider:synthetic',
      promotionHash,
      active: true,
    },
  ]);
  assert.deepEqual(
    await readFile(join(generated, 'synthetic/v1/worker-receipt.json')),
    await store.blob(worker.result.reportHash),
  );
  await assert.rejects(
    () => applyVenueInstallation(store, planHash, join(root, 'not-a-repository')),
    /Synthetic installation/,
  );
  const forgedPromotion = await store.save(VenuePromotionSchema, {
    ...promotion,
    productionEligible: true,
  });
  await assert.rejects(
    () => planVenueInstallation(store, forgedPromotion, []),
    /provenance reconstruction/,
  );
  summary.syntheticProductionDenied = true;
  summary.eligibilityLaunderingDenied = true;
  // Compile the actual fixed generated wrapper/package in an ignored sandbox. Synthetic code only.
  const repository = resolve(fileURLToPath(new URL('../../..', import.meta.url))),
    checkout = join(root, 'simulation-checkout');
  for (const name of ['package.json', 'tsconfig.base.json'])
    await copyFile(join(repository, name), join(checkout, name));
  await cp(join(repository, 'packages/events'), join(checkout, 'packages/events'), {
    recursive: true,
    filter: (src) => !src.split('/').includes('node_modules'),
  });
  await cp(
    join(repository, 'apps/event-collector/src'),
    join(checkout, 'apps/event-collector/src'),
    { recursive: true, filter: (src) => !src.includes('/src/generated-venues') },
  );
  for (const name of ['package.json', 'tsconfig.json'])
    await copyFile(
      join(repository, 'apps/event-collector', name),
      join(checkout, 'apps/event-collector', name),
    );
  await symlink(join(repository, 'node_modules'), join(checkout, 'node_modules'), 'dir');
  await symlink(
    join(repository, 'packages/events/node_modules'),
    join(checkout, 'packages/events/node_modules'),
    'dir',
  );
  await symlink(
    join(repository, 'apps/event-collector/node_modules'),
    join(checkout, 'apps/event-collector/node_modules'),
    'dir',
  );
  execFileSync(
    process.execPath,
    [
      join(repository, 'node_modules/typescript/bin/tsc'),
      '--build',
      join(checkout, 'apps/event-collector/tsconfig.json'),
    ],
    { timeout: 60000, maxBuffer: 65536, stdio: 'pipe' },
  );
  const { generatedProviders } = await import(
    pathToFileURL(join(checkout, 'apps/event-collector/dist/generated-venues/index.js')).href
  );
  const active = generatedProviders.filter((provider) => provider.active);
  assert.deepEqual(
    active.map((provider) => provider.providerId),
    ['provider:synthetic'],
  );
  const module = await active[0].load();
  assert.equal(
    module.bundle.parser.code,
    JSON.parse((await store.blob(worker.result.report.bundleHash)).toString()).parser.code,
  );
  const { SourceTransport } = await import('../dist/sources/transport.js');
  const scenario = scenarios()[0];
  for (let index = 0; index < 2; index++) {
    const transport = new SourceTransport({
      runId: 'run:graph',
      allowedHosts: ['official.example'],
      captureRoot: join(root, 'installed-captures', String(index)),
      maxRequests: 8,
      now: () => Date.parse(now),
      fetch: async (input) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const response = scenario.responses.find((r) => r.url === url);
        assert(response, 'Unexpected installed source request');
        return new Response(response.body, {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    });
    const collected = await module.adapter.collect(
      { runId: 'run:graph', scope: scenarioInput(scenario).scope },
      { clock: () => now, transport },
    );
    assert.equal(collected.disposition, 'accepted');
    assert.deepEqual(collected.sources[0].observations, scenario.expected.source.observations);
  }
  summary.installedBuild = 'passed';
  summary.installedCollections = 2;
  summary.outcome = 'passed';
} catch (error) {
  summary.outcome = 'failed';
  summary.error = error.message;
  process.exitCode = 1;
}
await writeFile(output, JSON.stringify(summary, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
console.log(
  JSON.stringify({
    output,
    outcome: summary.outcome,
    replayHash: summary.replayHash,
    productionEligible: false,
    openRouterCalls: 0,
    blobOperations: 0,
  }),
);
