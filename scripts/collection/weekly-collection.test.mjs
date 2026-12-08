import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { beforeEach, test } from 'node:test';
import { parse } from 'yaml';
import weeklyCollection from '../../api/weekly-collection.mjs';
import { berlinWeekStart, findWeeklyCollection } from './weekly-collection.mjs';

const tokenKey = 'GITHUB_COLLECTION_DISPATCH_TOKEN';
const wednesday = '2026-12-09T07:00:00Z';
const since = '2026-12-08T23:00:00.000Z';
const now = Date.parse('2026-12-09T09:00:00Z');
beforeEach((t) => t.mock.method(Date, 'now', () => now));
const full = {
  id: 42,
  head_branch: 'main',
  event: 'workflow_dispatch',
  display_title: 'Weekly collection (Vercel)',
  status: 'completed',
  created_at: '2026-12-09T07:04:00Z',
};
const collect = {
  name: 'collect',
  run_id: 42,
  status: 'completed',
  conclusion: 'failure',
  started_at: '2026-12-09T07:05:00Z',
};
const results = (key, rows) => Response.json({ [key]: rows, total_count: rows.length });

function github(t, { runs = [], jobs = [], listError } = {}) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.headers.Authorization, 'Bearer example-token');
    const { origin, pathname, searchParams } = new URL(url);
    assert.equal(origin, 'https://api.github.com');
    const prefix = '/repos/blessanm86/raus-in-berlin/actions/';
    assert(pathname.startsWith(prefix));
    const path = pathname.slice(prefix.length);
    calls.push({ path, body: options.body && JSON.parse(options.body) });
    switch (path) {
      case 'workflows/collector.yml/runs':
        assert.deepEqual(Object.fromEntries(searchParams), {
          branch: 'main',
          created: `>=${since}`,
          per_page: '100',
        });
        return listError ?? results('workflow_runs', runs);
      case 'runs/42/attempts/1/jobs':
        return results('jobs', jobs);
      case 'workflows/collector.yml/dispatches':
        assert.equal(options.method, 'POST');
        return new Response(null, { status: 204 });
      default:
        assert.fail(path);
    }
  });
  return calls;
}

async function deliver({ token = 'example-token', slot = wednesday } = {}) {
  const before = process.env[tokenKey];
  process.env[tokenKey] = token;
  const response = { end: () => {} };
  try {
    await weeklyCollection(
      {
        method: 'POST',
        headers: {
          'ce-type': 'com.vercel.schedule.v1beta',
          'ce-source': '/schedule/default/weekly-collection',
          'ce-vssscheduledat': slot,
        },
      },
      response,
    );
    return response.statusCode;
  } finally {
    if (before === undefined) delete process.env[tokenKey];
    else process.env[tokenKey] = before;
  }
}

test('dispatches the weekly main collection, ignoring retry, scoped and previous-week runs', async (t) => {
  const calls = github(t, {
    runs: [
      { ...full, id: 41, event: 'schedule', display_title: 'Collection retry sweep' },
      { ...full, id: 43, display_title: 'Other collector operation' },
      {
        ...full,
        id: 44,
        display_title: 'Full collection (manual)',
        created_at: '2026-12-08T22:59:59Z',
      },
    ],
  });
  assert.equal(await deliver(), 204);
  assert.deepEqual(calls, [
    { path: 'workflows/collector.yml/runs', body: undefined },
    {
      path: 'workflows/collector.yml/dispatches',
      body: { ref: 'main', inputs: { mode: 'collect-and-publish', vercel_weekly: 'true' } },
    },
  ]);
});

test('does not dispatch over a failed full collection that started or a queued fallback', async (t) => {
  const runs = [full];
  const calls = github(t, { runs, jobs: [collect] });
  assert.equal(await deliver(), 204);
  assert.deepEqual(
    calls.map(({ path }) => path),
    ['workflows/collector.yml/runs', 'runs/42/attempts/1/jobs'],
  );
  runs[0] = {
    ...full,
    status: 'queued',
    event: 'schedule',
    display_title: 'Weekly collection (GitHub)',
  };
  calls.length = 0;
  assert.equal(await deliver(), 204);
  assert.deepEqual(
    calls.map(({ path }) => path),
    ['workflows/collector.yml/runs'],
  );
});

test('logs a missing token without a GitHub call; refuses an old schedule delivery', async (t) => {
  const calls = github(t);
  const info = t.mock.method(console, 'info', () => {});
  assert.equal(await deliver({ token: ' ' }), 204);
  assert.match(info.mock.calls[0].arguments[0], /GITHUB_COLLECTION_DISPATCH_TOKEN is missing/);
  assert.equal(await deliver({ slot: '2026-12-02T07:00:00Z' }), 204);
  assert.match(info.mock.calls[1].arguments[0], /stale slot/);
  assert.deepEqual(calls, []);
});

test('a failed GitHub lookup does not dispatch or log the response body', async (t) => {
  const calls = github(t, { listError: new Response('private text', { status: 403 }) });
  const error = t.mock.method(console, 'error', () => {});
  assert.equal(await deliver(), 502);
  assert.deepEqual(
    calls.map(({ path }) => path),
    ['workflows/collector.yml/runs'],
  );
  assert.deepEqual(error.mock.calls[0].arguments, ['weekly-collection-lookup-http-403']);
});

test('the serialized gate ignores self, queued peers and skipped duplicates, but stops after an actual full start', async (t) => {
  const runs = [
    { ...full, id: 50, status: 'in_progress' },
    { ...full, id: 51, status: 'pending' },
    {
      ...full,
      id: 52,
      display_title: 'Full collection (manual)',
      created_at: '2026-12-08T22:59:59Z',
    },
    { ...full, display_title: 'Full collection (manual)' },
  ];
  const args = { token: 'example-token', since, currentRunId: 50, now };
  const jobs = [{ ...collect, conclusion: 'skipped' }];
  github(t, { runs, jobs });
  assert.equal(await findWeeklyCollection(args), undefined);
  jobs[0] = collect;
  assert.equal(await findWeeklyCollection(args), 42);
});

