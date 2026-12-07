import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { privateStorage } from './private-storage.mjs';

const limit = 16 * 1024 ** 2;
const receiptId = /^[1-9]\d{0,19}\/[1-9]\d{0,8}$/;

export async function workflowReceipts(store, command, env) {
  if (!['restore', 'save', 'collection'].includes(command))
    throw Error('Invalid private receipt operation');
  if (command === 'restore' && !env.PLAN_RECEIPT)
    throw Error('Exact private plan receipt required');
  const key = (id, file) => {
    if (!receiptId.test(id)) throw Error('Use an exact run/attempt receipt ID');
    return `collector/operator-receipts/${id}/${file}`;
  };
  const path = (file) => join(env.RUNNER_TEMP, file);
  if (command === 'restore') {
    for (const [id, file, target] of [
      [env.PLAN_RECEIPT, 'plan.json', 'reviewed-storage-plan.json'],
      [env.FENCE_RECEIPT, 'failure.json', 'reviewed-storage-fence.json'],
    ]) {
      if (!id) continue;
      const receipt = await store.get(key(id, file), limit);
      if (!receipt) throw Error('Exact private receipt not found');
      await writeFile(path(target), receipt.bytes, { flag: 'wx', mode: 0o600 });
    }
    return;
  }
  const id = `${env.GITHUB_RUN_ID}/${env.GITHUB_RUN_ATTEMPT}`;
  const files =
    command === 'collection'
      ? [['publication/summary.json', 'failure.json']]
      : [
          ['storage-maintenance/plan.json', 'plan.json'],
          ['storage-maintenance/failure.json', 'failure.json'],
          ['publication/summary.json', 'verification.json'],
          ['migration-summary/summary.json', 'registry.json'],
          ['storage-operator.json', 'operator.json'],
        ];
  let saved = false;
  for (const [source, file] of files) {
    const bytes = await readFile(path(source)).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (!bytes) continue;
    if (command === 'collection' && !JSON.parse(bytes).maintenanceFence) continue;
    if (bytes.length > limit) throw Error('Private receipt exceeds limit');
    await store.put(key(id, file), bytes, null);
    saved = true;
  }
  if (saved) console.log('Private receipt saved for this run attempt.');
}

if (import.meta.main) {
  try {
    await workflowReceipts(privateStorage(), process.argv[2], process.env);
  } catch {
    console.error('Private receipt operation failed. Do not release or retry a fence implicitly.');
    process.exitCode = 1;
  }
}
