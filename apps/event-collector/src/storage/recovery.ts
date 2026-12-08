import { createHash, randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { dirname, resolve, join } from 'node:path';
import { readFile, open, mkdir, rename, rm, lstat } from 'node:fs/promises';
import { z } from 'zod';
import {
  MasterSchema,
  ReadableMasterSchema,
  masterFileJson,
  stableJson,
  StorageConflict,
  StorageLocked,
  withMasterWriter,
} from './master.js';
import type { Master, LoadedMaster } from './master.js';
const digest = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const decode = (bytes: Uint8Array) =>
  new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
async function readBytes(path: string): Promise<Buffer | null> {
  try {
    return await readFile(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}
async function flushDirectory(path: string) {
  const file = await open(path, 'r');
  try {
    await file.sync();
  } finally {
    await file.close();
  }
}
async function retain(path: string, bytes: Buffer) {
  let file;
  try {
    file = await open(path, 'wx', 0o600);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST' && (await readFile(path)).equals(bytes)) {
      const existing = await open(path, 'r');
      try {
        await existing.sync();
      } finally {
        await existing.close();
      }
      return;
    }
    throw e;
  }
  try {
    await file.writeFile(bytes);
    await file.sync();
  } finally {
    await file.close();
  }
}
/** Read-only: no directory, lock, report, cache or ledger writes, including absent state. */
export async function readMaster(path: string): Promise<LoadedMaster> {
  const bytes = await readBytes(path);
  return bytes === null
    ? { master: null, hash: null }
    : { master: ReadableMasterSchema.parse(JSON.parse(decode(bytes))), hash: digest(bytes) };
}
export async function planMasterUpdate(path: string, proposal: unknown) {
  const loaded = await readMaster(path);
  const candidate = MasterSchema.parse(proposal);
  if (candidate.revision !== (loaded.master?.revision ?? 0) + 1)
    throw new StorageConflict('Planned revision must advance exactly once');
  const old = new Map(loaded.master?.occurrences.map((o) => [o.id, o]) ?? []);
  const incoming = new Set(candidate.occurrences.map((o) => o.id));
  return {
    expectedHash: loaded.hash,
    expectedRevision: loaded.master?.revision ?? null,
    additions: candidate.occurrences.filter((o) => !old.has(o.id)).map((o) => o.id),
    updates: candidate.occurrences
      .filter((o) => old.has(o.id) && stableJson(old.get(o.id)) !== stableJson(o))
      .map((o) => o.id),
    removed: [...old.keys()].filter((id) => !incoming.has(id)),
    merges: candidate.occurrences.flatMap((o) =>
      o.aliases
        .filter((id) => old.has(id) && !incoming.has(id))
        .map((id) => ({ from: id, into: o.id })),
    ),
    missing: candidate.occurrences.filter((o) => o.freshness.state === 'missing').length,
    stale: candidate.occurrences.filter((o) => o.freshness.state === 'stale').length,
    unresolvedClassifications: candidate.occurrences.filter(
      (o) => !o.classification || o.classification.unresolvedHeads.length > 0,
    ).length,
    rejectedProviders: candidate.runs
      .filter((r) => !loaded.master?.runs.some((oldRun) => oldRun.runId === r.runId))
      .flatMap((r) =>
        r.results
          .filter((p) => p.disposition !== 'accepted')
          .map((p) => ({ runId: r.runId, providerId: p.providerId, disposition: p.disposition })),
      ),
  };
}
export function reconstructRunReport(input: unknown, runId: string) {
  const master = MasterSchema.parse(input);
  const summary = master.runs.find((r) => r.runId === runId);
  if (!summary) throw new StorageConflict(`No durable summary for ${runId}`);
  return {
    schemaVersion: 1,
    kind: 'reconstructed-summary',
    completeDetailedReport: false,
    masterRevision: master.revision,
    summary,
    limitations: [
      'Raw candidate observations, captures, model payloads and any uncommitted detail cannot be reconstructed from the durable summary.',
    ],
  };
}
/** Supplementary recovered report never overwrites an original detailed report. */
export async function writeReconstructedReport(
  path: string,
  runId: string,
  reportsDirectory: string,
) {
  return withMasterWriter(path, async (writer) => {
    const loaded = await writer.load();
    const report = reconstructRunReport(loaded.master, runId);
    const directory = resolve(reportsDirectory);
    await mkdir(directory, { recursive: true });
    const target = join(
      directory,
      `${digest(runId)}.revision-${loaded.master!.revision}.reconstructed.json`,
    );
    const bytes = Buffer.from(stableJson(report));
    const previous = await readBytes(target);
    if (previous !== null && !previous.equals(bytes))
      throw new StorageConflict('Existing recovered report differs');
    if (previous === null) {
      const temporary = `${target}.${randomUUID()}.tmp`;
      try {
        await retain(temporary, bytes);
        if (!(await readFile(temporary)).equals(bytes))
          throw new StorageConflict('Recovered report staging changed');
        await writer.assertOwnership();
        if ((await writer.load()).hash !== loaded.hash)
          throw new StorageConflict('Master changed during report reconstruction');
        await rename(temporary, target);
        await flushDirectory(directory);
      } finally {
        await rm(temporary, { force: true });
      }
    }
    return { path: target, report };
  });
}
export interface RestoreRequest {
  expectedCurrentHash: string | null;
  expectedBackupHash: string;
  nextRevision: number;
  reason: string;
}
/** Explicit rollback transaction. All displaced bytes and an intent manifest are retained. */
export async function restoreMaster(
  path: string,
  backupPath: string,
  request: RestoreRequest,
): Promise<LoadedMaster> {
  if (!request.reason.trim()) throw new StorageConflict('Restore requires a reason');
  if (resolve(path) === resolve(backupPath))
    throw new StorageConflict('Restore backup must be a separate file');
  return withMasterWriter(path, async (writer) => {
    const prior = await readBytes(writer.path);
    const priorHash = prior === null ? null : digest(prior);
    if (priorHash !== request.expectedCurrentHash)
      throw new StorageConflict('Restore current hash changed');
    const backup = await readFile(backupPath);
    if (digest(backup) !== request.expectedBackupHash)
      throw new StorageConflict('Restore backup hash changed');
    const recovered = MasterSchema.parse(JSON.parse(decode(backup)));
    let current: Master | null = null;
    if (prior !== null) {
      let raw: unknown;
      try {
        raw = JSON.parse(decode(prior));
      } catch {
        /* Explicit recovery allows corrupt current bytes. */
      }
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        if (Object.keys(raw).some((key) => !Object.hasOwn(MasterSchema.shape, key)))
          throw new StorageConflict('Cannot replace master with unknown metadata');
        if ('schemaVersion' in raw) MasterSchema.shape.schemaVersion.parse(raw.schemaVersion);
      }
      const parsed = MasterSchema.safeParse(raw);
      if (parsed.success) current = parsed.data;
    }
    if (
      !Number.isSafeInteger(request.nextRevision) ||
      request.nextRevision <= Math.max(recovered.revision, current?.revision ?? 0)
    )
      throw new StorageConflict('Restore revision must exceed both known master revisions');
    const proposed = MasterSchema.parse({ ...recovered, revision: request.nextRevision });
    const bytes = Buffer.from(masterFileJson(proposed));
    const transaction = randomUUID();
    const temporary = `${writer.path}.${transaction}.tmp`;
    try {
      await retain(temporary, bytes);
      const staged = await readFile(temporary);
      MasterSchema.parse(JSON.parse(decode(staged)));
      if (!staged.equals(bytes)) throw new StorageConflict('Restore staging changed');
      const archive = prior === null ? null : `${writer.path}.backup-${priorHash}.json`;
      if (archive !== null && prior !== null) await retain(archive, prior);
      await retain(
        `${writer.path}.restore-${transaction}.json`,
        Buffer.from(
          stableJson({
            schemaVersion: 1,
            transaction,
            reason: request.reason,
            backupHash: request.expectedBackupHash,
            previousHash: priorHash,
            committedHash: digest(bytes),
            nextRevision: proposed.revision,
            priorArchive: archive,
            semantics:
              'Intent record; compare committedHash with master to establish whether rename committed. Displaced history remains in priorArchive.',
          }),
        ),
      );
      await flushDirectory(dirname(writer.path));
      await writer.assertOwnership();
      const latest = await readBytes(writer.path);
      if ((latest === null ? null : digest(latest)) !== priorHash)
        throw new StorageConflict('Master changed before restore');
      await rename(temporary, writer.path);
      await flushDirectory(dirname(writer.path));
      return { master: proposed, hash: digest(bytes) };
    } finally {
      await rm(temporary, { force: true });
    }
  });
}
const OwnerSchema = z.strictObject({
  token: z.uuid(),
  pid: z.number().int().positive(),
  host: z.string().min(1),
  acquiredAt: z.iso.datetime(),
});
export async function inspectMasterLock(path: string) {
  const lock = `${resolve(path)}.lock`;
  const stat = await lstat(lock);
  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new StorageLocked('Lock must be a real directory');
  const ownerStat = await lstat(`${lock}/owner.json`);
  if (!ownerStat.isFile() || ownerStat.isSymbolicLink())
    throw new StorageLocked('Owner must be a real file');
  const bytes = await readFile(`${lock}/owner.json`);
  const owner = OwnerSchema.parse(JSON.parse(decode(bytes)));
  if (owner.host !== hostname()) return { owner, state: 'remote' as const };
  try {
    process.kill(owner.pid, 0);
    return { owner, state: 'live' as const };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ESRCH') return { owner, state: 'dead' as const };
    throw new StorageLocked('Cannot establish that lock owner is dead');
  }
}
/** Explicit dead-local-owner recovery only; acquisition time never authorizes removal. */
export async function recoverMasterLock(path: string, expectedToken: string) {
  const absolute = resolve(path);
  const marker = `${absolute}.lock.recovery`;
  // A recovery mutex prevents two recoverers from renaming a newly acquired writer lock.
  try {
    await mkdir(marker);
  } catch {
    throw new StorageLocked('Another recovery action is active');
  }
  const markerOwner = Buffer.from(stableJson({ pid: process.pid, host: hostname() }));
  try {
    await retain(`${marker}/owner.json`, markerOwner);
    const inspection = await inspectMasterLock(absolute);
    if (inspection.owner.token !== expectedToken || inspection.state !== 'dead')
      throw new StorageLocked(
        'Recovery requires the expected token and a confirmed dead local process',
      );
    const confirmed = await inspectMasterLock(absolute);
    if (stableJson(confirmed) !== stableJson(inspection))
      throw new StorageConflict('Lock changed during inspection');
    const retired = `${absolute}.lock.retired-${randomUUID()}`;
    await rename(`${absolute}.lock`, retired);
    await flushDirectory(dirname(absolute));
    await rm(retired, { recursive: true });
    return inspection;
  } finally {
    await rm(marker, { recursive: true });
  }
}
