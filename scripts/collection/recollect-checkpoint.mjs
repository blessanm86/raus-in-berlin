import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { DetailedReportSchema } from '../../apps/event-collector/dist/collector/report.js';
import { stableJson, summarizeRun } from '../../apps/event-collector/dist/storage/master.js';
import { reportCaptureIndexPath, sha256, venueHealthPath } from '../checkpoints/store.mjs';
import { berlinDate, reportPath } from './object-paths.mjs';

const masterPath = 'data/master.json';
const captureRoot = '.local/event-collector/captures';
const equal = (a, b) => stableJson(a) === stableJson(b);

// Keep capture hashes, URLs and locators. Only rebind a reference from this
// run; an added copy of the same historical reference carries no new evidence.
function rebindEvidence(value, from, to) {
  if (Array.isArray(value)) {
    const original = new Set(value.filter((v) => v?.runId === to).map(stableJson));
    return value.flatMap((v) => {
      const next = rebindEvidence(v, from, to);
      return v?.captureHash && v.runId === from && original.has(stableJson(next)) ? [] : [next];
    });
  }
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      key,
      key === 'runId' && child === from && value.captureHash ? to : rebindEvidence(child, from, to),
    ]),
  );
}

// The adapter's observation clocks and run ID are invocation metadata. The
// reconciled record's identity, first-seen clock and lifecycle are checked separately.
function providerInventory(provider) {
  const { runId, startedAt, finishedAt, sources, ...rest } = provider;
  return rebindEvidence(
    {
      ...rest,
      sources: sources.map(({ runId, startedAt, finishedAt, observations, ...source }) => ({
        ...source,
        observations: observations.map(
          ({ firstSeenAt, lastSeenAt, lastConfirmedAt, lastConfirmedRunId, ...observation }) =>
            observation,
        ),
      })),
    },
    runId,
    null,
  );
}

function sameMaster(before, after, prior, current) {
  if (after.runs.at(-1)?.runId !== current.runId) return false;
  const inRun = (value, run) => value && run.startedAt <= value && value <= run.finishedAt;
  const refresh = (row, previous, fields) => ({
    ...row,
    ...Object.fromEntries(
      fields.map((key) => [
        key,
        inRun(row[key], current) && inRun(previous?.[key], prior) ? previous[key] : row[key],
      ]),
    ),
  });
  const bindRun = (id) => (id === current.runId ? prior.runId : id);
  return equal(before, {
    ...after,
    revision: before.revision,
    runs: after.runs.slice(0, -1),
    sourceOccurrences: after.sourceOccurrences.map((row, index) =>
      refresh(
        {
          ...rebindEvidence(row, current.runId, prior.runId),
          lastConfirmedRunId: bindRun(row.lastConfirmedRunId),
        },
        before.sourceOccurrences[index],
        ['lastSeenAt', 'lastConfirmedAt'],
      ),
    ),
    occurrences: after.occurrences.map((row, index) => ({
      ...rebindEvidence(row, current.runId, prior.runId),
      freshness: refresh(row.freshness, before.occurrences[index]?.freshness, [
        'lastConfirmedAt',
        'lastAttemptAt',
      ]),
    })),
    lifecycle: {
      ...after.lifecycle,
      observations: after.lifecycle.observations.map((row, index) =>
        refresh(row, before.lifecycle.observations[index], ['lastCheckedAt', 'lastAttemptAt']),
      ),
    },
    ...(after.upcomingCountReferences && {
      upcomingCountReferences: after.upcomingCountReferences.map((row) => ({
        ...row,
        runId: bindRun(row.runId),
      })),
    }),
  });
}

/** Prove a repeat against the saved master and its authenticated detailed report. */
export async function provesRecollectNoChange({
  root,
  base,
  before,
  after,
  retainedMasterSha256,
  current,
  local,
}) {
  const targets = new Set(current.results.map((row) => row.providerId));
  if (!targets.size || current.results.some((row) => row.disposition !== 'accepted')) return false;
  // Never step over a newer failed attempt or widen the previously proven scope.
  const prior = before.runs.findLast((run) => run.results.some((p) => targets.has(p.providerId)));
  if (!prior || berlinDate(prior.startedAt) !== berlinDate(current.startedAt)) return false;
  const oldFiles = new Map(base.manifest.files.map((f) => [f.path, f]));
  const newFiles = new Map(local.map((f) => [f.path, f]));
  const oldReportPath = reportPath(prior.runId);
  const newReportPath = reportPath(current.runId);
  if (
    !oldFiles.has(oldReportPath) ||
    !newFiles.has(newReportPath) ||
    retainedMasterSha256 !== newFiles.get(masterPath)?.sha256
  )
    return false;

  const readReport = async (path, files) => {
    const bytes = await readFile(join(root, path));
    if (sha256(bytes) !== files.get(path).sha256) return null;
    return DetailedReportSchema.parse(JSON.parse(bytes));
  };
  try {
    const old = await readReport(oldReportPath, oldFiles);
    const fresh = await readReport(newReportPath, newFiles);
    if (
      !old?.committed ||
      !equal(summarizeRun(old.collection), prior) ||
      !fresh?.committed ||
      !equal(fresh.collection, current) ||
      fresh.attempts.length ||
      fresh.retainedCandidates.length ||
      fresh.quarantinedIdentities.length ||
      fresh.rejectedCandidates.length ||
      fresh.reconciliationDiagnostics.length ||
      !equal(old.sourceRuntime, fresh.sourceRuntime) ||
      !fresh.diagnostics.every((row) => old.diagnostics.some((previous) => equal(row, previous))) ||
      !fresh.classifications.every((row) =>
        old.classifications.some((previous) => equal(row, previous)),
      ) ||
      !equal(
        old.sourceRedirects?.filter((r) => targets.has(r.providerId)) ?? [],
        fresh.sourceRedirects ?? [],
      )
    )
      return false;
    const previousResults = new Map(old.collection.results.map((p) => [p.providerId, p]));
    if (
      !current.results.every((row) => {
        const previous = previousResults.get(row.providerId);
        return (
          previous?.disposition === 'accepted' &&
          equal(providerInventory(previous), providerInventory(row))
        );
      })
    )
      return false;
    if (!sameMaster(before, after, prior, current)) return false;

    const runSidecars = `${captureRoot}/runs/${current.runId.slice(4)}/`;
    for (const file of local) {
      const saved = oldFiles.get(file.path);
      if (saved?.sha256 === file.sha256 && saved.size === file.size) continue;
      // Only artifacts intrinsic to recording this repeat may differ. New capture
      // bodies, ledgers, other run reports and any unrelated files must be saved.
      if ([masterPath, venueHealthPath, newReportPath, reportCaptureIndexPath].includes(file.path))
        continue;
      if (!file.path.startsWith(runSidecars) || dirname(file.path) !== runSidecars.slice(0, -1))
        return false;
      const {
        runId,
        sha256: captureHash,
        bytes,
      } = JSON.parse(await readFile(join(root, file.path)));
      const capture = oldFiles.get(`${captureRoot}/sha256/${captureHash}`);
      if (
        runId !== current.runId ||
        !capture ||
        capture.sha256 !== captureHash ||
        capture.size !== bytes
      )
        return false;
    }
    return true;
  } catch {
    // An absent, unreadable or unrecognized optional proof is a normal write.
    return false;
  }
}
