import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { classifyIncident, rowDropCode, triageLabels, validTraceId } from './incident-triage.mjs';
import { validIncidentFailure } from './incident-evidence.mjs';
import {
  berlinWeekStart,
  manualFullTitle,
  vercelWeeklyTitle,
  weeklyCron,
  weeklyWeekday,
} from './weekly-collection.mjs';

const label = 'incident';
const owned = (item) => item.user?.login === 'github-actions[bot]';
const ownedIssue = (issue) => !issue.pull_request && owned(issue);
const marker = (key) => `<!-- collector-incident:${key} -->\n`;
const count = (value) => Number.isSafeInteger(value) && value >= 0;
const token = (value, pattern) => typeof value === 'string' && pattern.test(value);
const venueId = /^venue:[a-z0-9][a-z0-9._-]{0,43}$/i;
const providerId = /^provider:[a-z0-9][a-z0-9._-]{0,118}$/i;
const sourceId = /^source:[a-z0-9][a-z0-9._-]{0,118}$/i;
const sha256 = /^[a-f0-9]{64}$/;
const ratio = (value) => typeof value === 'number' && value >= 0 && value <= 1;
const retryClaim = '<!-- collector-transient-retry-claimed -->\n';
const retryVenue = /^<!-- collector-transient-retry:(venue:[a-z0-9][a-z0-9._-]{0,43}) -->$/m;
const fullRun = /^<!-- collector-full-run:(retry|observe) -->$/m;
const slotHour = 8;
const sweepCron = `30 14-22/2 * * ${weeklyWeekday}`;
const lateSweepCron = `30 6,18 * * 0-${weeklyWeekday - 1},${weeklyWeekday + 1}-6`;
const watchCron = '37 0,6,12,18 * * *';
const missingSlot = '<!-- collector-scheduled-collection-missing:';
const berlin = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Berlin',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  hourCycle: 'h23',
});
const idOf = (body) => body?.match(/^Run: https:\/\/[^\s]+\/actions\/runs\/([1-9]\d*)$/m)?.[1];
const withoutTrace = (body) =>
  body.replace(
    /\n\n\[Collector trace in Dash0\]\(https:\/\/app\.dash0\.com\/goto\/traces\/explorer\?[^\s)]+\)/,
    '',
  );
const labelNames = (issue) => issue.labels.map((entry) => entry.name ?? entry);
const issueComments = (github, repo, issue) =>
  github.paginate(github.rest.issues.listComments, {
    ...repo,
    issue_number: issue.number,
    per_page: 100,
  });
const observations = (issue, comments) =>
  [issue, ...comments.filter((c) => owned(c) && c.body?.startsWith('<!-- collector-run:'))].filter(
    (entry) => idOf(entry.body),
  );

function providersFrom(summary) {
  if (
    summary?.schemaVersion !== 1 ||
    !Array.isArray(summary.providers) ||
    !summary.providers.every(
      (p) =>
        token(p?.providerId, providerId) &&
        token(p.venueId, venueId) &&
        typeof p.accepted === 'boolean' &&
        count(p.observations) &&
        count(p.requests) &&
        (p.droppedRows === undefined ||
          (Array.isArray(p.droppedRows) &&
            p.droppedRows.every(
              (row) =>
                token(row?.code, rowDropCode) &&
                token(row.sourceId, sourceId) &&
                count(row.row) &&
                row.row > 0 &&
                token(row.captureHash, sha256),
            ))) &&
        (p.fieldDrops === undefined ||
          (p.accepted &&
            Array.isArray(p.fieldDrops) &&
            p.fieldDrops.length <= 8 &&
            p.fieldDrops.every(
              (row) =>
                token(
                  row?.field,
                  /^(description|availability|lifecycle|showTime|doors|end|tickets|labels)$/,
                ) &&
                ratio(row.before) &&
                ratio(row.after) &&
                row.before > row.after,
            ))) &&
        Array.isArray(p.codes) &&
        p.codes.length <= 32 &&
        p.codes.every((c) => c === '[redacted]' || token(c, /^[a-z][a-z0-9-]{0,95}$/)) &&
        (p.baselineFingerprint === undefined ||
          (!p.accepted &&
            p.codes.includes('baseline-review') &&
            token(p.baselineFingerprint, sha256))) &&
        (p.dossierKey === undefined || (!p.accepted && token(p.dossierKey, sha256))) &&
        (p.firstFailure === undefined || (!p.accepted && validIncidentFailure(p.firstFailure))) &&
        (p.completeGraph === undefined || (!p.accepted && p.completeGraph === true)) &&
        (p.adapterVersion === undefined ||
          (p.providerDefinitionSha256 === undefined &&
            token(p.adapterVersion, /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/))) &&
        (p.providerDefinitionSha256 === undefined || token(p.providerDefinitionSha256, sha256)),
    ) ||
    new Set(summary.providers.map((p) => p.providerId)).size !== summary.providers.length
  )
    throw Error();
  return summary.providers;
}

