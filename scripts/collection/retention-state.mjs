import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pruneMaster } from '../../apps/event-collector/dist/storage/retention.js';
import { stableJson, withMasterWriter } from '../../apps/event-collector/dist/storage/master.js';
import { inventory, venueHealthPath } from '../checkpoints/store.mjs';
import { reportPath } from './object-paths.mjs';
/** Logical retention is separate from remote deletion; retained checkpoints protect recovery. */
export function retainedProductionPaths(paths, dependencies) {
  const reports = new Set(
    (dependencies.requiredReportRunIds ?? dependencies.runIds).map(reportPath),
  );
  const captures = new Set(dependencies.captureHashes);
  const runs = new Set(dependencies.runIds);
  return paths.filter((path) => {
    if (
      path === 'data/master.json' ||
      path === venueHealthPath ||
      path.startsWith('.local/event-collector/budget-ledgers/')
    )
      return true;
    if (path.startsWith('data/runs/')) return reports.has(path);
    if (path.startsWith('.local/event-collector/captures/sha256/'))
      return captures.has(path.split('/').at(-1));
    const sidecar = /^\.local\/event-collector\/captures\/runs\/([^/]+)\//.exec(path);
    return sidecar ? runs.has(sidecar[1]) || runs.has('run:' + sidecar[1]) : false;
  });
}
export async function retainOperationalState({
  root,
  master,
  now,
  priorPaths = [],
  restoreMissing,
}) {
  const result = pruneMaster(master, now);
  if (stableJson(result.master) !== stableJson(master)) {
    await withMasterWriter(join(root, 'data/master.json'), async (writer) => {
      const loaded = await writer.load();
      if (stableJson(loaded.master) !== stableJson(master))
        throw Error('Retention source master changed');
      await writer.replace(loaded, { ...result.master, revision: master.revision + 1 });
    });
    result.master = JSON.parse(await readFile(join(root, 'data/master.json'), 'utf8'));
  }
  if (restoreMissing) {
    const localPaths = new Set((await inventory(root)).map((f) => f.path));
    const needed = (result.dependencies.requiredReportRunIds ?? result.dependencies.runIds)
      .map(reportPath)
      .filter((path) => priorPaths.includes(path) && !localPaths.has(path));
    if (needed.length) await restoreMissing(needed);
  }
  // Detailed baseline/recent reports contain observation evidence absent from summaries.
  // Include their whole capture closure before deciding which immutable bodies may expire.
  const captureHashes = new Set(result.dependencies.captureHashes);
  function collectHashes(value) {
    if (Array.isArray(value)) for (const item of value) collectHashes(item);
    else if (value && typeof value === 'object')
      for (const [key, item] of Object.entries(value)) {
        if (key === 'captureHash' && typeof item === 'string' && /^[a-f0-9]{64}$/.test(item))
          captureHashes.add(item);
        else collectHashes(item);
      }
  }
  for (const id of result.dependencies.requiredReportRunIds ?? result.dependencies.runIds) {
    try {
      collectHashes(JSON.parse(await readFile(join(root, reportPath(id)), 'utf8')));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      if (priorPaths.includes(reportPath(id)))
        throw Error('Retained detailed report is unavailable');
    }
  }
  result.dependencies.captureHashes = [...captureHashes].sort();
  const local = await inventory(root);
  const all = [...new Set([...priorPaths, ...local.map((f) => f.path)])];
  const keep = new Set(retainedProductionPaths(all, result.dependencies));
  const removePaths = priorPaths.filter((p) => !keep.has(p));
  for (const file of local) if (!keep.has(file.path)) await rm(join(root, file.path));
  return { ...result, removePaths };
}
