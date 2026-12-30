import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { selectLanes } from './select-lanes.mjs';

const apex = 'https://rausinberlin.de/';
const shaPattern = /^[a-f0-9]{40}$/;
const maxHomepageBytes = 4 * 1024 * 1024;

export function homepageReleaseSha(html) {
  // Match our own generated marker immediately after the charset, never a body,
  // script, or comment lookalike. Reject ambiguous heads rather than guessing.
  if (!/<\/body>\s*<\/html>\s*$/i.test(html)) return null;
  const head = /^<!doctype html>\s*<html\b[^>]*>\s*<head>([\s\S]*?)<\/head>/i.exec(html)?.[1];
  if (
    !head ||
    [...head.matchAll(/<meta\b[^>]*\bname\s*=\s*["']?release-sha(?=["'\s>])/gi)].length !== 1
  )
    return null;
  return (
    /^\s*<meta charset="utf-8"\s*\/?>\s*<meta name="release-sha" content="([a-f0-9]{40})"\s*\/?>/.exec(
      head,
    )?.[1] ?? null
  );
}

export async function readPublicRelease(timeoutMs, request = fetch) {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const response = await request(apex, {
      signal,
      redirect: 'error',
      headers: { 'Cache-Control': 'no-cache', Pragma: 'no-cache' },
    });
    const age = response.headers.get('age') ?? '0';
    const cache = response.headers.get('x-vercel-cache')?.toUpperCase();
    const unavailable =
      response.status !== 200
        ? `public HTTP ${response.status}`
        : !/^text\/html(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')
          ? 'public response is not HTML'
          : !/^\d+$/.test(age) ||
              cache === 'STALE' ||
              /\b(?:110|111)\s/.test(response.headers.get('warning') ?? '')
            ? 'public response is stale or has invalid cache metadata'
            : null;
    if (unavailable) {
      void response.body?.cancel().catch(() => {});
      return { reason: unavailable };
    }

    const chunks = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > maxHomepageBytes)
        return { reason: 'public homepage exceeds the verification size limit' };
      chunks.push(chunk);
    }
    const body = Buffer.concat(chunks);
    const html = body.toString('utf8');
    const sha = homepageReleaseSha(html);
    if (!sha) return { reason: 'public homepage has no valid release marker' };
    const programmes = [...html.matchAll(/<div\b[^>]*\sdata-programme(?=\s|>)[^>]*>/g)];
    const dataGeneratedAt =
      programmes.length === 1
        ? programmes[0][0].match(/\sdata-generated-at="([0-9T:.Z-]+)"/)?.[1]
        : undefined;
    // Vercel serves ordinary static HITs scoped to a deployment. Their bytes
    // can match our own artifact, but never excuse a different uploaded SHA.
    return {
      sha,
      checksum: createHash('sha256').update(body).digest('hex'),
      cached: Number(age) > 0 || cache === 'HIT',
      dataGeneratedAt,
    };
  } catch {
    return {
      reason: signal.aborted ? 'public request timed out' : 'public request or body read failed',
    };
  }
}

export function publicationTimestamp(value, now) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) return undefined;
  const time = Date.parse(value);
  if (time <= now && new Date(time).toISOString() === value.replace(/(:\d\d)Z$/, '$1.000Z'))
    return time;
}

export function assessPublishedData(live, expected, pointerWrittenAt, now) {
  const liveAt = publicationTimestamp(live, now);
  const expectedAt = publicationTimestamp(expected, now);
  if (
    liveAt === undefined ||
    expectedAt === undefined ||
    !(pointerWrittenAt > 0 && pointerWrittenAt <= now)
  )
    return 'unknown';
  if (liveAt === expectedAt) return 'current';
  // The pointer's write time starts the grace period, including on rollback
  // when the selected snapshot could already be days old.
  return now - Math.max(pointerWrittenAt, expectedAt) > 2 * 3_600_000 ? 'mismatch' : 'waiting';
}

