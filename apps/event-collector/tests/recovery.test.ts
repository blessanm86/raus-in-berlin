import { emptyLifecycleState } from '../src/events/lifecycle-state.js';
import { emptyIdentityState } from '../src/events/identity.js';
import { mkdtemp, readFile, writeFile, readdir, mkdir, rm, utimes, stat } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { MasterSchema, stableJson, summarizeRun, withMasterWriter } from '../src/storage/master.js';
import {
  readMaster,
  planMasterUpdate,
  restoreMaster,
  reconstructRunReport,
  writeReconstructedReport,
  inspectMasterLock,
  recoverMasterLock,
} from '../src/storage/recovery.js';
import { domain, report } from './fixtures/storage-domain.js';
const directories: string[] = [];
const hash = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const empty = (revision = 1) => ({
  schemaVersion: 1,
  identity: emptyIdentityState(),
  lifecycle: emptyLifecycleState(),
  revision,
  venues: [],
  locations: [],
  sourceOccurrences: [],
  occurrences: [],
  revisions: [],
  registry: { schemaVersion: 1, venues: [], locations: [], sources: [], providers: [] },
  runs: [],
});
const populated = (revision = 1) => ({
  ...domain,
  identity: emptyIdentityState(),
  lifecycle: emptyLifecycleState(),
  revision,
  registry: report.registry,
  runs: [summarizeRun(report)],
});
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'collector-recovery-'));
  directories.push(dir);
  return { dir, path: join(dir, 'master.json'), backup: join(dir, 'backup.json') };
}
afterEach(async () => {
  await Promise.all(directories.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});
async function tree(directory: string): Promise<unknown> {
  const entries = await readdir(directory, { withFileTypes: true });
  return Promise.all(
    entries
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(async (entry) => [
        entry.name,
        entry.isDirectory()
          ? await tree(join(directory, entry.name))
          : (await readFile(join(directory, entry.name))).toString('base64'),
      ]),
  );
}
it('dry-run plans changes without touching master/runs/cache/ledger/captures or lock files', async () => {
  const { path, dir } = await fixture();
  await writeFile(path, stableJson(empty()));
  for (const name of ['runs', 'cache', 'ledger', 'captures']) {
    await mkdir(join(dir, name));
    await writeFile(join(dir, name, 'historical'), 'retained');
  }
  const before = await tree(dir);
  const modifiedAt = (await stat(dir)).mtimeMs;
  const plan = await planMasterUpdate(path, populated(2));
  expect(plan.additions).toEqual(['event:stable-42']);
  expect(plan.unresolvedClassifications).toBe(1);
  expect(plan.expectedHash).toBe(hash(stableJson(empty())));
  expect(await tree(dir)).toEqual(before);
  expect((await stat(dir)).mtimeMs).toBe(modifiedAt);
});
it('dry-run does not create absent parent directories or take an existing writer lock', async () => {
  const { path, dir } = await fixture();
  expect(await readMaster(join(dir, 'absent', 'master.json'))).toEqual({
    master: null,
    hash: null,
  });
  await planMasterUpdate(join(dir, 'absent', 'master.json'), empty());
  expect(await readdir(dir)).toEqual([]);
  await writeFile(path, stableJson(empty()));
  await withMasterWriter(path, async () => {
    expect((await planMasterUpdate(path, empty(2))).expectedRevision).toBe(1);
  });
});
it('reconstructs durable outcomes with explicit missing-detail limits and preserves original detailed reports', async () => {
  const { path, dir } = await fixture();
  await writeFile(path, stableJson(populated()));
  const reports = join(dir, 'runs');
  await mkdir(reports);
  await writeFile(join(reports, 'original.json'), 'original raw candidates');
  const recovered = await writeReconstructedReport(path, 'run:fixture', reports);
  expect(recovered.report.completeDetailedReport).toBe(false);
  expect(recovered.report.summary.results[0]!.sources[0]!.observationCount).toBe(1);
  expect(recovered.report.summary.results[0]!.sources[0]).not.toHaveProperty('observations');
  expect(JSON.parse(await readFile(recovered.path, 'utf8'))).toEqual(recovered.report);
  expect((await writeReconstructedReport(path, 'run:fixture', reports)).path).toBe(recovered.path);
  expect(await readFile(join(reports, 'original.json'), 'utf8')).toBe('original raw candidates');
  expect(await readFile(path, 'utf8')).toBe(stableJson(populated()));
  expect(() => reconstructRunReport(populated(), 'run:missing')).toThrow(/No durable/);
});
it('explicitly restores a valid backup with a monotonic revision and archives all displaced history indefinitely', async () => {
  const { path, dir, backup } = await fixture();
  const current = stableJson(populated(5));
  const old = stableJson(empty());
  await writeFile(path, current);
  await writeFile(backup, old);
  await writeFile(join(dir, 'ancient-capture'), 'old capture');
  await utimes(join(dir, 'ancient-capture'), 0, 0);
  const result = await restoreMaster(path, backup, {
    expectedCurrentHash: hash(current),
    expectedBackupHash: hash(old),
    nextRevision: 6,
    reason: 'Operator restore drill',
  });
  expect(result.master?.revision).toBe(6);
  expect(result.master?.occurrences).toEqual([]);
  expect(await readFile(`${path}.backup-${hash(current)}.json`, 'utf8')).toBe(current);
  expect(MasterSchema.parse(JSON.parse(current)).runs).toHaveLength(1);
  expect(await readFile(backup, 'utf8')).toBe(old);
  expect(await readFile(join(dir, 'ancient-capture'), 'utf8')).toBe('old capture');
  const manifest = (await readdir(dir)).find((p) => p.includes('.restore-'))!;
  expect(JSON.parse(await readFile(join(dir, manifest), 'utf8')).committedHash).toBe(result.hash);
});
it('explicit recovery can replace corrupted non-UTF8 state while preserving original bytes', async () => {
  const { path, backup } = await fixture();
  const corrupted = Buffer.from([0xff, 0x00, 0xfe]);
  const good = stableJson(populated(3));
  await writeFile(path, corrupted);
  await writeFile(backup, good);
  const result = await restoreMaster(path, backup, {
    expectedCurrentHash: hash(corrupted),
    expectedBackupHash: hash(good),
    nextRevision: 4,
    reason: 'Restore corrupt current state',
  });
  expect(result.master?.occurrences).toHaveLength(1);
  expect(await readFile(`${path}.backup-${hash(corrupted)}.json`)).toEqual(corrupted);
});
it('reads an additive v1 master but neither rewrites nor rolls back unknown metadata', async () => {
  const { path, backup, dir } = await fixture();
  const known = stableJson(empty());
  const future = known.replace('{\n', '{\n  "futureHint": 9007199254740993,\n');
  await writeFile(path, future);
  await writeFile(backup, known);
  const before = await tree(dir);
  const loaded = await readMaster(path);
  expect(loaded).toEqual({ master: empty(), hash: hash(future) });
  await withMasterWriter(path, async (writer) => {
    const refusal = {
      code: 'master-unknown-metadata',
      message: 'Cannot write master with unknown metadata',
    };
    await expect(writer.load()).rejects.toMatchObject(refusal);
    await expect(writer.replace(loaded, empty(2))).rejects.toMatchObject(refusal);
  });
  const request = {
    expectedCurrentHash: hash(future),
    expectedBackupHash: hash(known),
    nextRevision: 2,
    reason: 'Offline compatibility check',
  };
  await expect(restoreMaster(path, backup, request)).rejects.toThrow(/unknown metadata/);
  expect(await tree(dir)).toEqual(before);

  await writeFile(path, known);
  await writeFile(backup, future);
  const swapped = await tree(dir);
  await expect(
    restoreMaster(path, backup, {
      ...request,
      expectedCurrentHash: hash(known),
      expectedBackupHash: hash(future),
    }),
  ).rejects.toThrow(/Unrecognized key/);
  expect(await tree(dir)).toEqual(swapped);
});
it('restore rejects invalid backups, stale hashes and rollback revisions without changing state', async () => {
  const { path, backup, dir } = await fixture();
  const current = stableJson(empty(3));
  const old = stableJson(empty());
  await writeFile(path, current);
  await writeFile(backup, old);
  const request = {
    expectedCurrentHash: hash(current),
    expectedBackupHash: hash(old),
    nextRevision: 4,
    reason: 'Test rejection',
  };
  const before = await tree(dir);
  await expect(
    restoreMaster(path, backup, { ...request, expectedCurrentHash: '0'.repeat(64) }),
  ).rejects.toThrow(/current hash/);
  await expect(
    restoreMaster(path, backup, { ...request, expectedBackupHash: '0'.repeat(64) }),
  ).rejects.toThrow(/backup hash/);
  await expect(restoreMaster(path, backup, { ...request, nextRevision: 3 })).rejects.toThrow(
    /revision/,
  );
  expect(await tree(dir)).toEqual(before);
  await writeFile(backup, '{bad');
  await expect(
    restoreMaster(path, backup, { ...request, expectedBackupHash: hash('{bad') }),
  ).rejects.toThrow();
  expect(await readFile(path, 'utf8')).toBe(current);
});
it('live, remote and malformed locks fail closed regardless of age', async () => {
  const { path } = await fixture();
  const token = randomUUID();
  await mkdir(`${path}.lock`);
  const owner = { token, pid: process.pid, host: hostname(), acquiredAt: '2000-01-01T00:00:00Z' };
  await writeFile(`${path}.lock/owner.json`, stableJson(owner));
  expect((await inspectMasterLock(path)).state).toBe('live');
  await expect(recoverMasterLock(path, token)).rejects.toThrow(/dead local/);
  await writeFile(`${path}.lock/owner.json`, stableJson({ ...owner, host: 'remote-host.invalid' }));
  expect((await inspectMasterLock(path)).state).toBe('remote');
  await expect(recoverMasterLock(path, token)).rejects.toThrow(/dead local/);
  await writeFile(`${path}.lock/owner.json`, '{}');
  await expect(recoverMasterLock(path, token)).rejects.toThrow();
  expect(await readFile(`${path}.lock/owner.json`, 'utf8')).toBe('{}');
});
it('recovers an actual crashed local writer only with its expected token', async () => {
  const { path } = await fixture();
  const module = fileURLToPath(new URL('../dist/storage/master.js', import.meta.url));
  const script = `const {withMasterWriter}=await import(${JSON.stringify(module)}); setInterval(()=>{},1000); await withMasterWriter(${JSON.stringify(path)},async()=>{process.stdout.write('ready');await new Promise(()=>{});});`;
  const other = spawn(process.execPath, ['--input-type=module', '-e', script], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let failure = '';
  other.stderr.on('data', (data) => {
    failure += String(data);
  });
  await Promise.race([
    once(other.stdout, 'data'),
    once(other, 'exit').then(() => {
      throw new Error(failure);
    }),
  ]);
  try {
    const live = await inspectMasterLock(path);
    expect(live.state).toBe('live');
    await expect(recoverMasterLock(path, live.owner.token)).rejects.toThrow();
  } finally {
    other.kill('SIGKILL');
    await once(other, 'exit');
  }
  const crashed = await inspectMasterLock(path);
  expect(crashed.state).toBe('dead');
  await expect(recoverMasterLock(path, randomUUID())).rejects.toThrow();
  expect((await recoverMasterLock(path, crashed.owner.token)).state).toBe('dead');
  await withMasterWriter(path, async (w) => {
    await w.replace(await w.load(), empty());
  });
  expect((await readMaster(path)).master?.revision).toBe(1);
});
it('interrupted restore before rename retains the current master, archive and intent for investigation', async () => {
  const { path, backup, dir } = await fixture();
  const current = stableJson(populated(2));
  const old = stableJson(empty());
  await writeFile(path, current);
  await writeFile(backup, old);
  const module = fileURLToPath(new URL('../dist/storage/recovery.js', import.meta.url));
  const script = `import fs from 'node:fs'; import {syncBuiltinESMExports} from 'node:module';
    const {restoreMaster}=await import(${JSON.stringify(module)});
    setInterval(()=>{},1000); fs.promises.rename=async()=>{process.stdout.write('staged');await new Promise(()=>{});};syncBuiltinESMExports();
    await restoreMaster(${JSON.stringify(path)},${JSON.stringify(backup)},${JSON.stringify({ expectedCurrentHash: hash(current), expectedBackupHash: hash(old), nextRevision: 3, reason: 'Interrupted restore drill' })});`;
  const other = spawn(process.execPath, ['--input-type=module', '-e', script], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let failure = '';
  other.stderr.on('data', (data) => {
    failure += String(data);
  });
  await Promise.race([
    once(other.stdout, 'data'),
    once(other, 'exit').then(() => {
      throw new Error(failure);
    }),
  ]);
  other.kill('SIGKILL');
  await once(other, 'exit');
  expect(await readFile(path, 'utf8')).toBe(current);
  expect(await readFile(`${path}.backup-${hash(current)}.json`, 'utf8')).toBe(current);
  const names = await readdir(dir);
  expect(names.some((p) => p.endsWith('.tmp'))).toBe(true);
  expect(names.some((p) => p.includes('.restore-'))).toBe(true);
  const dead = await inspectMasterLock(path);
  await recoverMasterLock(path, dead.owner.token);
  expect((await readMaster(path)).master?.revision).toBe(2);
});
it('restore and reconstruction respect a concurrently held writer lock', async () => {
  const { path, backup, dir } = await fixture();
  const bytes = stableJson(empty());
  await writeFile(path, bytes);
  await writeFile(backup, bytes);
  await withMasterWriter(path, async () => {
    await expect(
      restoreMaster(path, backup, {
        expectedCurrentHash: hash(bytes),
        expectedBackupHash: hash(bytes),
        nextRevision: 2,
        reason: 'Concurrent attempt',
      }),
    ).rejects.toThrow(/lock exists/);
    await expect(writeReconstructedReport(path, 'run:fixture', join(dir, 'runs'))).rejects.toThrow(
      /lock exists/,
    );
  });
  expect(await readFile(path, 'utf8')).toBe(bytes);
});
it('dry-run distinguishes new rejected provider outcomes from retained historical failures', async () => {
  const { path } = await fixture();
  const rejected = summarizeRun({
    ...report,
    results: [
      {
        ...report.results[0],
        disposition: 'quarantined',
        health: 'failed',
        acceptedPartitions: [],
        reasons: [{ code: 'rejected', message: 'Retained failure', evidence: [] }],
      },
    ],
  });
  const current = { ...populated(), runs: [rejected] };
  await writeFile(path, stableJson(current));
  expect((await planMasterUpdate(path, { ...current, revision: 2 })).rejectedProviders).toEqual([]);
  const next = JSON.parse(JSON.stringify(rejected).replaceAll('run:fixture', 'run:next'));
  expect(
    (await planMasterUpdate(path, { ...current, revision: 2, runs: [rejected, next] }))
      .rejectedProviders,
  ).toEqual([{ runId: 'run:next', providerId: 'provider:fixture', disposition: 'quarantined' }]);
});
it('orphaned recovery mutexes fail closed even when their owner metadata is missing', async () => {
  const { path } = await fixture();
  await mkdir(`${path}.lock.recovery`);
  await expect(recoverMasterLock(path, randomUUID())).rejects.toThrow(/recovery action/);
  await expect(withMasterWriter(path, async () => {})).rejects.toThrow(/recovery/);
});
