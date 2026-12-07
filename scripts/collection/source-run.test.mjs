import { test } from 'node:test';
import assert from 'node:assert/strict';
import { latestCollectionRun } from './source-run.mjs';
test('identity maintenance does not become a collection or replace a failed source attempt', () => {
  const healthy = { runId: 'run:healthy', results: [{ disposition: 'accepted' }] },
    failed = { runId: 'run:failed', results: [{ disposition: 'quarantined' }] },
    maintenance = { runId: 'run:identity', results: [] };
  assert.equal(latestCollectionRun({ runs: [healthy, maintenance] }), healthy);
  assert.equal(latestCollectionRun({ runs: [healthy, failed, maintenance] }), failed);
  assert.equal(latestCollectionRun({ runs: [maintenance] }), undefined);
  assert.equal(latestCollectionRun({ runs: [] }), undefined);
});
