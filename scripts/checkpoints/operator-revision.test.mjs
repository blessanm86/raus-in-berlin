import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { resolveOperatorRevision } from './operator-revision.mjs';
test('only exact dispatcher or reviewed ancestor can supply operator code', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'reviewed-operator-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        ...args,
      ],
      { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    ).trim();
  git('init', '--initial-branch=main');
  git('commit', '--allow-empty', '-m', 'reviewed operator');
  const old = git('rev-parse', 'HEAD');
  git('commit', '--allow-empty', '-m', 'reviewed dispatcher');
  const current = git('rev-parse', 'HEAD');
  const context = { cwd, dispatchSha: current, ref: 'refs/heads/main', mode: 'migration-apply' };
  assert.deepEqual(resolveOperatorRevision(context), {
    schemaVersion: 1,
    dispatcherSha: current,
    operatorSha: current,
    pinned: false,
  });
  assert.equal(resolveOperatorRevision({ ...context, requestedSha: old }).operatorSha, old);
  assert.throws(
    () => resolveOperatorRevision({ ...context, requestedSha: old, backend: 'r2' }),
    /predates R2 support/,
  );
  assert.equal(resolveOperatorRevision({ ...context, backend: 'r2' }).operatorSha, current);
  for (const mode of ['verify-state', 'gc-apply', 'gc-plan', 'evidence-export', 'migration-plan'])
    assert.throws(
      () => resolveOperatorRevision({ ...context, requestedSha: old, mode }),
      /restricted/,
    );
  for (const bad of [
    'main',
    'refs/heads/main',
    old.slice(0, 8),
    '../other',
    old + ';echo bad',
    '0'.repeat(40),
  ])
    assert.throws(() => resolveOperatorRevision({ ...context, requestedSha: bad }));
  assert.throws(() => resolveOperatorRevision({ ...context, ref: 'refs/pull/1/merge' }));
  assert.throws(() => resolveOperatorRevision({ ...context, dispatchSha: old }), /exact dispatch/);
  git('checkout', '-b', 'unreviewed', old);
  git('commit', '--allow-empty', '-m', 'unreviewed fork');
  const fork = git('rev-parse', 'HEAD');
  git('checkout', 'main');
  assert.throws(
    () => resolveOperatorRevision({ ...context, requestedSha: fork }),
    /outside reviewed main/,
  );
});
