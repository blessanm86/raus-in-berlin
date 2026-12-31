import assert from 'node:assert/strict';
import {
  providerIncident,
  readCollectionSummary,
  readIncidentRouting,
  readWorkflowSummary,
} from './incident-brief.mjs';
import { reportIncidentRoutes } from './incident-triage.mjs';
import { historicalWeeklyTrigger } from './weekly-collection.mjs';

const windowMs = 14 * 86_400_000;
const sha256 = /^[a-f0-9]{64}$/;
const validId = (id) => Number.isSafeInteger(id) && id > 0;
const key = ({ providerId, venueId }) => `${providerId}/${venueId}`;
const identity = (p) =>
  typeof p.adapterVersion === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(p.adapterVersion)
    ? `version:${p.adapterVersion}`
    : typeof p.providerDefinitionSha256 === 'string' && sha256.test(p.providerDefinitionSha256)
      ? `definition:${p.providerDefinitionSha256}`
      : null;

// A lead identifies one observation, never permission to spend. Ambiguity in
// one provider must not hide another provider's independently verified lead.
export function repairLeads({ queue, gaps, weekly }, reviewedProviders) {
  const leads = [];
  for (const { state, providerId, lastRejectedRun: run, issue } of queue) {
    if (
      state === 'parser-candidate' &&
      reviewedProviders.filter((id) => id === providerId).length === 1 &&
      queue.filter((row) => row.providerId === providerId).length === 1 &&
      weekly.some((row) => row.run === run) &&
      !gaps.some((gap) => gap.kind === 'collection' && gap.run >= run)
    )
      leads.push({ providerId, run, issue });
  }
  return leads;
}

