import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { localComparison, localTree } from './check.mjs';
import { policyPath, venuePolicyPath } from './layout.mjs';

const gitEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
);
export const git = (cwd, ...args) =>
  execFileSync('git', args, {
    cwd,
    env: { ...gitEnv, GIT_NO_REPLACE_OBJECTS: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    maxBuffer: 2 * 1024 * 1024,
    timeout: 10_000,
  }).trim();
const venueRoot = 'apps/event-collector/src/venues';

export async function verifyMergedInstallation(root, approval, baseline, proof) {
  const { installationCommit: installed, acceptedMainCommit: main } = approval;
  for (const rev of [installed, main, baseline.commit]) assert.match(rev, /^[a-f0-9]{40}$/);
  assert.equal(git(root, 'rev-parse', 'HEAD'), main);
  assert.equal(git(root, 'rev-parse', 'refs/remotes/origin/main'), main);
  assert.equal(git(root, 'status', '--porcelain', '--untracked-files=no'), '');
  git(root, 'merge-base', '--is-ancestor', installed, main);
  const parent = git(root, 'rev-parse', installed + '^1');
  git(root, 'merge-base', '--is-ancestor', baseline.commit, parent);
  const before = git(root, 'rev-parse', parent + ':' + venueRoot);
  const after = git(root, 'rev-parse', installed + ':' + venueRoot);
  assert.equal(git(root, 'rev-parse', main + ':' + venueRoot), after);
  assert.notEqual(before, after);
  const { files, artifactHash, baselineHash, replayEvidenceHash, attemptReceiptHash } = proof;
  const byPath = (a, b) => a.path.localeCompare(b.path, 'en');
  const evidence = {
    origin: 'model-output',
    baselineHash,
    artifactHash,
    replayEvidenceHash,
    attemptReceiptHash,
    reviewHash: approval.reviewHash,
  };
  const dependencies = [...baseline.dependencies, ...(baseline.typeDependencies ?? [])]
    .filter((file) => !files.some((replacement) => replacement.path === file.path))
    .sort(byPath);
  const installationPolicy = git(root, 'ls-tree', parent, '--', policyPath)
    ? policyPath
    : venuePolicyPath(baseline.providerDirectory);
  const prior = git(root, 'ls-tree', parent, '--', installationPolicy)
    ? JSON.parse(git(root, 'show', parent + ':' + installationPolicy))
    : { schemaVersion: 2, transitions: [] };
  if (prior.schemaVersion === 1) {
    // Historical receipts keep their original two-PR proof, not permanent catalog pins.
    assert.equal(
      git(root, 'rev-parse', installed + ':' + policyPath),
      git(root, 'rev-parse', parent + ':' + policyPath),
    );
    const transitions = prior.legacyTransitions.filter(
      (item) => item.fromTreeSha === before && item.toTreeSha === after,
    );
    assert.equal(transitions.length, 1);
    const [transition] = transitions;
    assert.deepEqual(
      {
        ...transition,
        replacements: [...transition.replacements].sort(byPath),
        dependencies: [...transition.dependencies].sort(byPath),
      },
      {
        ...evidence,
        providerId: baseline.providerId,
        providerDirectory: baseline.providerDirectory,
        baselineCommit: baseline.commit,
        fromTreeSha: before,
        toTreeSha: after,
        replacements: files.map(({ sourceHash: _sourceHash, ...file }) => file).sort(byPath),
        dependencies,
      },
    );
  } else {
    await localComparison(parent, installed, root);
    const next = JSON.parse(git(root, 'show', installed + ':' + installationPolicy));
    const transitions = next.transitions
      .slice(prior.transitions.length)
      .filter((item) => item.artifactHash === artifactHash);
    assert.equal(transitions.length, 1);
    const [transition] = transitions;
    assert.deepEqual(transition.providerDirectories, [baseline.providerDirectory]);
    for (const [key, value] of Object.entries(evidence)) assert.equal(transition[key], value);
    assert.deepEqual(
      [...transition.replacements].sort(byPath),
      files.map(({ path, sourceHash }) => ({ path, sourceHash })).sort(byPath),
    );
  }
  // A retry still requires the exact runtime inputs that were replayed; these
  // are checked here, not pinned for all later repository work by admission.
  const mainTree = new Map(localTree(main, root).tree.map((entry) => [entry.path, entry]));
  for (const file of [
    ...dependencies,
    ...files.map((row) => ({
      path: row.path,
      gitBlobSha: row.afterGitBlobSha,
    })),
  ]) {
    const entry = mainTree.get(file.path);
    assert(entry?.mode === '100644' && entry.type === 'blob' && entry.sha === file.gitBlobSha);
  }
}
