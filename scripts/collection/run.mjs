import { readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { weeklyCron } from './weekly-collection.mjs';
import {
  collect,
  CollectRequestSchema,
} from '../../apps/event-collector/dist/collector/collect.js';
import { defaultServices } from '../../apps/event-collector/dist/cli/config.js';
import { GeneratedTransitionIsolationError } from '../../apps/event-collector/dist/maintenance/hosted-transition.js';
import {
  telemetryFromEnvironment,
  createOtlpSession,
} from '../../apps/event-collector/dist/observability/otlp.js';
import { withCliTelemetry } from '../../apps/event-collector/dist/observability/cli-lifecycle.js';
import { emitSignal } from '../../apps/event-collector/dist/observability/signals.js';
import { eventRowCounts } from '../../apps/event-collector/dist/parsing/event-rows.js';
import { exportPublicSnapshot } from '../../apps/event-collector/dist/snapshot/export.js';
import { readDetailedCollection } from '../../apps/event-collector/dist/collector/report.js';
import { PublicSnapshotSchema } from '../../packages/events/dist/index.js';
import catalog from '../../apps/event-collector/dist/generated-venues/catalog.json' with { type: 'json' };
import {
  sealFailedReplayInputs,
  saveOfflineReplayCheckpoint,
} from '../checkpoints/failed-replay.mjs';
import {
  parseCheckpointMaster,
  validateMaster as validateCheckpointMaster,
} from '../checkpoints/master.mjs';
import { reviewedRegistryChange } from '../checkpoints/registry-delta.mjs';
import { privateStorage } from '../checkpoints/private-storage.mjs';
import {
  CheckpointInventoryError,
  CheckpointUnknownMetadata,
  checkpointFileLimit,
  reportCaptureIndexPath,
  sha256,
  venueHealthPath,
} from '../checkpoints/store.mjs';
import {
  readLatestObjects,
  restoreObjectPaths,
  saveObjectCheckpoint,
  TransferBudget,
  objectPolicy,
} from '../checkpoints/objects.mjs';
import { collectObjectGarbage } from '../checkpoints/object-gc.mjs';
import { writeTransferFailure } from './transfer-receipt.mjs';
import { operationReportPaths, reportPath, berlinDate } from './object-paths.mjs';
import { retainOperationalState } from './retention-state.mjs';
import { pruneMaster } from '../../apps/event-collector/dist/storage/retention.js';
import { stableJson, summarizeRun } from '../../apps/event-collector/dist/storage/master.js';
import {
  appendVenueHealth,
  VenueHealthHistorySchema,
  venueHealthMarkdown,
  venueHealthRun,
} from '../../apps/event-collector/dist/storage/venue-health.js';
import { composePublication, complete, retiredVenueIds } from './publication.mjs';
import {
  committedPublication,
  guardPublication,
  PublicationGuardFailed,
  publishSnapshot,
  readSnapshotPublication,
  readPublicationPointer,
} from './snapshot-publication.mjs';
import { latestCollectionRun } from './source-run.mjs';
import {
  compareFieldPresence,
  criticalLossProjection,
  eventRowsMarkdown,
  incidentSummary,
  safeDiagnosticCodes,
  sourceDiagnostics,
} from './diagnostics.mjs';
import { writeFailureDossiers } from './failure-dossiers.mjs';
import { provesRecollectNoChange } from './recollect-checkpoint.mjs';
import {
  latestAcceptedByProvider,
  venueStatusRows,
  weeklyStatusTrigger,
  weeklyVenueProjectionFile,
} from './weekly-status.mjs';

const unknownMetadata = 'master-unknown-metadata';
const isolationFailure = 'generated-transition-isolation-failed';
// One weekly gate winner, 08:00–12:00 Europe/Berlin on 6 January.
const replaySlotStart = Date.parse('2027-01-06T07:00:00Z');
const replaySlotEnd = Date.parse('2027-01-06T11:00:00Z');

async function weeklyTrigger(env) {
  if (env.GITHUB_EVENT_NAME === 'schedule') return env.COLLECTION_SCHEDULE === weeklyCron;
  // Pin the established scheduler's GitHub principal. An owner dispatch with
  // the same inputs is indistinguishable from a dispatch by the scheduler.
  if (
    env.GITHUB_EVENT_NAME !== 'workflow_dispatch' ||
    env.GITHUB_ACTOR !== 'blessanm86' ||
    env.GITHUB_ACTOR_ID !== '937065'
  )
    return false;
  try {
    const { inputs } = JSON.parse(await readFile(env.GITHUB_EVENT_PATH, 'utf8'));
    if (inputs?.mode !== 'collect-and-publish' || inputs.vercel_weekly !== 'true') return false;
    // GitHub can materialize defaults omitted by the existing schedule sender.
    const defaults = {
      venue: '',
      baseline_fingerprint: '',
      baseline_note: '',
      transient_retry_for: '',
      expected_publication_key: '',
      defer_publication: 'false',
    };
    return Object.entries(inputs).every(
      ([key, value]) =>
        key === 'mode' ||
        key === 'vercel_weekly' ||
        (Object.hasOwn(defaults, key) && defaults[key] === value),
    );
  } catch {
    return false;
  }
}

export async function collectionRequest(env, registry, readEvent = readFile) {
  const mode = env.COLLECTION_MODE || 'collect-and-publish';
  const venueId = env.COLLECTION_VENUE || '';
  if (!['collect-and-publish', 'verify-state'].includes(mode)) throw Error('Invalid mode');
  if (mode !== 'collect-and-publish' && venueId)
    throw Error('Venue selection requires collection mode');
  const providers = registry.providers.filter((p) => p.venueId === venueId);
  if (venueId && (retiredVenueIds.has(venueId) || !providers.some((p) => p.state === 'enabled')))
    throw Error('Unknown or disabled venue ID');
  const request = { venueIds: venueId ? [venueId] : [] };
  if (env.GITHUB_EVENT_NAME !== 'workflow_dispatch') {
    if (env.COLLECTION_TRANSIENT_RETRY_FOR) throw Error('Invalid transient retry scope');
    return request;
  }

  // Read the runner-owned payload, not an Actions env expression or argv: the
  // Actions step header would print arbitrary dispatch text in an env block.
  let inputs;
  try {
    inputs = JSON.parse(await readEvent(env.GITHUB_EVENT_PATH, 'utf8')).inputs;
    if (!inputs || typeof inputs !== 'object' || Array.isArray(inputs)) throw Error();
  } catch {
    throw Error('Invalid dispatch payload');
  }
  const { baseline_fingerprint: fingerprint = '', baseline_note: note = '' } = inputs;
  const retryFor = env.COLLECTION_TRANSIENT_RETRY_FOR || '';
  if (retryFor || inputs.transient_retry_for) {
    if (
      !retryFor ||
      inputs.transient_retry_for !== retryFor ||
      env.GITHUB_RUN_ATTEMPT !== '1' ||
      env.GITHUB_ACTOR !== 'github-actions[bot]' ||
      env.GITHUB_REF !== 'refs/heads/main' ||
      mode !== 'collect-and-publish' ||
      inputs.mode !== mode ||
      !venueId ||
      inputs.venue !== venueId ||
      providers.length !== 1 ||
      providers[0].id !== retryFor ||
      providers[0].state !== 'enabled' ||
      !registry.venues.some((v) => v.id === venueId && v.state === 'enabled') ||
      inputs.defer_publication !== 'false' ||
      fingerprint !== '' ||
      note !== ''
    )
      throw Error('Invalid transient retry scope');
    return request;
  }
  if (fingerprint === '' && note === '') return request;
  if (
    env.GITHUB_REF !== 'refs/heads/main' ||
    mode !== 'collect-and-publish' ||
    inputs.mode !== mode ||
    !venueId ||
    inputs.venue !== venueId ||
    providers.length !== 1 ||
    !registry.venues.some((v) => v.id === venueId && v.state === 'enabled')
  )
    throw Error('Invalid baseline approval scope');
  const parsed = CollectRequestSchema.safeParse({
    ...request,
    baselineApproval: { providerId: providers[0].id, fingerprint, note },
  });
  if (!parsed.success) throw Error('Invalid baseline approval inputs');
  return parsed.data;
}

async function writeIncidentSummary(temp, summary) {
  const incidentDir = join(resolve(temp), 'collection-incidents');
  await mkdir(incidentDir, { mode: 0o700 });
  await writeFile(join(incidentDir, 'summary.json'), JSON.stringify(summary), { mode: 0o600 });
}

let failureContext;
async function isolationStop(phase, reason, providerId) {
  failureContext.failureCode = isolationFailure;
  failureContext.isolationFailure = {
    code: isolationFailure,
    phase,
    reason,
    ...(providerId ? { providerId } : {}),
  };
  failureContext.storageOrPublication = false;
  const message = `${isolationFailure}: ${phase} ${reason}${providerId ? ` (${providerId})` : ''}`;
  if (process.env.GITHUB_STEP_SUMMARY)
    await writeFile(process.env.GITHUB_STEP_SUMMARY, `\n### Collector stopped\n\n${message}\n`, {
      flag: 'a',
    }).catch(() => console.error('isolation-summary-write-failed'));
  return Error(message);
}

export async function runCollection({
  loadServices = defaultServices,
  createStore = privateStorage,
  registryRoot,
  offlineReplay,
} = {}) {
  // Opt-in OTLP export (WGB_TELEMETRY_ENABLED=true); absent/false keeps telemetry off.
  // Snapshot before any other work, as the CLI does. Only fixed diagnostic codes reach stderr.
  const telemetryConfiguration = telemetryFromEnvironment(process.env);
  const mode = process.env.COLLECTION_MODE || 'collect-and-publish';
  const venueId = process.env.COLLECTION_VENUE || '';
  // Disposable full-run qualification only. The CLI supplies neither capability.
  if (
    offlineReplay &&
    (loadServices === defaultServices ||
      createStore === privateStorage ||
      mode !== 'collect-and-publish' ||
      venueId)
  )
    throw Error('Offline replay requires injected services and store and full collection');
  const sourceCommit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const temp = process.env.RUNNER_TEMP;
  if (!temp) throw Error('Expected isolated Actions runner');
  const root = join(resolve(temp), 'collector-state');
  const output = join(resolve(temp), 'publication');
  // Even a single-venue write restores shared state and collects garbage against
  // up to five cold manifests. Read-only verification does neither GC nor writes.
  const budget = new TransferBudget(
    mode === 'collect-and-publish' ? objectPolicy.collectionReadBytes : 32 * 1024 ** 2,
  );
  // Loading services may stop at the pinned Docker image inspection before restore.
  failureContext = { output, mode, sourceCommit, budget, storageOrPublication: false };
  let services;
  try {
    services = await loadServices();
  } catch (error) {
    if (error instanceof GeneratedTransitionIsolationError)
      throw await isolationStop(error.phase, error.reason);
    throw error;
  }
  const validateMaster = (bytes, options) =>
    validateCheckpointMaster(bytes, { ...options, registry: services.registry });
  const request = await collectionRequest(process.env, services.registry);
  failureContext.storageOrPublication = true;
  const masterPath = join(root, 'data/master.json');
  // Keep the same owned session through checkpoint restore, publication and failure accounting.
  // No signal subscription: cancellation must not start another checkpoint write.
  const productionCi =
    process.env.GITHUB_ACTIONS === 'true' &&
    process.env.GITHUB_REF === 'refs/heads/main' &&
    ['schedule', 'workflow_dispatch'].includes(process.env.GITHUB_EVENT_NAME)
      ? {
          gitSha: process.env.GITHUB_SHA,
          runId: process.env.GITHUB_RUN_ID,
          attempt: process.env.GITHUB_RUN_ATTEMPT,
        }
      : undefined;
  return withCliTelemetry(
    {
      // Explicit allowlist: no optional paid classification or repair capabilities.
      services: {
        registry: services.registry,
        adapters: services.adapters,
        clock: services.clock,
        retiredVenueIds,
        providerRuntimeFailures: services.providerRuntimeFailures,
        paths: {
          masterPath,
          reportDirectory: join(root, 'data/runs'),
          captureDirectory: join(root, '.local/event-collector/captures'),
          ledgerDirectory: join(root, '.local/event-collector/budget-ledgers'),
        },
      },
      create: () =>
        createOtlpSession(
          telemetryConfiguration,
          services.registry.providers
            .filter((p) => !retiredVenueIds.has(p.venueId))
            .map((p) => p.id),
          process.env,
          productionCi,
        ),
      stderr: (text) => process.stderr.write(text),
    },
    async (telemetryServices) => {
      let outcome = 'failed';
      try {
        const code = await runCheckpointedCollection({
          services,
          telemetryServices,
          createStore,
          validateMaster,
          registryRoot,
          request,
          mode,
          venueId,
          offlineReplay,
          sourceCommit,
          temp,
          root,
          output,
          budget,
          masterPath,
        });
        if (!code) outcome = 'success';
        return code;
      } finally {
        const { cacheHits, cacheBytes, blobBytes } = budget.summary();
        const usage = failureContext.store?.usage?.();
        emitSignal(
          telemetryServices.telemetry,
          { stage: 'checkpoint-transfer' },
          {
            outcome,
            ...(usage?.budgetExceeded ? { code: usage.budgetExceeded, error: 'storage' } : {}),
          },
          {
            cacheHits,
            cacheBytes,
            blobBytes,
            ...(usage
              ? {
                  r2ReadBytes: usage.readBytes,
                  r2WrittenBytes: usage.writtenBytes,
                  r2GetOperations: usage.operations.get,
                  r2HeadOperations: usage.operations.head,
                  r2PutOperations: usage.operations.put,
                  r2ListOperations: usage.operations.list,
                  r2DeleteOperations: usage.operations.delete,
                }
              : {}),
          },
        );
        if (usage) {
          const line = `R2 collection usage: ${JSON.stringify(usage)}`;
          console.log(line);
          if (process.env.GITHUB_STEP_SUMMARY)
            await writeFile(process.env.GITHUB_STEP_SUMMARY, `\n${line}\n`, { flag: 'a' }).catch(
              () => console.error('r2-usage-summary-write-failed'),
            );
        }
      }
    },
  );
}

async function runCheckpointedCollection({
  services,
  telemetryServices,
  createStore,
  validateMaster,
  registryRoot,
  request,
  mode,
  venueId,
  offlineReplay,
  sourceCommit,
  temp,
  root,
  output,
  budget,
  masterPath,
}) {
  const store = createStore();
  failureContext.store = store;
  const operationNow = services.clock();
  const checkpointReadBytes = {};
  async function measureReads(phase, operation) {
    const before = budget.receivedBytes;
    try {
      return await operation();
    } finally {
      checkpointReadBytes[phase] =
        (checkpointReadBytes[phase] ?? 0) + budget.receivedBytes - before;
    }
  }
  let base = await measureReads('authority', () => readLatestObjects(store, { budget }));
  if (!base)
    throw Error('Reviewed v2 storage migration required; no legacy archive restore attempted');
  const priorFiles = new Map(base.manifest.files.map((f) => [f.path, f.sha256]));
  const hasHistory = mode === 'collect-and-publish' && priorFiles.has(venueHealthPath);
  let master, registryAdoption, adoptedBytes;
  await measureReads('master', () =>
    restoreObjectPaths({
      store,
      root,
      latest: base,
      paths: ['data/master.json'],
      validateMaster: async (bytes) => {
        master = await parseCheckpointMaster(bytes);
        if (stableJson(master.registry) === stableJson(services.registry)) return;
        if (mode === 'collect-and-publish') {
          // Hosted code comes from admitted main. defaultServices authenticates the
          // installed graph against this same catalog before opening the store.
          registryAdoption = await reviewedRegistryChange(
            master.registry,
            services.registry,
            catalog,
            registryRoot,
          );
        }
        if (!registryAdoption) return validateMaster(bytes); // Existing registry mismatch error.
        const current = await parseCheckpointMaster(bytes, { writable: true });
        const registry = services.registry;
        adoptedBytes = Buffer.from(
          stableJson({
            ...current,
            revision: current.revision + 1,
            registry,
            venues: registry.venues,
            locations: registry.locations,
          }),
        );
        await validateMaster(adoptedBytes, { writable: true });
      },
      budget,
    }),
  );
  let checkpoint = base;
  const restore = (paths, phase) =>
    measureReads(phase, () =>
      restoreObjectPaths({
        store,
        root,
        latest: base,
        paths,
        validateMaster,
        budget,
        createRoot: false,
      }),
    );
  if (hasHistory) await restore([venueHealthPath], 'venueHealth');
  const reports = operationReportPaths(master, { mode, now: operationNow, venueId });
  if (reports.length)
    await restore(reports, mode === 'verify-state' ? 'verificationReports' : 'baselineReports');
  const restoredReports = new Set(reports);
  if (mode === 'collect-and-publish' && !priorFiles.has(reportCaptureIndexPath)) {
    const unindexed = pruneMaster(master, operationNow)
      .dependencies.requiredReportRunIds.map(reportPath)
      .filter((path) => priorFiles.has(path) && !restoredReports.has(path));
    if (unindexed.length) await restore(unindexed, 'retentionReports');
    for (const path of unindexed) restoredReports.add(path);
  }
  let result,
    garbageCollection,
    pilotGraphs = 0;
  let adoptionWrittenBytes = 0;
  function reportMasterSize(stage, value, fileBytes) {
    // Measure one row at a time to avoid a second full-master serialization.
    // Only fixed section names and byte counts leave the runner.
    const arrayBytes = (rows) =>
      rows.reduce((sum, row) => sum + Buffer.byteLength(JSON.stringify(row)), 0);
    console.log(
      'Checkpoint master size:',
      JSON.stringify({
        stage,
        fileBytes,
        sectionPayloadBytes: {
          occurrences: arrayBytes(value.occurrences),
          sourceOccurrences: arrayBytes(value.sourceOccurrences),
          revisions: arrayBytes(value.revisions),
          lifecycleObservations: arrayBytes(value.lifecycle.observations),
          lifecycleArchive: arrayBytes(value.lifecycle.archive),
          identity: Buffer.byteLength(JSON.stringify(value.identity)),
          runResults: value.runs.reduce((sum, run) => sum + arrayBytes(run.results), 0),
          runRegistries: value.runs.reduce(
            (sum, run) => sum + Buffer.byteLength(JSON.stringify(run.registry)),
            0,
          ),
          registry: Buffer.byteLength(JSON.stringify(value.registry)),
          upcomingCountReferences: arrayBytes(value.upcomingCountReferences ?? []),
        },
        runCount: value.runs.length,
      }),
    );
  }
  async function collectGarbage(latest, minimumBytes) {
    const receipt = await measureReads('garbageCollection', async () =>
      collectObjectGarbage({
        store,
        latest: latest ?? (await readLatestObjects(store, { budget })),
        budget,
        minimumBytes,
      }),
    );
    if (!receipt) return false;
    garbageCollection ??= { deletedObjects: 0, deletedBytes: 0 };
    garbageCollection.deletedObjects += receipt.deletedKeys.length;
    garbageCollection.deletedBytes += receipt.deletedBytes;
    return true;
  }
  // Enabled only after reviewed migration and bounded-retention activation.
  const reclaimHeadroom =
    process.env.STORAGE_RETENTION_ACTIVE === 'true' ? collectGarbage : undefined;
  if (mode === 'collect-and-publish') {
    const exitCode = await collectAndCheckpoint();
    if (exitCode !== undefined) return exitCode;
  }
  async function collectAndCheckpoint() {
    const restoredMasterBytes = base.manifest.files.find((f) => f.path === 'data/master.json').size;
    if (registryAdoption) {
      await writeFile(masterPath, adoptedBytes, { mode: 0o600 });
      const adopted = await saveObjectCheckpoint({
        store,
        root,
        base,
        sourceCommit,
        validateMaster,
        budget,
        reclaimHeadroom,
      });
      adoptionWrittenBytes = adopted.writtenBytes;
      failureContext.registryAdoption = registryAdoption;
      console.log('Registry adopted:', JSON.stringify(registryAdoption));
      try {
        telemetryServices.telemetry?.recordRegistryAdoption?.(registryAdoption);
      } catch {
        // Observer failure does not affect the committed checkpoint.
      }
      base = await readLatestObjects(store, { budget });
      if (base?.pointer.manifest.sha256 !== adopted.pointer.manifest.sha256)
        throw Error('Checkpoint changed after registry adoption');
    }
    reportMasterSize('restored', master, restoredMasterBytes);
    const historyPath = join(root, venueHealthPath);
    const priorHistory = hasHistory
      ? VenueHealthHistorySchema.parse(JSON.parse(await readFile(historyPath, 'utf8')))
      : { schemaVersion: 1, runs: [] };
    if (
      !request.venueIds.length &&
      process.env.GITHUB_ACTIONS === 'true' &&
      process.env.GITHUB_JOB === 'collect' &&
      process.env.GITHUB_REF === 'refs/heads/main' &&
      process.env.GITHUB_RUN_ATTEMPT === '1' &&
      (process.env.COLLECTION_WEEKLY === 'true' ||
        (process.env.GITHUB_EVENT_NAME === 'schedule' &&
          process.env.COLLECTION_SCHEDULE === weeklyCron))
    ) {
      try {
        telemetryServices.telemetry?.recordWeeklyStart?.();
      } catch {
        // An observer failure cannot prevent collection.
      }
    }
    failureContext.storageOrPublication = false;
    let reportRestoreError;
    const env = process.env;
    const workflowRun = Number(env.GITHUB_RUN_ID);
    const weeklyOrigin =
      !offlineReplay &&
      !venueId &&
      env.GITHUB_ACTIONS === 'true' &&
      env.GITHUB_JOB === 'collect' &&
      env.GITHUB_REF === 'refs/heads/main' &&
      env.GITHUB_SHA === sourceCommit &&
      env.COLLECTION_WEEKLY === 'true' &&
      env.GITHUB_RUN_ATTEMPT === '1' &&
      !env.COLLECTION_TRANSIENT_RETRY_FOR &&
      env.COLLECTION_DEFER_PUBLICATION !== 'true' &&
      /^[1-9]\d*$/.test(env.GITHUB_RUN_ID ?? '') &&
      Number.isSafeInteger(workflowRun) &&
      (await weeklyTrigger(env));
    const pilot =
      weeklyOrigin &&
      reclaimHeadroom &&
      env.COLLECTION_FAILED_REPLAY_SLOT === '2027-01-06' &&
      Date.now() >= replaySlotStart &&
      Date.now() < replaySlotEnd
        ? {
            workflowRun,
            installed: new Set(catalog.filter(({ active }) => active).map((p) => p.providerId)),
          }
        : null;
    result = await collect(
      {
        ...request,
        from: berlinDate(operationNow),
        sourceMaxRequests: 12000,
        sourceRunTimeoutMs: 900000,
      },
      {
        ...telemetryServices,
        ...((offlineReplay || pilot) && { captureReplayInputs: true }),
        async restoreReport(runId) {
          const path = reportPath(runId);
          if (!priorFiles.has(path) || restoredReports.has(path)) return;
          try {
            await restore([path], 'baselineReports');
            restoredReports.add(path);
          } catch (error) {
            reportRestoreError ??= error;
            throw error;
          }
        },
      },
    );
    if (result.collection && weeklyStatusTrigger(process.env)) {
      try {
        const { registry, results } = result.collection;
        const lastAccepted = latestAcceptedByProvider([...master.runs, result.collection]);
        const venues = venueStatusRows(
          registry,
          results,
          (p) => lastAccepted.get(p.providerId),
          (p) => (p.disposition === 'accepted' ? eventRowCounts(p.sources).accepted : 0),
        );
        await writeFile(join(temp, weeklyVenueProjectionFile), JSON.stringify(venues), {
          mode: 0o600,
        });
      } catch {
        console.error('weekly-status-projection-failed');
      }
    }
    if (reportRestoreError) {
      failureContext.storageOrPublication = true;
      throw reportRestoreError;
    }
    // A strict writer can refuse the restored master before collection performs any I/O.
    if (result.diagnostics.some((diagnostic) => diagnostic.code === unknownMetadata))
      failureContext.failureCode = unknownMetadata;
    const isolationDiagnostic = result.diagnostics.find(({ code }) => code === isolationFailure);
    if (isolationDiagnostic)
      throw await isolationStop(
        isolationDiagnostic.isolationPhase,
        isolationDiagnostic.isolationReason,
        isolationDiagnostic.providerId,
      );
    const refusal = 'baseline-approval-not-applied';
    if (
      request.baselineApproval &&
      result.diagnostics.some((diagnostic) => diagnostic.code === refusal)
    ) {
      console.error(
        `${refusal}: Baseline approval refused. ${registryAdoption ? 'No collection checkpoint or public snapshot written.' : 'Checkpoint and public snapshot unchanged.'}`,
      );
      if (process.env.GITHUB_OUTPUT)
        await writeFile(process.env.GITHUB_OUTPUT, `publish=false\nfailure-code=${refusal}\n`, {
          flag: 'a',
        });
      const fingerprint = result.replacementBaselineFingerprint;
      if (fingerprint) {
        try {
          await writeIncidentSummary(temp, {
            schemaVersion: 1,
            baselineApprovalRefusal: {
              providerId: request.baselineApproval.providerId,
              venueId,
              fingerprint,
            },
          });
        } catch {
          console.error('incident-summary-write-failed');
        }
      }
      if (registryAdoption) await writeTransferFailure(failureContext);
      return 1;
    }
    if (
      !result.committed ||
      result.commitOutcome !== 'committed' ||
      !result.master ||
      !result.collection ||
      result.exitCode === 1
    )
      throw Error('Collector commit not proven; public snapshot preserved');
    // Persist first, including a committed all-source failure report. Publication
    // below remains a distinct operation and cannot undo cloud evidence.
    failureContext.storageOrPublication = true;
    const currentHealth = venueHealthRun(result.collection, result.sourceRedirects);
    const history = appendVenueHealth(
      priorHistory,
      currentHealth,
      result.master.registry,
      checkpointFileLimit(venueHealthPath),
    );
    await writeFile(historyPath, JSON.stringify(history) + '\n', { mode: 0o600 });
    reportMasterSize('collected', result.master, (await stat(masterPath)).size);
    if (priorFiles.has(reportCaptureIndexPath))
      await restore([reportCaptureIndexPath], 'reportCaptureIndex');
    // Retention may unlink native bodies that the ordinary report never references.
    const seal = offlineReplay?.sealFailedReplayInputs ?? (pilot && sealFailedReplayInputs);
    const sealed =
      seal && (!pilot || Date.now() < replaySlotEnd)
        ? await seal(result, telemetryServices.paths.captureDirectory, sourceCommit, pilot)
        : null;
    const retained = await retainOperationalState({
      root,
      master: result.master,
      now: services.clock(),
      priorPaths: [...priorFiles.keys()],
      priorFiles,
      restoreMissing: (paths) => restore(paths, 'retentionReports'),
    });
    let retainedMasterSha256;
    {
      // The collector writer has closed. Change only the encoding of its validated
      // master in hosted staging; checkpoint inventory still hashes the actual file.
      const bytes = JSON.stringify(retained.master) + '\n';
      await writeFile(masterPath, bytes, { mode: 0o600 });
      retainedMasterSha256 = sha256(bytes);
      reportMasterSize('retained', retained.master, Buffer.byteLength(bytes));
    }
    result.retention = {
      removedEvents: retained.summary.removed.occurrenceIds.length,
      unknownDates: retained.summary.retainedUnknownOccurrenceIds.length,
      expiredDependencies: retained.summary.retainedExpiredDependencyIds.length,
      compactedRevisions: retained.summary.compactedRevisionCount,
    };
    const maySkip =
      venueId &&
      !registryAdoption &&
      !request.baselineApproval &&
      !process.env.COLLECTION_TRANSIENT_RETRY_FOR &&
      !result.summary.accountingPending &&
      !result.summary.identityReviews;
    const save = {
      store,
      root,
      base,
      sourceCommit,
      validateMaster,
      removePaths: retained.removePaths,
      budget,
      reclaimHeadroom,
      indexRecovery: Boolean(reclaimHeadroom),
    };
    const saveReplay =
      offlineReplay?.saveOfflineReplayCheckpoint ??
      (pilot && sealed && Date.now() < replaySlotEnd && saveOfflineReplayCheckpoint);
    const saved = saveReplay
      ? await saveReplay({
          ...save,
          scratch: temp,
          now: new Date().toISOString(),
          sealed,
        })
      : await saveObjectCheckpoint({
          ...save,
          provesNoChange: maySkip
            ? (local) =>
                provesRecollectNoChange({
                  root,
                  base,
                  before: master,
                  after: retained.master,
                  retainedMasterSha256,
                  current: result.collection,
                  local,
                })
            : undefined,
        });
    checkpoint = { ...saved };
    if (pilot) {
      pilotGraphs = saved.replayGraphs ?? 0;
      console.log(
        'Failed replay pilot:',
        JSON.stringify({
          sealed: sealed?.binding?.graphs.length ?? 0,
          retained: pilotGraphs,
          fallback: saved.replayFallback ?? false,
        }),
      );
    }
    if (!saved.skippedBytes) master = retained.master;
    const { drops, deltas } = compareFieldPresence(currentHealth, priorHistory.runs);
    try {
      telemetryServices.telemetry?.recordVenueHealth?.(
        currentHealth,
        priorHistory.runs,
        new Map(
          result.collection.results.map((p) => {
            const { listed, dropped } = eventRowCounts(p.sources);
            return [
              p.providerId,
              {
                // No rows from a rejected provider is not proof that zero rows were dropped.
                droppedRows: listed || p.disposition === 'accepted' ? dropped.length : undefined,
                presenceDeltas: deltas.get(p.providerId),
              },
            ];
          }),
        ),
      );
    } catch {
      // A telemetry observer cannot prevent checkpointing or publication.
    }
    if (process.env.GITHUB_STEP_SUMMARY) {
      try {
        await writeFile(
          process.env.GITHUB_STEP_SUMMARY,
          eventRowsMarkdown(result.collection, services.registry) + venueHealthMarkdown(history),
          { flag: 'a' },
        );
      } catch {
        console.error('venue-health-summary-write-failed');
      }
    }
    try {
      if (reclaimHeadroom && !saved.skippedBytes) await collectGarbage();
    } finally {
      if (
        process.env.GITHUB_REF === 'refs/heads/main' &&
        ['schedule', 'workflow_dispatch'].includes(process.env.GITHUB_EVENT_NAME)
      ) {
        let dossierKeys;
        if (process.env.COLLECTION_PRIVATE_DOSSIERS === 'true') {
          try {
            dossierKeys = await measureReads('failureDossiers', () =>
              writeFailureDossiers({
                root,
                directory: join(resolve(temp), 'collection-dossiers'),
                collection: result.collection,
                history,
                master,
                checkpoint,
                store,
                budget,
                validateMaster,
                failedRequests: result.failedRequests,
              }),
            );
          } catch {
            console.error('failure-dossier-write-failed');
            emitSignal(
              telemetryServices.telemetry,
              { stage: 'report', runId: result.runId },
              { outcome: 'failed', error: 'storage', code: 'failure-dossier-write-failed' },
              { failureDossierWriteFailures: 1 },
            );
          }
        }
        try {
          await writeIncidentSummary(temp, {
            ...incidentSummary(
              result.collection,
              services.registry,
              dossierKeys,
              drops,
              undefined,
              result.failedRequests,
            ),
            ...(weeklyOrigin && { collectorRunId: result.runId }),
          });
        } catch {
          console.error('incident-summary-write-failed');
        }
      }
    }
  }
  const run = latestCollectionRun(master);
  const summary = {
    schemaVersion: 1,
    mode,
    sourceCommit,
    checkpointId: checkpoint.manifest.checkpointId,
    checkpointSequence: checkpoint.manifest.sequence,
    // The pilot pin must come from authenticated private checkpoint state.
    ...(!pilotGraphs && { checkpoint: checkpoint.pointer.manifest }),
    masterRevision: master.revision,
    masterSha256: checkpoint.skippedBytes
      ? checkpoint.manifest.files.find((f) => f.path === 'data/master.json').sha256
      : sha256(await readFile(masterPath)),
    runId: run?.runId ?? null,
    paidModelCalls: 0,
    ...(registryAdoption ? { registryAdoption } : {}),
    ...(result?.retention ? { retention: result.retention } : {}),
    ...(garbageCollection ? { garbageCollection } : {}),
    ...(result
      ? {
          checkpointAddedBytes: checkpoint.addedBytes,
          checkpointWrittenBytes: adoptionWrittenBytes + checkpoint.writtenBytes,
          checkpointSkippedBytes: checkpoint.skippedBytes,
          ...(checkpoint.skippedBytes ? { attemptedRunId: result.runId } : {}),
          collection: result.summary,
          failedProviders: result.collection.results
            .filter((p) => p.disposition !== 'accepted')
            .map((p) => ({ providerId: p.providerId, codes: safeDiagnosticCodes(p.reasons) })),
          isolationRejections: result.diagnostics
            .filter(({ code }) => code.startsWith('generated-transition-venue-rejected-'))
            .map(({ providerId, isolationPhase: phase, isolationReason: reason }) => ({
              providerId,
              phase,
              reason,
            })),
        }
      : {}),
  };
  await mkdir(output, { mode: 0o700 });
  async function finish(status) {
    const storageUsage = store.usage?.();
    if (storageUsage?.budgetExceeded) throw Error(storageUsage.budgetExceeded);
    // Scheduled collection only, after checkpoint save and outside public provenance.
    if (
      result &&
      !venueId &&
      process.env.GITHUB_REF === 'refs/heads/main' &&
      (process.env.GITHUB_EVENT_NAME === 'schedule' || process.env.COLLECTION_WEEKLY === 'true')
    ) {
      summary.scalarUpcomingCountReferences = (master.upcomingCountReferences ?? []).filter(
        (ref) => typeof ref.counts === 'number',
      ).length;
    }
    summary.status = status;
    summary.transfer = budget.summary();
    summary.checkpointReadBytes = {
      ...checkpointReadBytes,
      other:
        budget.receivedBytes - Object.values(checkpointReadBytes).reduce((sum, n) => sum + n, 0),
    };
    if (storageUsage) summary.r2 = storageUsage;
    // Only enrich the runner summary after all public provenance has been built.
    if (summary.isolationRejections && result?.isolationSourceTimings)
      summary.isolationRejections = summary.isolationRejections.map((rejection) => {
        const sourceTiming = result.isolationSourceTimings.get(rejection.providerId);
        return sourceTiming ? { ...rejection, sourceTiming } : rejection;
      });
    await writeFile(join(output, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', {
      mode: 0o600,
    });
    console.log(JSON.stringify(summary));
    if (process.env.GITHUB_STEP_SUMMARY)
      await writeFile(
        process.env.GITHUB_STEP_SUMMARY,
        `### Collector: ${status}\n\n\`\`\`json\n${JSON.stringify(summary, null, 2)}\n\`\`\`\n`,
        { flag: 'a' },
      );
    if (process.env.GITHUB_OUTPUT)
      await writeFile(process.env.GITHUB_OUTPUT, `publish=${status === 'candidate'}\n`, {
        flag: 'a',
      });
  }
  if (mode === 'verify-state') {
    if (run) {
      const collection = await readDetailedCollection(join(root, 'data/runs'), run.runId);
      const bytes = await readFile(join(root, 'data/runs', sha256(run.runId) + '.json'));
      summary.lastCollectionDiagnostics = {
        reportSha256: sha256(bytes),
        ...sourceDiagnostics(collection),
      };
      const comparisons = [];
      for (const provider of collection.results.filter((p) => p.disposition !== 'accepted'))
        for (const source of provider.sources) {
          if (!source.diagnostics.some((d) => d.code === 'critical-field-loss-review')) continue;
          const priorRun = [...master.runs]
            .reverse()
            .find(
              (r) =>
                r.runId !== collection.runId &&
                r.results.some(
                  (p) =>
                    p.providerId === provider.providerId &&
                    p.disposition === 'accepted' &&
                    p.sources.some(
                      (s) =>
                        s.sourceId === source.sourceId &&
                        stableJson(s.requestedScope) === stableJson(source.requestedScope),
                    ),
                ),
            );
          if (!priorRun) throw Error('Missing scoped diagnostic baseline');
          const priorCollection = await readDetailedCollection(
            join(root, 'data/runs'),
            priorRun.runId,
          );
          if (stableJson(summarizeRun(priorCollection)) !== stableJson(priorRun))
            throw Error('Diagnostic baseline summary mismatch');
          const baseline = priorCollection.results
            .find((p) => p.providerId === provider.providerId && p.disposition === 'accepted')
            ?.sources.find(
              (s) =>
                s.sourceId === source.sourceId &&
                stableJson(s.requestedScope) === stableJson(source.requestedScope),
            );
          if (!baseline || baseline.adapterVersion !== source.adapterVersion)
            throw Error('Diagnostic baseline version mismatch');
          const priorBytes = await readFile(
            join(root, 'data/runs', sha256(priorRun.runId) + '.json'),
          );
          comparisons.push({
            sourceId: source.sourceId,
            baselineReportSha256: sha256(priorBytes),
            ...criticalLossProjection(source, baseline),
          });
        }
      summary.lastCollectionDiagnostics.criticalFieldComparisons = comparisons;
    }
    return finish('verified');
  }
  const retryFor = process.env.COLLECTION_TRANSIENT_RETRY_FOR;
  if (
    retryFor &&
    (!run ||
      run.runId !== result.runId ||
      run.results.length !== 1 ||
      run.results[0].providerId !== retryFor)
  ) {
    throw Error('Checkpointed retry result does not match the requested provider');
  }
  // Only an accepted, authenticated scoped retry may publish the full master.
  // Ad hoc venue runs, approvals and old checkpoints are not publications.
  if (
    (venueId && (!retryFor || run.results[0].disposition !== 'accepted')) ||
    process.env.COLLECTION_DEFER_PUBLICATION === 'true'
  )
    return finish('publication-not-required');
  if (run?.runId !== result.runId) throw Error('Publication requires the current committed run');
  if (!run.results.some((p) => p.disposition === 'accepted')) throw new PublicationGuardFailed();
  const now = new Date().toISOString();
  const pointer = await readPublicationPointer(store);
  const baseline = pointer ? null : await committedPublication();
  const prior = pointer ? await readSnapshotPublication(store, pointer) : baseline;
  const priorBytes = prior.bytes;
  summary.publicationBaselineBlobBytes = pointer
    ? priorBytes.length + prior.provenanceBytes.length
    : 0;
  const previous = PublicSnapshotSchema.parse(JSON.parse(priorBytes));
  let fresh, snapshot, retained;
  try {
    fresh = exportPublicSnapshot(master, { now, retiredVenueIds });
    ({ snapshot, retained } = composePublication({
      fresh,
      previous,
      collectedAt: run.finishedAt,
      now,
    }));
  } catch (error) {
    if (error?.name === 'ZodError') throw new PublicationGuardFailed();
    throw error;
  }
  const enabledVenues = new Set(
    services.registry.venues
      .filter((v) => v.state === 'enabled' && !retiredVenueIds.has(v.id))
      .map((v) => v.id),
  );
  const enabled = services.registry.providers.filter(
    (p) => p.state === 'enabled' && enabledVenues.has(p.venueId),
  );
  // For a retry, checkpoint history supplies the other providers' most
  // recent results. An older acceptance cannot mask a later rejection.
  const latest = new Map(
    (retryFor ? master.runs.flatMap((r) => r.results) : run.results).map((p) => [
      p.providerId,
      p.disposition,
    ]),
  );
  guardPublication(
    snapshot,
    previous.events.length,
    enabled.filter((p) => latest.get(p.id) === 'accepted').length,
    enabled.length,
  );
  const bytes = Buffer.from(JSON.stringify(snapshot, null, 2) + '\n');
  const report = await readDetailedCollection(join(root, 'data/runs'), run.runId);
  const reportBytes = await readFile(join(root, 'data/runs', sha256(run.runId) + '.json'));
  if (report.runId !== run.runId) throw Error('Report identity mismatch');
  const provenance = {
    ...summary,
    sourceTicket: 'BLE-189',
    generatedAt: snapshot.generatedAt,
    reportSha256: sha256(reportBytes),
    freshExportSha256: sha256(JSON.stringify(fresh)),
    previousPublicationSha256: sha256(priorBytes),
    previousPublicationGeneratedAt: previous.generatedAt,
    retainedStaleEvents: retained,
    eventCount: snapshot.events.length,
    notices: snapshot.notices.length,
    coverageComplete: snapshot.coverage.filter((p) => p.selected && complete(p)).length,
    coverageTotal: snapshot.coverage.filter((p) => p.selected).length,
    sha256: sha256(bytes),
  };
  const provenanceBytes = Buffer.from(JSON.stringify(provenance, null, 2) + '\n');
  summary.publicationKey = await publishSnapshot(store, pointer, bytes, provenanceBytes, baseline);
  Object.assign(summary, {
    eventCount: provenance.eventCount,
    retainedStaleEvents: retained,
    coverageComplete: provenance.coverageComplete,
    coverageTotal: provenance.coverageTotal,
  });
  await finish('candidate');
}
if (import.meta.main)
  runCollection()
    .then((code) => {
      if (code) process.exitCode = code;
    })
    .catch(async (error) => {
      if (failureContext) {
        console.error('Checkpoint transfer:', JSON.stringify(failureContext.budget.summary()));
        try {
          await writeTransferFailure({
            ...failureContext,
            maintenanceFence: error.maintenanceFence,
            r2: failureContext.store?.usage?.(),
          });
        } catch {
          /* Preserve failure without leaking SDK errors. */
        }
        const newerState =
          (process.env.GITHUB_EVENT_NAME === 'schedule' ||
            process.env.COLLECTION_WEEKLY === 'true') &&
          process.env.GITHUB_REF === 'refs/heads/main' &&
          (failureContext.failureCode === unknownMetadata ||
            error instanceof CheckpointUnknownMetadata ||
            error?.cause instanceof CheckpointUnknownMetadata);
        if (newerState)
          console.error(
            `${unknownMetadata}: State was written by newer code; roll forward to a compatible collector.`,
          );
        if (failureContext.failureCode === isolationFailure)
          console.error(
            `${isolationFailure}: ${failureContext.registryAdoption ? 'No collection checkpoint or public snapshot written.' : 'Checkpoint and public snapshot unchanged.'}`,
          );
        if ((newerState || failureContext.storageOrPublication) && process.env.GITHUB_OUTPUT) {
          const code =
            error instanceof PublicationGuardFailed
              ? error.message
              : newerState
                ? unknownMetadata
                : '';
          const signal = `storage-or-publication-failed=true\n${code ? `failure-code=${code}\n` : ''}`;
          try {
            await writeFile(process.env.GITHUB_OUTPUT, signal, { flag: 'a' });
          } catch {
            /* A missing attestation is not proof of storage/publication failure. */
          }
        }
      }
      if (
        weeklyStatusTrigger(process.env) &&
        failureContext?.failureCode === isolationFailure &&
        process.env.GITHUB_OUTPUT
      )
        await writeFile(process.env.GITHUB_OUTPUT, `weekly-stop-code=${isolationFailure}\n`, {
          flag: 'a',
        }).catch(() => {});
      // Our own guards throw short fixed sentences; print those so a stop is diagnosable
      // from the log. Anything else (SDK or network errors) prints only its class name.
      const message = typeof error?.message === 'string' ? error.message : '';
      const reason =
        error instanceof CheckpointInventoryError ||
        failureContext?.failureCode === isolationFailure ||
        (/^[A-Za-z][A-Za-z0-9 ;:,.'()_-]{0,159}$/.test(message) &&
          !/https?:|token|bearer|secret/i.test(message))
          ? message
          : (error?.constructor?.name ?? 'UnknownError');
      console.error(`Stop reason: ${reason}`);
      console.error(
        'Collection/publication stopped. Current public release retained. Inspect authenticated private checkpoint and run evidence; no automatic reset or repair.',
      );
      process.exitCode = 1;
    });
