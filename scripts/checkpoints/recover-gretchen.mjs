import { execFileSync } from 'node:child_process';
import { lstat, readFile } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';
import {
  recoveryBytes,
  recoverySidecars,
  recoverRetainedEvidence,
  RetainedRecoveryError,
} from './retained-evidence.mjs';
import { TransferBudget } from './objects.mjs';
import { sha256 } from './store.mjs';

async function run(env) {
  const budget = new TransferBudget(recoveryBytes);
  try {
    const {
      RETAINED_RECOVERY_APPROVED,
      RETAINED_RECOVERY_HEAD,
      RETAINED_RECOVERY_PLAN,
      RETAINED_RECOVERY_PLAN_SHA256,
      RETAINED_RECOVERY_OUTPUT,
    } = env;
    if (
      RETAINED_RECOVERY_APPROVED !== 'true' ||
      !/^[a-f0-9]{40}$/.test(RETAINED_RECOVERY_HEAD ?? '') ||
      !/^[a-f0-9]{64}$/.test(RETAINED_RECOVERY_PLAN_SHA256 ?? '') ||
      !isAbsolute(RETAINED_RECOVERY_PLAN ?? '') ||
      !isAbsolute(RETAINED_RECOVERY_OUTPUT ?? '')
    ) {
      throw new Error('Exact reviewed recovery context required');
    }
    const git = (args) =>
      execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (
      git(['rev-parse', 'HEAD']) !== RETAINED_RECOVERY_HEAD ||
      git(['status', '--porcelain', '--untracked-files=normal'])
    )
      throw new Error('Reviewed clean operator checkout required');
    const bytes = await readFile(RETAINED_RECOVERY_PLAN);
    if (sha256(bytes) !== RETAINED_RECOVERY_PLAN_SHA256)
      throw new Error('Reviewed plan bytes differ');
    const plan = JSON.parse(bytes);
    if (
      plan.candidate?.providerId !== 'provider:gretchen' ||
      plan.candidate.sourceId !== 'source:gretchen-programme' ||
      plan.candidate.requestedUrl !== 'https://www.gretchen-club.de/' ||
      plan.limits?.maxAttempts !== 1 ||
      plan.limits.maxTransferBytes !== recoveryBytes ||
      plan.limits.maxUniquePackedOrReportObjects !== 16 ||
      plan.limits.maxRunProvenanceEntriesInspected !== recoverySidecars ||
      plan.limits.storageWrites !== 0 ||
      plan.limits.venueRequests !== 0 ||
      plan.limits.modelCalls !== 0
    ) {
      throw new Error('Reviewed Gretchen scope and limits required');
    }
    const parent = await lstat(dirname(RETAINED_RECOVERY_OUTPUT));
    if (!parent.isDirectory() || (parent.mode & 0o077) !== 0 || parent.uid !== process.getuid()) {
      throw new Error('Owner-only output parent required');
    }
    try {
      await lstat(RETAINED_RECOVERY_OUTPUT);
      throw new Error('Fresh output path required');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }

    process.env.VERCEL_BLOB_RETRIES = '0';
    const { privateBlobReader } = await import('./vercel.mjs');
    await recoverRetainedEvidence({
      reader: privateBlobReader(),
      output: RETAINED_RECOVERY_OUTPUT,
      plan,
      budget,
    });
    console.log(JSON.stringify({ status: 'complete', transfer: budget.summary() }));
  } catch (error) {
    // SDK errors, report contents, private paths and credentials must stay out of logs.
    console.error(
      JSON.stringify({
        status: 'stopped',
        transfer: budget.summary(),
        ...(error instanceof RetainedRecoveryError ? { reason: error.message } : {}),
      }),
    );
    process.exitCode = 1;
  }
}

await run(process.env);
