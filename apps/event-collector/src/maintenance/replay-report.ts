import { gunzipSync } from 'node:zlib';
import { DetailedReportSchema } from '../collector/report.js';
import type { MaintenanceStore } from './candidates.js';
import { digest } from './venue-data.js';

export const MAX_FAILURE_REPORT_BYTES = 64 * 1024 * 1024;

export async function loadReplayReport(
  store: Pick<MaintenanceStore, 'blob' | 'load'>,
  {
    reportHash,
    compressedReportHash,
  }: { reportHash: string; compressedReportHash?: string | undefined },
) {
  if (!compressedReportHash) return store.load(reportHash, DetailedReportSchema);
  const compressed = await store.blob(compressedReportHash);
  const report = gunzipSync(compressed, { maxOutputLength: MAX_FAILURE_REPORT_BYTES });
  if (digest(report) !== reportHash)
    throw new Error('Decoded report does not match the authorized report hash');
  return DetailedReportSchema.parse(
    JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(report)),
  );
}
