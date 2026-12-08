import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pruneMaster } from '../../apps/event-collector/dist/storage/retention.js';
import { stableJson, withMasterWriter } from '../../apps/event-collector/dist/storage/master.js';
import {
  checkpointFileLimit,
  inventory,
  reportCaptureIndexPath,
  sha256,
  venueHealthPath,
} from '../checkpoints/store.mjs';
import { reportPath } from './object-paths.mjs';
const hash = /^[a-f0-9]{64}$/;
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
  priorFiles,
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
  // Detailed baseline/recent reports contain observation evidence absent from summaries.
  // Include their whole capture closure before deciding which immutable bodies may expire.
  const prior = new Set(priorPaths);
  const reportPaths = (result.dependencies.requiredReportRunIds ?? result.dependencies.runIds).map(
    reportPath,
  );
  const indexed = new Map();
  const indexPath = join(root, reportCaptureIndexPath);
  if (priorFiles && prior.has(reportCaptureIndexPath)) {
    // The caller restores this file through the same authenticated path as a report.
    const index = JSON.parse(await readFile(indexPath, 'utf8'));
    if (index?.schemaVersion !== 1 || !Array.isArray(index.reports))
      throw Error('Invalid report capture index');
    const seen = new Set();
    for (const entry of index.reports) {
      if (
        typeof entry?.path !== 'string' ||
        !/^data\/runs\/[a-f0-9]{64}\.json$/.test(entry.path) ||
        entry.path === reportCaptureIndexPath ||
        typeof entry.sha256 !== 'string' ||
        !hash.test(entry.sha256) ||
        !Array.isArray(entry.captures) ||
        entry.captures.some((capture) => typeof capture !== 'string' || !hash.test(capture)) ||
        seen.has(entry.path)
      )
        throw Error('Invalid report capture index entry');
      seen.add(entry.path);
      if (priorFiles.get(entry.path) === entry.sha256) indexed.set(entry.path, entry);
    }
  }
  if (restoreMissing) {
    const localPaths = new Set((await inventory(root)).map((f) => f.path));
    const needed = reportPaths.filter(
      (path) => prior.has(path) && !indexed.has(path) && !localPaths.has(path),
    );
    if (needed.length) await restoreMissing(needed);
  }
  const captureHashes = new Set(result.dependencies.captureHashes);
  function collectHashes(value, captures) {
    if (Array.isArray(value)) for (const item of value) collectHashes(item, captures);
    else if (value && typeof value === 'object')
      for (const [key, item] of Object.entries(value)) {
        if (key === 'captureHash' && typeof item === 'string' && hash.test(item))
          captures.add(item);
        else collectHashes(item, captures);
      }
  }
  const reports = [];
  for (const path of reportPaths) {
    let entry = indexed.get(path);
    if (!entry) {
      let bytes;
      try {
        bytes = await readFile(join(root, path));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        if (prior.has(path)) throw Error('Retained detailed report is unavailable');
        continue;
      }
      const digest = sha256(bytes),
        captures = new Set();
      if (priorFiles?.has(path) && priorFiles.get(path) !== digest)
        throw Error('Retained detailed report hash changed');
      collectHashes(JSON.parse(bytes), captures);
      entry = { path, sha256: digest, captures: [...captures].sort() };
    }
    for (const capture of entry.captures) captureHashes.add(capture);
    reports.push(entry);
  }
  result.dependencies.captureHashes = [...captureHashes].sort();
  let keepIndex = false;
  if (priorFiles) {
    const bytes = JSON.stringify({ schemaVersion: 1, reports });
    keepIndex = Buffer.byteLength(bytes) <= checkpointFileLimit(reportCaptureIndexPath);
    if (keepIndex) {
      await mkdir(join(root, 'data/runs'), { mode: 0o700, recursive: true });
      await writeFile(indexPath, bytes, { mode: 0o600 });
    }
  }
  const local = await inventory(root);
  const all = [...new Set([...priorPaths, ...local.map((f) => f.path)])];
  const keep = new Set(retainedProductionPaths(all, result.dependencies));
  if (keepIndex) keep.add(reportCaptureIndexPath);
  const removePaths = priorPaths.filter((p) => !keep.has(p));
  for (const file of local) if (!keep.has(file.path)) await rm(join(root, file.path));
  return { ...result, removePaths };
}