const workflow = parse(
  readFileSync(new URL('../../.github/workflows/collector.yml', import.meta.url), 'utf8'),
);
const guardJob = workflow.jobs['weekly-trigger'];
const collectJob = workflow.jobs.collect;
// Evaluate the checked-in expressions with main-branch contexts and resolved
// inputs. The tested expressions use operators shared by Actions and JS.
const expression = (source) =>
  new Function(
    'github',
    'inputs',
    'needs',
    'cancelled',
    `return (${source.replace('needs.weekly-trigger', "needs['weekly-trigger']")})`,
  );
const weeklyRoute = expression(guardJob.if);
const collectRoute = expression(collectJob.if);
const runTitle = expression(workflow['run-name'].trim().slice(3, -2));
const guardScript = guardJob.steps.find(({ id }) => id === 'guard').with.script;
const runGuard = new (Object.getPrototypeOf(async function () {}).constructor)(
  'require',
  'process',
  'context',
  'core',
  guardScript,
);

for (const first of ['Vercel', 'GitHub']) {
  test(`close weekly triggers start once with ${first} first, even with redelivery and rerun`, async (t) => {
    const schedule = '0 9 * * 3';
    assert(workflow.on.schedule.some(({ cron }) => cron === schedule));
    assert.equal(workflow.concurrency.group, 'collector-private-state');
    assert.equal(workflow.concurrency['cancel-in-progress'] ?? false, false);
    assert.equal(collectJob.needs, 'weekly-trigger');

    const runs = [];
    const jobs = [];
    let vercelInputs;
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      const { pathname } = new URL(url);
      if (pathname.endsWith('/collector.yml/runs')) return results('workflow_runs', runs);
      if (pathname.endsWith('/collector.yml/dispatches')) {
        vercelInputs = JSON.parse(options.body).inputs;
        // GitHub accepts the dispatch, but Vercel loses the acknowledgement.
        throw Error('response lost');
      }
      assert.match(pathname, /\/runs\/\d+\/attempts\/1\/jobs$/);
      const id = Number(pathname.split('/').at(-4));
      return results(
        'jobs',
        jobs.filter(({ run_id }) => run_id === id),
      );
    });
    assert.equal(await deliver(), 502);
    assert.equal(vercelInputs?.vercel_weekly, 'true');
    const admitted = (run, attempt, proceed) =>
      collectRoute(
        event(run, attempt),
        runInputs(run),
        { 'weekly-trigger': { outputs: { proceed } } },
        () => false,
      );
    const event = (run, attempt) => ({
      ref: 'refs/heads/main',
      event_name: run.event,
      run_attempt: String(attempt),
      event: { schedule: run.event === 'schedule' ? schedule : '' },
    });
    const defaults = Object.fromEntries(
      Object.entries(workflow.on.workflow_dispatch.inputs).map(([name, spec]) => [
        name,
        spec.default,
      ]),
    );
    const runInputs = (run) =>
      run.event === 'schedule'
        ? {}
        : { ...defaults, ...vercelInputs, vercel_weekly: vercelInputs.vercel_weekly === 'true' };
    runs.push(
      { ...full, status: 'queued' },
      { ...full, id: 43, status: 'queued', event: 'schedule' },
    );
    for (const run of runs) run.display_title = runTitle(event(run, 1), runInputs(run));

    if (first === 'GitHub') runs.reverse();
    for (const run of runs) {
      assert(weeklyRoute(event(run, 1), runInputs(run)));
      run.status = 'in_progress';
      let proceed;
      await runGuard(
        createRequire(import.meta.url),
        {
          env: {
            GH_TOKEN: 'example-token',
            GITHUB_WORKSPACE: new URL('../..', import.meta.url).pathname,
          },
        },
        { runId: run.id },
        {
          info() {},
          setOutput: (_, value) => {
            proceed = String(value);
          },
        },
      );
      if (admitted(run, 1, proceed)) jobs.push({ ...collect, run_id: run.id });
      run.status = 'completed';
      if (run === runs[0]) {
        // A pending rerun must not hide attempt one's job from the other trigger.
        run.status = 'queued';
        run.run_attempt = 2;
      }
    }
    assert.deepEqual(
      jobs.map(({ run_id }) => run_id),
      [runs[0].id],
    );
    assert.equal(
      admitted(runs[0], 2, 'true'),
      false,
      'rerun can inherit the successful gate output',
    );
    runs[0].status = 'completed';
    vercelInputs = undefined;
    assert.equal(await deliver(), 204);
    assert.equal(vercelInputs, undefined, 'redelivery must not dispatch after a full start');
  });
}

test('Wednesday midnight starts a new Berlin collection week in winter and summer', () => {
  for (const [instant, expected] of [
    // Tuesday evening and Wednesday 00:30 over the spring and autumn changes.
    ['2026-03-31T21:59:59Z', '2026-03-24T23:00:00.000Z'],
    ['2026-03-31T22:00:00Z', '2026-03-31T22:00:00.000Z'],
    ['2026-03-31T22:30:00Z', '2026-03-31T22:00:00.000Z'],
    ['2026-10-27T22:59:59Z', '2026-10-20T22:00:00.000Z'],
    ['2026-10-27T23:00:00Z', '2026-10-27T23:00:00.000Z'],
    ['2026-10-27T23:30:00Z', '2026-10-27T23:00:00.000Z'],
  ])
    assert.equal(berlinWeekStart(Date.parse(instant)), expected);
});
