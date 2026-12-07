import { execFileSync } from 'node:child_process';
import { appendFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
const sha = (value) => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
/** Select reviewed main history, never a ref name, external repo or unreviewed descendant. */
export function resolveOperatorRevision({
  requestedSha = '',
  dispatchSha,
  ref,
  mode,
  backend,
  cwd = process.cwd(),
}) {
  if (ref !== 'refs/heads/main' || !sha(dispatchSha) || (requestedSha !== '' && !sha(requestedSha)))
    throw Error('A main dispatch and full reviewed operator SHA are required');
  if (requestedSha !== '' && mode !== 'migration-apply')
    throw Error('Historical operators are restricted to exact reviewed migration apply');
  const git = (...args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  if (git('rev-parse', 'HEAD') !== dispatchSha)
    throw Error('Operator selection must start at the exact dispatch main commit');
  const operatorSha = requestedSha || dispatchSha;
  try {
    git('merge-base', '--is-ancestor', operatorSha, dispatchSha);
  } catch {
    throw Error('Requested operator is outside reviewed main history');
  }
  if (backend === 'r2' && operatorSha !== dispatchSha) {
    try {
      git('cat-file', '-e', `${operatorSha}:scripts/checkpoints/private-storage.mjs`);
    } catch {
      throw Error('Historical operator predates R2 support');
    }
  }
  return {
    schemaVersion: 1,
    dispatcherSha: dispatchSha,
    operatorSha,
    pinned: operatorSha !== dispatchSha,
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const selected = resolveOperatorRevision({
      requestedSha: process.env.REQUESTED_OPERATOR_SHA ?? '',
      dispatchSha: process.env.DISPATCH_MAIN_SHA,
      ref: process.env.GITHUB_REF,
      mode: process.env.MAINTENANCE_MODE,
      backend: process.env.PRIVATE_STORAGE_BACKEND,
    });
    if (process.env.GITHUB_OUTPUT)
      await appendFile(process.env.GITHUB_OUTPUT, `operator_sha=${selected.operatorSha}\n`);
    console.log(JSON.stringify(selected));
  } catch {
    console.error('Operator revision selection stopped before setup or private credentials.');
    process.exitCode = 1;
  }
}
