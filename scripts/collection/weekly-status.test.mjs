import assert from 'node:assert/strict';
import { test } from 'node:test';
import { backfillWeeklyRows } from './backfill-weekly-status.mjs';
import { recordWeeklyStatus, weeklyStatusKey } from './weekly-status.mjs';

const startedAt = '2026-12-09T07:01:00Z';
const finishedAt = '2026-12-09T07:19:03Z';
const weekly = {
  GITHUB_REF: 'refs/heads/main',
  GITHUB_EVENT_NAME: 'workflow_dispatch',
  GITHUB_RUN_ATTEMPT: '1',
  GITHUB_JOB: 'collect',
  GITHUB_RUN_ID: '26',
  COLLECTION_WEEKLY: 'true',
  WEEKLY_STARTED_AT: startedAt,
};
const venue = {
  venueId: 'venue:example',
  name: 'Example Venue',
  health: 'failed',
  acceptedEventCount: 0,
  lastAcceptedAt: '2026-12-06T07:16:00Z',
};

function memoryStore() {
  let object = null;
  return {
    get: async (key) => {
      assert.equal(key, weeklyStatusKey);
      return object;
    },
    put: async (key, bytes, etag) => {
      assert.equal(key, weeklyStatusKey);
      assert.equal(etag, object?.etag ?? null);
      object = { bytes, etag: 'saved' };
    },
    history: () => object && JSON.parse(object.bytes),
  };
}

test('first-attempt weekly failure writes a run even without any venue result', async () => {
  const store = memoryStore();
  await recordWeeklyStatus(
    store,
    {
      ...weekly,
      WEEKLY_COLLECT_OUTCOME: 'failure',
      WEEKLY_FAILURE_CODE: 'private text, discard it',
    },
    [],
    finishedAt,
  );
  assert.deepEqual(store.history(), {
    schemaVersion: 1,
    runs: [
      {
        runId: '26',
        actionsUrl: 'https://github.com/blessanm86/raus-in-berlin/actions/runs/26',
        trigger: 'vercel',
        startedAt,
        finishedAt,
        outcome: 'failed',
        stopCode: 'collection-failed',
        backfilled: false,
        venues: [],
      },
    ],
  });
  await recordWeeklyStatus(
    store,
    {
      ...weekly,
      GITHUB_RUN_ID: '27',
      GITHUB_EVENT_NAME: 'schedule',
      WEEKLY_COLLECT_OUTCOME: 'failure',
      WEEKLY_FAILURE_CODE: 'publication-guard-failed',
    },
    [venue],
    finishedAt,
  );
  const guarded = store.history().runs[0];
  assert.equal(guarded.trigger, 'github-fallback');
  assert.equal(guarded.outcome, 'guard-stopped');
  assert.equal(guarded.stopCode, 'publication-guard-failed');
  assert.deepEqual(guarded.venues, [venue]);
  await recordWeeklyStatus(store, { ...weekly, GITHUB_RUN_ID: '28' }, [], finishedAt);
  assert.equal(store.history().runs[0].outcome, 'stopped');
});

test('manual or retry dispatch, targeted recollect, retry sweep and rerun add no history', async () => {
  const store = memoryStore();
  for (const excluded of [
    { COLLECTION_WEEKLY: '' },
    { GITHUB_JOB: 'recollect' },
    { GITHUB_EVENT_NAME: 'schedule', COLLECTION_WEEKLY: '' },
    { GITHUB_RUN_ATTEMPT: '2' },
  ])
    await recordWeeklyStatus(store, { ...weekly, ...excluded }, [], finishedAt);
  assert.equal(store.history(), null);
});

test('the 53rd run evicts the oldest, even when older evidence arrives late', async () => {
  const store = memoryStore();
  for (const i of [1, ...Array.from({ length: 51 }, (_, index) => index + 3), 2]) {
    const at = new Date(Date.UTC(2026, 0, 7 + (i - 1) * 7, 7)).toISOString();
    await recordWeeklyStatus(
      store,
      {
        ...weekly,
        GITHUB_RUN_ID: String(200 - i),
        WEEKLY_STARTED_AT: at,
        WEEKLY_PUBLISHED: 'true',
      },
      [],
      at,
    );
  }
  const runs = store.history().runs;
  assert.equal(runs.length, 52);
  assert.equal(runs[0].runId, '147');
  assert.equal(runs[0].outcome, 'published');
  assert.equal(runs[0].stopCode, null);
  assert.equal(runs.at(-1).runId, '198');
  assert.ok(!runs.some((r) => r.runId === '199'));
});

test('backfill joins only a real weekly attempt to matching retained health; it leaves gaps', async () => {
  const runId = 'run:weekly';
  const providerId = 'provider:example';
  const report = {
    runId,
    startedAt,
    finishedAt: '2026-12-09T07:19:03.500Z',
    registry: {
      venues: [{ id: venue.venueId, name: venue.name }],
      providers: [{ id: providerId, venueId: venue.venueId }],
    },
    results: [{ providerId, health: 'failed', disposition: 'quarantined' }],
  };
  const legacyReport = {
    ...report,
    runId: 'run:old-sunday',
    startedAt: '2026-12-06T07:20:00Z',
    finishedAt: '2026-12-06T07:31:00Z',
  };
  const run = {
    head_branch: 'main',
    status: 'completed',
    event: 'schedule',
    display_title: 'Weekly collection (GitHub)',
  };
  const outcome = await backfillWeeklyRows({
    master: {
      runs: [
        report,
        legacyReport,
        { results: [{ providerId, disposition: 'accepted', finishedAt: venue.lastAcceptedAt }] },
      ],
    },
    health: {
      runs: [
        {
          runId,
          finishedAt: report.finishedAt,
          providers: [{ providerId, status: 'quarantined', recordCount: 71 }],
        },
        {
          runId: legacyReport.runId,
          finishedAt: legacyReport.finishedAt,
          providers: [{ providerId, status: 'quarantined', recordCount: 12 }],
        },
      ],
    },
    runs: [
      { ...run, id: 41 },
      { ...run, id: 42 },
      { ...run, id: 43, display_title: 'Collection retry sweep' },
      { ...run, id: 44 },
    ],
    jobsFor: async (id) => [
      {
        id: id + 100,
        name: 'collect',
        run_id: id,
        started_at: id === 44 ? legacyReport.startedAt : startedAt,
        steps: [
          {
            name: 'Restore, collect and checkpoint before public export',
            conclusion: 'failure',
            started_at: id === 44 ? legacyReport.startedAt : startedAt,
            completed_at:
              id === 44 ? legacyReport.finishedAt : id === 41 ? finishedAt : '2026-12-09T07:08:00Z',
          },
        ],
      },
    ],
    logFor: async () => `${finishedAt} Stop reason: publication-guard-failed\n`,
  });
  assert.deepEqual(outcome.skipped, ['42']);
  assert.deepEqual(
    outcome.rows.map((r) => [r.runId, r.outcome, r.backfilled, r.venues]),
    [
      ['41', 'guard-stopped', true, [venue]],
      ['44', 'guard-stopped', true, [venue]],
    ],
  );
});
