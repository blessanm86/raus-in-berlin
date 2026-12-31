import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { releaseLanes, selectLanes, selectReuse } from './select-lanes.mjs';

const lanes = (decision) => ['browser', 'node', 'tooling'].filter((lane) => decision[lane]);
const pr = (files, affectedProjects = []) =>
  lanes(selectLanes({ event: 'pull_request', files, affectedProjects }));

test('documentation-only changes run no lane', () => {
  assert.deepEqual(pr(['docs/ci/performance.md', 'README.md', 'AGENTS.md', '.agents/setup']), []);
});

test('collector, web and data changes select only their own lanes', () => {
  assert.deepEqual(
    pr(
      ['apps/event-collector/src/cli/main.ts'],
      ['@raus-in-berlin/event-collector', 'root-scripts', 'evals'],
    ),
    ['node', 'tooling'],
  );
  assert.deepEqual(pr(['apps/web/src/components/EventRow.tsx'], ['@raus-in-berlin/web']), [
    'browser',
  ]);
  assert.deepEqual(pr(['apps/web/src/data/events.public.json'], ['@raus-in-berlin/web']), [
    'browser',
  ]);
  assert.deepEqual(pr(['scripts/collection/run.mjs'], ['root-scripts', 'evals']), [
    'node',
    'tooling',
  ]);
});

test('paths read across project boundaries select the reading lane', () => {
  assert.deepEqual(pr(['scripts/prepare-vercel-output.mjs'], ['root-scripts', 'evals']), [
    'browser',
    'node',
    'tooling',
  ]);
  assert.deepEqual(pr(['scripts/static-programme.mjs']), ['browser', 'node']);
  assert.deepEqual(pr(['.agents/skills/venue-build/SKILL.md']), ['tooling']);
  assert.deepEqual(pr(['docs/event-collector/model-policy.md']), ['tooling']);
});

test('staged helper edits select the Node lane that consumes the trusted replay list', () => {
  assert.deepEqual(pr(['apps/event-collector/src/parsing/nested/helper.ts']), ['node', 'tooling']);
  assert.deepEqual(pr(['packages/events/src/civil-time.ts']), ['browser', 'node', 'tooling']);
  assert.deepEqual(pr(['docs/development-workflow.md']), []);
});

test('Nx dependency propagation adds lanes the path rules alone would miss', () => {
  assert.deepEqual(pr(['apps/event-collector/src/cli/main.ts'], ['@raus-in-berlin/web']), [
    'browser',
    'node',
    'tooling',
  ]);
});

test('a rename lists both paths, so moving web code into docs still runs the browser lane', () => {
  assert.deepEqual(pr(['apps/web/src/lib/old.ts', 'docs/old.ts']), ['browser']);
});

test('shared, workflow, selector, unknown and unmapped inputs run every lane', () => {
  for (const files of [
    ['packages/events/src/time.ts'],
    ['.github/workflows/web-deploy.yml'],
    ['scripts/ci/select-lanes.mjs'],
    ['pnpm-lock.yaml'],
    ['tsconfig.base.json'],
    ['vitest.config.mts'],
    ['tests/offline-setup.ts'],
    ['new-top-level/file.txt'],
    ['docs/readme.md', 'apps/unknown-app/index.ts'],
  ]) {
    assert.deepEqual(pr(files), ['browser', 'node', 'tooling'], files.join(','));
  }
  assert.deepEqual(pr(['docs/a.md'], ['a-new-project']), ['browser', 'node', 'tooling']);
  assert.deepEqual(pr([]), ['browser', 'node', 'tooling']);
  assert.deepEqual(lanes(selectLanes({ event: 'pull_request' })), ['browser', 'node', 'tooling']);
});

test('dispatches without data-only, schedules and unknown events run every validation lane', () => {
  for (const event of ['workflow_dispatch', 'schedule', undefined]) {
    assert.deepEqual(lanes(selectLanes({ event, files: ['docs/x.md'], affectedProjects: [] })), [
      'browser',
      'node',
      'tooling',
    ]);
  }
});

