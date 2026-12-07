import { assessVenueTree } from './admission.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const sha = /^[a-f0-9]{40}$/;
const repositoryName = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const git = (cwd, args, maxBuffer, encoding) =>
  execFileSync(
    'git',
    ['--no-replace-objects', '-c', `safe.directory=${realpathSync(cwd)}`, ...args],
    { cwd, encoding, maxBuffer, timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'] },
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
  git(cwd, ['cat-file', '-e', `${revision}^{commit}`]);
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

export function localComparison(base, revision, cwd = process.cwd(), replayTests) {
  return assessVenueTree(
    localTree(revision, cwd),
    localTree(base, cwd),
    (id, max) => {
      assert.match(id, sha);
      return git(cwd, ['cat-file', 'blob', id], max);
    },
    replayTests,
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

export async function githubJson(path, token, fetcher, limit = 8 * 1024 * 1024) {
  assert(token, 'Read-only repository token required');
  const response = await fetcher(`https://api.github.com/${path}`, {
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' },
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
  });
  assert(response.ok, `Repository metadata unavailable (${response.status})`);
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    assert(bytes <= limit, 'Repository metadata exceeds bound');
    chunks.push(Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/** Candidate objects are fetched by exact SHA; neither comparison checks out or imports them. */
export async function githubComparison({
  repository,
  base,
  revision,
  token,
  fetcher = fetch,
  replayTests,
}) {
  assert.match(repository, repositoryName);
  assert.match(base, sha, 'Trusted base must be an exact commit SHA');
  assert.match(revision, sha, 'Candidate must be an exact commit SHA');
  const read = (path, max) => githubJson(`repos/${repository}/git/${path}`, token, fetcher, max);
  async function treeAt(id) {
    const commit = await read(`commits/${id}`);
    assert(commit.sha === id && sha.test(commit.tree?.sha), 'Missing or mismatched commit');
    const tree = await read(`trees/${commit.tree.sha}?recursive=1`);
    assert.equal(tree.sha, commit.tree.sha, 'Mismatched tree');
    return tree;
  }
  const [head, accepted] = await Promise.all([treeAt(revision), treeAt(base)]);
  return assessVenueTree(
    head,
    accepted,
    async (id, limit) => {
      const blob = await read(`blobs/${id}`, limit * 2 + 4096);
      assert(
        blob.sha === id &&
          blob.encoding === 'base64' &&
          typeof blob.content === 'string' &&
          Number.isSafeInteger(blob.size) &&
          blob.size >= 0 &&
          blob.size <= limit,
        'Invalid repository blob',
      );
      const bytes = Buffer.from(blob.content, 'base64');
      assert.equal(bytes.length, blob.size, 'Truncated repository blob');
      return bytes;
    },
    replayTests,
  );
}

export async function check(args, env = process.env) {
  const worktree = resolve(fileURLToPath(new URL('../..', import.meta.url)));
  const replayTests = new Set();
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
      token: env.GH_TOKEN,
      replayTests,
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
    outcome = await localComparison(base, revision, worktree, replayTests);
  }
  return {
    schemaVersion: 2,
    base,
    revision,
    outcome,
    replayTests: [...replayTests],
    modelOriginClaimed: false,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  check(process.argv.slice(2))
    .then((result) => console.log(JSON.stringify(result)))
    .catch((error) => {
      console.error(`Venue model policy blocked: ${error.message}`);
      process.exitCode = 1;
    });
}