function ageHours(timestamp, now) {
  if (!token(timestamp, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/)) return NaN;
  const parsed = Date.parse(timestamp);
  if (
    !Number.isFinite(parsed) ||
    parsed > now ||
    new Date(parsed).toISOString() !== timestamp.replace(/(\d\d:\d\d:\d\d)Z$/, '$1.000Z')
  )
    return NaN;
  return (now - parsed) / 3_600_000;
}

// Reuse the safe version/hash and code lines from BLE-362, including existing
// issue bodies. A rerun of the same Actions run is not an independent sample.
function previousFailure(issue, comments, runId) {
  const previous = observations(issue, comments).findLast(
    (entry) => idOf(entry.body) !== String(runId),
  )?.body;
  const codes = (previous?.match(/^Codes: (.*)\.$/m)?.[1] ?? '').matchAll(
    /`([a-z][a-z0-9-]{0,95})`/g,
  );
  const version = previous?.match(/^Adapter version: `([a-zA-Z0-9][a-zA-Z0-9_-]{0,63})`\.$/m)?.[1];
  const digest = previous?.match(/^Provider definition SHA-256: `([a-f0-9]{64})`\.$/m)?.[1];
  return {
    codes: Array.from(codes, (match) => match[1]),
    identity: version ? `version:${version}` : digest ? `sha256:${digest}` : null,
  };
}

async function incidentWriter({ github, core, context, env, dossierStatus = '', state = 'open' }) {
  const { runId, serverUrl, repo } = context;
  if (!count(runId) || !token(env.GITHUB_RUN_ATTEMPT, /^[1-9]\d*$/)) {
    core.setFailed('incident-run-invalid');
    return null;
  }
  const run = `${serverUrl}/${repo.owner}/${repo.repo}/actions/runs/${runId}`;
  const issues = github.rest.issues;
  const prior = (
    await github.paginate(issues.listForRepo, { ...repo, state, labels: label, per_page: 100 })
  ).filter(ownedIssue);
  let labels;
  async function ensureLabels(names) {
    labels ??= new Set(
      (await github.paginate(issues.listLabelsForRepo, { ...repo, per_page: 100 })).map((entry) =>
        entry.name.toLowerCase(),
      ),
    );
    for (const name of names) {
      if (labels.has(name.toLowerCase())) continue;
      await issues.createLabel({ ...repo, name, color: 'd73a4a' });
      labels.add(name.toLowerCase());
    }
  }
  async function openIssue(key, title, details, names) {
    await ensureLabels(names);
    const { data } = await issues.create({
      ...repo,
      title,
      body: marker(key) + details + dossierStatus,
      labels: names,
    });
    core.info(`Opened incident #${data.number}`);
    return data.number;
  }
  async function setTriage(issue, triage) {
    const names = labelNames(issue);
    const next = [...names.filter((name) => !triageLabels.includes(name.toLowerCase())), triage];
    if (next.length === names.length && next.every((name) => names.includes(name))) return;
    await ensureLabels([triage]);
    await issues.setLabels({ ...repo, issue_number: issue.number, labels: next });
    return !names.includes(triage);
  }
  async function commentOnce(issue, details, existingComments) {
    // Optional telemetry is not part of the observation's identity.
    if (
      issue.body &&
      withoutTrace(issue.body).endsWith(`\n${withoutTrace(details)}${dossierStatus}`)
    )
      return;
    const body = `<!-- collector-run:${runId}:${env.GITHUB_RUN_ATTEMPT} -->\n${details}${dossierStatus}`;
    const params = { ...repo, issue_number: issue.number };
    const comments = existingComments ?? (await issueComments(github, repo, issue));
    if (
      !comments.some(
        (comment) =>
          owned(comment) &&
          typeof comment.body === 'string' &&
          withoutTrace(comment.body) === withoutTrace(body),
      )
    ) {
      await issues.createComment({ ...params, body });
    }
  }
  async function close(issue, details) {
    await commentOnce(issue, details);
    await issues.update({
      ...repo,
      issue_number: issue.number,
      state: 'closed',
      state_reason: 'completed',
    });
    core.info(`Closed incident #${issue.number}`);
  }
  return { run, prior, openIssue, setTriage, commentOnce, close };
}

function runIssues(prior, code) {
  const stable = marker(`run:${code}`);
  const legacy = new RegExp(`^<!-- collector-incident:run:[1-9]\\d*:${code} -->\\n`);
  return [
    ...prior.filter((issue) => issue.body?.startsWith(stable)),
    ...prior.filter((issue) => legacy.test(issue.body ?? '')),
  ];
}