test('push selection uses the whole pushed range, and a force push cannot look docs-only', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'select-push-lanes-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'user.name', 'Lane tests');
  git('config', 'user.email', 'lane-tests@example.invalid');
  git('commit', '-qm', 'base', '--allow-empty');
  const root = git('rev-parse', 'HEAD');
  const write = (path, content, mode) => {
    const file = join(cwd, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content, { mode });
  };
  const commit = (path) => {
    write(path, 'content\n');
    git('add', path);
    git('commit', '-qm', path);
    return git('rev-parse', 'HEAD');
  };
  // Git is real. No Nx graph is needed to verify path ownership and ancestry.
  write('bin/pnpm', '#!/bin/sh\necho "[]"\n', 0o755);
  write(
    'public-homepage.mjs',
    `const live = process.env.TEST_LIVE_SHA;
     globalThis.fetch = async (url) => {
       if (url !== 'https://rausinberlin.de/') throw new Error('Unexpected request');
       const html = '<!doctype html><html><head><meta charset="utf-8">' +
         '<meta name="release-sha" content="' + live + '"></head><body></body></html>';
       return new Response(live ? html : '', {
         status: live ? 200 : 503, headers: { 'content-type': 'text/html' },
       });
     };`,
  );
  const decide = (base, head, live) =>
    JSON.parse(
      execFileSync(
        process.execPath,
        [
          '--import',
          join(cwd, 'public-homepage.mjs'),
          fileURLToPath(new URL('./select-lanes.mjs', import.meta.url)),
        ],
        {
          cwd,
          env: {
            PATH: `${join(cwd, 'bin')}:${process.env.PATH}`,
            EVENT_NAME: 'push',
            GITHUB_REF: 'refs/heads/main',
            TEST_LIVE_SHA: live ?? '',
            ...(base === undefined ? {} : { BASE_SHA: base }),
            HEAD_SHA: head,
          },
          encoding: 'utf8',
        },
      ),
    );
  const select = (base, head) => lanes(decide(base, head));
  const docs = commit('docs/ci/timing.md');
  const web = commit('apps/web/src/example.ts');
  const collector = commit('apps/event-collector/src/example.ts');
  const workflow = commit('.github/workflows/web-main.yml');
  assert.deepEqual(select(root, docs), [], 'docs only');
  assert.deepEqual(select(docs, web), ['browser'], 'web only');
  assert.deepEqual(select(root, web), ['browser'], 'web plus earlier docs');
  assert.deepEqual(select(web, collector), ['node', 'tooling'], 'collector only');
  assert.deepEqual(select(collector, workflow), ['browser', 'node', 'tooling'], 'workflow');
  assert.equal(decide(docs, web, docs).release, true, 'web change selects a release');
  const carried = decide(web, collector, docs);
  assert.equal(carried.release, true, 'next collector push carries the superseded web release');
  assert.deepEqual(lanes(carried), ['browser', 'node', 'tooling'], 'validate the current tree');
  assert.equal(decide(web, collector, web).release, false, 'already-live web change');
  assert.equal(decide(web, collector).release, false, 'public release unavailable');
  assert.equal(decide(web, collector, workflow).release, false, 'public release is ahead');
  git('checkout', '-q', '--detach', collector);
  const laterCollector = commit('apps/event-collector/src/next.ts');
  assert.equal(
    decide(collector, laterCollector, docs).release,
    true,
    'carry survives later pushes',
  );
  assert.equal(decide(collector, laterCollector, web).release, false, 'only collector changes lag');
  assert.deepEqual(select('0'.repeat(40), docs), ['browser', 'node', 'tooling'], 'zero before');
  assert.deepEqual(select(undefined, docs), ['browser', 'node', 'tooling'], 'missing before');
  git('checkout', '-q', '--detach', root);
  const divergent = commit('apps/web/src/old-tip.ts');
  assert.deepEqual(select(divergent, docs), ['browser', 'node', 'tooling'], 'non-ancestor before');
});

const tree = 'a'.repeat(40),
  other = 'b'.repeat(40),
  repository = 'owner/repo',
  now = Date.parse('2026-11-29T12:00:00Z');
