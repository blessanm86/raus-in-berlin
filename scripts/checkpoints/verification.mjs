import { join } from 'node:path';
import { readDetailedCollection } from '../../apps/event-collector/dist/collector/report.js';
import { stableJson, summarizeRun } from '../../apps/event-collector/dist/storage/master.js';
import { reportPath } from '../collection/object-paths.mjs';
import { limits } from './store.mjs';

export function selectedObjectBytes(manifest, paths) {
  const byPath = new Map(manifest.files.map((file) => [file.path, file]));
  const selected = new Map();
  let decodedBytes = 0;
  for (const path of paths) {
    const file = byPath.get(path);
    if (!file) throw Error('Selected verification report is missing');
    selected.set(file.object.key, file.object.size);
    decodedBytes += file.size;
  }
  if (decodedBytes > limits.restore)
    throw Error('Selected verification exceeds decoded restore bound');
  return [...selected.values()].reduce((total, size) => total + size, 0);
}

export async function verifyReports(root, master, reports) {
  for (const run of master.runs.filter((run) => reports.includes(reportPath(run.runId)))) {
    const detailed = await readDetailedCollection(join(root, 'data/runs'), run.runId);
    if (stableJson(summarizeRun(detailed)) !== stableJson(run))
      throw Error('Restored report differs from retained run summary');
  }
}