function weeklySlot(now) {
  const fields = Object.fromEntries(
    berlin.formatToParts(now).map(({ type, value }) => [type, Number(value)]),
  );
  const slot = new Date(Date.UTC(fields.year, fields.month - 1, fields.day, slotHour));
  const daysSinceSlot = (slot.getUTCDay() - weeklyWeekday + 7) % 7;
  slot.setUTCDate(slot.getUTCDate() - (daysSinceSlot || (fields.hour < slotHour ? 7 : 0)));
  // Use the Berlin offset on the collection morning rather than at the sweep.
  const hour = Number(berlin.formatToParts(slot).find((part) => part.type === 'hour').value);
  return slot.getTime() - (hour - slotHour) * 3_600_000;
}

async function scheduledCollectionEvidence(github, context, slot, now) {
  const { repo, runId } = context;
  const { listWorkflowRuns, listJobsForWorkflowRunAttempt } = github.rest.actions;
  const since = berlinWeekStart(slot);
  const maxAge = (now - Date.parse(since)) / 3_600_000;
  const query = { ...repo, per_page: 100, request: { signal: AbortSignal.timeout(30_000) } };
  const { data } = await listWorkflowRuns({
    ...query,
    workflow_id: 'collector.yml',
    branch: 'main',
    created: `>=${since}`,
  });
  const runs = data?.workflow_runs;
  if (
    !Array.isArray(runs) ||
    runs.length > query.per_page ||
    data.total_count !== runs.length ||
    new Set(runs.map((run) => run?.id)).size !== runs.length
  )
    return 'ambiguous';

  const waiting = (status) => ['queued', 'waiting', 'requested', 'pending'].includes(status);
  let sawWaiting = false,
    sawAmbiguous = false;
  for (const run of runs) {
    const runAge = ageHours(run?.created_at, now);
    if (
      !count(run?.id) ||
      run.id === 0 ||
      !['schedule', 'workflow_dispatch'].includes(run.event) ||
      run.head_branch !== 'main' ||
      !(runAge <= maxAge)
    )
      return 'ambiguous';
    if (run.id === runId) continue; // This invocation is known to be a retry sweep.
    if (
      run.event === 'workflow_dispatch' &&
      ![vercelWeeklyTitle, manualFullTitle].includes(run.display_title)
    )
      continue;
    if (run.display_title === 'Collection retry sweep') continue;
    if (waiting(run.status)) {
      sawWaiting = true;
      continue; // An attempt with no runner may not have a jobs record yet.
    }
    if (run.status !== 'in_progress' && run.status !== 'completed') return 'ambiguous';
    // The runs API does not expose the cron expression. The exact first
    // attempt's mutually exclusive jobs distinguish the two schedules.
    const { data: attempt } = await listJobsForWorkflowRunAttempt({
      ...query,
      run_id: run.id,
      attempt_number: 1,
    });
    const jobs = attempt?.jobs;
    if (
      !Array.isArray(jobs) ||
      jobs.length > query.per_page ||
      attempt.total_count !== jobs.length ||
      jobs.some(
        (job) =>
          job?.run_id !== run.id ||
          (job.run_attempt !== undefined && job.run_attempt !== 1) ||
          typeof job.name !== 'string',
      )
    )
      return 'ambiguous';
    const collect = jobs.filter((job) => job.name === 'collect');
    const sweep = jobs.filter((job) => job.name === 'transient-retries');
    const skipped = (job) => job?.status === 'completed' && job.conclusion === 'skipped';
    const started = (job) =>
      job &&
      ageHours(job.started_at, now) <= runAge &&
      (job.status === 'in_progress' ||
        (job.status === 'completed' &&
          ['success', 'failure', 'timed_out'].includes(job.conclusion)));
    if (collect.length > 1 || sweep.length > 1) return 'ambiguous';
    if (started(collect[0]) && (!sweep.length || skipped(sweep[0]))) return 'started';
    if (started(sweep[0]) && (!collect.length || skipped(collect[0]))) continue;
    // A duplicate trigger completes successfully without running collect.
    if (skipped(collect[0]) && run.conclusion === 'success') continue;
    if (run.status === 'in_progress' && !started(collect[0]) && !started(sweep[0]))
      sawWaiting = true;
    else sawAmbiguous = true;
  }
  return sawAmbiguous ? 'ambiguous' : sawWaiting ? 'waiting' : 'missing';
}

