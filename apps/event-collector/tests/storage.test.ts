import { emptyLifecycleState } from '../src/events/lifecycle-state.js';
import { emptyIdentityState } from '../src/events/identity.js';
import { mkdtemp, readFile, writeFile, readdir, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MasterSchema,
  stableJson,
  StorageLocked,
  withMasterWriter,
  summarizeRun,
} from '../src/storage/master.js';
import { domain, report } from './fixtures/storage-domain.js';
const directories: string[] = [];
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'collector-storage-'));
  directories.push(dir);
  return { dir, path: join(dir, 'master.json') };
}
const master = (revision = 1) => ({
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
afterEach(async () => {
  await Promise.all(directories.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});
const modulePath = fileURLToPath(new URL('../dist/storage/master.js', import.meta.url));
async function child(path: string, mode: 'hold' | 'commit' | 'staged') {
  const script = `setInterval(() => {}, 1000); import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
    if (${JSON.stringify(mode)} === 'staged') { fs.promises.rename = async () => { process.stdout.write('staged\\n'); await new Promise(() => {}); }; syncBuiltinESMExports(); }
    const {withMasterWriter}=await import(${JSON.stringify(modulePath)});
    await withMasterWriter(${JSON.stringify(path)}, async w => {
      if (${JSON.stringify(mode)} !== 'hold') await w.replace(await w.load(), ${JSON.stringify(master(2))});
      process.stdout.write('ready\\n'); await new Promise(() => {});
    });`;
  const processChild = spawn(process.execPath, ['--input-type=module', '-e', script], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let errors = '';
  processChild.stderr.on('data', (d) => {
    errors += String(d);
  });
  await Promise.race([
    once(processChild.stdout, 'data'),
    once(processChild, 'exit').then(() => {
      throw new Error(`Child exited before lock: ${errors}`);
    }),
  ]);
  return processChild;
}
describe('guarded durable master', () => {
  it('validates actual domain foreign keys and registry contracts', () => {
    expect(MasterSchema.parse(master()).revision).toBe(1);
    expect(() =>
      MasterSchema.parse({ ...master(), occurrences: [{ id: 'event:invalid' }] }),
    ).toThrow();
    expect(() =>
      MasterSchema.parse({
        ...master(),
        registry: { ...master().registry, sources: [{ id: 'source:invalid' }] },
      }),
    ).toThrow();
  });
  it('stores validated summaries without retaining candidate payloads and rejects dangling references', () => {
    const summary = summarizeRun(report);
    expect(summary.results[0]!.sources[0]!.observationCount).toBe(1);
    expect(summary.results[0]!.sources[0]).not.toHaveProperty('observations');
    const complete = {
      ...domain,
      identity: emptyIdentityState(),
      lifecycle: emptyLifecycleState(),
      revision: 1,
      registry: report.registry,
      runs: [summary],
    };
    expect(MasterSchema.safeParse(complete).success).toBe(true);
    const dangling = structuredClone(complete);
    dangling.sourceOccurrences[0].lastConfirmedRunId = 'run:missing';
    expect(MasterSchema.safeParse(dangling).success).toBe(false);
    const wrongEvidence = structuredClone(complete);
    wrongEvidence.occurrences[0].provenance[0].evidence[0].runId = 'run:missing';
    expect(MasterSchema.safeParse(wrongEvidence).success).toBe(false);
    const mismatched = structuredClone(complete);
    mismatched.runs[0]!.results = [];
    expect(MasterSchema.safeParse(mismatched).success).toBe(false);
  });
  it('canonicalizes keys without reordering semantically ordered arrays', () => {
    expect(stableJson({ b: 2, a: { d: 4, c: 3 } })).toBe(stableJson({ a: { c: 3, d: 4 }, b: 2 }));
    expect(stableJson([2, 1])).not.toBe(stableJson([1, 2]));
  });
  it('initializes atomically and retains exact recoverable prior bytes', async () => {
    const { path, dir } = await fixture();
    await withMasterWriter(path, async (w) => {
      const first = await w.replace(await w.load(), master());
      expect(first.master?.revision).toBe(1);
      const second = await w.replace(first, master(2));
      expect(second.hash).not.toBe(first.hash);
    });
    const backup = (await readdir(dir)).find((n) => n.includes('.backup-'))!;
    expect(await readFile(join(dir, backup), 'utf8')).toBe(stableJson(master()));
    expect(JSON.parse(await readFile(path, 'utf8')).revision).toBe(2);
    expect((await readdir(dir)).some((n) => n.endsWith('.tmp') || n.endsWith('.lock'))).toBe(false);
  });
  it('rejects invalid data, revision mismatch and byte-level edits without overwriting', async () => {
    const { path } = await fixture();
    await withMasterWriter(path, async (w) => {
      const loaded = await w.replace(await w.load(), master());
      const before = await readFile(path, 'utf8');
      await expect(w.replace(loaded, { ...master(2), schemaVersion: 99 })).rejects.toThrow();
      await expect(w.replace(loaded, master(3))).rejects.toThrow(/revision/);
      expect(await readFile(path, 'utf8')).toBe(before);
      await writeFile(path, before + '\n');
      await expect(w.replace(loaded, master(2))).rejects.toThrow(/hash/);
      expect(await readFile(path, 'utf8')).toBe(before + '\n');
    });
  });
  it('rejects invalid UTF-8 without losing or replacing original master bytes', async () => {
    const { path } = await fixture();
    const complete = {
      ...domain,
      identity: emptyIdentityState(),
      lifecycle: emptyLifecycleState(),
      revision: 1,
      registry: report.registry,
      runs: [summarizeRun(report)],
    };
    const chunks = stableJson(complete).split('Fixture venue');
    const bytes = Buffer.concat(
      chunks.flatMap((chunk, i) =>
        i === 0 ? [Buffer.from(chunk)] : [Buffer.from([0xff]), Buffer.from(chunk)],
      ),
    );
    // Lossy UTF-8 decoding would turn both venue names into valid replacement characters.
    expect(MasterSchema.safeParse(JSON.parse(bytes.toString('utf8'))).success).toBe(true);
    await writeFile(path, bytes);
    await withMasterWriter(path, async (w) => {
      await expect(w.load()).rejects.toThrow(/encoded data/);
      await expect(w.replace({ master: null, hash: null }, master())).rejects.toThrow(
        /encoded data/,
      );
    });
    expect(await readFile(path)).toEqual(bytes);
  });
  it('refuses malformed existing state and stale locks rather than breaking them', async () => {
    const { path } = await fixture();
    await writeFile(path, '{bad');
    await withMasterWriter(path, async (w) => {
      await expect(w.load()).rejects.toThrow();
    });
    expect(await readFile(path, 'utf8')).toBe('{bad');
    await mkdir(`${path}.lock`);
    await writeFile(`${path}.lock/owner.json`, '{"pid":999999999,"acquiredAt":"2000-01-01"}');
    await expect(withMasterWriter(path, async () => {})).rejects.toBeInstanceOf(StorageLocked);
  });
  it('rejects escaped sessions and does not delete another owner lock', async () => {
    const { path } = await fixture();
    let escaped: Parameters<Parameters<typeof withMasterWriter>[1]>[0] | undefined;
    await withMasterWriter(path, async (w) => {
      escaped = w;
      await writeFile(`${path}.lock/owner.json`, 'replacement owner');
      await expect(w.load()).rejects.toThrow(/owns/);
    });
    await expect(escaped!.load()).rejects.toThrow(/closed/);
    expect(await readFile(`${path}.lock/owner.json`, 'utf8')).toBe('replacement owner');
  });
  it('serializes actual processes and keeps previous master on interruption before commit', async () => {
    const { path } = await fixture();
    await writeFile(path, stableJson(master()));
    const other = await child(path, 'hold');
    try {
      await expect(withMasterWriter(path, async () => {})).rejects.toBeInstanceOf(StorageLocked);
    } finally {
      other.kill('SIGKILL');
      await once(other, 'exit');
    }
    expect(await readFile(path, 'utf8')).toBe(stableJson(master()));
    await expect(withMasterWriter(path, async () => {})).rejects.toBeInstanceOf(StorageLocked);
  });
  it('keeps the previous master when killed with a flushed staging file before rename', async () => {
    const { path, dir } = await fixture();
    await writeFile(path, stableJson(master()));
    const other = await child(path, 'staged');
    other.kill('SIGKILL');
    await once(other, 'exit');
    expect(await readFile(path, 'utf8')).toBe(stableJson(master()));
    const staged = (await readdir(dir)).find((n) => n.endsWith('.tmp'))!;
    expect(MasterSchema.parse(JSON.parse(await readFile(join(dir, staged), 'utf8'))).revision).toBe(
      2,
    );
  });
  it('keeps new valid master and prior backup after interruption following atomic commit', async () => {
    const { path, dir } = await fixture();
    await writeFile(path, stableJson(master()));
    const other = await child(path, 'commit');
    other.kill('SIGKILL');
    await once(other, 'exit');
    expect(MasterSchema.parse(JSON.parse(await readFile(path, 'utf8'))).revision).toBe(2);
    const backup = (await readdir(dir)).find((n) => n.includes('.backup-'))!;
    expect(await readFile(join(dir, backup), 'utf8')).toBe(stableJson(master()));
  });
});
