import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { pendingCollection, replayMatches, shouldRebase } from '../collection/venue-ship.mjs';
import { check, githubJson, localComparison, localTree, pullRequestRevision } from './check.mjs';

const base = 'b'.repeat(40),
  revision = 'a'.repeat(40),
  treeSha = 'c'.repeat(40);
const repository = 'owner/repo';
const generated = 'apps/event-collector/src/generated-venues';
const legacy = 'apps/event-collector/src/venues';
const policy = 'scripts/model-policy/policy.json';

test('shipping waits for PR dispatchers and unfinished main collections even without jobs', () => {
  const dispatcher = { head_branch: 'venue-fix', status: 'in_progress' };
  const writer = { head_branch: 'main', status: 'queued' };
  const completed = { status: 'completed', conclusion: 'failure' };
  const request = (path) => {
    const { pathname, searchParams } = new URL(path, 'https://api.github.com');
    const runs = pathname.endsWith('/collector-recollect.yml/runs')
      ? [dispatcher]
      : [...Array(30).fill(completed), writer];
    const branch = searchParams.get('branch');
    const size = Number(searchParams.get('per_page'));
    const offset = (Number(searchParams.get('page')) - 1) * size;
    return {
      total_count: runs.length,
      workflow_runs: runs
        .slice(offset, offset + size)
        .filter((r) => !branch || (r.head_branch ?? 'main') === branch),
    };
  };
  assert.equal(pendingCollection(request), dispatcher);
  dispatcher.status = 'completed';
  assert.equal(pendingCollection(request), writer);
  writer.status = 'pending';
  assert.equal(pendingCollection(request), writer);
  writer.status = 'completed';
  assert.equal(pendingCollection(request), undefined);
});

