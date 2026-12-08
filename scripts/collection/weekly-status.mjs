import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  WeeklyStatusHistorySchema,
  WeeklyStatusRunSchema,
  weeklyStatusByteLimit,
  weeklyStatusFile,
  weeklyStatusRunLimit,
} from '../../packages/events/weekly-status.ts';
import { privateR2Store } from '../checkpoints/r2.mjs';

export const weeklyStatusKey = `public-status/v1/${weeklyStatusFile}`;
export const weeklyVenueProjectionFile = 'weekly-status-venues.json';

// The same gate feeds collect and the weekly heartbeat. Do not infer a weekly
// run from a full collector result (manual runs may produce the same report).
export function weeklyStatusTrigger(env) {
  if (
    env.GITHUB_REF !== 'refs/heads/main' ||
    env.GITHUB_RUN_ATTEMPT !== '1' ||
    env.COLLECTION_WEEKLY !== 'true' ||
    env.GITHUB_JOB !== 'collect'
  )
    return null;
  if (env.GITHUB_EVENT_NAME === 'workflow_dispatch') return 'vercel';
  if (env.GITHUB_EVENT_NAME === 'schedule' && env.COLLECTION_SCHEDULE === '0 8 * * 0')
    return 'github-fallback';
  return null;
}

export function latestAcceptedByProvider(runs, before = Infinity) {
  const accepted = new Map();
  for (const run of runs) {
    for (const { providerId, disposition, finishedAt } of run.results) {
      const time = Date.parse(finishedAt);
      if (
        disposition === 'accepted' &&
        time < before &&
        (!accepted.has(providerId) || time > Date.parse(accepted.get(providerId)))
      )
        accepted.set(providerId, finishedAt);
    }
  }
  return accepted;
}

export function venueStatusRows(registry, results, lastAccepted, acceptedCount) {
  const severity = ['healthy', 'not-collected', 'blocked', 'degraded', 'failed'];
  const providerVenues = new Map(registry.providers.map((p) => [p.id, p.venueId]));
  const names = new Map(registry.venues.map((v) => [v.id, v.name]));
  const rows = new Map();
  for (const result of results) {
    const venueId = providerVenues.get(result.providerId);
    const name = names.get(venueId);
    if (!name) continue;
    const row = rows.get(venueId) ?? {
      venueId,
      name,
      health: 'healthy',
      acceptedEventCount: 0,
      lastAcceptedAt: null,
    };
    if (severity.indexOf(result.health) > severity.indexOf(row.health)) row.health = result.health;
    const count = acceptedCount(result);
    row.acceptedEventCount =
      row.acceptedEventCount === null || count === null ? null : row.acceptedEventCount + count;
    const time = lastAccepted(result);
    if (time && (!row.lastAcceptedAt || Date.parse(time) > Date.parse(row.lastAcceptedAt)))
      row.lastAcceptedAt = time;
    rows.set(venueId, row);
  }
  return [...rows.values()].sort((a, b) => a.venueId.localeCompare(b.venueId));
}

export function weeklyRunRow({ runId, ...data }) {
  return WeeklyStatusRunSchema.parse({
    runId,
    actionsUrl: `https://github.com/blessanm86/raus-in-berlin/actions/runs/${runId}`,
    ...data,
  });
}

function decodeHistory(bytes) {
  if (bytes.length > weeklyStatusByteLimit) throw Error('Weekly status byte limit exceeded');
  return WeeklyStatusHistorySchema.parse(JSON.parse(bytes));
}

export async function updateWeeklyStatus(store, rows) {
  const prior = await store.get(weeklyStatusKey, weeklyStatusByteLimit);
  const runs = new Map(rows.map((row) => [row.runId, row]));
  if (prior) for (const row of decodeHistory(prior.bytes).runs) runs.set(row.runId, row);
  const history = WeeklyStatusHistorySchema.parse({
    schemaVersion: 1,
    runs: [...runs.values()]
      .sort(
        (a, b) =>
          Date.parse(b.startedAt) - Date.parse(a.startedAt) || b.runId.localeCompare(a.runId),
      )
      .slice(0, weeklyStatusRunLimit),
  });
  const bytes = Buffer.from(JSON.stringify(history));
  if (bytes.length > weeklyStatusByteLimit) throw Error('Weekly status byte limit exceeded');
  if (!prior?.bytes.equals(bytes)) await store.put(weeklyStatusKey, bytes, prior?.etag ?? null);
  return history;
}

export async function recordWeeklyStatus(store, env, venues, finishedAt) {
  const trigger = weeklyStatusTrigger(env);
  if (!trigger) return false;
  const published = env.WEEKLY_PUBLISHED === 'true';
  const guard = env.WEEKLY_FAILURE_CODE === 'publication-guard-failed';
  const failure = env.WEEKLY_COLLECT_OUTCOME === 'failure';
  const explicitlyStopped = [
    'master-unknown-metadata',
    'generated-transition-isolation-failed',
  ].includes(env.WEEKLY_FAILURE_CODE);
  const outcome = published
    ? 'published'
    : guard
      ? 'guard-stopped'
      : failure && !explicitlyStopped
        ? 'failed'
        : 'stopped';
  const stopCode = published
    ? null
    : guard || explicitlyStopped
      ? env.WEEKLY_FAILURE_CODE
      : failure
        ? 'collection-failed'
        : env.WEEKLY_COLLECT_OUTCOME === 'success'
          ? 'collection-not-published'
          : 'collection-not-started';
  await updateWeeklyStatus(store, [
    weeklyRunRow({
      runId: env.GITHUB_RUN_ID,
      trigger,
      startedAt: env.WEEKLY_STARTED_AT,
      finishedAt,
      outcome,
      stopCode,
      backfilled: false,
      venues,
    }),
  ]);
  return true;
}

export async function stageWeeklyStatus(store, directory) {
  const file = join(directory, weeklyStatusFile);
  try {
    const object = await store.get(weeklyStatusKey, weeklyStatusByteLimit);
    if (object) {
      await writeFile(file, JSON.stringify(decodeHistory(object.bytes)), { mode: 0o600 });
      return true;
    }
  } catch {
    // The optional status read is independent of the pointer-selected programme.
  }
  await rm(file, { force: true }).catch(() => {});
  return false;
}

if (import.meta.main) {
  try {
    const file = join(process.env.RUNNER_TEMP, weeklyVenueProjectionFile);
    const venues = await readFile(file, 'utf8')
      .then(JSON.parse)
      .catch(() => []);
    const store = privateR2Store({ limits: { get: 1, put: 1, list: 0, delete: 0 } });
    if (await recordWeeklyStatus(store, process.env, venues, new Date().toISOString()))
      console.log(`Weekly status recorded: ${JSON.stringify(store.usage())}`);
  } catch {
    console.error('weekly-status-write-failed');
    process.exitCode = 1;
  }
}
