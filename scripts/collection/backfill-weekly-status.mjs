import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { VenueHealthHistorySchema } from '../../apps/event-collector/dist/storage/venue-health.js';
import { weeklyStatusRunLimit } from '../../packages/events/weekly-status.ts';
import { parseCheckpointMaster } from '../checkpoints/cli.mjs';
import { readLatestObjects, restoreObjectPaths, TransferBudget } from '../checkpoints/objects.mjs';
import { privateR2Store } from '../checkpoints/r2.mjs';
import { venueHealthPath } from '../checkpoints/store.mjs';
import { readPublicationVersion } from './blob-publication.mjs';
import { berlinDate } from './object-paths.mjs';
import { berlinWeekStart, historicalWeeklyTrigger } from './weekly-collection.mjs';
import {
  latestAcceptedByProvider,
  updateWeeklyStatus,
  venueStatusRows,
  weeklyRunRow,
} from './weekly-status.mjs';

const mib = 1024 ** 2;
const action = (path) =>
  execFileSync(
    'gh',
    ['api', '--allow-escape-sequences', `repos/blessanm86/raus-in-berlin/actions/${path}`],
    { encoding: 'utf8', maxBuffer: 24 * mib, timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'] },
  );
const json = (path) => JSON.parse(action(path));

// A successful collector printed the internal report ID and immutable publication
// key after the pointer update. Parse only its structured final summary.
function publicationEvidence(log, run) {
  for (const line of log.split('\n')) {
    const start = line.indexOf('{"schemaVersion":1,"mode":"collect-and-publish",');
    if (start < 0) continue;
    try {
      const value = JSON.parse(line.slice(start));
      if (
        value.status === 'candidate' &&
        value.sourceCommit === run.head_sha &&
        /^run:[a-z0-9-]+$/.test(value.runId) &&
        /^[a-f0-9]{64}$/.test(value.publicationKey)
      )
        return value;
    } catch {
      /* Ignore unrelated or incomplete lines. */
    }
  }
}

export async function backfillWeeklyRows({ store, master, health, runs, jobsFor, logFor }) {
  const rows = [];
  const skipped = [];
  for (const run of runs) {
    const trigger = historicalWeeklyTrigger(run);
    if (!trigger || run.status !== 'completed') continue;
    const job = (await jobsFor(run.id)).find(
      (job) => job.name === 'collect' && job.run_id === run.id,
    );
    const step = job?.steps.find(
      (step) => step.name === 'Restore, collect and checkpoint before public export',
    );
    if (!['success', 'failure'].includes(step?.conclusion)) continue; // Includes skipped duplicates.
    const started = Date.parse(step.started_at);
    const finished = Date.parse(step.completed_at);
    if (!Number.isFinite(started) || !Number.isFinite(finished) || started > finished)
      throw Error('Invalid collection step timestamps');
    const log = await logFor(job.id);
    const evidence = publicationEvidence(log, run);
    // For a failed publication there is no summary carrying a report ID. The
    // collector lock makes a unique report entirely inside the actual collect
    // step attributable to this attempt. Require its matching health envelope.
    // Actions timestamps have whole-second precision; collector data has milliseconds.
    const inStepTime = (time) => Date.parse(time) >= started && Date.parse(time) < finished + 1000;
    const inStep = master.runs.filter((r) => inStepTime(r.startedAt) && inStepTime(r.finishedAt));
    const reportId = evidence?.runId ?? (inStep.length === 1 ? inStep[0].runId : null);
    const report = inStep.find((r) => r.runId === reportId);
    const healthRun = health.runs.find((r) => r.runId === reportId);
    const version = evidence && (await readPublicationVersion(store, evidence.publicationKey));
    if (
      version &&
      (JSON.parse(version.provenanceBytes).runId !== reportId ||
        !inStepTime(version.snapshot.generatedAt))
    )
      throw Error('Publication does not match collection');
    if (
      !version &&
      !(
        step.conclusion === 'failure' &&
        report &&
        healthRun &&
        report.finishedAt === healthRun.finishedAt
      )
    ) {
      skipped.push(String(run.id));
      continue;
    }

    const coverage = new Map(version?.snapshot.coverage.map((p) => [p.providerId, p]));
    const healthProviders = new Map(healthRun?.providers.map((p) => [p.providerId, p]));
    const reportProviders = new Map(report?.results.map((p) => [p.providerId, p]));
    const registry = version
      ? {
          venues: version.snapshot.venues,
          providers: version.snapshot.coverage.map((p) => ({
            id: p.providerId,
            venueId: p.venueId,
          })),
        }
      : report.registry;
    const results = report
      ? report.results
      : version.snapshot.coverage.filter((p) => inStepTime(p.lastAttemptAt));
    const lastAccepted = latestAcceptedByProvider(master.runs, finished + 1000);
    const venues = venueStatusRows(
      registry,
      results,
      (p) => {
        const published = coverage.get(p.providerId);
        return published ? published.lastAcceptedAt : lastAccepted.get(p.providerId);
      },
      (p) => {
        const row = healthProviders.get(p.providerId);
        if (row) return row.status === 'accepted' ? row.recordCount : 0;
        const summary = reportProviders.get(p.providerId);
        if (summary)
          return summary.disposition === 'accepted'
            ? summary.sources.reduce((sum, s) => sum + s.observationCount, 0)
            : 0;
        return null;
      },
    );
    const guard = /^\S+ Stop reason: publication-guard-failed\r?$/m.test(log);
    rows.push(
      weeklyRunRow({
        runId: String(run.id),
        trigger,
        startedAt: job.started_at,
        finishedAt: step.completed_at,
        outcome: version ? 'published' : guard ? 'guard-stopped' : 'failed',
        stopCode: version ? null : guard ? 'publication-guard-failed' : 'collection-failed',
        backfilled: true,
        venues,
      }),
    );
    // A skipped fallback is a candidate from the API, not one of the 52 runs.
    if (rows.length === weeklyStatusRunLimit) break;
  }
  return { rows, skipped };
}

async function backfill() {
  const store = privateR2Store({ limits: { get: 112, put: 1, list: 0, delete: 0 } });
  const budget = new TransferBudget(32 * mib);
  const latest = await readLatestObjects(store, { budget, diskCache: false });
  if (!latest) throw Error('Missing R2 checkpoint');
  const root = join(process.env.RUNNER_TEMP, 'weekly-status-backfill');
  const masterPath = 'data/master.json';
  let master;
  const hasHealth = latest.manifest.files.some((f) => f.path === venueHealthPath);
  await restoreObjectPaths({
    store,
    root,
    latest,
    budget,
    diskCache: false,
    paths: [masterPath, ...(hasHealth ? [venueHealthPath] : [])],
    validateMaster: async (bytes) => {
      master = await parseCheckpointMaster(bytes);
    },
  });
  const health = hasHealth
    ? VenueHealthHistorySchema.parse(JSON.parse(await readFile(join(root, venueHealthPath))))
    : { runs: [] };
  const since = new Date(Date.now() - weeklyStatusRunLimit * 7 * 86_400_000).toISOString();
  const runs = [];
  for (let page = 1; page <= 10; page++) {
    const query = new URLSearchParams({
      branch: 'main',
      created: `>=${since}`,
      per_page: '100',
      page: String(page),
    });
    const { workflow_runs: batch } = json(`workflows/collector.yml/runs?${query}`);
    runs.push(...batch.filter(historicalWeeklyTrigger));
    if (batch.length < 100) break;
  }
  // Allow no more than 128 MiB of publication bodies in addition to the
  // checkpoint budget. Version pairs are read sequentially across runs.
  let remaining = 128 * mib;
  const publishedStore = {
    async get(key, limit) {
      // Two immutable objects may be in flight; reserve both limits first.
      const reserved = Math.min(limit, remaining);
      remaining -= reserved;
      const object = await store.get(key, reserved);
      remaining += reserved - (object?.receivedBytes ?? 0);
      return object;
    },
  };
  const { rows, skipped } = await backfillWeeklyRows({
    store: publishedStore,
    master,
    health,
    runs,
    jobsFor: (id) => json(`runs/${id}/attempts/1/jobs?per_page=100`).jobs,
    logFor: (id) => {
      try {
        return action(`jobs/${id}/logs`);
      } catch (error) {
        if (/HTTP (404|410)\b/.test(error.stderr ?? '')) return '';
        throw error;
      }
    },
  });
  const history = await updateWeeklyStatus(store, rows);
  const seeded = history.runs.filter((r) => r.backfilled);
  console.log(
    JSON.stringify({
      backfilledRows: seeded.length,
      earliestWeek: seeded.length
        ? berlinDate(berlinWeekStart(Date.parse(seeded.at(-1).startedAt)))
        : null,
      unmatchedActionsRunIds: skipped,
      r2: store.usage(),
    }),
  );
}

if (import.meta.main) {
  try {
    await backfill();
  } catch {
    console.error('weekly-status-backfill-failed');
    process.exitCode = 1;
  }
}
