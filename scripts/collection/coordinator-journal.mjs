import assert from 'node:assert/strict';
import { open, rename, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import { liveGeneratedRepairJournalKey } from '../../apps/event-collector/dist/maintenance/generated-repair-budget.js';
import { digest } from '../../apps/event-collector/dist/maintenance/venue-data.js';

// One provisioned coordinator directory, never a per-checkout or per-job copy.
// A crash during replacement leaves a lock: stop for reconciliation, never steal it.
export function coordinatorJournal(file) {
  async function get(key, maxBytes) {
    assert.equal(key, liveGeneratedRepairJournalKey);
    const handle = await open(file, 'r');
    try {
      const stat = await handle.stat();
      assert(stat.isFile() && stat.uid === process.getuid() && !(stat.mode & 0o077));
      assert(stat.size > 0 && stat.size <= maxBytes);
      const bytes = await handle.readFile();
      assert.equal(bytes.length, stat.size);
      return { bytes, etag: `"${digest(bytes)}"` };
    } finally {
      await handle.close();
    }
  }
  return {
    get,
    async compareAndSwap(key, bytes, etag) {
      const lock = `${file}.lock`;
      const handle = await open(lock, 'wx', 0o600);
      try {
        if ((await get(key, 2 * 1024 * 1024)).etag !== etag) {
          await unlink(lock);
          return false;
        }
        await handle.writeFile(bytes);
        await handle.sync();
        await rename(lock, file);
        const directory = await open(dirname(file), 'r');
        try {
          await directory.sync();
        } finally {
          await directory.close();
        }
        return true;
      } finally {
        await handle.close();
      }
    },
  };
}
