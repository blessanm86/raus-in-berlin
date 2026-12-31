import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { constants } from 'node:fs';
import { lstat, mkdtemp, open, opendir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonical, digest } from '../model-policy/admission.mjs';
import { localComparison } from '../model-policy/check.mjs';
import {
  generated,
  policyLimit,
  slug,
  venueCatalogPath,
  venuePolicyPath,
} from '../model-policy/layout.mjs';

const mainRef = 'refs/remotes/origin/main';
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
);
env.GIT_OPTIONAL_LOCKS = '0';

async function readRegular(path, limit) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const { size, mode, nlink } = await file.stat();
    assert(
      (mode & constants.S_IFMT) === constants.S_IFREG && nlink === 1 && !(mode & 0o111),
      'Expected a regular handoff file without execute bits or hard links',
    );
    assert(size <= limit, 'Handoff file exceeds size limit');
    const bytes = Buffer.alloc(size + 1);
    const { bytesRead } = await file.read(bytes, { length: bytes.length, position: 0 });
    assert(bytesRead === size, 'Handoff file changed while reading');
    return bytes.subarray(0, size);
  } finally {
    await file.close();
  }
}

/** `staged` must come from the trusted stageModelSuccessor caller, never from the stage tree. */
export async function prepareRepairReview({ repository, directory, staged }) {
  const { baseCommit, promotionHash, workerReportHash, reviewHandoff } = staged ?? {};
  const { slug: owner, version, fixturePath, filesHash } = reviewHandoff ?? {};
  assert(
    /^[a-f0-9]{40}$/.test(baseCommit) &&
      [promotionHash, workerReportHash, filesHash].every((hash) => /^[a-f0-9]{64}$/.test(hash)) &&
      typeof owner === 'string' &&
      slug.test(owner) &&
      typeof version === 'string' &&
      /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(version) &&
      new RegExp(`^tests/fixtures/${owner}/[\\w.-]+\\.json$`).test(fixturePath),
    'Trusted model staging result required',
  );

  const cwd = await realpath(repository);
  const git = (args, input, index) =>
    execFileSync(
      'git',
      [
        '--no-replace-objects',
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'commit.gpgSign=false',
        ...args,
      ],
      {
        cwd,
        env: index ? { ...env, GIT_INDEX_FILE: index } : env,
        input,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
        timeout: 10000,
      },
    ).trim();
  assert(git(['rev-parse', '--show-toplevel']) === cwd, 'Use the review checkout root');
  const checkCheckout = () => {
    assert(
      git(['rev-parse', '--verify', mainRef]) === baseCommit,
      'Stage is stale against origin/main',
    );
    assert(git(['rev-parse', 'HEAD']) === baseCommit, 'Review checkout must be at the staged base');
    assert(
      !git([
        'status',
        '--porcelain=v1',
        '--untracked-files=all',
        '--ignored=matching',
        '--ignore-submodules=none',
      ]),
      'Review checkout is dirty',
    );
  };
  checkCheckout();
  assert((await lstat(resolve(directory))).isDirectory(), 'Stage root must be a real directory');
  const stageRoot = await realpath(directory);
  const outside = relative(cwd, stageRoot);
  assert(
    outside.startsWith('../') || isAbsolute(outside),
    'Stage must be outside the review checkout',
  );

  const prefix = `${generated}${owner}/${version}/`;
  const receiptPath = prefix + 'worker-receipt.json';
  const policyPath = venuePolicyPath(owner);
  const paths = [
    ...['adapter.ts', 'bundle.json', 'installation.json', 'parser.mjs', 'worker-receipt.json'].map(
      (name) => prefix + name,
    ),
    venueCatalogPath(owner),
    policyPath,
    `apps/event-collector/${fixturePath}`,
  ].sort();
  // Walk only expected directories. Reject extra entries even if Git would ignore them.
  const files = new Map();
  async function readDirectory(parent, expected) {
    const children = Map.groupBy(expected, (path) => path.split('/')[0]);
    const directory = join(stageRoot, parent);
    for await (const entry of await opendir(directory)) {
      assert(children.has(entry.name), 'Stage has an unexpected entry');
      const path = parent + entry.name;
      const tails = children.get(entry.name).map((name) => name.slice(entry.name.length + 1));
      children.delete(entry.name);
      if (tails[0]) {
        assert(entry.isDirectory(), 'Expected a real stage directory');
        await readDirectory(path + '/', tails);
      } else {
        assert(entry.isFile(), 'Expected a regular stage file');
        files.set(
          path,
          await readRegular(join(stageRoot, path), path === policyPath ? policyLimit : 256 * 1024),
        );
      }
    }
    assert(!children.size, 'Stage has a missing entry');
  }
  await readDirectory('', paths);
  assert(
    digest(canonical(paths.map((path) => [path, digest(files.get(path))]))) === filesHash,
    'Stage bytes differ from trusted staging result',
  );
  assert(
    digest(files.get(receiptPath)) === workerReportHash,
    'Stage worker receipt differs from trusted staging result',
  );
  const transition = JSON.parse(files.get(policyPath)).transitions.at(-1);
  assert(
    transition?.kind === 'settled-parser-repair' &&
      transition.origin === 'model-output' &&
      transition.replayFixture === fixturePath &&
      transition.packages?.[0]?.workerReportHash === workerReportHash &&
      transition.packages[0].promotionHash === promotionHash,
    'Stage policy differs from trusted repair',
  );

  // Only pinned public bytes enter the object store. A temporary index avoids filters,
  // checkout hooks, candidate execution and any mutation to the review worktree/index.
  const temporary = await mkdtemp(join(tmpdir(), 'venue-repair-index-'));
  try {
    const index = join(temporary, 'index');
    git(['read-tree', baseCommit], undefined, index);
    const records = paths.map(
      (path) => `100644 ${git(['hash-object', '-w', '--stdin'], files.get(path))}\t${path}\0`,
    );
    git(['update-index', '-z', '--index-info'], records.join(''), index);
    const tree = git(['write-tree'], undefined, index);
    const branch = `repair-review/${owner}-${promotionHash}`;
    const ref = `refs/heads/${branch}`;
    const existing = () => {
      try {
        return git(['rev-parse', '--verify', '--quiet', ref]);
      } catch (error) {
        if (error.status === 1) return undefined;
        throw error;
      }
    };
    const verifyExisting = (commit) => {
      assert(
        git(['rev-list', '-n', '1', '--parents', commit]) === `${commit} ${baseCommit}` &&
          git(['rev-parse', `${commit}^{tree}`]) === tree,
        'Review branch already exists with different contents',
      );
    };
    let commit = existing();
    let created = false;
    if (commit) verifyExisting(commit);
    else
      commit = git([
        'commit-tree',
        tree,
        '-p',
        baseCommit,
        '-m',
        `Review settled parser repair for ${owner}`,
      ]);
    const replayTests = new Set();
    const outcome = await localComparison(baseCommit, commit, cwd, replayTests);
    assert(
      outcome === 'reviewed-generated-transition' &&
        replayTests.size === 1 &&
        replayTests.has(`tests/${owner}-generated-replay.test.ts`),
      'Review commit failed trusted repair admission',
    );
    checkCheckout();
    if (!existing()) {
      try {
        git(
          ['update-ref', '--no-deref', '--stdin'],
          `verify ${mainRef} ${baseCommit}\ncreate ${ref} ${commit}\n`,
        );
        created = true;
      } catch (error) {
        // A duplicate may have won the create-only transaction. Never replace its ref.
        if (!existing()) throw error;
      }
    }
    if (!created) {
      commit = existing();
      assert(commit, 'Review branch disappeared during handoff');
      verifyExisting(commit);
      checkCheckout();
    }
    return { branch, commit, created, baseCommit, outcome, replayTests: [...replayTests] };
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    assert(
      process.argv.length === 5,
      'Usage: prepare-repair-review.mjs STAGE TRUSTED_STAGE_RESULT_JSON REVIEW_CHECKOUT',
    );
    const [, , directory, resultPath, repository] = process.argv;
    const staged = JSON.parse(await readRegular(resultPath, 16 * 1024));
    console.log(JSON.stringify(await prepareRepairReview({ repository, directory, staged })));
  } catch (error) {
    // System/Git errors and JSON parse errors can quote candidate or workspace data.
    console.error(error.code === 'ERR_ASSERTION' ? error.message : 'Repair review handoff failed');
    process.exitCode = 1;
  }
}