export async function readRecoveryReport({ request, download, now = Date.now() }) {
  const since = new Date(now - windowMs).toISOString();
  const until = new Date(now).toISOString();
  const gaps = [];
  const listPath = 'actions/workflows/collector.yml/runs';
  const { workflow_runs: runs, total_count: count } = await request(
    `${listPath}?branch=main&created=${encodeURIComponent(`${since}..${until}`)}&per_page=100`,
  );
  assert(
    Array.isArray(runs) &&
      count === runs.length &&
      count <= 100 &&
      runs.every((run) => validId(run.id)) &&
      new Set(runs.map((run) => run.id)).size === count,
    'Incomplete or ambiguous collector run list',
  );
  const summaries = new Map();
  const summaryFor = async (id, attempt) => {
    const token = `${id}:${attempt}`;
    if (!summaries.has(token))
      summaries.set(token, readCollectionSummary(id, attempt, request, download));
    return summaries.get(token);
  };
  const collections = [];
  const unknownCollections = [];
  for (const run of runs) {
    if (['Collection retry sweep', 'Collector state operation'].includes(run.display_title))
      continue;
    // An unknown or later attempt may have changed the checkpoint. Bound it
    // conservatively by its Actions lifetime, or leave that side unbounded.
    const uncertain = [
      Date.parse(run.created_at) || -Infinity,
      (run.status === 'completed' && Date.parse(run.updated_at)) || Infinity,
    ];
    try {
      const summary = await summaryFor(run.id, 1);
      if (!summary.providers?.length) {
        // The losing weekly trigger has no artifact; distinguish it from missing evidence.
        const { jobs, total_count: total } = await request(
          `actions/runs/${run.id}/attempts/1/jobs?per_page=100`,
        );
        if (
          Array.isArray(jobs) &&
          total === jobs.length &&
          jobs.some(
            (job) =>
              job.name === 'collect' && job.run_id === run.id && job.conclusion === 'skipped',
          )
        )
          continue;
        throw Error();
      }
      const at = Date.parse(summary.meta.run_started_at);
      if (at < now - windowMs || at > now) throw Error();
      collections.push({
        ...summary,
        id: run.id,
        at,
        rerun: run.run_attempt !== 1,
        scope: summary.scope ?? (historicalWeeklyTrigger(summary.meta) ? 'weekly' : 'unknown'),
      });
      if (run.run_attempt !== 1) unknownCollections.push(uncertain);
    } catch {
      unknownCollections.push(uncertain);
      gaps.push({ kind: 'collection', run: run.id });
    }
  }
  collections.sort((a, b) => a.at - b.at || a.id - b.id);
  for (let i = 1; i < collections.length; i++) {
    const { at } = collections[i];
    if (at === collections[i - 1].at) unknownCollections.push([at, at]);
  }

  const weekly = [];
  const pending = new Map();
  const recovered = [];
  const scopedRecoveries = new Map();
  const acceptedSnapshots = new Map();
  function stagedBy(recovery, run) {
    recovery.release = 'snapshot-staged';
    recovery.publishingRun ??= run.id;
    const rows = acceptedSnapshots.get(run.publicationFingerprint) ?? [];
    rows.push({ recovery, at: run.at, publishingRun: run.id });
    acceptedSnapshots.set(run.publicationFingerprint, rows);
  }
  for (const run of collections) {
    const routes = new Map(
      reportIncidentRoutes(run.providers, 1).map((row) => [row.providerId, row]),
    );
    if (run.scope === 'weekly')
      weekly.push({
        run: run.id,
        accepted: run.providers.length - routes.size,
        rejected: routes.size,
      });
    if (['weekly', 'full', 'unknown'].includes(run.scope)) {
      const reported = new Set(run.providers.map((p) => p.providerId));
      for (const providerId of scopedRecoveries.keys())
        if (!reported.has(providerId)) scopedRecoveries.delete(providerId);
    }
    for (const p of run.providers) {
      const id = key(p);
      const previous = pending.get(id);
      const adapter = identity(p);
      const scoped = scopedRecoveries.get(p.providerId);
      if (scoped) {
        if (
          !p.accepted ||
          run.rerun ||
          !adapter ||
          adapter !== scoped.adapter ||
          p.venueId !== scoped.recovery.venueId ||
          run.at <= scoped.at ||
          unknownCollections.some(([start, end]) => start <= run.at && end >= scoped.at)
        )
          scopedRecoveries.delete(p.providerId);
        else {
          scoped.at = run.at;
          if (run.scope === 'weekly' && run.publicationFingerprint) stagedBy(scoped.recovery, run);
        }
      }
      if (!p.accepted) {
        pending.set(id, {
          p,
          run,
          route: routes.get(p.providerId),
          firstRejectedRun: previous?.firstRejectedRun ?? run.id,
        });
      } else if (previous && previous.run.at < run.at) {
        pending.delete(id);
        const sameAdapter = adapter !== null && adapter === identity(previous.p);
        const attribution = p.codes.includes('baseline-review-auto-accepted')
          ? 'automatic-baseline'
          : sameAdapter &&
              run.scope === 'network-retry' &&
              previous.route.classification === 'transient'
            ? 'network-retry'
            : sameAdapter && run.scope === 'weekly'
              ? 'weekly-acceptance'
              : 'unattributed';
        const recovery = {
          providerId: p.providerId,
          venueId: p.venueId,
          firstRejectedRun: previous.firstRejectedRun,
          lastRejectedRun: previous.run.id,
          acceptedRun: run.id,
          scope: run.scope,
          attribution,
          release: 'not-established',
        };
        recovered.push(recovery);
        if (run.publicationFingerprint) stagedBy(recovery, run);
        if (run.scope === 'scoped' && adapter && !run.rerun)
          scopedRecoveries.set(p.providerId, { recovery, adapter, at: run.at });
      }
    }
  }

  // Snapshot equality is required. A successful deploy of some other snapshot, a
  // scoped checkpoint, or a successful dispatch proves nothing about release.
  if (acceptedSnapshots.size) {
    try {
      const { artifacts, total_count: total } = await request(
        'actions/artifacts?name=live-programme-1&per_page=100',
      );
      assert(Array.isArray(artifacts) && total === artifacts.length && total <= 100);
      for (const artifact of artifacts.sort(
        (a, b) => Date.parse(a.created_at) - Date.parse(b.created_at),
      )) {
        const time = Date.parse(artifact.created_at);
        const run = artifact.workflow_run?.id;
        if (!validId(run) || artifact.expired !== false || !(time >= now - windowMs && time <= now))
          continue;
        try {
          const { meta, report } = await readWorkflowSummary(
            run,
            1,
            'web-main',
            'live-programme',
            request,
            download,
          );
          assert(
            ['push', 'workflow_dispatch'].includes(meta.event) &&
              report?.schemaVersion === 1 &&
              typeof report.publicationFingerprint === 'string' &&
              sha256.test(report.publicationFingerprint),
          );
          for (const { recovery, at, publishingRun } of acceptedSnapshots.get(
            report.publicationFingerprint,
          ) ?? []) {
            if (time < at || recovery.release === 'observed-live') continue;
            recovery.release = 'observed-live';
            recovery.publishingRun = publishingRun;
            recovery.releaseRun = run;
          }
        } catch {
          gaps.push({ kind: 'release', run });
        }
      }
    } catch {
      gaps.push({ kind: 'release-list' });
    }
  }

  const openIncidents = new Map();
  try {
    const open = await request('issues?state=open&labels=incident&per_page=100');
    assert(Array.isArray(open) && open.length < 100);
    for (const issue of open) {
      const pair = providerIncident(issue);
      if (!pair || issue.state !== 'open') continue;
      const id = key(pair);
      openIncidents.set(id, { ...pair, issue: openIncidents.has(id) ? null : issue.number });
    }
  } catch {
    gaps.push({ kind: 'open-issue-list' });
  }
  const queue = [];
  const routing = new Map();
  for (const { p, run, route, firstRejectedRun } of pending.values()) {
    let current;
    const issue = openIncidents.get(key(p))?.issue;
    if (issue && !run.rerun && ['transient', 'investigate-isolated'].includes(route.routeAtRun)) {
      if (!routing.has(run.id))
        routing.set(run.id, await readIncidentRouting(run.id, 1, request, download, summaryFor));
      current = routing.get(run.id).routes.find((r) => r.providerId === p.providerId)?.current;
    }
    const fresh =
      current?.issueState === 'open' &&
      current.issue === issue &&
      current.latestObservationVerified === true;
    const state =
      fresh && run.scope === 'weekly' && route.routeAtRun === 'transient'
        ? 'network-retry'
        : fresh &&
            run.collectorRunId &&
            route.routeAtRun === 'investigate-isolated' &&
            p.firstFailure?.sourceId &&
            p.firstFailure?.httpStatus === 200 &&
            identity(p)?.startsWith('version:')
          ? 'parser-candidate'
          : 'parked-evidence';
    queue.push({
      providerId: p.providerId,
      venueId: p.venueId,
      state,
      firstRejectedRun,
      lastRejectedRun: run.id,
      route: route.routeAtRun,
      ...(issue && { issue }),
    });
  }
  for (const [id, pair] of openIncidents)
    if (!pending.has(id))
      queue.push({ ...pair, state: 'parked-evidence', route: 'no-current-rejection' });
  queue.sort((a, b) => key(a).localeCompare(key(b), 'en'));
  gaps.sort((a, b) => a.kind.localeCompare(b.kind, 'en') || (a.run ?? 0) - (b.run ?? 0));
  return {
    schemaVersion: 1,
    since,
    until,
    repairAuthorized: false,
    candidateVerification: 'not-observed',
    weekly,
    queue,
    recovered,
    gaps,
  };
}