async function watchPublishedData(live, now) {
  try {
    const [{ privateStorage }, publication] = await Promise.all([
      import('../checkpoints/private-storage.mjs'),
      import('../collection/snapshot-publication.mjs'),
    ]);
    const store = privateStorage({ readOnly: true });
    const pointer = await publication.readPublicationPointer(store);
    if (!pointer) return 'unknown';
    const { snapshot } = await publication.readSnapshotPublication(store, pointer);
    const metadata = await store.head('public-programme/v1/latest.json');
    if (metadata?.etag !== pointer.etag.replace(/^W\//, '')) return 'unknown';
    return assessPublishedData(live, snapshot.generatedAt, metadata.uploadedAt.getTime(), now);
  } catch {
    // SDK errors may include credentialed URLs. Unknown evidence never clears an incident.
    return 'unknown';
  }
}

export async function exportPublicationGauge(
  generatedAtMs,
  { DASH0_OTLP_ENDPOINT: endpoint, DASH0_DATASET: dataset, DASH0_AUTH_TOKEN: token },
  request = fetch,
) {
  if (!endpoint || !dataset || !token) return;
  const timestamp = Number(generatedAtMs);
  const observedAt = Date.now();
  if (
    !Number.isSafeInteger(timestamp) ||
    String(timestamp) !== generatedAtMs ||
    timestamp > observedAt
  )
    return;
  try {
    const base = new URL(endpoint);
    if (
      base.protocol !== 'https:' ||
      base.pathname !== '/' ||
      base.username ||
      base.password ||
      base.search ||
      base.hash
    )
      throw Error();
    const attributes = [
      { key: 'service.name', value: { stringValue: 'raus-publication-watch' } },
      { key: 'deployment.environment.name', value: { stringValue: 'production' } },
    ];
    const metric = {
      name: 'publication.data.generatedAt',
      unit: 's',
      gauge: { dataPoints: [{ timeUnixNano: `${observedAt}000000`, asDouble: timestamp / 1000 }] },
    };
    const scopeMetrics = [{ scope: { name: 'publication-watch' }, metrics: [metric] }];
    const response = await request(new URL('/v1/metrics', base), {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(1_500),
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'Dash0-Dataset': dataset,
      },
      body: JSON.stringify({ resourceMetrics: [{ resource: { attributes }, scopeMetrics }] }),
    });
    void response.body?.cancel().catch(() => {});
    if (!response.ok) throw Error();
  } catch {
    // Do not put endpoint, credentials or backend response details in the job log.
    console.warn('publication-metric-export-failed');
  }
}

export function assessRelease(history, observation, release, checksum, now) {
  const live = history.findIndex((commit) => commit.sha === observation.sha);
  const target = history.findIndex((commit) => commit.sha === release);
  const firstUndeployed =
    live > 0 ? history.slice(0, live).findLast((commit) => commit.needsDeployment !== false) : null;
  const stale =
    firstUndeployed && now - firstUndeployed.committedAt > 2 * 60 * 60 ? firstUndeployed : null;
  if (live < 0)
    return {
      live: 'unknown',
      reason: observation.reason ?? 'public SHA is not on trusted main first-parent history',
    };
  if (live === target && observation.checksum === checksum) return { live: 'exact', stale };
  if (live === target)
    return {
      live: 'unverified',
      stale,
      reason: 'public homepage bytes do not match the uploaded checksum',
    };
  if (target >= 0 && live < target && !observation.cached) return { live: 'newer', stale };
  return {
    live: 'different',
    stale,
    deploymentCurrent: !firstUndeployed,
    reason:
      target < 0
        ? 'upload SHA is not on trusted main first-parent history'
        : live > target
          ? 'an older main release is public'
          : 'cached response cannot prove a newer release is live',
  };
}

export async function confirmPublicRelease(
  history,
  release,
  checksum,
  { probe = readPublicRelease, deadlineMs = 120_000, intervalMs = 5_000 } = {},
) {
  const deadline = performance.now() + deadlineMs;
  let result;
  do {
    const remaining = Math.max(1, Math.floor(deadline - performance.now()));
    const observation = await probe(Math.min(remaining, 8_000));
    result = {
      ...assessRelease(history, observation, release, checksum, Date.now() / 1000),
      observedSha: observation.sha,
      cached: observation.cached,
      dataGeneratedAt: observation.dataGeneratedAt,
    };
    if (release === undefined || result.live === 'exact' || result.live === 'newer') break;
    const wait = deadline - performance.now();
    if (wait <= 0) break;
    await setTimeout(Math.min(intervalMs, wait));
  } while (performance.now() < deadline);
  return result;
}

export function productionWatchEvidence(history, result, scheduledSha) {
  const scheduled = history.findIndex((commit) => commit.sha === scheduledSha);
  if (scheduled < 0) return { status: 'indeterminate', sha: '' };
  if (result.live === 'unknown') return { status: 'age-unknown', sha: '' };
  const live = history.findIndex((commit) => commit.sha === result.observedSha);
  if (result.live !== 'different' || live < 0 || !shaPattern.test(result.observedSha))
    return { status: 'indeterminate', sha: '' };
  const status = result.stale
    ? 'stale'
    : result.deploymentCurrent
      ? 'current'
      : live < scheduled && result.cached === false
        ? 'newer'
        : 'not-stale';
  return { status, sha: result.observedSha };
}

export function mainReleaseHistory(cwd) {
  const git = (...args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  return git('log', '--first-parent', '--format=%H %ct', 'HEAD')
    .trim()
    .split('\n')
    .map((line) => {
      const [sha, timestamp] = line.split(' ');
      return {
        sha,
        committedAt: Number(timestamp),
        // Only inspect commits later than the live release. The web project's
        // shared dependency (events) and non-graph build inputs are path rules.
        get needsDeployment() {
          try {
            const files = git('diff', '--name-only', '--no-renames', '-z', `${sha}^1`, sha)
              .split('\0')
              .filter(Boolean);
            return selectLanes({ event: 'push', files, affectedProjects: [] }).browser;
          } catch {
            return true;
          }
        },
      };
    });
}

const directlyInvoked =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (directlyInvoked && process.argv[2] === '--export-publication-gauge') {
  await exportPublicationGauge(process.env.PUBLIC_GENERATED_AT_MS, process.env);
} else if (directlyInvoked) {
  // HEAD is a full read-only checkout of the trusted main ref, not the upload,
  // an API comparison rooted in the public SHA, or a PR head merged as a parent.
  const history = mainReleaseHistory();
  const {
    UPLOAD_OUTCOME,
    RELEASE_SHA,
    HOMEPAGE_CHECKSUM,
    PUBLICATION_FINGERPRINT,
    PUBLIC_RELEASE_RECEIPT,
    GITHUB_STEP_SUMMARY,
    GITHUB_OUTPUT,
    WATCH_BASE_SHA,
  } = process.env;
  const uploaded = UPLOAD_OUTCOME === 'success';
  if (uploaded) {
    assert.match(RELEASE_SHA, shaPattern);
    assert.match(HOMEPAGE_CHECKSUM, /^[a-f0-9]{64}$/);
  }
  const result = await confirmPublicRelease(
    history,
    uploaded ? RELEASE_SHA : undefined,
    HOMEPAGE_CHECKSUM,
  );
  const { live, observedSha, reason, stale } = result;
  function report(heading, message, annotation) {
    console.log(
      annotation ? `::${annotation} title=${heading}::${message}` : `${heading}: ${message}`,
    );
    appendFileSync(GITHUB_STEP_SUMMARY, `## ${heading}\n\n${message}\n\n`);
  }
  if (uploaded) {
    if (live === 'exact') {
      report(
        'UPLOADED, LIVE',
        `Public release ${observedSha}; homepage SHA-256 matches the uploaded artifact: ${HOMEPAGE_CHECKSUM}.`,
      );
      if (PUBLIC_RELEASE_RECEIPT && /^[a-f0-9]{64}$/.test(PUBLICATION_FINGERPRINT ?? '')) {
        try {
          mkdirSync(dirname(PUBLIC_RELEASE_RECEIPT), { recursive: true });
          writeFileSync(
            PUBLIC_RELEASE_RECEIPT,
            JSON.stringify({
              schemaVersion: 1,
              publicationFingerprint: PUBLICATION_FINGERPRINT,
            }),
            { flag: 'wx' },
          );
        } catch {
          console.warn('public-release-receipt-unavailable');
        }
      }
    } else if (live === 'newer')
      report(
        'UPLOADED, NOT LIVE',
        `Upload ${RELEASE_SHA} is not public; strictly newer trusted main release ${observedSha} is live.`,
        'notice',
      );
    else {
      report(
        'UPLOADED, NOT LIVE',
        `Could not confirm ${RELEASE_SHA}: ${reason}${observedSha ? ` (${observedSha})` : ''}.`,
        'error',
      );
      process.exitCode = 1;
    }
  }
  if (stale) {
    report(
      'PRODUCTION RELEASE STALE',
      `Main ${history[0].sha} is not live. The first outstanding main commit ${stale.sha} dates from ${new Date(stale.committedAt * 1000).toISOString()} (over two hours ago); the public release is ${observedSha}.`,
      'warning',
    );
  } else if (live === 'unknown') {
    report(
      'PRODUCTION RELEASE AGE UNKNOWN',
      `Cannot establish deployment age: ${reason}.`,
      'warning',
    );
  } else if (!uploaded) {
    report(
      'PRODUCTION RELEASE AGE CHECK',
      result.deploymentCurrent
        ? `Public release ${observedSha} covers all deployment-required changes on main.`
        : `Public release ${observedSha} is behind current main ${history[0].sha}; the outstanding interval is not over two hours.`,
    );
  }
  if (WATCH_BASE_SHA) {
    const { status, sha } = productionWatchEvidence(history, result, WATCH_BASE_SHA);
    appendFileSync(GITHUB_OUTPUT, `status=${status}\nsha=${sha}\n`);
    const generatedAt = publicationTimestamp(result.dataGeneratedAt, Date.now());
    if (generatedAt !== undefined)
      appendFileSync(GITHUB_OUTPUT, `generated-at-ms=${generatedAt}\n`);
    const data = await watchPublishedData(result.dataGeneratedAt, Date.now());
    report(
      'PRODUCTION DATA WATCH',
      `R2 publication: ${data}.`,
      data === 'unknown' ? 'warning' : undefined,
    );
    appendFileSync(GITHUB_OUTPUT, `data-status=${data}\n`);
  }
}
