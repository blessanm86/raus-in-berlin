import { assessVenueTree } from './admission.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const sha = /^[a-f0-9]{40}$/;
const repositoryName = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const git = (cwd, args, maxBuffer, encoding, timeout = 10000) =>
  execFileSync(
    'git',
    ['--no-replace-objects', '-c', `safe.directory=${realpathSync(cwd)}`, ...args],
    { cwd, encoding, maxBuffer, timeout, stdio: ['ignore', 'pipe', 'pipe'] },
  );

function resolveCommit(cwd, revision) {
  return git(
    cwd,
    ['rev-parse', '--verify', '--end-of-options', `${revision}^{commit}`],
    undefined,
    'utf8',
  ).trim();
}

export function localTree(revision, cwd = process.cwd()) {
  assert.match(revision, sha, 'An exact commit SHA is required');
  assert.equal(git(cwd, ['cat-file', '-t', revision], undefined, 'utf8').trim(), 'commit');
  const entry = git(cwd, ['ls-tree', '-r', '-t', '-z', revision], 8 * 1024 * 1024, 'utf8');
  const records = entry
    .split('\0')
    .filter(Boolean)
    .map((line) => {
      const match = /^(\d{6}) (tree|blob|commit) ([a-f0-9]{40})\t(.+)$/.exec(line);
      assert(match && !match[4].includes('\uFFFD'), 'Invalid Git tree record');
      return { mode: match[1], type: match[2], sha: match[3], path: match[4] };
    });
  return { truncated: false, tree: records };
}

export function localComparison(base, revision, cwd = process.cwd(), replayTests, comparison) {
  return assessVenueTree(
    localTree(revision, cwd),
    localTree(base, cwd),
    (id, max) => {
      assert.match(id, sha);
      return git(cwd, ['cat-file', 'blob', id], max);
    },
    replayTests,
    comparison,
  );
}

export function pullRequestRevision(event, repository) {
  assert.match(repository, repositoryName);
  assert.equal(event.repository?.full_name, repository);
  assert.equal(event.pull_request?.base?.repo?.full_name, repository);
  assert.equal(event.pull_request.base.ref, 'main');
  assert.match(event.pull_request.base.sha, sha);
  assert.match(event.pull_request.head?.sha, sha);
  return event.pull_request.head.sha;
}

export function requireGitHubStatus(response, expected, message) {
  if ([403, 429].includes(response.status)) {
    const retry = response.headers.get('retry-after');
    const reset = response.headers.get('x-ratelimit-reset');
    const until =
      retry && /^\d+$/.test(retry)
        ? Date.now() + Number(retry) * 1000
        : retry
          ? Date.parse(retry)
          : reset &&
              /^\d+$/.test(reset) &&
              (response.status === 429 || response.headers.get('x-ratelimit-remaining') === '0')
            ? Number(reset) * 1000
            : NaN;
    const date = new Date(until);
    if (Number.isFinite(date.getTime()))
      throw new Error(
        `GitHub API rate-limited until ${date.toISOString()} (HTTP ${response.status})`,
      );
  }
  assert(expected, message);
}

export async function githubJson(path, token, fetcher, limit = 8 * 1024 * 1024) {
  assert(token, 'Read-only repository token required');
  const response = await fetcher(`https://api.github.com/${path}`, {
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' },
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
  });
  requireGitHubStatus(
    response,
    response.ok,
    `Repository metadata unavailable (${response.status})`,
  );
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    assert(bytes <= limit, 'Repository metadata exceeds bound');
    chunks.push(Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/** Fetch Git objects from the public repository, outside the REST budget and without a worktree. */
export async function githubComparison({ repository, base, revision, replayTests, comparison }) {
  assert.match(repository, repositoryName);
  assert.match(base, sha, 'Trusted base must be an exact commit SHA');
  assert.match(revision, sha, 'Candidate must be an exact commit SHA');
  const objects = await mkdtemp(join(tmpdir(), 'venue-policy-objects-'));
  try {
    git(objects, ['init', '--bare', '--object-format=sha1', '--template=']);
    git(
      objects,
      [
        '-c',
        'credential.helper=',
        '-c',
        'http.extraHeader=',
        '-c',
        'fetch.fsckObjects=true',
        'fetch',
        '--depth=1',
        '--no-tags',
        '--no-recurse-submodules',
        '--no-auto-maintenance',
        '--no-write-fetch-head',
        `https://github.com/${repository}.git`,
        ...new Set([base, revision]),
      ],
      undefined,
      undefined,
      45000,
    );
    return await localComparison(base, revision, objects, replayTests, comparison);
  } finally {
    await rm(objects, { recursive: true, force: true });
  }
}

export async function check(args, env = process.env) {
  const worktree = resolve(fileURLToPath(new URL('../..', import.meta.url)));
  const replayTests = new Set();
  const comparison = {};
  let base, revision, outcome;
  if (args.length === 1 && ['--github-pr', '--deploy'].includes(args[0])) {
    // --deploy is the compatibility name used by BLE-358's trusted-base checkout.
    base = git(worktree, ['rev-parse', 'HEAD'], undefined, 'utf8').trim();
    if (args[0] === '--github-pr') {
      assert.equal(env.GITHUB_EVENT_NAME, 'pull_request_target');
      const event = JSON.parse(await readFile(env.GITHUB_EVENT_PATH, 'utf8'));
      revision = pullRequestRevision(event, env.GITHUB_REPOSITORY);
      assert.equal(event.pull_request.base.sha, base, 'Wrong trusted checkout');
    } else revision = env.RELEASE_SHA;
    outcome = await githubComparison({
      repository: env.GITHUB_REPOSITORY,
      base,
      revision,
      replayTests,
      comparison,
    });
  } else {
    if (args.length === 1 && args[0] && !args[0].startsWith('-')) {
      [revision] = args;
      base = 'refs/remotes/origin/main';
    } else {
      assert(
        args.length === 4 && args[0] === '--revision' && args[2] === '--base',
        'Usage: check.mjs <ref> | --revision <ref> --base <ref> | --github-pr | --deploy',
      );
      [, revision, , base] = args;
    }
    revision = resolveCommit(worktree, revision);
    base = resolveCommit(worktree, base);
    outcome = await localComparison(base, revision, worktree, replayTests, comparison);
  }
  return {
    schemaVersion: 2,
    base,
    revision,
    outcome,
    replayTests: [...replayTests],
    ...(comparison.members && { engineMembers: comparison.members }),
    modelOriginClaimed: false,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.slice(2).some((arg) => ['--github-pr', '--deploy'].includes(arg)))
    console.error('Venue admission GitHub REST requests: 0 (Git transport)');
  check(process.argv.slice(2))
    .then((result) => console.log(JSON.stringify(result)))
    .catch((error) => {
      console.error(`Venue model policy blocked: ${error.message}`);
      process.exitCode = 1;
    });
}
