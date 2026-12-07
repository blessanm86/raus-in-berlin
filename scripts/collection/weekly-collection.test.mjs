import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import weeklyCollection from '../../api/weekly-collection.mjs';
import { berlinWeekStart, findWeeklyCollection } from './weekly-collection.mjs';

const tokenKey = 'GITHUB_COLLECTION_DISPATCH_TOKEN';
const sunday = '2026-12-13T07:00:00Z';
const since = '2026-12-12T23:00:00.000Z';
const now = Date.parse('2026-12-13T09:00:00Z');
beforeEach((t) => t.mock.method(Date, 'now', () => now));
const full = {
  id: 42,
  head_branch: 'main',
  event: 'workflow_dispatch',
  display_title: 'Weekly collection (Vercel)',
  status: 'completed',
  created_at: '2026-12-13T07:04:00Z',
};
const collect = {
  name: 'collect',
  run_id: 42,
  status: 'completed',
  conclusion: 'failure',
  started_at: '2026-12-13T07:05:00Z',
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

async function deliver({ token = 'example-token', slot = sunday } = {}) {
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
      { ...full, id: 44, created_at: '2026-12-12T22:59:59Z' },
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
  assert.equal(await deliver({ slot: '2026-12-06T07:00:00Z' }), 204);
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
    { ...full, display_title: 'Full collection (manual)' },
  ];
  const args = { token: 'example-token', since, currentRunId: 50, now };
  const jobs = [{ ...collect, conclusion: 'skipped' }];
  github(t, { runs, jobs });
  assert.equal(await findWeeklyCollection(args), undefined);
  jobs[0] = collect;
  assert.equal(await findWeeklyCollection(args), 42);
});

test('Berlin Sunday midnight uses the offset before either DST change', () => {
  for (const [instant, expected] of [
    ['2026-03-28T22:59:59Z', '2026-03-21T23:00:00.000Z'],
    ['2026-03-28T23:00:00Z', '2026-03-28T23:00:00.000Z'],
    ['2026-03-29T08:00:00Z', '2026-03-28T23:00:00.000Z'],
    ['2026-10-24T22:00:00Z', '2026-10-24T22:00:00.000Z'],
    ['2026-10-25T08:00:00Z', '2026-10-24T22:00:00.000Z'],
  ])
    assert.equal(berlinWeekStart(Date.parse(instant)), expected);
});
