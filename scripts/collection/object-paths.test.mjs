import { test } from 'node:test';
import assert from 'node:assert/strict';
import { operationReportPaths, berlinDate } from './object-paths.mjs';
import { createHash } from 'node:crypto';
const path = (id) => `data/runs/${createHash('sha256').update(id).digest('hex')}.json`;
const scope = { kind: 'date-bounded', from: '2026-11-19', to: null };
const source = (id, requestedScope = scope, diagnostics = []) => ({
  sourceId: id,
  requestedScope,
  diagnostics,
});
const run = (id, providerId, sources, disposition = 'accepted') => ({
  runId: id,
  results: [{ providerId, sources, disposition }],
});
const master = {
  registry: {
    providers: [
      { id: 'p1', venueId: 'v1', state: 'enabled', sourceIds: ['s1'] },
      { id: 'p2', venueId: 'v2', state: 'enabled', sourceIds: ['s2'] },
    ],
  },
  runs: [
    run('old-day', 'p1', [source('s1', { ...scope, from: '2026-11-18' })]),
    run('baseline-1', 'p1', [source('s1')]),
    run('baseline-2', 'p2', [source('s2')]),
    run(
      'latest',
      'p1',
      [source('s1', scope, [{ code: 'critical-field-loss-review' }])],
      'rejected',
    ),
  ],
};
test('collection selects exact-scope accepted baselines and respects venue selection', () =>
  assert.deepEqual(
    operationReportPaths(master, {
      mode: 'collect-and-publish',
      now: '2026-11-19T12:00:00.000Z',
      venueId: 'v1',
    }),
    [path('baseline-1'), path('latest')].sort(),
  ));
test('verification includes the failed source baseline', () =>
  assert.deepEqual(
    operationReportPaths(master, { mode: 'verify-state', now: '2026-11-19T12:00:00.000Z' }),
    [path('baseline-1'), path('latest')].sort(),
  ));
test('Berlin dates cross midnight and DST without UTC-date shortcuts', () => {
  assert.equal(berlinDate('2026-11-18T23:30:00.000Z'), '2026-11-19');
  assert.equal(berlinDate('2026-03-29T22:30:00.000Z'), '2026-03-30');
  assert.throws(() => berlinDate('nonsense'));
});
