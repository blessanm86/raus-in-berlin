import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { validIncidentFailure } from './incident-evidence.mjs';

const repository = 'blessanm86/raus-in-berlin';
const gh = (...args) =>
  execFileSync('gh', args, {
    encoding: 'utf8',
    timeout: 60_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
const api = (path) => JSON.parse(gh('api', `repos/${repository}/${path}`));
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

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  main(process.argv.slice(2)).catch((error) => {
    console.error(
      error.code === 'ERR_ASSERTION'
        ? error.message
        : 'Could not read the collector incident. Check gh access.',
    );
    process.exitCode = 1;
  });