test('venue shipping keeps a clean divergent head unless paths overlap or GitHub reports conflict', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'venue-ship-paths-'));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const commit = async (path, content) => {
    await writeFile(join(cwd, path), content);
    git('add', path);
    git('commit', '-qm', `change ${path}`);
    return git('rev-parse', 'HEAD');
  };
  try {
    git('init', '-qb', 'main');
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@example.invalid');
    const fork = await commit('programme', 'original');
    git('switch', '-qc', 'venue');
    const head = await commit('programme', 'PR edits the original path');
    git('switch', '-q', 'main');
    const main = await commit('other venue', 'unrelated');
    assert.equal(shouldRebase({ fork, main, head, mergeable: true }, cwd), false);
    assert.equal(shouldRebase({ fork, main, head, mergeable: false }, cwd), true);
    git('mv', 'programme', 'renamed programme');
    git('commit', '-qm', 'rename');
    assert.equal(shouldRebase({ fork, main: 'HEAD', head, mergeable: true }, cwd), true);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test('shipping rejects old attempts, stale bases and replay omissions for the exact head', () => {
  const description = `Required venue replay passed (PR #27, base ${base})`;
  const target_url = `https://github.com/${repository}/actions/runs/41/attempts/2`;
  const replay = { state: 'success', description, target_url };
  const web = {
    status: 'completed',
    conclusion: 'success',
    head_sha: revision,
    id: 41,
    run_attempt: 2,
  };
  const exact = { replay, web, repository, base, head: revision, number: 27, needsReplay: true };
  assert.equal(replayMatches(exact), true);
  assert.equal(
    replayMatches({ ...exact, replay: { ...replay, target_url: target_url.replace('/2', '/1') } }),
    false,
  );
  assert.equal(replayMatches({ ...exact, base: treeSha }), false);
  assert.equal(replayMatches({ ...exact, head: treeSha }), false);
  assert.equal(
    replayMatches({
      ...exact,
      replay: {
        ...replay,
        description: description.replace(
          'Required venue replay passed',
          'No venue replay required',
        ),
      },
    }),
    false,
  );
});

test('local check resolves revision and base refs to the checked commit SHAs', async () => {
  const head = execFileSync('git', ['log', '-1', '--format=%H'], {
    cwd: new URL('../..', import.meta.url),
    encoding: 'utf8',
  }).trim();
  const result = await check(['--revision', 'HEAD', '--base', 'HEAD~0']);
  assert.equal(result.revision, head);
  assert.equal(result.base, head);
  assert.equal(result.outcome, 'unchanged-venues');
  await assert.rejects(check(['--revision', 'HEAD^{tree}', '--base', 'HEAD']));
});

test('PR metadata selects an exact head and base from a main-targeting PR', () => {
  const event = {
    repository: { full_name: repository },
    pull_request: {
      base: { ref: 'main', sha: base, repo: { full_name: repository } },
      head: { sha: revision },
    },
  };
  assert.equal(pullRequestRevision(event, repository), revision);
  for (const bad of ['--help', 'main', '']) {
    assert.throws(() =>
      pullRequestRevision(
        { ...event, pull_request: { ...event.pull_request, head: { sha: bad } } },
        repository,
      ),
    );
    assert.throws(() =>
      pullRequestRevision(
        {
          ...event,
          pull_request: { ...event.pull_request, base: { ...event.pull_request.base, sha: bad } },
        },
        repository,
      ),
    );
  }
  assert.throws(() => pullRequestRevision(event, 'other/repo'));
  assert.throws(() =>
    pullRequestRevision(
      {
        ...event,
        pull_request: {
          ...event.pull_request,
          base: { ...event.pull_request.base, ref: 'old-policy' },
        },
      },
      repository,
    ),
  );
});

test('GitHub throttling fails closed with a reset time without reading the body', async () => {
  for (const [status, headers, message] of [
    [
      403,
      { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1800000000' },
      /rate-limited until 2027-01-15T08:00:00.000Z/,
    ],
    [
      429,
      { 'retry-after': 'Fri, 15 Jan 2027 08:00:00 GMT' },
      /rate-limited until 2027-01-15T08:00:00.000Z/,
    ],
    [
      403,
      { 'x-ratelimit-remaining': '20', 'x-ratelimit-reset': '1800000000' },
      /metadata unavailable \(403\)/,
    ],
  ]) {
    const response = new Response('server details', { status, headers });
    await assert.rejects(
      githubJson('repos/owner/repo', 'synthetic', async () => response),
      message,
    );
    assert.equal(response.bodyUsed, false);
  }
});

test('real Git comparison never evaluates candidate policy code or accepts unlabelled edits, renames or mode changes', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'venue-policy-'));
  const git = (...args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
  const write = async (path, text) => {
    await mkdir(dirname(join(cwd, path)), { recursive: true });
    await writeFile(join(cwd, path), text);
  };
  const commit = () => {
    git('add', '-A');
    git(
      '-c',
      'user.name=Offline Test',
      '-c',
      'user.email=test@example.invalid',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=/dev/null',
      'commit',
      '-qm',
      'fixture',
    );
    return git('rev-parse', 'HEAD');
  };
  const adapter = `${legacy}/alpha/adapter.ts`;
  try {
    git('init', '-q');
    await write(adapter, 'accepted');
    await write(`${generated}/catalog.json`, '[]');
    await write(policy, '{"schemaVersion":2,"transitions":[]}');
    const before = commit();
    await write('apps/event-collector/src/sources/helper.ts', 'ordinary shared change');
    const ordinary = commit();
    assert.equal(await localComparison(before, ordinary, cwd), 'unchanged-venues');
    const hosted = (head) =>
      execFileSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `
        const { githubComparison } = await import(process.argv[1]);
        const [base, revision] = process.argv.slice(2);
        console.log(await githubComparison({ repository: 'owner/repo', base, revision }));
      `,
          new URL('./check.mjs', import.meta.url).href,
          before,
          head,
        ],
        {
          encoding: 'utf8',
          stdio: 'pipe',
          env: {
            ...process.env,
            GIT_CONFIG_COUNT: '1',
            GIT_CONFIG_KEY_0: `url.file://${cwd}.insteadOf`,
            GIT_CONFIG_VALUE_0: 'https://github.com/owner/repo.git',
          },
        },
      ).trim();
    await write(policy, '{"schemaVersion":2,"transitions":[],"disabled":true}');
    assert.throws(() => hosted(commit()), /Invalid venue admission catalog/);
    // The advertised HEAD is the policy edit; only the requested unrelated head can pass.
    assert.equal(hosted(ordinary), 'unchanged-venues');
    assert.throws(() => hosted('0'.repeat(40)), /Command failed/);
    for (const change of [
      () => write(adapter, 'unlabelled change'),
      () => git('mv', adapter, 'moved.ts'),
      async () => {
        await rm(join(cwd, adapter));
        await symlink('elsewhere', join(cwd, adapter));
      },
      async () => {
        await write(adapter, 'change');
        await write(policy, '{"schemaVersion":2,"transitions":[],"disabled":true}');
        await write(
          'scripts/model-policy/admission.mjs',
          'throw new Error("candidate code executed")',
        );
      },
    ]) {
      git('reset', '--hard', before);
      await change();
      await assert.rejects(
        localComparison(before, commit(), cwd),
        /lacks same-PR|Missing venue tree|Invalid venue admission catalog/,
      );
    }
    assert.throws(() => localTree('main', cwd), /exact commit SHA/);
    assert.throws(() => localTree('0'.repeat(40), cwd));
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test('PR validation has no production credentials and deployment only uses the trusted main release', async () => {
  const yaml = await readFile(
    new URL('../../.github/workflows/web-deploy.yml', import.meta.url),
    'utf8',
  );
  const job = yaml.slice(yaml.indexOf('\n  deploy:\n'));
  const select = yaml.slice(yaml.indexOf('\n  changes:\n'), yaml.indexOf('\n  browser:\n'));
  const release = yaml.slice(yaml.indexOf('\n  release:\n'), yaml.indexOf('\n  node:\n'));
  const main =
    /github\.ref == 'refs\/heads\/main' && \(github\.event_name == 'push' \|\| github\.event_name == 'workflow_dispatch'\)/;
  for (const trusted of [job, release]) assert.match(trusted.split('runs-on:')[0], main);
  const withoutMainJobs = yaml.replace(job, '').replace(release, '');
  assert.doesNotMatch(withoutMainJobs, /id-token:\s*write|uses:.*infisical/i);
  assert.doesNotMatch(yaml, /\bsecrets\s*[.:\[]/);
  assert.match(job, /needs: \[release\][\s\S]*needs\.release\.result == 'success'/);
  const checkouts = job.match(/uses: actions\/checkout[^\n]*\n(?:^ {8,}.*\n)*/gm);
  assert.equal(checkouts?.length, 1);
  assert.match(checkouts[0], /ref: \$\{\{ github\.sha \}\}/);
  assert.match(checkouts[0], /sparse-checkout: \/\.github\/actions\/read-infisical\//);
  assert.match(checkouts[0], /persist-credentials: false/);
  assert.match(release, /needs: \[changes, browser, node\]/);
  for (const lane of ['browser', 'node'])
    assert(
      release.includes(
        `needs.${lane}.result == 'success' || needs.${lane}.result == 'skipped' && needs.changes.outputs.${lane} != 'true'`,
      ),
    );
  assert.match(
    release,
    /snapshot-publication\.mjs stage[\s\S]*verify-build\.mjs[\s\S]*upload-artifact/,
  );
  assert.match(
    release,
    /path: \/ci\/storage\s+required: R2_ACCOUNT_ID R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY R2_BUCKET\s+- name: Fetch and validate the current production R2 snapshot\s+env:\s+PRIVATE_STORAGE_BACKEND: r2\s+PRIVATE_STORAGE_R2: \$\{\{ steps\.storage\.outputs\.values \}\}/,
  );
  assert.match(
    job,
    /required: VERCEL_DEPLOY_TOKEN\s+- name: Deploy validated static files\s+if: steps\.current\.outputs\.current == 'true'\s+[\s\S]*?env:\s+VERCEL_DEPLOY_TOKEN: \$\{\{ fromJSON\(steps\.vercel\.outputs\.values \|\| '\{\}'\)\.VERCEL_DEPLOY_TOKEN \}\}/,
  );
  assert.doesNotMatch(release, /VERCEL_DEPLOY_TOKEN/);
  assert.doesNotMatch(job, /PRIVATE_STORAGE_R2/);
  assert.match(
    select,
    /ref: \$\{\{ github\.event\.pull_request\.base\.sha \|\| github\.event\.before \|\| 'main' \}\}/,
  );
  assert.match(select, /sparse-checkout: \/scripts\/model-policy\//);
  assert(select.indexOf('check.mjs --deploy') < select.indexOf('ref: ${{ env.RELEASE_SHA }}'));
});

test('the replay reporter subscribes to completion and keeps recovery available', async () => {
  const yaml = await readFile(
    new URL('../../.github/workflows/collector-model-policy.yml', import.meta.url),
    'utf8',
  );
  assert.match(
    yaml,
    /^  workflow_run:\n    workflows: \[Web checks and deployment\]\n    types: \[completed\]\n  workflow_dispatch:/m,
  );
});