// Same trusted, serialized job as the retry sweep; this check never dispatches.
export async function checkScheduledCollection({
  github,
  core,
  context,
  env = process.env,
  now = Date.now(),
}) {
  if (
    context.ref !== 'refs/heads/main' ||
    context.eventName !== 'schedule' ||
    context.payload?.schedule !== sweepCron ||
    env.GITHUB_RUN_ATTEMPT !== '1'
  )
    return;
  const slot = weeklySlot(now);
  const elapsedHours = (now - slot) / 3_600_000;
  if (elapsedHours < 6) return;
  let evidence;
  try {
    evidence = await scheduledCollectionEvidence(github, context, slot, now);
  } catch {
    core.setFailed('scheduled-collection-evidence-unavailable');
    return;
  }
  if (evidence === 'ambiguous') return core.setFailed('scheduled-collection-evidence-ambiguous');
  if (evidence === 'waiting' || (evidence === 'missing' && elapsedHours < 14))
    return core.info('scheduled-collection-waiting');
  if (evidence !== 'missing') return;

  const writer = await incidentWriter({ github, core, context, env });
  if (!writer) return;
  const slotDate = new Date(slot).toISOString().slice(0, 10);
  const stamp = `${missingSlot}${slotDate} -->`;
  const details = `${stamp}\nCode: \`scheduled-collection-missing\`. No regular scheduled collection started for ${slotDate} at 08:00 Europe/Berlin.\n\nRun: ${writer.run}`;
  const { repo } = context;
  const open = runIssues(writer.prior, 'run-failed');
  const [issue] = open;
  const hasStamp = (comments) =>
    comments.some((comment) => owned(comment) && comment.body?.includes(stamp));
  if (issue?.body.includes(stamp)) return;
  const comments = issue ? await issueComments(github, repo, issue) : [];
  if (hasStamp(comments)) return;
  // A manual closure (or stale Actions metadata after a successful late run)
  // must not let the next sweep report the same slot on a new issue.
  const closed = await github.paginate(github.rest.issues.listForRepo, {
    ...repo,
    state: 'closed',
    labels: label,
    since: new Date(slot).toISOString(),
    per_page: 100,
  });
  for (const prior of [...open.slice(1), ...runIssues(closed.filter(ownedIssue), 'run-failed')]) {
    if (prior.body.includes(stamp) || hasStamp(await issueComments(github, repo, prior))) return;
  }
  if (issue) await writer.commentOnce(issue, details, comments);
  else
    await writer.openIssue('run:run-failed', 'Collector: run-failed', details, [label, 'unknown']);
}

