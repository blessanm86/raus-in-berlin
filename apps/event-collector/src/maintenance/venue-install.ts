import { stableJson } from '../storage/master.js';
import { gitBlobSha } from './venue-data.js';
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import { ProviderRegistrySchema } from '@raus-in-berlin/events';
import { BudgetLedgerSchema } from '../models/budget.js';
import { COMPILER_VERSION } from './compiler-pin.js';
import { matchesVenueCompiler, ISOLATION_VERSION } from './isolation.js';
import { canonical, digest, type MaintenanceStore } from './candidates.js';
import {
  decodeVenueWorkerResponse,
  venueWorkerResponseSchema,
  WorkerReportSchema,
  WorkerRequestSchema,
} from './venue-worker.js';
import {
  ROW_FACTS_FORMAT,
  VenueBundleResponseSchema,
  VenueReplaySuiteSchema,
  venueHash,
} from './venue-contract.js';
import { VenueReplayReportSchema, graphWrapper } from './venue-replay.js';
import { venueEngineHash } from './venue-engine.js';
import {
  generatedRuntimeContractHash,
  generatedRuntimeCoreHash,
  combineGeneratedRegistry,
} from './venue-runtime.js';
import { venueParsingClosureHash } from './venue-parsing-stage.js';
import adapterTemplate from './generated-adapter-template.json' with { type: 'json' };
export { gitBlobSha } from './venue-data.js';
export const INSTALLER_VERSION = 'venue-install-v1';
const review = z.strictObject({
  reviewer: z.string().min(1).max(256),
  kind: z.enum(['human', 'agent', 'simulation']),
  reviewedAt: z.iso.datetime(),
  evidenceHash: venueHash,
  reason: z.string().min(1).max(8192),
  attestation: z.literal(
    'I reviewed this exact worker output, source contract, full graph replay, registry baseline and installation bytes.',
  ),
});
export const VenuePromotionSchema = z.strictObject({
  schemaVersion: z.literal(1),
  kind: z.literal('reviewed-venue-installation'),
  workerReportHash: venueHash,
  bundleHash: venueHash,
  replayHash: venueHash,
  suiteHash: venueHash,
  baselineRegistryHash: venueHash,
  previous: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('new-provider') }),
    z.strictObject({ kind: z.literal('replacement'), promotionHash: venueHash }),
  ]),
  engineHash: venueHash,
  runtimeContractHash: venueHash,
  helperClosureHash: venueHash.optional(),
  productionEligible: z.boolean(),
  review,
  installer: z.literal(INSTALLER_VERSION),
});
/** Reconstruct exact SDK/financial/source evidence; local operator records are provenance, not a cryptographic identity authority. */
export async function verifiedVenueWorker(store: MaintenanceStore, reportHash: string) {
  const report = await store.load(reportHash, WorkerReportSchema);
  if (
    !report.requestHash ||
    report.status !== 'ready-for-validation' ||
    !report.bundleHash ||
    !report.rawOutputHash ||
    report.accounting.unknownHolds ||
    !report.attemptHashes.length ||
    !report.sourceHashes.length
  )
    throw Error('Worker did not produce a settled evidenced candidate');
  const request = await store.load(report.requestHash, WorkerRequestSchema),
    bundle = await store.load(report.bundleHash, VenueBundleResponseSchema);
  if (
    report.authorizationId !== request.authorizationId ||
    report.runId !== request.runId ||
    bundle.providerId !== request.providerId ||
    report.origin !== (request.mode === 'live-paid' ? 'model-output' : 'synthetic')
  )
    throw Error('Worker origin/context mismatch');
  if (!report.preflightHash) throw Error('Preflight missing');
  const preflight = JSON.parse((await store.blob(report.preflightHash)).toString());
  if (
    preflight.mode !== request.mode ||
    (report.origin === 'model-output' &&
      (!preflight.verification?.verified ||
        preflight.verification.version !== ISOLATION_VERSION ||
        preflight.compilation?.status !== 'passed' ||
        preflight.compilation.compilerVersion !== COMPILER_VERSION ||
        !matchesVenueCompiler(
          preflight.verification.image,
          preflight.verification.architecture,
          preflight.compilation.compilerFilesHash,
        )))
  )
    throw Error('Live worker preflight mismatch');
  const responseSchema = venueWorkerResponseSchema(request.responseFormat);
  const raw = decodeVenueWorkerResponse(
    request.responseFormat,
    JSON.parse((await store.blob(report.rawOutputHash)).toString()),
  );
  if (raw.kind !== 'bundle' || canonical(raw.bundle) !== canonical(bundle))
    throw Error('Edited or substituted model bundle');
  let finalLedger: z.infer<typeof BudgetLedgerSchema> | undefined;
  for (const [index, hash] of report.attemptHashes.entries()) {
    const receipt = JSON.parse((await store.blob(hash)).toString());
    const result = receipt.result;
    const ledger = await store.load(receipt.ledgerHash, BudgetLedgerSchema);
    const reservation = ledger.attempts.find((a) => a.id === result.reservationId);
    if (!reservation) throw Error('Worker reservation missing');
    const checks = {
      origin: receipt.origin === report.origin,
      promptVersion: reservation.identity.promptVersion === request.promptVersion,
      turn: receipt.turn === index + 1,
      purpose: ledger.purpose === 'venue-development',
      authorization: ledger.runId === `venue-authorization:${request.authorizationId}`,
      cap: ledger.capNanoUsd === request.capNanoUsd,
      pricing: canonical(ledger.pricing) === canonical(request.pricing),
      settled:
        reservation.state === 'settled' &&
        reservation.settlement?.charge === 'known' &&
        reservation.settlement.ok === true &&
        reservation.settlement.error === null &&
        result.error === null &&
        ledger.blockedReason === null,
      evidence: result.settlementRecorded && result.responseEvidenceRecorded === true,
      charge: result.charge === 'known' && result.ok,
      attemptId: reservation.identity.attemptId === `${request.authorizationId}:${index + 1}`,
      workId: reservation.identity.workId === `${request.authorizationId}:turn:${index + 1}`,
      operation: reservation.identity.operation === 'venue-development',
      schema:
        reservation.identity.schemaHash ===
        digest(stableJson(z.toJSONSchema(responseSchema.clone()))),
      model: reservation.identity.settings.model === 'anthropic/claude-sonnet-5.5',
      settings: canonical(reservation.identity.settings) === canonical(request.settings),
      identity: canonical(result.identity) === canonical(reservation.identity),
      responseModel: reservation.settlement?.metadata.responseModel === request.settings.model,
      provider: reservation.settlement?.metadata.actualProvider === 'Anthropic',
      metadata: canonical(reservation.settlement?.metadata) === canonical(result.metadata),
    };
    const failed = Object.entries(checks)
      .filter(([, ok]) => !ok)
      .map(([name]) => name);
    if (failed.length) throw Error('Worker route/ledger receipt mismatch: ' + failed.join(','));
    const output = (await store.blob(receipt.rawOutputHash)).toString();
    if (
      canonical(responseSchema.parse(JSON.parse(output))) !== canonical(result.value) ||
      output !== result.text
    )
      throw Error('Raw output receipt mismatch');
    const exchange = JSON.parse((await store.blob(receipt.exchangeHash)).toString());
    if (
      exchange.origin !== report.origin ||
      report.exchangeHashes[index] !== receipt.exchangeHash ||
      digest(stableJson(exchange.settings)) !== reservation.identity.settingsHash ||
      digest(stableJson([exchange.system, exchange.input])) !== reservation.identity.promptHash
    )
      throw Error('Worker exchange mismatch');
    if (!receipt.rawResponseHash) throw Error('Raw API response missing');
    const response = JSON.parse((await store.blob(receipt.rawResponseHash)).toString());
    if (
      response.model !== request.settings.model ||
      response.provider !== 'Anthropic' ||
      response.id !== result.metadata.generationId ||
      canonical(response.usage) !== canonical(result.metadata.usage) ||
      response.choices?.[0]?.finish_reason !== 'stop' ||
      response.choices?.[0]?.message?.content !== result.text
    )
      throw Error('Actual response route mismatch');
    finalLedger = ledger;
  }
  if (
    !finalLedger ||
    finalLedger.attempts.length !== report.attemptHashes.length ||
    finalLedger.attempts.some((a) => a.state !== 'settled') ||
    String(finalLedger.attempts.reduce((n, a) => n + BigInt(a.knownNanoUsd ?? '0'), 0n)) !==
      report.accounting.knownNanoUsd
  )
    throw Error('Accounting total mismatch');
  if (
    report.rawOutputHash !==
    JSON.parse((await store.blob(report.attemptHashes.at(-1)!)).toString()).rawOutputHash
  )
    throw Error('Final output mismatch');
  for (const hash of report.sourceHashes) {
    const source = JSON.parse((await store.blob(hash)).toString());
    if (
      source.origin !== report.origin ||
      !request.allowedHosts.includes(new URL(source.url).hostname) ||
      source.status !== 200
    )
      throw Error('Source provenance mismatch');
    const body = await store.blob(source.bodyHash),
      provenance = JSON.parse((await store.blob(source.provenanceHash)).toString());
    if (
      provenance.sha256 !== source.bodyHash ||
      provenance.bytes !== body.length ||
      provenance.runId !== request.runId ||
      provenance.finalUrl !== source.url ||
      provenance.status !== source.status ||
      !request.allowedHosts.includes(new URL(provenance.requestedUrl).hostname)
    )
      throw Error('Native source capture mismatch');
  }
  for (const hash of report.transportHashes) {
    const transport = JSON.parse((await store.blob(hash)).toString()),
      body = await store.blob(transport.bodyHash);
    if (
      transport.origin !== report.origin ||
      transport.kind !== 'source-http' ||
      transport.bytes !== body.length ||
      !request.allowedHosts.includes(new URL(transport.requestedUrl).hostname)
    )
      throw Error('Transport receipt mismatch');
  }
  if (
    bundle.registry.sources.some((s) =>
      s.allowedHosts.some((h) => !request.allowedHosts.includes(h)),
    )
  )
    throw Error('Unapproved bundle source host');
  return { report, request, bundle };
}
export async function reviewVenueInstallation(
  store: MaintenanceStore,
  raw: {
    workerReportHash: string;
    replayHash: string;
    baselineRegistryHash: string;
    previous: z.infer<typeof VenuePromotionSchema>['previous'];
    review: z.infer<typeof review>;
  },
) {
  const checkedReview = review.parse(raw.review),
    { report, bundle } = await verifiedVenueWorker(store, raw.workerReportHash),
    replay = await store.load(raw.replayHash, VenueReplayReportSchema),
    suite = await store.load(replay.suiteHash, VenueReplaySuiteSchema),
    baseline = await store.load(raw.baselineRegistryHash, ProviderRegistrySchema);
  const production = report.origin === 'model-output' && checkedReview.kind !== 'simulation';
  if (report.origin === 'synthetic' && checkedReview.kind !== 'simulation')
    throw Error('Synthetic evidence cannot authorize production installation');
  await store.blob(checkedReview.evidenceHash);
  if (production && bundle.format !== ROW_FACTS_FORMAT)
    throw Error('Production installation requires row facts');
  const helperClosureHash = venueParsingClosureHash();
  if (
    replay.bundleHash !== report.bundleHash ||
    suite.bundleHash !== report.bundleHash ||
    replay.engineHash !== venueEngineHash() ||
    replay.helperClosureHash !== helperClosureHash ||
    replay.runtimeContractHash !== generatedRuntimeContractHash() ||
    replay.wrapperHash !== digest(graphWrapper(bundle.parser.code, bundle)) ||
    replay.parserHash !== digest(bundle.parser.code) ||
    replay.outcome !== 'passed' ||
    replay.results.length !== suite.cases.length
  )
    throw Error('Exact full graph replay required');
  const compilation = replay.compilation as {
    status?: string;
    candidateHash?: string;
    compilerVersion?: string;
    compilerFilesHash?: string;
    exitCode?: number;
    signal?: string | null;
    error?: string | null;
  };
  const isolation = replay.isolation as {
    verified?: boolean;
    image?: string;
    architecture?: string;
    version?: string;
    probes?: { cleanupConfirmed: boolean }[];
  };
  if (
    compilation?.status !== 'passed' ||
    compilation.candidateHash !== digest(bundle.parser.code) ||
    compilation.compilerVersion !== COMPILER_VERSION ||
    !matchesVenueCompiler(
      isolation?.image,
      isolation?.architecture,
      compilation.compilerFilesHash,
    ) ||
    compilation.exitCode !== 0 ||
    compilation.signal !== null ||
    compilation.error !== null ||
    !isolation.verified ||
    isolation.version !== ISOLATION_VERSION ||
    !isolation.probes?.length ||
    isolation.probes.some((p) => !p.cleanupConfirmed)
  )
    throw Error('Actual verified isolation/compiler required');
  for (const item of suite.cases) {
    const result = replay.results.find((r) => r.id === item.id);
    if (
      !result?.passed ||
      (item.expectation.kind === 'value' &&
        (result.actualHash !== digest(canonical(item.expectation.value)) ||
          result.expectedHash !== result.actualHash)) ||
      result.status !== 'accepted'
    )
      throw Error('Full fixture acceptance missing');
  }
  if (raw.previous.kind === 'new-provider') combineGeneratedRegistry(baseline, [bundle]);
  else {
    const prior = await store.load(raw.previous.promotionHash, VenuePromotionSchema),
      old = await store.load(prior.bundleHash, VenueBundleResponseSchema);
    if (
      old.providerId !== bundle.providerId ||
      old.slug !== bundle.slug ||
      old.version === bundle.version ||
      (production && !prior.productionEligible)
    )
      throw Error('Prior generated adapter mismatch');
    if (!baseline.providers.some((p) => p.id === bundle.providerId))
      throw Error('Replacement registry baseline missing provider');
  }
  return store.save(VenuePromotionSchema, {
    schemaVersion: 1,
    kind: 'reviewed-venue-installation',
    workerReportHash: raw.workerReportHash,
    bundleHash: report.bundleHash,
    replayHash: raw.replayHash,
    suiteHash: replay.suiteHash,
    baselineRegistryHash: raw.baselineRegistryHash,
    previous: raw.previous,
    engineHash: venueEngineHash(),
    runtimeContractHash: replay.runtimeContractHash,
    helperClosureHash,
    productionEligible: production,
    review: checkedReview,
    installer: INSTALLER_VERSION,
  });
}
const catalogItem = z.strictObject({
  slug: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  version: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/),
  providerId: z.string(),
  promotionHash: venueHash,
  active: z.boolean(),
});
export const GeneratedCatalogSchema = z
  .array(catalogItem)
  .max(1024)
  .superRefine((items, ctx) => {
    if (
      new Set(items.map((i) => i.slug + '/' + i.version)).size !== items.length ||
      new Set(items.filter((i) => i.active).map((i) => i.providerId)).size !==
        items.filter((i) => i.active).length
    )
      ctx.addIssue({ code: 'custom', message: 'Duplicate package or active provider' });
  });
