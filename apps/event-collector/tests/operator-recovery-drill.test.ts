import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
it('runs the documented offline recovery drill with real guarded storage, crashed lock, independent evidence backup and retained reservation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'operator-recovery-'));
  try {
    const directory = join(root, 'new-drill');
    const script = fileURLToPath(new URL('../acceptance/recovery-drill.mjs', import.meta.url));
    await promisify(execFile)(process.execPath, [script, directory], {
      timeout: 15000,
      maxBuffer: 1000000,
    });
    const proof = JSON.parse(await readFile(join(directory, 'drill.json'), 'utf8'));
    expect(proof.independentCopyVerified).toBe(true);
    expect(proof.actualCrashedWriterRecovered).toBe(true);
    expect(proof.restoredRevision).toBe(3);
    expect(proof.ledgerByteIdentical).toBe(true);
    expect(proof.syntheticUndispatchedReservationRetainedNanoUsd).toBe('1000000000');
    expect(proof.reconstructedDetailedReport).toBe(false);
    expect(proof.readOnlyPlanUnchanged).toBe(true);
    expect(proof.sourceRequests + proof.modelDispatches + proof.backendExports).toBe(0);
    await expect(
      promisify(execFile)(process.execPath, [script, directory], { timeout: 5000 }),
    ).rejects.toThrow();
    expect(JSON.parse(await readFile(join(directory, 'drill.json'), 'utf8')).restoredHash).toBe(
      proof.restoredHash,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 20000);
