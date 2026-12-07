import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
/** Failure telemetry contains allowlisted context only, never exception text or URLs. */
export async function writeTransferFailure({
  output,
  mode,
  sourceCommit,
  budget,
  maintenanceFence,
  registryAdoption,
  isolationFailure,
  failedCheck,
  r2,
}) {
  await mkdir(output, { recursive: true, mode: 0o700 });
  const receipt = {
    schemaVersion: 1,
    status: 'stopped',
    mode,
    sourceCommit,
    paidModelCalls: 0,
    transfer: budget.summary(),
    ...(r2 ? { r2 } : {}),
    ...(maintenanceFence ? { maintenanceFence } : {}),
    ...(registryAdoption ? { registryAdoption } : {}),
    ...(isolationFailure ? { isolationFailure } : {}),
    ...(failedCheck ? { failedCheck } : {}),
  };
  await writeFile(join(output, 'summary.json'), JSON.stringify(receipt, null, 2) + '\n', {
    mode: 0o600,
  });
}