export function catalogIndex(raw: unknown) {
  const entries = GeneratedCatalogSchema.parse(raw);
  return `// Generated by the reviewed venue installer. Do not edit by hand.\nimport type {GeneratedRegistration} from '../maintenance/venue-runtime.js';\nexport const generatedProviders:GeneratedRegistration[] = [\n${entries.map((e) => `  {slug:${JSON.stringify(e.slug)},version:${JSON.stringify(e.version)},providerId:${JSON.stringify(e.providerId)},active:${e.active},load:()=>import('./${e.slug}/${e.version}/adapter.js')},`).join('\n')}\n];\n`;
}
export function installationFiles(bundle: unknown, promotionHash: string) {
  const b = VenueBundleResponseSchema.parse(bundle);
  venueHash.parse(promotionHash);
  const directory = `apps/event-collector/src/generated-venues/${b.slug}/${b.version}`;
  return {
    [directory + '/parser.mjs']: b.parser.code,
    [directory + '/bundle.json']: canonical(b) + '\n',
    [directory + '/adapter.ts']: adapterTemplate.join('\n'),
    [directory + '/installation.json']:
      canonical({
        schemaVersion: 1,
        promotionHash,
        bundleHash: digest(canonical(b)),
        engineHash: venueEngineHash(),
        runtimeContractHash: generatedRuntimeContractHash(),
        runtimeCoreHash: generatedRuntimeCoreHash(),
        helperClosureHash: venueParsingClosureHash(),
        installer: INSTALLER_VERSION,
      }) + '\n',
  };
}
export const InstallationPlanSchema = z.strictObject({
  schemaVersion: z.literal(1),
  kind: z.literal('venue-install-plan'),
  promotionHash: venueHash,
  productionEligible: z.boolean(),
  catalogBeforeHash: venueHash,
  files: z
    .array(
      z.strictObject({
        path: z.string().startsWith('apps/event-collector/src/generated-venues/'),
        bodyHash: venueHash,
        gitBlobSha: z.string().regex(/^[a-f0-9]{40}$/),
      }),
    )
    .min(6)
    .max(1024),
  installer: z.literal(INSTALLER_VERSION),
});
/** Produce reviewable bytes only: no source import, Git, network or production write. */
export async function planVenueInstallation(
  store: MaintenanceStore,
  promotionHash: string,
  catalog: unknown,
) {
  const promotion = await store.load(promotionHash, VenuePromotionSchema);
  if (
    (await reviewVenueInstallation(store, {
      workerReportHash: promotion.workerReportHash,
      replayHash: promotion.replayHash,
      baselineRegistryHash: promotion.baselineRegistryHash,
      previous: promotion.previous,
      review: promotion.review,
    })) !== promotionHash
  )
    throw Error('Promotion provenance reconstruction mismatch');
  if (
    promotion.engineHash !== venueEngineHash() ||
    promotion.runtimeContractHash !== generatedRuntimeContractHash()
  )
    throw Error('Shared engine changed after review');
  const bundle = await store.load(promotion.bundleHash, VenueBundleResponseSchema);
  const entries = GeneratedCatalogSchema.parse(catalog);
  const previousHash =
    promotion.previous.kind === 'replacement' ? promotion.previous.promotionHash : null;
  if (
    previousHash &&
    !entries.some((e) => e.promotionHash === previousHash && e.providerId === bundle.providerId)
  )
    throw Error('Previous generated installation missing from accepted catalog');
  if (entries.some((e) => e.slug === bundle.slug && e.version === bundle.version))
    throw Error('Immutable installed version exists');
  const current = entries.find((e) => e.active && e.providerId === bundle.providerId);
  if (current && current.promotionHash !== previousHash)
    throw Error('Active generated predecessor changed after review');
  const next = GeneratedCatalogSchema.parse(
    [
      ...entries.map((e) => (e === current ? { ...e, active: false } : e)),
      {
        slug: bundle.slug,
        version: bundle.version,
        providerId: bundle.providerId,
        promotionHash,
        active: true,
      },
    ].sort((a, b) => (a.slug + '/' + a.version).localeCompare(b.slug + '/' + b.version)),
  );
  const base = 'apps/event-collector/src/generated-venues';
  const files = {
    ...installationFiles(bundle, promotionHash),
    [`${base}/${bundle.slug}/${bundle.version}/worker-receipt.json`]: (
      await store.blob(promotion.workerReportHash)
    ).toString('utf8'),
    [`${base}/catalog.json`]: canonical(next) + '\n',
    [`${base}/index.ts`]: catalogIndex(next),
  };
  const records = [];
  for (const [path, body] of Object.entries(files))
    records.push({ path, bodyHash: await store.put(body), gitBlobSha: gitBlobSha(body) });
  await store.put(canonical(entries));
  return store.save(InstallationPlanSchema, {
    schemaVersion: 1,
    kind: 'venue-install-plan',
    promotionHash,
    productionEligible: promotion.productionEligible,
    catalogBeforeHash: digest(canonical(entries)),
    files: records,
    installer: INSTALLER_VERSION,
  });
}
/** Apply exact package and admission metadata together in a clean task checkout. */
export async function applyVenueInstallation(
  store: MaintenanceStore,
  planHash: string,
  checkout: string,
) {
  return executeInstallation(store, planHash, checkout, false);
}
export async function simulateVenueInstallation(
  store: MaintenanceStore,
  planHash: string,
  outputDirectory: string,
) {
  const root = resolve(outputDirectory);
  if (
    !root.includes('/.local/event-collector/maintenance/') ||
    !root.endsWith('/simulation-checkout')
  )
    throw Error('Simulation must stay in an ignored maintenance sandbox');
  await mkdir(root, { recursive: true });
  try {
    await lstat(join(root, '.git'));
    throw Error('Simulation cannot target a Git checkout');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const plan = await store.load(planHash, InstallationPlanSchema);
  const catalog = join(root, 'apps/event-collector/src/generated-venues/catalog.json');
  await mkdir(dirname(catalog), { recursive: true });
  try {
    await lstat(catalog);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    await writeFile(catalog, await store.blob(plan.catalogBeforeHash), { flag: 'wx' });
  }
  return executeInstallation(store, planHash, root, true);
}
async function executeInstallation(
  store: MaintenanceStore,
  planHash: string,
  checkout: string,
  simulation: boolean,
) {
  const plan = await store.load(planHash, InstallationPlanSchema);
  if (!plan.productionEligible && !simulation)
    throw Error('Synthetic installation cannot enter a repository');
  const root = resolve(checkout),
    base = join(root, 'apps/event-collector/src/generated-venues');
  if (!simulation) {
    const branch = execFileSync('git', ['branch', '--show-current'], {
      cwd: root,
      encoding: 'utf8',
    }).trim();
    if (
      !branch ||
      branch === 'main' ||
      branch === 'master' ||
      execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim()
    )
      throw Error('Use a clean isolated ticket branch');
  }
  const catalog = GeneratedCatalogSchema.parse(
    JSON.parse(await readFile(join(base, 'catalog.json'), 'utf8')),
  );
  if ((await planVenueInstallation(store, plan.promotionHash, catalog)) !== planHash)
    throw Error('Installation plan no longer exact');
  for (const item of plan.files) {
    const path = resolve(root, item.path);
    if (!path.startsWith(base + '/')) throw Error('Installation path escape');
    const body = await store.blob(item.bodyHash);
    if (gitBlobSha(body.toString()) !== item.gitBlobSha)
      throw Error('Installation Git hash mismatch');
    let current = dirname(path);
    while (current !== root) {
      try {
        if ((await lstat(current)).isSymbolicLink()) throw Error('Symlink installation ancestor');
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      }
      current = dirname(current);
    }
    if (!item.path.endsWith('/catalog.json') && !item.path.endsWith('/index.ts'))
      try {
        await lstat(path);
        throw Error('Immutable installation destination exists');
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      }
  }
  const files = await Promise.all(
    plan.files.map(async (item) => ({ path: item.path, body: await store.blob(item.bodyHash) })),
  );
  if (!simulation) {
    const policyPath = 'scripts/model-policy/policy.json';
    for (const path of ['scripts', 'scripts/model-policy'])
      if (!(await lstat(join(root, path))).isDirectory())
        throw Error('Policy directory must not be a symlink');
    if (!(await lstat(join(root, policyPath))).isFile())
      throw Error('Policy must be a normal file');
    const policy = JSON.parse(await readFile(join(root, policyPath), 'utf8'));
    if (policy.schemaVersion !== 2 || !Array.isArray(policy.transitions))
      throw Error('Merge the compatible installation policy first');
    const promotion = await store.load(plan.promotionHash, VenuePromotionSchema);
    const { slug, version } = await store.load(promotion.bundleHash, VenueBundleResponseSchema);
    policy.transitions.push({
      origin: 'model-output',
      packages: [
        {
          slug,
          version,
          promotionHash: plan.promotionHash,
          ...(promotion.previous.kind === 'replacement'
            ? { replacesPromotionHash: promotion.previous.promotionHash }
            : {}),
          bundleHash: promotion.bundleHash,
          workerReportHash: promotion.workerReportHash,
          replayEvidenceHash: promotion.replayHash,
        },
      ],
    });
    const body = Buffer.from(JSON.stringify(policy, null, 2) + '\n');
    if (body.length > 768 * 1024) throw Error('Bounded policy metadata capacity exceeded');
    files.push({ path: policyPath, body });
  }
  // Stage every file first; errors never overwrite a prior immutable package.
  const staged: { temporary: string; path: string }[] = [];
  try {
    for (const item of files) {
      const path = join(root, item.path);
      await mkdir(dirname(path), { recursive: true });
      const temporary = path + '.venue-install-stage';
      await writeFile(temporary, item.body, { flag: 'wx', mode: 0o644 });
      staged.push({ temporary, path });
    }
    for (const item of staged) await rename(item.temporary, item.path);
  } finally {
    await Promise.all(staged.map((i) => rm(i.temporary, { force: true })));
  }
  return {
    planHash,
    promotionHash: plan.promotionHash,
    active: true,
    files: files.map((f) => f.path),
  };
}