export async function syncProductionReleaseIncident({ github, core, context, env = process.env }) {
  if (
    context.ref !== 'refs/heads/main' ||
    context.eventName !== 'schedule' ||
    context.payload?.schedule !== watchCron ||
    env.RELEASE_CHECK_OUTCOME !== 'success'
  )
    return;
  const {
    RELEASE_WATCH_STATUS: status,
    RELEASE_WATCH_SHA: sha,
    RELEASE_WATCH_DATA_STATUS: data,
  } = env;
  const confirmed = status === 'current' || status === 'newer';
  const releaseObserved =
    (confirmed || status === 'stale' || status === 'age-unknown') &&
    (status === 'age-unknown' ? sha === '' : token(sha, /^[a-f0-9]{40}$/));
  const dataObserved = data === 'current' || data === 'mismatch';
  if (!releaseObserved && !dataObserved) return;
  const writer = await incidentWriter({ github, core, context, env, state: 'all' });
  if (!writer) return;
  async function sync(key, title, message, recovered, labels) {
    const matching = writer.prior.filter((i) => i.body?.startsWith(marker(key)));
    const issue = matching.find((i) => i.state === 'open');
    const details = `${message}\n\nRun: ${writer.run}`;
    // A redelivery after closure is not a new observation, nor may an old recovery
    // close an incident opened for a later regression.
    if (recovered && !issue) return;
    for (const closed of matching.filter((i) => i.state === 'closed')) {
      if (
        closed.body.endsWith(`\n${details}`) ||
        (await issueComments(github, context.repo, closed)).some(
          (c) =>
            owned(c) &&
            c.body ===
              `<!-- collector-run:${context.runId}:${env.GITHUB_RUN_ATTEMPT} -->\n${details}`,
        )
      )
        return;
    }
    if (recovered) await writer.close(issue, details);
    else if (issue) await writer.commentOnce(issue, details);
    else await writer.openIssue(key, title, details, labels);
  }
  if (releaseObserved) {
    const heading = status.replace('-', ' ').toUpperCase();
    await sync(
      'production-release',
      'Production release needs attention',
      `Production release: ${heading}.${sha ? ` Live release: \`${sha}\`.` : ''}`,
      confirmed,
      [label],
    );
  }
  if (dataObserved)
    await sync(
      'run:published-data-mismatch',
      'Collector: published-data-mismatch',
      data === 'mismatch'
        ? 'The public programme does not match the current Blob publication more than two hours after the pointer advanced.'
        : 'The public programme now matches the current Blob publication.',
      data === 'current',
      [label, 'storage-or-publication'],
    );
}

export async function syncIncidents({
  github,
  core,
  context,
  env = process.env,
  now = Date.now(),
  fetchPage = fetch,
  readSummary = readFile,
}) {
  if (context.ref !== 'refs/heads/main') return;
  const dispatch = context.eventName === 'workflow_dispatch';
  if (
    context.eventName !== 'schedule' &&
    !(dispatch && env.COLLECTION_MODE === 'collect-and-publish')
  )
    return;
  const requestedVenue = dispatch ? (env.COLLECTION_VENUE ?? '') : '';
  if (requestedVenue && !token(requestedVenue, venueId)) {
    core.setFailed('incident-venue-invalid');
    return;
  }
  const inputs = dispatch ? context.payload?.inputs : undefined;
  const weekly = dispatch
    ? env.COLLECTION_WEEKLY === 'true'
    : context.payload?.schedule === weeklyCron;
  const retryFor = inputs?.transient_retry_for;
  if (retryFor && !requestedVenue) return;
  const summaryPath = join(env.RUNNER_TEMP, 'collection-incidents', 'summary.json');
  if (env.COLLECTION_FAILURE_CODE === 'baseline-approval-not-applied') {
    if (
      !requestedVenue ||
      inputs?.venue !== requestedVenue ||
      inputs.mode !== 'collect-and-publish' ||
      retryFor ||
      !token(inputs.baseline_fingerprint, sha256) ||
      typeof inputs.baseline_note !== 'string' ||
      !inputs.baseline_note.trim() ||
      env.COLLECT_RESULT !== 'failure' ||
      env.COLLECTION_PUBLISH !== 'false' ||
      !env.INCIDENT_SUMMARY_ID
    )
      return;
    let replacement;
    try {
      const summary = JSON.parse(await readSummary(summaryPath, 'utf8'));
      replacement = summary.baselineApprovalRefusal;
      if (
        summary.schemaVersion !== 1 ||
        summary.providers !== undefined ||
        replacement?.venueId !== requestedVenue ||
        !token(replacement.providerId, providerId) ||
        !token(replacement.fingerprint, sha256) ||
        replacement.fingerprint === inputs.baseline_fingerprint
      )
        throw Error();
    } catch {
      core.setFailed('incident-summary-invalid');
      return;
    }
    // Refusal is not a committed provider outcome: comment only, never open, relabel or close.
    const writer = await incidentWriter({ github, core, context, env });
    const issue = writer?.prior.find(
      (i) =>
        i.body?.startsWith(marker(replacement.providerId)) &&
        labelNames(i).includes(requestedVenue),
    );
    // A plain Run: line would make this an observation for repeat triage/retry.
    if (issue)
      await writer.commentOnce(
        issue,
        `Baseline approval refused. The last accepted result is unchanged. [Refused run](${writer.run}).\n\nExact approval fingerprint (\`baseline_fingerprint\`): \`${replacement.fingerprint}\`.`,
      );
    return;
  }
  const privateRepo = context.payload?.repository?.private;
  const dossierStatus =
    privateRepo === false
      ? '\n\ndossiers-disabled-public-repo\n\nPublic repositories disable [failure dossiers](https://github.com/blessanm86/raus-in-berlin/blob/main/docs/event-collector/storage-retention.md#failure-dossiers--ble-340).'
      : '';
  const writer = await incidentWriter({ github, core, context, env, dossierStatus });
  if (!writer) return;
  const { run, prior, openIssue, setTriage, commentOnce, close } = writer;
  const { runId, repo } = context;
  async function runIssue(code, problem, clearance, triage = 'storage-or-publication') {
    const key = `run:${code}`;
    const matching = runIssues(prior, code);
    if (problem) {
      const details = `${problem}\n\nRun: ${run}`;
      if (matching.length) {
        await commentOnce(matching[0], details);
        await setTriage(matching[0], triage);
      } else await openIssue(key, `Collector: ${code}`, details, [label, triage]);
    } else if (clearance) {
      // Older runs could each have created an issue for this same condition.
      for (const issue of matching) {
        const notWeekly = code === 'run-failed' && (!weekly || env.GITHUB_RUN_ATTEMPT !== '1');
        if (notWeekly) {
          const comments = await issueComments(github, repo, issue);
          if (
            issue.body.includes(missingSlot) ||
            comments.some((comment) => owned(comment) && comment.body?.includes(missingSlot))
          ) {
            if (
              observations(issue, comments)
                .findLast((entry) => fullRun.test(entry.body))
                ?.body.match(fullRun)?.[1] === 'retry'
            )
              await commentOnce(
                issue,
                `${clearance}\n\n<!-- collector-full-run:observe -->\n\nRun: ${run}`,
                comments,
              );
            continue;
          }
        }
        await close(issue, `${clearance}\n\nRun: ${run}`);
      }
    }
  }

  if (!requestedVenue) {
    const { COLLECT_RESULT: collect, DEPLOY_RESULT: deploy } = env;
    const fullObservation = (failed) =>
      `\n\n<!-- collector-full-run:${
        failed &&
        env.COLLECTION_FAILURE_CODE !== 'master-unknown-metadata' &&
        env.GITHUB_RUN_ATTEMPT === '1' &&
        (dispatch
          ? context.actor !== 'github-actions[bot]'
          : context.payload?.schedule === weeklyCron)
          ? 'retry'
          : 'observe'
      } -->`;
    const guardFailed =
      collect === 'failure' && env.COLLECTION_FAILURE_CODE === 'publication-guard-failed';
    await runIssue(
      'publication-guard-failed',
      guardFailed &&
        'The candidate did not meet the snapshot schema, event-count, or provider acceptance guard. The current publication was not changed.' +
          fullObservation(true),
      collect === 'success' &&
        deploy === 'success' &&
        'A guarded Blob publication passed and deployment was dispatched.',
    );
    const phase = guardFailed
      ? null
      : collect === 'failure'
        ? 'collect'
        : deploy === 'failure'
          ? 'deploy-blob'
          : null;
    const intentionalSkip =
      deploy === 'skipped' &&
      env.COLLECTION_PUBLISH === 'false' &&
      'Collection succeeded; no publication was required for this run.';
    const unknownMetadata =
      !dispatch &&
      collect === 'failure' &&
      env.COLLECTION_FAILURE_CODE === 'master-unknown-metadata';
    const problem = unknownMetadata
      ? 'Failed job: `collect`. Code: `master-unknown-metadata`. State was written by newer code; roll forward to a compatible collector.'
      : phase && `Failed job: \`${phase}\`.`;
    const cleared =
      collect === 'success' &&
      (deploy === 'success'
        ? 'Collection and deployment dispatch both succeeded.'
        : intentionalSkip);
    // This guard incident stays open until publication succeeds, but a newer
    // intentional skip supersedes the failure as an automatic retry origin.
    if (collect === 'success' && intentionalSkip)
      for (const issue of runIssues(prior, 'publication-guard-failed'))
        await commentOnce(
          issue,
          `Full collection succeeded.${fullObservation(false)}\n\nRun: ${run}`,
        );
    await runIssue(
      'run-failed',
      problem && problem + fullObservation(true),
      cleared,
      unknownMetadata || deploy === 'failure' || env.STORAGE_OR_PUBLICATION_FAILED === 'true'
        ? 'storage-or-publication'
        : 'unknown',
    );

    // A successful Blob job only enqueues a deploy; the homepage still serves
    // the old snapshot. The production watch verifies the pointer separately.
    if (deploy !== 'success') {
      let publishedAge;
      try {
        const response = await fetchPage('https://rausinberlin.de/', {
          redirect: 'error',
          signal: AbortSignal.timeout(15_000),
        });
        if (!response.ok) throw Error();
        const page = await response.text();
        const programme = page.match(/<div\b[^>]*\sdata-programme(?=\s|>)[^>]*>/)?.[0];
        publishedAge = ageHours(programme?.match(/\sdata-generated-at="([0-9T:.Z-]+)"/)?.[1], now);
        if (!Number.isFinite(publishedAge)) throw Error();
      } catch {
        core.setFailed('published-freshness-unavailable');
      }
      await runIssue(
        'published-data-stale',
        publishedAge > 120 &&
          `The deployed programme is older than 5 days. Age: ${Math.floor(publishedAge)} hours.`,
        publishedAge <= 120 && 'The deployed programme is no more than 5 days old.',
      );
    }
  }

  if (!env.INCIDENT_SUMMARY_ID) {
    if (env.COLLECT_RESULT === 'success') core.setFailed('incident-summary-missing');
    return;
  }
  let providers, traceId;
  try {
    const summary = JSON.parse(await readSummary(summaryPath, 'utf8'));
    providers = providersFrom(summary);
    if (validTraceId(summary.traceId)) traceId = summary.traceId;
  } catch {
    core.setFailed('incident-summary-invalid');
    return;
  }
  if (requestedVenue) {
    const exactRetrySummary = providers.length === 1;
    providers = providers.filter((p) => p.venueId === requestedVenue);
    if (providers.length !== 1) {
      core.setFailed('incident-venue-scope-unproven');
      return;
    }
    const [provider] = providers;
    if (
      exactRetrySummary &&
      provider.accepted &&
      retryFor === provider.providerId &&
      context.actor === 'github-actions[bot]' &&
      env.GITHUB_RUN_ATTEMPT === '1' &&
      inputs.venue === requestedVenue &&
      inputs.mode === 'collect-and-publish' &&
      inputs.defer_publication === 'false' &&
      !inputs.baseline_fingerprint &&
      !inputs.baseline_note &&
      env.COLLECT_RESULT === 'success' &&
      env.COLLECTION_PUBLISH === 'true' &&
      env.DEPLOY_RESULT === 'failure'
    ) {
      await runIssue('run-failed', 'Failed job: `deploy-blob`.');
    }
  }
  // Match the production collector's managed Dash0 dataset and organization.
  const runObservation = `Run: ${run}${traceId ? `\n\n[Collector trace in Dash0](https://app.dash0.com/goto/traces/explorer?dataset=raus-in-berlin&org=d9168653-762d-4ecb-844c-2de34c07ef53&trace_id=${traceId})` : ''}`;
  const venues = new Set(providers.map((p) => p.venueId));
  for (const venue of venues) {
    const results = providers.filter((p) => p.venueId === venue);
    const rows = results.flatMap((p) => p.droppedRows ?? []);
    const key = `dropped-rows:${venue}`;
    const issue = prior.find((i) => i.body?.startsWith(marker(key)));
    if (rows.length) {
      const observed = results.reduce((total, p) => total + p.observations, 0);
      const details = `Listed: ${observed + rows.length}. Accepted rows: ${observed}. Dropped: ${rows.length}.`;
      // GitHub caps issue bodies and comments. Keep every locator across pages.
      for (let offset = 0, target = issue; offset < rows.length; offset += 200) {
        const list = rows
          .slice(offset, offset + 200)
          .map(
            (row) =>
              `- \`${row.code}\` in \`${row.sourceId}\`, row ${row.row}, capture \`${row.captureHash}\``,
          );
        const body = `${details}\n\nDropped rows ${offset + 1}–${offset + list.length}:\n\n${list.join('\n')}\n\n${runObservation}`;
        if (target) await commentOnce(target, body);
        else
          target = {
            number: await openIssue(key, `Collector: dropped rows at ${venue}`, body, [
              label,
              venue,
              'parser-or-layout',
            ]),
          };
      }
      if (issue) await setTriage(issue, 'parser-or-layout');
    } else if (issue && results.every((p) => p.accepted)) {
      await close(issue, `The accepted programme dropped zero rows.\n\n${runObservation}`);
    }
  }
  for (const p of providers) {
    if (p.fieldDrops?.length) {
      const key = `field-presence-drop:${p.providerId}`;
      const issue = prior.find((i) => i.body?.startsWith(marker(key)));
      const list = p.fieldDrops.map(
        ({ field, before, after }) =>
          `- \`${field}\`: ${(100 * before).toFixed(1)}% → ${(100 * after).toFixed(1)}%`,
      );
      const body = `Low priority. Optional field presence fell by more than 50 percentage points. Publication is not blocked.\n\n${list.join('\n')}\n\n${runObservation}`;
      if (issue) await commentOnce(issue, body);
      else
        await openIssue(key, `Collector: optional field presence fell at ${p.venueId}`, body, [
          label,
          p.venueId,
          'field-presence-drop',
        ]);
    }
    const key = p.providerId;
    const issue = prior.find((i) => i.body?.startsWith(marker(key)));
    const identity = p.adapterVersion
      ? `\n\nAdapter version: \`${p.adapterVersion}\`.`
      : p.providerDefinitionSha256
        ? `\n\nProvider definition SHA-256: \`${p.providerDefinitionSha256}\`.`
        : '';
    const details = `${runObservation}\n\nObservations: ${p.observations}. Requests: ${p.requests}.${identity}`;
    if (p.accepted) {
      if (!issue) continue;
      const status = p.codes.includes('baseline-review-auto-accepted')
        ? 'New baseline accepted automatically after two consecutive complete runs reported the same drift.'
        : 'Provider accepted again.';
      await close(issue, `${status}\n\n${details}`);
    } else if (
      issue ||
      !p.droppedRows?.length ||
      p.codes.some((code) => code !== 'row-drop-limit-exceeded')
    ) {
      const status = p.codes.includes('baseline-review')
        ? 'Baseline review pending. The last accepted result is unchanged.\n\n'
        : '';
      const approval = p.baselineFingerprint
        ? `\n\nExact approval fingerprint (\`baseline_fingerprint\`): \`${p.baselineFingerprint}\`.`
        : '';
      const dossier =
        privateRepo === true && p.dossierKey && token(env.DOSSIER_ARTIFACT_ID, /^[1-9]\d*$/)
          ? `\n\nPrivate dossier: \`${p.dossierKey}.json\` in run artifact \`collection-dossiers-${env.GITHUB_RUN_ATTEMPT}\` (14 days).`
          : '';
      const comments = issue ? await issueComments(github, repo, issue) : [];
      const adapterIdentity = p.adapterVersion
        ? `version:${p.adapterVersion}`
        : p.providerDefinitionSha256
          ? `sha256:${p.providerDefinitionSha256}`
          : null;
      const triage = classifyIncident(
        { ...p, identity: adapterIdentity },
        issue && previousFailure(issue, comments, runId),
      );
      // Only a scheduled first attempt with exactly one result for the venue
      // can arm a retry. No manual dispatch, retry result or re-run can arm one.
      const pending =
        triage === 'transient' &&
        (!dispatch || weekly) &&
        env.GITHUB_RUN_ATTEMPT === '1' &&
        providers.filter((other) => other.venueId === p.venueId).length === 1
          ? `\n\n<!-- collector-transient-retry:${p.venueId} -->`
          : '';
      // Repeat triage parses the Run, adapter identity and Codes lines in these
      // persisted issue bodies and comments; keep their format backward compatible.
      const first = p.firstFailure;
      const failure = first?.code ? `First diagnostic: \`${first.code}\`.\n\n` : '';
      const request = first?.sourceId
        ? `First failing source/request: \`${first.sourceId}\` (${first.sourceStatus ?? 'unknown'})${privateRepo === true && first.url ? ` — \`${first.url}\`` : ''}${first.httpStatus ? `, HTTP ${first.httpStatus}` : ''}${first.captureHash ? `, capture \`${first.captureHash}\`` : ''}.\n\n`
        : '';
      const body = `${status}${failure}${request}${details}\n\nCodes: ${p.codes.map((c) => `\`${c}\``).join(', ') || 'none reported'}.${approval}${dossier}${pending}`;
      if (issue) {
        await commentOnce(issue, body, comments);
        await setTriage(issue, triage);
      } else
        await openIssue(key, `Collector: ${p.providerId} rejected`, body, [
          label,
          p.venueId,
          triage,
        ]);
    }
  }
}

// Runs in the same serialization group as incident sync and private-state
// users. No waits on hosted runners and no access to artifacts or private state.
export async function dispatchTransientRetries({ github, core, context, now = Date.now() }) {
  if (
    context.ref !== 'refs/heads/main' ||
    context.eventName !== 'schedule' ||
    ![sweepCron, lateSweepCron].includes(context.payload?.schedule)
  )
    return;
  const { repo, serverUrl } = context;
  const issues = github.rest.issues;
  const claimed = (comments) =>
    comments.some((comment) => owned(comment) && comment.body?.startsWith(retryClaim));
  const listOpen = (labels) =>
    github.paginate(issues.listForRepo, { ...repo, state: 'open', labels, per_page: 100 });
  async function dispatch(issue, latest, venue, provider) {
    const runs = `${serverUrl}/${repo.owner}/${repo.repo}/actions/runs`;
    const claim = `${retryClaim}Origin: ${runs}/${idOf(latest.body)}`;
    // Spend the claim before the POST: a lost response cannot tell us whether
    // GitHub accepted the dispatch. Leave the claim in place on uncertainty.
    const { data } = await issues.createComment({
      ...repo,
      issue_number: issue.number,
      body: claim,
      request: { retries: 0 },
    });
    if (!count(data?.id) || data.id === 0) {
      core.setFailed('transient-retry-claim-id-missing');
      return;
    }
    let retryId;
    try {
      const response = await github.rest.actions.createWorkflowDispatch({
        ...repo,
        workflow_id: 'collector.yml',
        ref: 'main',
        headers: { 'x-github-api-version': '2026-03-10' },
        // Do not automatically replay a non-idempotent POST on an ambiguous 5xx.
        request: { retries: 0 },
        inputs: {
          mode: 'collect-and-publish',
          ...(venue ? { venue, transient_retry_for: provider } : {}),
          defer_publication: 'false',
        },
      });
      retryId = response.data?.workflow_run_id;
    } catch {
      core.setFailed('transient-retry-dispatch-unconfirmed');
      return;
    }
    if (!count(retryId) || retryId === 0) {
      core.setFailed('transient-retry-run-id-missing');
      return;
    }
    await issues.updateComment({
      ...repo,
      comment_id: data.id,
      body: `${claim}\n\nAutomatic ${venue ? 'venue-only' : 'full collection'} retry dispatched: ${runs}/${retryId}`,
    });
  }

  const open = (await listOpen(label)).filter(ownedIssue);
  let full;
  for (const issue of [
    ...runIssues(open, 'run-failed'),
    ...runIssues(open, 'publication-guard-failed'),
  ]) {
    const comments = await issueComments(github, repo, issue);
    const latest = observations(issue, comments).findLast((entry) => fullRun.test(entry.body));
    if (latest && (!full || Number(idOf(latest.body)) > Number(idOf(full.latest.body))))
      full = { issue, latest, comments };
  }
  if (
    full?.latest.body.match(fullRun)?.[1] === 'retry' &&
    !claimed(full.comments) &&
    ageHours(full.latest.created_at, now) >= 6
  ) {
    // A full retry covers the venues as well; let its results settle before
    // scheduling separate venue retries on a later sweep.
    await dispatch(full.issue, full.latest);
    return;
  }

  let remaining = 32;
  for (const issue of open) {
    const provider = issue.body?.match(/^<!-- collector-incident:(provider:[^\s]+) -->\n/)?.[1];
    if (
      !token(provider, providerId) ||
      labelNames(issue)
        .filter((name) => triageLabels.includes(name.toLowerCase()))
        .join() !== 'transient'
    )
      continue;
    const comments = await issueComments(github, repo, issue);
    if (claimed(comments)) continue;
    const latest = observations(issue, comments).at(-1);
    const venue = latest?.body.match(retryVenue)?.[1];
    const age = ageHours(latest?.created_at, now);
    if (!venue || !(age >= 6)) continue;
    if (remaining-- === 0) {
      core.setFailed('transient-retry-sweep-limit');
      break;
    }
    await dispatch(issue, latest, venue, provider);
  }
}
