import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFile, lstat, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { validIncidentFailure } from './incident-evidence.mjs';
import { reportIncidentRoutes } from './incident-triage.mjs';

const repository = 'blessanm86/raus-in-berlin';
const gh = (...args) =>
  execFileSync('gh', args, {
    encoding: 'utf8',
    timeout: 60_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
export const api = (path) =>
  JSON.parse(gh('api', '--hostname', 'github.com', `repos/${repository}/${path}`));
const text = (value, max = 1024) =>
  typeof value === 'string' && value.length
    ? JSON.stringify(value.slice(0, max))
        .slice(1, -1)
        .replace(/[\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g, '�')
    : 'not recorded';
const count = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : 'not recorded');

export function formatIncidentBrief(issue, dossier) {
  const body = issue.body;
  // Older dossiers sampled all source evidence, including successful requests.
  // Do not pass an unmatched sample off as the exact failed request.
  const source = dossier?.sources.find((row) => row.status !== 'success');
  const sample = source?.diagnostics.sample ?? [];
  const first = dossier?.firstFailure;
  const hasFirst = first && validIncidentFailure(first);
  const historical = sample[0] ?? dossier?.diagnostics.sample[0];
  const diagnostic = hasFirst && first.code ? first.code : historical?.code;
  const firstLine = body.match(/^First diagnostic: `([a-z][a-z0-9-]{0,95})`\.$/m)?.[1];
  const codes = body.match(/^Codes: (.*)\.$/m)?.[1];
  const sourceName = (hasFirst && first.sourceId) || source?.sourceId;
  const sourceStatus = (hasFirst && first.sourceStatus) || source?.status;
  const capture =
    hasFirst && first.captureHash
      ? dossier.sources
          .flatMap((row) => row.captures)
          .find((pair) => pair.failing.captureHash === first.captureHash)?.failing
      : undefined;
  const candidate = !hasFirst && source?.captures[0]?.failing;
  const evidence = capture ?? candidate;
  const last =
    dossier?.lastGood ??
    dossier?.history.findLast((row) => row.status === 'accepted' && row.runId !== dossier.runId);
  const trace = body.match(
    /^\[Collector trace in Dash0\]\((https:\/\/app\.dash0\.com\/goto\/traces\/explorer\?[^\s)]+)\)$/m,
  )?.[1];
  const [, issueSource, issueStatus, issueUrl, issueHttp, issueHash] =
    body.match(
      /^First failing source\/request: `(source:[\w.:-]+)` \((\w+)\)(?: — `([^`\r\n]+)`)?(?:, HTTP (\d{3}))?(?:, capture `([a-f0-9]{64})`)?\.$/m,
    ) ?? [];
  const requestStatus = (hasFirst && first.httpStatus) || issueHttp;
  const lines = [
    `#${issue.number} ${text(issue.title, 160)}`,
    `First diagnostic: ${text(firstLine ?? diagnostic ?? codes)}${historical?.code === diagnostic && historical?.message && historical.message !== diagnostic ? ` — ${text(historical.message, 256)}` : ''}`,
    ...(sample.length > 1
      ? [
          `Next source diagnostics: ${[...new Set(sample.slice(1).map((row) => text(row.code, 96)))].slice(0, 3).join(', ')}`,
        ]
      : []),
    `First failing source: ${text(sourceName ?? issueSource)} (${text(sourceStatus ?? issueStatus)})`,
    `Request URL: ${text(capture?.url ?? (hasFirst ? first.url : issueUrl))}${requestStatus ? ` (HTTP ${requestStatus})` : ' (HTTP status not recorded)'}`,
    ...(candidate
      ? [
          `Retained source candidate (historical; exact failing URL not recorded): ${text(candidate.url)}`,
        ]
      : []),
    `Capture: ${text((hasFirst && first.captureHash) || evidence?.captureHash || issueHash)} (${text(evidence?.status ?? source?.captureStatus)})`,
    last
      ? `Last good run: ${text(last.runId)} — records: ${count(last.records ?? last.recordCount)}, requests: ${count(last.requests)}`
      : 'Last good run: not recorded',
    `Trace: ${text(trace)}`,
  ];
  const preview = evidence?.bodyPreview ?? evidence?.htmlContext?.[0]?.html;
  if (preview) lines.push(`Retained body sample (untrusted text): ${text(preview, 512)}`);
  return lines.join('\n');
}

