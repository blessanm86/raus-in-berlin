import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TransferBudget } from '../checkpoints/objects.mjs';
import { writeTransferFailure } from './transfer-receipt.mjs';
test('failed and refused downloads retain budget telemetry in a sanitized failure receipt', async (t) => {
  const output = await mkdtemp(join(tmpdir(), 'transfer-stop-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  const budget = new TransferBudget(16);
  await assert.rejects(
    budget.get(
      {
        get: async () => {
          throw Error('secret credentialed URL');
        },
      },
      'private',
      12,
    ),
    /secret credentialed URL/,
  );
  await assert.rejects(
    budget.get(
      {
        get: async () => {
          throw Error('must not reach backend');
        },
      },
      'private',
      12,
    ),
    /budget/,
  );
  await writeTransferFailure({
    output,
    mode: 'verify-state',
    sourceCommit: 'a'.repeat(40),
    budget,
  });
  const bytes = await readFile(join(output, 'summary.json'), 'utf8'),
    summary = JSON.parse(bytes);
  assert.equal(summary.status, 'stopped');
  assert.deepEqual(summary.transfer, {
    maxBytes: 16,
    reservedBytes: 12,
    receivedBytes: 0,
    attempts: 1,
    failedAttempts: 1,
    unknownBytesUpperBound: 12,
    manifestCacheHits: 0,
    cacheHits: 0,
    cacheBytes: 0,
    blobBytes: 0,
  });
  assert(!bytes.includes('secret'));
  assert(!bytes.includes('private'));
});
