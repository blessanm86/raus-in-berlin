import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, realpath, lstat } from 'node:fs/promises';
import { dirname, basename, resolve, join } from 'node:path';
import { PublicSnapshotSchema } from '@raus-in-berlin/events';
import { ReadableMasterSchema, stableJson } from '../storage/master.js';
import { exportPublicSnapshot } from './export.js';

/** Explicit separate output only. No master, lock, report, cache, ledger or source mutation. */
export async function writePublicSnapshot(options: {
  masterPath: string;
  outputPath: string;
  now?: string;
  locationIds?: readonly string[];
}): Promise<void> {
  const source = await realpath(resolve(options.masterPath));
  const output = resolve(options.outputPath);
  if (source === output) throw new Error('Snapshot output must differ from master');
  try {
    const existing = await lstat(output);
    if (existing.isSymbolicLink()) throw new Error('Snapshot output cannot overwrite a symlink');
    const [sourceInfo, outputInfo] = await Promise.all([lstat(source), lstat(output)]);
    if (sourceInfo.dev === outputInfo.dev && sourceInfo.ino === outputInfo.ino)
      throw new Error('Snapshot output aliases the source master');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const bytes = await readFile(source);
  const master = ReadableMasterSchema.parse(
    JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)),
  );
  const snapshot = exportPublicSnapshot(master, {
    now: options.now ?? new Date().toISOString(),
    ...(options.locationIds === undefined ? {} : { locationIds: options.locationIds }),
  });
  const content = stableJson(snapshot);
  await mkdir(dirname(output), { recursive: true });
  const parent = await realpath(dirname(output));
  if (join(parent, basename(output)) === source)
    throw new Error('Snapshot output resolves to source master');
  const temporary = join(parent, `.${basename(output)}.${randomUUID()}.tmp`);
  let created = false;
  try {
    const file = await open(temporary, 'wx', 0o644);
    created = true;
    try {
      await file.writeFile(content, 'utf8');
      await file.sync();
    } finally {
      await file.close();
    }
    const staged = await readFile(temporary, 'utf8');
    PublicSnapshotSchema.parse(JSON.parse(staged));
    if (staged !== content) throw new Error('Staged snapshot changed');
    // Recheck immediately before replacement; rename replaces the leaf rather than following a symlink.
    try {
      if ((await lstat(output)).isSymbolicLink())
        throw new Error('Snapshot output became a symlink');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    await rename(temporary, output);
    created = false;
    const directory = await open(parent, 'r');
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  } finally {
    if (created) await rm(temporary, { force: true });
  }
}