export function formatRecoveryReport({ since, until, weekly, queue, recovered, gaps }) {
  const base = 'https://github.com/blessanm86/raus-in-berlin';
  const runLink = (run) => (run ? `[${run}](${base}/actions/runs/${run}/attempts/1)` : '—');
  const summary = [
    '## 14-day collector recovery',
    '',
    `${since} to ${until}. ${weekly.length} weekly collections with verified summaries; ${queue.length} queued or parked; ${recovered.length} accepted after rejection (${recovered.filter((row) => row.release === 'observed-live').length} observed live); ${gaps.length} evidence gaps.`,
    'This report authorizes no repair. Independent candidate verification is not observed by this workflow.',
    '',
    ...(weekly.length
      ? [
          '| Weekly run | Accepted | Rejected |',
          '| --- | ---: | ---: |',
          ...weekly.map((row) => `| ${runLink(row.run)} | ${row.accepted} | ${row.rejected} |`),
          '',
        ]
      : ['No verified weekly collection in this window.', '']),
    ...(queue.length
      ? [
          '| Queue | State | Route at rejection | Latest rejection |',
          '| --- | --- | --- | --- |',
          ...queue.map(
            (row) =>
              `| ${row.providerId}${row.issue ? ` ([#${row.issue}](${base}/issues/${row.issue}))` : ''} | ${row.state} | ${row.route} | ${runLink(row.lastRejectedRun)} |`,
          ),
          '',
        ]
      : ['No queue entries in the available evidence.', '']),
    ...(recovered.length
      ? [
          '| Provider | Last rejection | Accepted | Scope / attribution | Publishing collection | Release |',
          '| --- | --- | --- | --- | --- | --- |',
          ...recovered.map(
            (row) =>
              `| ${row.providerId} | ${runLink(row.lastRejectedRun)} | ${runLink(row.acceptedRun)} | ${row.scope} / ${row.attribution} | ${runLink(row.publishingRun)} | ${row.release}${row.releaseRun ? ` ${runLink(row.releaseRun)}` : ''} |`,
          ),
          '',
        ]
      : ['No rejection-to-acceptance recorded in the available evidence.', '']),
    ...(gaps.length
      ? [
          'Evidence gaps: ' +
            gaps.map(({ kind, run }) => `${kind}${run ? ` ${runLink(run)}` : ''}`).join(', ') +
            '.',
          '',
        ]
      : []),
  ];
  return summary.join('\n') + '\n';
}
