import { execFileSync } from 'node:child_process';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import {
  recoverCurrentNativeEvidence,
  validateCurrentEvidenceOutput,
  validateCurrentEvidencePlan,
} from './current-native-evidence.mjs';
import { TransferBudget } from './objects.mjs';
import { recoveryBytes, requireFact, RetainedRecoveryError } from './retained-evidence.mjs';
import { sha256 } from './store.mjs';

const maxPlanBytes = 64 * 1024;

async function reviewedPlan(path, digest) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    requireFact(
      stat.isFile() && stat.size > 0 && stat.size <= maxPlanBytes,
      'Bounded regular plan file required',
    );
    const bytes = Buffer.alloc(stat.size);
    const { bytesRead } = await file.read({ buffer: bytes, position: 0 });
    const eof = await file.read({ buffer: Buffer.alloc(1), position: stat.size });
    requireFact(
      bytesRead === stat.size && eof.bytesRead === 0 && sha256(bytes) === digest,
      'Reviewed plan bytes differ',
    );
    return JSON.parse(bytes);
  } finally {
    await file.close();
  }
}

const budget = new TransferBudget(recoveryBytes);
try {
  const {
    CURRENT_NATIVE_EVIDENCE_APPROVED,
    CURRENT_NATIVE_EVIDENCE_HEAD,
    CURRENT_NATIVE_EVIDENCE_PLAN,
    CURRENT_NATIVE_EVIDENCE_PLAN_SHA256,
    CURRENT_NATIVE_EVIDENCE_OUTPUT,
  } = process.env;
  requireFact(
    CURRENT_NATIVE_EVIDENCE_APPROVED === 'true' &&
      /^[a-f0-9]{40}$/.test(CURRENT_NATIVE_EVIDENCE_HEAD ?? '') &&
      /^[a-f0-9]{64}$/.test(CURRENT_NATIVE_EVIDENCE_PLAN_SHA256 ?? '') &&
      isAbsolute(CURRENT_NATIVE_EVIDENCE_PLAN ?? ''),
    'Exact reviewed current evidence context required',
  );
  const git = (args) =>
    execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  requireFact(
    git(['rev-parse', 'HEAD']) === CURRENT_NATIVE_EVIDENCE_HEAD &&
      !git(['status', '--porcelain', '--untracked-files=normal']),
    'Reviewed clean operator checkout required',
  );
  const plan = await reviewedPlan(
    CURRENT_NATIVE_EVIDENCE_PLAN,
    CURRENT_NATIVE_EVIDENCE_PLAN_SHA256,
  );
  validateCurrentEvidencePlan(plan);
  await validateCurrentEvidenceOutput(CURRENT_NATIVE_EVIDENCE_OUTPUT);

  process.env.VERCEL_BLOB_RETRIES = '0';
  const { privateBlobReader } = await import('./vercel.mjs');
  await recoverCurrentNativeEvidence({
    reader: privateBlobReader(),
    output: CURRENT_NATIVE_EVIDENCE_OUTPUT,
    plan,
    budget,
  });
  console.log(JSON.stringify({ status: 'complete', transfer: budget.summary() }));
} catch (error) {
  // SDK errors, report contents, private paths and credentials stay out of logs.
  console.error(
    JSON.stringify({
      status: 'stopped',
      transfer: budget.summary(),
      ...(error instanceof RetainedRecoveryError ? { reason: error.message } : {}),
    }),
  );
  process.exitCode = 1;
}
