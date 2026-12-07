import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { ManifestSchema, type Manifest } from '../evals/lib/contracts.js';
const execute = promisify(execFile),
  roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
const harness = fileURLToPath(new URL('../evals/run-offline.mjs', import.meta.url));
async function run(mode: string) {
  const root = await mkdtemp(join(tmpdir(), 'ble40-evalite-'));
  roots.push(root);
  let code = 0,
    stdout = '';
  try {
    stdout = (
      await execute(process.execPath, [harness, mode, root], {
        timeout: 20000,
        maxBuffer: 1_000_000,
      })
    ).stdout;
  } catch (error) {
    const result = error as { code: number; stdout: string };
    code = result.code;
    stdout = result.stdout;
  }
  const line = stdout.trim().split('\n').at(-1)!;
  const summary = JSON.parse(line) as { manifest: string; engineExitCode: number; mode: string };
  const manifest = ManifestSchema.parse(JSON.parse(await readFile(summary.manifest, 'utf8')));
  const raw = JSON.parse(await readFile(join(summary.manifest, '../evalite.json'), 'utf8')) as {
    suites: {
      evals: {
        input: { id: string };
        output: unknown;
        scores: { metadata: unknown }[];
        traces: { output: { generationId: string }; inputTokens: number; totalTokens: number }[];
      }[];
    }[];
  };
  return { code, summary, manifest, raw };
}
function allReceiptsRetained(manifest: Manifest) {
  expect(manifest.denominator).toBe(4);
  expect(manifest.outcomes).toHaveLength(4);
  expect(manifest.offlineGuard).toEqual({
    verifiedInWorker: true,
    fetchBlocked: true,
    socketBlocked: true,
  });
  expect(manifest.simulation).toBe(true);
  expect(manifest.engine).toMatchObject({
    version: '1.0.0-beta.16',
    sdkVersion: '1.4.25',
    vitestVersion: '5.0.5',
  });
  expect(manifest.policy).toMatchObject({
    qualityThresholdsApproved: false,
    modelAcceptanceClaimed: false,
    generatedCodeExecuted: false,
    modelNetworkCalls: 0,
  });
  expect(manifest.simulatedLedger!.attempts).toHaveLength(4);
  expect(
    manifest.simulatedLedger!.attempts.find(
      (a) => a.identity.attemptId === 'attempt:invalid-output:1',
    )!.settlement!.metadata.usage,
  ).toMatchObject({ completion_tokens_details: { reasoning_tokens: 2 } });
  expect(manifest.exposureNanoUsd).toBe('130000000'); // Three simulated $0.01 bills + retained simulated $0.10 unknown hold.
  const invalid = manifest.outcomes.find((o) => o.caseId === 'invalid-output')!;
  expect(invalid.receipt).toMatchObject({
    ok: false,
    error: 'invalid-output',
    generationId: 'gen-offline-invalid-output',
    charge: 'known',
    costUsd: 0.01,
    usage: { totalTokens: 19 },
  });
  const unknown = manifest.outcomes.find((o) => o.caseId === 'unknown-cost')!;
  expect(unknown.receipt).toMatchObject({
    charge: 'unknown',
    costUsd: null,
    generationId: 'gen-offline-unknown-cost',
  });
  expect(
    manifest.simulatedLedger!.attempts.find(
      (a) => a.identity.attemptId === unknown.receipt!.attemptId,
    ),
  ).toMatchObject({ state: 'unknown', knownNanoUsd: null, reservedNanoUsd: '100000000' });
  expect(manifest.dataset.fixtures[0]!.sha256).toMatch(/^[a-f0-9]{64}$/);
  expect(manifest.implementation.some((file) => file.path === 'lib/task.ts')).toBe(true);
}
describe('genuine Evalite CLI compatibility with fake SDK HTTP only', () => {
  it('exports custom scorer metadata and genuine manual traces while retaining billed-invalid and unknown holds', async () => {
    const result = await run('pass');
    expect(result.code).toBe(0);
    expect(result.summary.engineExitCode).toBe(0);
    allReceiptsRetained(result.manifest);
    const cases = result.raw.suites.flatMap((s) => s.evals);
    expect(cases).toHaveLength(4);
    const invalid = cases.find((c) => c.input.id === 'invalid-json')!;
    expect(invalid.traces).toHaveLength(1);
    expect(invalid.traces[0]).toMatchObject({
      output: { generationId: 'gen-offline-invalid-json' },
      inputTokens: 12,
      totalTokens: 19,
    });
    expect(invalid.scores[0]!.metadata).toMatchObject({
      attemptId: 'attempt:invalid-json:1',
      expectedError: 'invalid-json',
      actualError: 'invalid-json',
    });
    const tampered = structuredClone(result.manifest);
    tampered.denominator = 3;
    expect(() => ManifestSchema.parse(tampered)).toThrow();
    const cost = structuredClone(result.manifest);
    cost.outcomes[1]!.receipt!.costUsd = 0;
    expect(() => ManifestSchema.parse(cost)).toThrow();
    const settings = structuredClone(result.manifest);
    settings.settingsHash = 'a'.repeat(64);
    expect(() => ManifestSchema.parse(settings)).toThrow();
    expect(() => ManifestSchema.parse({ ...result.manifest, surprise: true })).toThrow();
  }, 20000);
  it.each(['task-fail', 'scorer-fail', 'threshold-fail'])(
    'actual %s CLI exits nonzero and keeps every case in the owned denominator',
    async (mode) => {
      const result = await run(mode);
      expect(result.code).toBe(1);
      expect(result.summary.engineExitCode).toBe(1);
      allReceiptsRetained(result.manifest);
      const valid = result.manifest.outcomes.find((o) => o.caseId === 'valid')!;
      expect(valid.score).toBe(0);
      if (mode === 'task-fail')
        expect(valid).toMatchObject({
          taskStatus: 'failed',
          scorerStatus: 'not-run',
          receipt: { generationId: 'gen-offline-valid', charge: 'known' },
        });
      if (mode === 'scorer-fail')
        expect(valid).toMatchObject({ taskStatus: 'success', scorerStatus: 'failed' });
    },
    20000,
  );
  it('guard self-test refuses a replaced guard before making any network probe', async () => {
    const guard = fileURLToPath(new URL('../evals/offline-guard.mjs', import.meta.url));
    const source = `const {verifyOfflineGuard}=await import(${JSON.stringify(guard)}); const {Socket}=await import('node:net'); let called=false; Socket.prototype.connect=()=>{called=true;throw new Error('must not invoke')}; try {await verifyOfflineGuard();process.exit(2)} catch(error){if(called||!error.message.includes('missing or replaced'))process.exit(3)}`;
    await expect(
      execute(process.execPath, ['--input-type=module', '-e', source]),
    ).resolves.toBeDefined();
  });
});
