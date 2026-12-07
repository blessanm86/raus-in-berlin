import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { readLatest, saveCheckpoint, restoreCheckpoint } from './store.mjs';
import { privateBlobStore } from './vercel.mjs';
export async function parseCheckpointMaster(bytes, { writable = false } = {}) {
  const { MasterSchema, ReadableMasterSchema } =
    await import('../../apps/event-collector/dist/storage/master.js');
  return (writable ? MasterSchema : ReadableMasterSchema).parse(
    JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
  );
}
export async function validateMaster(bytes, { writable = false, registry } = {}) {
  const { productionRegistry } = await import('../../apps/event-collector/dist/venues/registry.js');
  const master = await parseCheckpointMaster(bytes, { writable });
  const ordered = (v) =>
    Array.isArray(v)
      ? v.map(ordered)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, ordered(v[k])]),
          )
        : v;
  if (
    JSON.stringify(ordered(master.registry)) !==
    JSON.stringify(ordered(registry ?? productionRegistry))
  )
    throw new Error('Checkpoint registry requires a reviewed migration before collection');
  return master;
}
async function main() {
  const [mode, root, sourceCommit] = process.argv.slice(2);
  if (!['seed', 'restore', 'verify'].includes(mode) || !root)
    throw new Error(
      'Usage: checkpoint <seed|restore|verify> <fresh-root|seed-root> [exact-source-SHA]',
    );
  const store = privateBlobStore();
  const latest = await readLatest(store);
  if (mode === 'seed') {
    if (latest) throw new Error('Store already initialized; seed cannot overwrite authority');
    const saved = await saveCheckpoint({ store, root, base: null, sourceCommit, validateMaster });
    console.log(
      JSON.stringify({
        checkpointId: saved.manifest.checkpointId,
        manifest: saved.pointer.manifest,
        files: saved.manifest.files.length,
      }),
    );
  } else {
    const m = await restoreCheckpoint({ store, root, latest, validateMaster });
    const master = await validateMaster(await readFile(`${root}/data/master.json`));
    console.log(
      JSON.stringify({
        checkpointId: m.checkpointId,
        sequence: m.sequence,
        files: m.files.length,
        masterRevision: master.revision,
        runs: master.runs.length,
        manifest: latest.pointer.manifest,
      }),
    );
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(() => {
    console.error(
      'Checkpoint operation stopped. Inspect private state and credentials; no automatic reset or deletion.',
    );
    process.exitCode = 1;
  });
