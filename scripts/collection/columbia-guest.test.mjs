import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildColumbiaGuest, verifyColumbiaGuest } from './columbia-guest.mjs';

test('one reviewed Columbia pin verifies distinct checkouts and rejects stale or replaced artifacts', async (t) => {
  const {
    COLUMBIA_CHECKOUT_A: a,
    COLUMBIA_CHECKOUT_B: b,
    COLUMBIA_REV_A: revA,
    COLUMBIA_REV_B: revB,
  } = process.env;
  assert(
    a && b && a !== b && revA && revB && revA !== revB,
    'Provide two main checkouts and their full revisions',
  );
  const scratch = await mkdtemp(join(tmpdir(), 'columbia-pin-test-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const outA = join(scratch, 'a');
  const outB = join(scratch, 'b');
  await buildColumbiaGuest(a, revA, outA);
  await buildColumbiaGuest(b, revB, outB);

  const bytesA = await verifyColumbiaGuest(a, revA, outA);
  const bytesB = await verifyColumbiaGuest(b, revB, outB);
  assert(bytesA.equals(bytesB));
  // Independent output oracle: the BLE-639 and BLE-641 replays used this digest.
  assert.equal(
    createHash('sha256').update(bytesA).digest('hex'),
    '3aba947d58d6bf16c024df323da97e78edd4e91b92498a899d8e12c34ab3835d',
  );
  await assert.rejects(verifyColumbiaGuest(b, revB, outA), /Stale or invalid/);

  const original = await readFile(join(outA, 'venue.cjs'));
  original[9] ^= 1;
  await writeFile(join(outA, 'venue.cjs'), original);
  // Replace both files, giving the bytes a receipt for the requested checkout.
  await writeFile(join(outA, 'receipt.json'), JSON.stringify({ revision: revB }));
  await assert.rejects(verifyColumbiaGuest(b, revB, outA), /Untrusted Columbia artifact bytes/);
});
