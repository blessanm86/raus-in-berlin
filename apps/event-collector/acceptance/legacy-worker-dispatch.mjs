import { execFileSync } from 'node:child_process';
import { open, realpath } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { dispatchLegacyRepair } from '../dist/maintenance/legacy-worker-dispatch.js';

async function readBoundedJson(path, maxBytes) {
  const file = await open(path, 'r');
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > maxBytes) throw new Error('Invalid operator input file');
    const bytes = Buffer.alloc(maxBytes + 1);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== stat.size) throw new Error('Operator input size changed while reading');
    return JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, bytesRead)),
    );
  } finally {
    await file.close();
  }
}

const [checkout, approvalFile, approvalHash, baselineFile, ...extra] = process.argv.slice(2);
if (!baselineFile || extra.length || !/^[a-f0-9]{64}$/.test(approvalHash)) {
  console.error(
    'Usage: legacy-worker-dispatch.mjs BASELINE_CHECKOUT APPROVAL_JSON APPROVAL_SHA256 BASELINE_JSON',
  );
  process.exitCode = 2;
} else if (!process.env.OPENROUTER_API_KEY?.trim()) {
  console.error('Set OPENROUTER_API_KEY in the trusted operator environment');
  process.exitCode = 2;
} else {
  process.umask(0o077);
  try {
    const repository = await realpath(checkout);
    const git = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
      cwd: repository,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5_000,
    }).trim();
    const evidenceDirectory = join(
      dirname(resolve(git)),
      '.local/event-collector/maintenance/legacy-repair',
    );
    const approval = await readBoundedJson(approvalFile, 262_144);
    if (approval.failureContext !== undefined)
      throw new Error('Use the bounded failure repair operator');
    const result = await dispatchLegacyRepair({
      checkout: repository,
      evidenceDirectory,
      approvalHash,
      apiKey: process.env.OPENROUTER_API_KEY,
      approval,
      baseline: await readBoundedJson(baselineFile, 65_536),
    });
    console.log(JSON.stringify(result));
    if (result.status !== 'recorded') process.exitCode = 1;
  } catch {
    console.error(
      'Legacy repair stopped. Review the bound approval, Git baseline and durable ledger before any further action.',
    );
    process.exitCode = 1;
  }
}