async function readDossier(body, providerId) {
  const [, key, attempt] =
    body.match(
      /^Private dossier: `([a-f0-9]{64})\.json` in run artifact `collection-dossiers-([1-9]\d*)` \(14 days\)\.$/m,
    ) ?? [];
  if (!key) return;
  const name = `collection-dossiers-${attempt}`;
  const run = body.match(
    /^Run: https:\/\/github\.com\/blessanm86\/raus-in-berlin\/actions\/runs\/([1-9]\d*)$/m,
  )?.[1];
  assert(run, 'Missing collector run for dossier');
  const meta = api(`actions/runs/${run}/attempts/${attempt}`);
  assert(
    meta.path === '.github/workflows/collector.yml' &&
      meta.head_branch === 'main' &&
      meta.head_repository?.full_name === repository,
    'Unrecognized collection workflow',
  );
  const { total_count, artifacts } = api(`actions/runs/${run}/artifacts?name=${name}`);
  if (total_count === 0 || (total_count === 1 && artifacts[0]?.expired)) return;
  assert(
    total_count === 1 &&
      artifacts[0]?.name === name &&
      artifacts[0].size_in_bytes <= 16 * 1024 * 1024,
    'Ambiguous or oversized collection artifact',
  );
  const directory = await mkdtemp(join(tmpdir(), 'incident-brief-'));
  try {
    gh('run', 'download', run, '--repo', repository, '--name', name, '--dir', directory);
    const path = join(directory, `${key}.json`);
    const file = await lstat(path);
    assert(file.isFile() && file.size <= 128 * 1024, 'Invalid dossier file');
    const dossier = JSON.parse(await readFile(path, 'utf8'));
    const digest = createHash('sha256')
      .update(JSON.stringify([dossier.runId, providerId]))
      .digest('hex');
    assert(
      dossier.schemaVersion === 1 &&
        dossier.providerId === providerId &&
        dossier.key === key &&
        digest === key,
      'Dossier does not match the incident',
    );
    return dossier;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function main(args) {
  if (args.length === 1 && args[0] === '--recovery') {
    const { readRecoveryReport, formatRecoveryReport } = await import('./recovery-report.mjs');
    const report = await readRecoveryReport({ request: api });
    if (process.env.GITHUB_STEP_SUMMARY)
      await appendFile(process.env.GITHUB_STEP_SUMMARY, formatRecoveryReport(report));
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  if (args[0] === '--routing') {
    const [, run, attempt] = args;
    assert(
      args.length === 3 && [run, attempt].every((n) => /^[1-9]\d{0,14}$/.test(n)),
      'Usage: pnpm incident:brief --routing <run id> <attempt>',
    );
    console.log(JSON.stringify(await readIncidentRouting(Number(run), Number(attempt)), null, 2));
    return;
  }
  const [input] = args;
  const number =
    /^(?:#|https:\/\/github\.com\/blessanm86\/raus-in-berlin\/issues\/)?([1-9]\d*)$/.exec(
      input,
    )?.[1];
  assert(args.length === 1 && number, 'Usage: pnpm incident:brief <GitHub issue number or URL>');
  const issue = api(`issues/${number}`);
  const providerId = /^<!-- collector-incident:(provider:[a-z0-9][a-z0-9._-]{0,118}) -->\n/.exec(
    issue.body,
  )?.[1];
  assert(
    issue.user?.login === 'github-actions[bot]' && !issue.pull_request && providerId,
    'Not a collector provider incident',
  );
  let dossier;
  try {
    dossier = await readDossier(issue.body, providerId);
  } catch {
    console.warn('Could not verify or read private dossier; showing only issue evidence.');
  }
  console.log(formatIncidentBrief(issue, dossier));
}

async function downloadSummary(run, name) {
  const directory = await mkdtemp(join(tmpdir(), 'incident-routing-'));
  try {
    gh(
      'run',
      'download',
      String(run),
      '--repo',
      `github.com/${repository}`,
      '--name',
      name,
      '--dir',
      directory,
    );
    const path = join(directory, 'summary.json');
    const file = await lstat(path);
    assert(file.isFile() && file.size <= 1024 * 1024, 'Invalid incident summary file');
    return await readFile(path);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const providerMarker = /^<!-- collector-incident:(provider:[a-z0-9][a-z0-9._-]{0,118}) -->\n/;
const venueLabel = /^venue:[a-z0-9][a-z0-9._-]{0,43}$/;
const actionsBot = (entry) => entry.user?.login === 'github-actions[bot]';
const runLine =
  /^Run: https:\/\/github\.com\/blessanm86\/raus-in-berlin\/actions\/runs\/([1-9]\d{0,14})$/gm;

export function providerIncident(issue) {
  const providerId = providerMarker.exec(issue.body ?? '')?.[1];
  const venues = issue.labels?.map((label) => label.name).filter((name) => venueLabel.test(name));
  if (
    providerId &&
    actionsBot(issue) &&
    !issue.pull_request &&
    Number.isSafeInteger(issue.number) &&
    issue.number > 0 &&
    ['open', 'closed'].includes(issue.state) &&
    issue.labels?.some((label) => label.name === 'incident') &&
    venues?.length === 1
  )
    return { providerId, venueId: venues[0] };
}

// The writer includes an exact-attempt marker on comments, but not on the
// initial issue. Use its creation time to bind that initial observation.
function issueObservation(entry, initial) {
  if (!actionsBot(entry) || typeof entry.body !== 'string') return;
  const matches = [...entry.body.matchAll(runLine)];
  if (matches.length !== 1) return;
  const run = Number(matches[0][1]);
  const marker = /^<!-- collector-run:([1-9]\d{0,14}):([1-9]\d{0,14}) -->\n/.exec(entry.body);
  if (!initial && (!marker || Number(marker[1]) !== run)) return;
  const rejected = /^Codes: /m.test(entry.body);
  const accepted =
    !initial &&
    /^(?:Provider accepted again\.|New baseline accepted automatically after two consecutive complete runs reported the same drift\.)\n\n/.test(
      entry.body.slice(marker[0].length),
    );
  if (rejected === accepted) return;
  return { run, attempt: Number(marker?.[2] ?? 0), time: Date.parse(entry.created_at), accepted };
}

// Never download an artifact until the exact main attempt and its artifact agree.
export async function readWorkflowSummary(
  id,
  exactAttempt,
  workflow,
  prefix,
  request = api,
  download = downloadSummary,
) {
  const meta = await request(`actions/runs/${id}/attempts/${exactAttempt}`);
  assert(
    meta.id === id &&
      meta.run_attempt === exactAttempt &&
      meta.path === `.github/workflows/${workflow}.yml` &&
      meta.head_branch === 'main' &&
      meta.repository?.full_name === repository &&
      meta.head_repository?.full_name === repository &&
      Number.isSafeInteger(meta.repository.id) &&
      meta.repository.id > 0 &&
      meta.head_repository.id === meta.repository.id &&
      /^[a-f0-9]{40}$/.test(meta.head_sha) &&
      meta.conclusion === 'success' &&
      Number.isFinite(Date.parse(meta.run_started_at)) &&
      Date.parse(meta.updated_at) >= Date.parse(meta.run_started_at),
    'Unrecognized or unsuccessful collector attempt',
  );
  const name = `${prefix}-${exactAttempt}`;
  const { total_count, artifacts } = await request(`actions/runs/${id}/artifacts?name=${name}`);
  const [artifact] = artifacts ?? [];
  if (
    (total_count === 0 && artifacts?.length === 0) ||
    (total_count === 1 &&
      artifacts?.length === 1 &&
      artifact.name === name &&
      artifact.expired === true)
  )
    return { meta };
  assert(
    total_count === 1 &&
      artifacts?.length === 1 &&
      artifact?.name === name &&
      artifact.expired === false &&
      artifact.size_in_bytes > 0 &&
      artifact.size_in_bytes <= 1024 * 1024 &&
      artifact.workflow_run?.id === id &&
      artifact.workflow_run.head_branch === 'main' &&
      artifact.workflow_run.head_sha === meta.head_sha &&
      artifact.workflow_run.repository_id === meta.repository.id &&
      artifact.workflow_run.head_repository_id === meta.repository.id,
    'Missing, expired or unbound incident summary artifact',
  );
  return { meta, report: JSON.parse(await download(id, name)) };
}

export async function readCollectionSummary(id, attempt, request, download) {
  const { meta, report } = await readWorkflowSummary(
    id,
    attempt,
    'collector',
    'collection-incidents',
    request,
    download,
  );
  if (!report) return { meta };
  const { schemaVersion, providers, collectorRunId, scope, publicationFingerprint } = report;
  assert(
    schemaVersion === 1 &&
      (collectorRunId === undefined ||
        (typeof collectorRunId === 'string' &&
          /^run:[A-Za-z0-9_-]{1,128}$/.test(collectorRunId))) &&
      Array.isArray(providers) &&
      providers.every(
        (p) =>
          typeof p?.providerId === 'string' &&
          /^provider:[a-z0-9][a-z0-9._-]{0,118}$/.test(p.providerId) &&
          typeof p.venueId === 'string' &&
          venueLabel.test(p.venueId) &&
          typeof p.accepted === 'boolean' &&
          (p.firstFailure === undefined || validIncidentFailure(p.firstFailure)) &&
          (p.completeGraph === undefined || p.completeGraph === true) &&
          Number.isSafeInteger(p.requests) &&
          p.requests >= 0 &&
          Array.isArray(p.codes) &&
          p.codes.length <= 32 &&
          p.codes.every(
            (c) =>
              typeof c === 'string' && (c === '[redacted]' || /^[a-z][a-z0-9-]{0,95}$/.test(c)),
          ),
      ) &&
      new Set(providers.map((p) => p.providerId)).size === providers.length &&
      (scope === undefined || ['weekly', 'full', 'scoped', 'network-retry'].includes(scope)) &&
      (scope !== 'scoped' || new Set(providers.map((p) => p.venueId)).size === 1) &&
      (scope !== 'network-retry' ||
        (providers.length === 1 &&
          meta.event === 'workflow_dispatch' &&
          meta.actor?.login === 'github-actions[bot]')) &&
      (publicationFingerprint === undefined ||
        (typeof publicationFingerprint === 'string' &&
          /^[a-f0-9]{64}$/.test(publicationFingerprint) &&
          scope !== 'scoped' &&
          providers.some((p) => p.accepted))),
    'Invalid or duplicate provider observations in incident summary',
  );
  return { providers, meta, collectorRunId, scope, publicationFingerprint };
}

// Issue records locate observations. Only Actions artifacts supply evidence
// for routing or for claiming a later provider acceptance.
export async function readIncidentRouting(
  run,
  attempt,
  request = api,
  download = downloadSummary,
  summaryFor = (id, exactAttempt) => readCollectionSummary(id, exactAttempt, request, download),
) {
  const { providers, meta, collectorRunId } = await summaryFor(run, attempt);
  const rejected = new Map(
    providers?.filter((p) => !p.accepted).map((p) => [p.providerId, p.venueId]),
  );
  const matches = new Map();
  const incomplete = new Set();
  const start = Date.parse(meta.run_started_at),
    end = Date.parse(meta.updated_at);
  const since = encodeURIComponent(new Date(start).toISOString());
  const optional = async (path) => {
    try {
      return await request(path);
    } catch {
      return null;
    }
  };
  // Refuse to draw completeness conclusions from a truncated list.
  const recent = await optional(`issues?state=all&labels=incident&since=${since}&per_page=100`);
  if (Array.isArray(recent) && recent.length < 100) {
    for (const issue of recent) {
      const { providerId, venueId } = providerIncident(issue) ?? {};
      if (
        !providerId ||
        (providers && rejected.get(providerId) !== venueId) ||
        !(Date.parse(issue.created_at) <= end)
      )
        continue;
      const first = issueObservation(issue, true);
      const initialMatch =
        attempt === 1 && first?.run === run && first.time >= start && first.time <= end;
      const comments =
        issue.comments === 0 ? [] : await optional(`issues/${issue.number}/comments?per_page=100`);
      const complete = Array.isArray(comments) && comments.length < 100;
      if (!complete) incomplete.add(providerId);
      const observations = complete
        ? comments.map((c) => issueObservation(c, false)).filter(Boolean)
        : [];
      if (
        !initialMatch &&
        !observations.some(
          (o) =>
            o.run === run &&
            o.attempt === attempt &&
            !o.accepted &&
            o.time >= start &&
            o.time <= end,
        )
      )
        continue;
      const found = matches.get(providerId) ?? [];
      const ownComments = complete
        ? comments.filter((c) => actionsBot(c) && c.body?.startsWith('<!-- collector-run:'))
        : [];
      // For a handoff, absence of a newer observation must be evidenced by the
      // whole comment list. The historical route can still be reported without it.
      const history =
        complete &&
        comments.length === issue.comments &&
        first &&
        ownComments.length === observations.length &&
        [first, ...observations].every((o) => Number.isFinite(o.time))
          ? [first, ...observations].sort((a, b) => b.time - a.time)
          : [];
      found.push({ issue, venueId, observations, history });
      matches.set(providerId, found);
    }
  }
  const routes = providers
    ? reportIncidentRoutes(providers, attempt)
    : [...matches.keys()].map((providerId) => ({
        providerId,
        classification: 'unknown',
        routeAtRun: attempt === 1 ? 'hold-unverified-origin' : 'hold-rerun',
      }));
  const summaries = new Map();
  for (const row of routes) {
    if (collectorRunId && row.routeAtRun === 'investigate-isolated') {
      const observation = providers.find((p) => p.providerId === row.providerId);
      row.sourceId = observation.firstFailure.sourceId;
      row.httpStatus = observation.firstFailure.httpStatus;
      row.adapterVersion = observation.adapterVersion;
    }
    const found = matches.get(row.providerId);
    row.current = { issueState: 'unverified' };
    if (found?.length !== 1 || incomplete.has(row.providerId)) continue;
    const [{ issue, venueId, observations, history }] = found;
    row.current = { issue: issue.number, issueState: issue.state };
    if (
      row.routeAtRun === 'transient' ||
      (collectorRunId && row.routeAtRun === 'investigate-isolated')
    ) {
      const [latest, previous] = history;
      if (
        latest?.run === run &&
        !latest.accepted &&
        (latest.attempt === attempt || (attempt === 1 && latest.attempt === 0)) &&
        latest.time >= start &&
        latest.time <= end &&
        latest.time !== previous?.time &&
        !history.some((o) => o.run > run || (o.run === run && o.attempt > attempt))
      )
        row.current.latestObservationVerified = true;
    }
    const [latest, prior] = observations
      .filter((o) => o.time > end)
      .sort((a, b) => b.time - a.time);
    if (
      !latest?.accepted ||
      latest.time === prior?.time ||
      latest.run <= run ||
      latest.attempt !== 1 ||
      issue.state !== 'closed'
    )
      continue;
    if (!summaries.has(latest.run))
      summaries.set(latest.run, await summaryFor(latest.run, 1).catch(() => null));
    const accepted = summaries.get(latest.run);
    if (
      accepted?.providers?.some(
        (p) => p.providerId === row.providerId && p.venueId === venueId && p.accepted,
      ) &&
      Date.parse(accepted.meta.run_started_at) >= start &&
      latest.time >= Date.parse(accepted.meta.run_started_at) &&
      latest.time <= Date.parse(accepted.meta.updated_at)
    )
      row.current.supersededByAcceptedRun = latest.run;
  }
  return {
    mode: 'report-only',
    repairAuthorized: false,
    run,
    attempt,
    headSha: meta.head_sha,
    originEvidence: providers ? 'verified-summary' : 'summary-unavailable',
    ...(collectorRunId && { collectorRunId }),
    routes,
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  main(process.argv.slice(2)).catch((error) => {
    console.error(
      error.code === 'ERR_ASSERTION'
        ? error.message
        : 'Could not read the collector incident. Check gh access.',
    );
    process.exitCode = 1;
  });