const run = (overrides = {}) => ({
  id: 7,
  event: 'pull_request',
  status: 'completed',
  conclusion: 'success',
  head_repository: { full_name: repository },
  head_commit: { tree_id: tree },
  updated_at: '2026-11-29T10:00:00Z',
  ...overrides,
});
const job = (name, conclusion = 'success') => ({ name, conclusion });
const fullJobs = [
  job('Select validation lanes'),
  job('Browser checks'),
  job('Node checks'),
  job('Tooling checks'),
  job('Web validation'),
  job('Vercel deployment'),
];
const reused = (runs, jobs = fullJobs, t = tree) => {
  const r = selectReuse({ tree: t, repository, now, runs, jobsFor: () => jobs });
  return lanes(r);
};

test('only lanes that actually ran and passed in that PR run are reused', () => {
  const collectorOnly = [
    job('Browser checks', 'skipped'),
    job('Node checks'),
    job('Tooling checks'),
    job('Web validation'),
  ];
  assert.deepEqual(reused([run()], collectorOnly), ['node', 'tooling']);
  const webOnly = [
    job('Browser checks'),
    job('Node checks', 'skipped'),
    job('Tooling checks', 'skipped'),
    job('Web validation'),
  ];
  assert.deepEqual(reused([run()], webOnly), ['browser']);
});

test('a different, stale, failed, forked, non-PR or unknown tree reuses nothing', () => {
  for (const runs of [
    [run({ head_commit: { tree_id: other } })],
    [run({ updated_at: '2026-11-28T11:59:59Z' })],
    [run({ updated_at: '2026-11-29T13:00:00Z' })],
    [run({ conclusion: 'failure' })],
    [run({ status: 'in_progress' })],
    [run({ head_repository: { full_name: 'fork/repo' } })],
    [run({ event: 'push' })],
    [],
  ]) {
    assert.deepEqual(reused(runs), [], JSON.stringify(runs));
  }
  assert.deepEqual(reused([run()], fullJobs, 'not-a-sha'), []);
});

test('a PR run without exactly one passing Web validation job reuses nothing', () => {
  assert.deepEqual(
    reused(
      [run()],
      fullJobs.filter((j) => j.name !== 'Web validation'),
    ),
    [],
  );
  assert.deepEqual(
    reused(
      [run()],
      [...fullJobs.filter((j) => j.name !== 'Web validation'), job('Web validation', 'failure')],
    ),
    [],
  );
  assert.deepEqual(reused([run()], [...fullJobs, job('Web validation')]), []);
});

test('a verified main push keeps the fresh release but re-runs any unproven validation', () => {
  const event = 'push',
    ref = 'refs/heads/main';
  const choose = (files, runs, jobs = fullJobs) => {
    const decision = selectLanes({ event, files, affectedProjects: [] });
    const reuse = selectReuse({ tree, repository, now, runs, jobsFor: () => jobs });
    const result = releaseLanes({ event, ref, decision, reuse });
    return [...lanes(result), ...(result.release ? ['release'] : [])];
  };
  const workflow = ['.github/workflows/web-deploy.yml'];
  assert.deepEqual(choose(workflow, [run()]), ['release']);
  assert.deepEqual(choose(workflow, [run({ head_commit: { tree_id: other } })]), [
    'browser',
    'node',
    'tooling',
    'release',
  ]);
  assert.deepEqual(
    choose(
      workflow,
      [run()],
      fullJobs.filter((j) => j.name !== 'Node checks'),
    ),
    ['node', 'release'],
  );
  assert.deepEqual(choose(['docs/ci/performance.md'], [run()]), []);
});

test('only an opted-in main dispatch gets the release without validation', () => {
  for (const [ref, dataOnly, expected, release] of [
    ['refs/heads/main', true, [], true],
    ['refs/heads/main', false, ['browser', 'node', 'tooling'], true],
    ['refs/heads/topic', true, ['browser', 'node', 'tooling'], false],
  ]) {
    const event = 'workflow_dispatch';
    const selected = releaseLanes({ event, ref, decision: selectLanes({ event }), dataOnly });
    assert.deepEqual(lanes(selected), expected);
    assert.equal(selected.release, release);
  }
});
