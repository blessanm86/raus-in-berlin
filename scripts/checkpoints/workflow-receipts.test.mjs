import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { workflowReceipts } from './workflow-receipts.mjs';

test('private recovery restores exact plan and fence attempts but never saves ordinary collection summaries', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'workflow-receipts-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const objects = new Map();
  const store = {
    get: async (key) => (objects.has(key) ? { bytes: objects.get(key) } : null),
    put: async (key, bytes, etag) => {
      assert.equal(etag, null);
      objects.set(key, bytes);
    },
  };
  const env = { RUNNER_TEMP: dir, GITHUB_RUN_ID: '52863', GITHUB_RUN_ATTEMPT: '2' };
  await mkdir(join(dir, 'storage-maintenance'));
  await mkdir(join(dir, 'publication'));
  const plan = '{"plan":{"candidateBytes":97}}\n';
  const fence = '{"maintenanceFence":{"etag":"fixture"}}\n';
  await writeFile(join(dir, 'storage-maintenance/plan.json'), plan);
  await workflowReceipts(store, 'save', env);
  await writeFile(join(dir, 'publication/summary.json'), '{"status":"ordinary"}');
  await workflowReceipts(store, 'collection', { ...env, GITHUB_RUN_ATTEMPT: '3' });
  assert.deepEqual([...objects.keys()], ['collector/operator-receipts/52863/2/plan.json']);

  await writeFile(join(dir, 'publication/summary.json'), fence);
  await workflowReceipts(store, 'collection', { ...env, GITHUB_RUN_ATTEMPT: '3' });
  await assert.rejects(
    workflowReceipts(store, 'restore', { ...env, PLAN_RECEIPT: '52863/1' }),
    /not found/,
  );
  await workflowReceipts(store, 'restore', {
    ...env,
    PLAN_RECEIPT: '52863/2',
    FENCE_RECEIPT: '52863/3',
  });
  assert.equal(await readFile(join(dir, 'reviewed-storage-plan.json'), 'utf8'), plan);
  assert.equal(await readFile(join(dir, 'reviewed-storage-fence.json'), 'utf8'), fence);
});
