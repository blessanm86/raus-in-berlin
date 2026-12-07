import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { TRANSITION_CONTRACT_SHA256 } from '../src/maintenance/compiler-pin.js';
import {
  createParserIsolation,
  dockerCreateArguments,
  graphProcessFailureCode,
  GraphRequestSchema,
  GRAPH_ISOLATION_LIMITS,
  ISOLATION_IMAGE,
  IsolationConfigSchema,
  ParserRequestSchema,
} from '../src/maintenance/isolation.js';
import {
  STRICT_ARTIFACT_COMPILER_OPTIONS,
  TRANSITION_COMPILE_CHECK,
} from '../src/maintenance/transition-declarations.js';
const hash = (bytes: string) => createHash('sha256').update(bytes).digest('hex');
const artifact = () => {
  const code = 'throw new Error("MUST NEVER IMPORT CANDIDATE ON HOST")';
  return { language: 'javascript-module' as const, code, sha256: hash(code) };
};
const request = (body = 'synthetic graph') => ({
  schemaVersion: 1 as const,
  artifact: artifact(),
  fixtures: [{ id: 'graph', body, sha256: hash(body) }],
});
const config = IsolationConfigSchema.parse({
  schemaVersion: 1,
  dockerBinary: '/usr/local/bin/docker',
  socketPath: '/synthetic-absent-graph-socket',
  image: ISOLATION_IMAGE,
  nodeVersion: '24.22.0',
  architecture: 'arm64',
});
it('fails closed for graph replay and transition compilation without verified real isolation', async () => {
  for (const runner of [createParserIsolation(), createParserIsolation(config)]) {
    expect((await runner.verify()).verified).toBe(false);
    expect(await runner.executeGraphDigest(request())).toEqual({
      status: 'unavailable',
      code: 'verified-isolation-required',
    });
    expect(await runner.compileTransition(artifact(), '/must-not-read-host-compiler')).toEqual({
      status: 'unavailable',
      code: 'verified-isolation-required',
    });
  }
});
it('compiles typed optional row facts but rejects a wrong inferred page type', async () => {
  const stage = await mkdtemp(join(tmpdir(), 'ble-transition-types-'));
  const tsc = fileURLToPath(new URL('../../../node_modules/typescript/bin/tsc', import.meta.url));
  const candidate = `/** @param {TransitionInput} input @param {TransitionHelpers} helpers */
export function transition(input, helpers) {
  /** @type {RowFact[]} */
  const rows = [];
  input.response.body.split('\\n').forEach((line, i) => {
    /** @type {RowFact} */
    const row = { title: helpers.cleanText(line), locator: String(i) };
    if (i === 1) row.ticketUrls = ['https://example.test/tickets'];
    rows.push(row);
  });
  return {state: input.state, page: {rows, links: [], termination: null, emptyEvidence: false,
    hydrationMatched: true, scopeProven: true, locationIds: [], evidenceLocator: 'listing'}};
}`;
  try {
    expect(hash(TRANSITION_COMPILE_CHECK)).toBe(TRANSITION_CONTRACT_SHA256);
    await writeFile(join(stage, 'contract.mts'), TRANSITION_COMPILE_CHECK);
    await writeFile(
      join(stage, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: STRICT_ARTIFACT_COMPILER_OPTIONS,
        files: ['candidate.mjs', 'contract.mts'],
      }),
    );
    const compile = async (source: string) => {
      await writeFile(join(stage, 'candidate.mjs'), source);
      const result = spawnSync(process.execPath, [tsc, '-p', stage, '--pretty', 'false'], {
        encoding: 'utf8',
        timeout: 5000,
      });
      expect(result.error).toBeUndefined();
      return result;
    };
    const good = await compile(candidate);
    expect(good.status, good.stdout + good.stderr).toBe(0);
    const bad = await compile(candidate.replace('scopeProven: true', 'scopeProven: 1'));
    expect(bad.status).toBe(1);
    expect(bad.stdout).toMatch(
      /contract\.mts.*TS2322[\s\S]*page\.scopeProven[\s\S]*number.*boolean/,
    );
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
});
it('bounds individual parser fixtures and their total separately from the serialized graph', () => {
  const body = 'é'.repeat(1_048_576);
  const perResponse = request(body);
  expect(ParserRequestSchema.safeParse(perResponse).success).toBe(true);
  const oversized = request(body + 'x');
  expect(GraphRequestSchema.safeParse(oversized).success).toBe(true);
  expect(ParserRequestSchema.safeParse(oversized).success).toBe(false);
  const fixtures = Array.from({ length: 4 }, (_, i) => ({
    ...perResponse.fixtures[0]!,
    id: `body-${i}`,
  }));
  expect(ParserRequestSchema.safeParse({ ...perResponse, fixtures }).success).toBe(true);
  expect(
    ParserRequestSchema.safeParse({
      ...perResponse,
      fixtures: [...fixtures, ...request().fixtures],
    }).error?.issues,
  ).toMatchObject([{ message: 'Total fixture byte cap exceeded' }]);
  expect(
    GraphRequestSchema.safeParse({
      ...request(),
      fixtures: [...request().fixtures, ...request().fixtures],
    }).success,
  ).toBe(false);
  expect(GraphRequestSchema.safeParse({ ...request(), fixtures: [] }).success).toBe(false);
  const exact = request('x'.repeat(GRAPH_ISOLATION_LIMITS.fixtureBytes));
  expect(GraphRequestSchema.safeParse(exact).success).toBe(true);
  expect(
    GraphRequestSchema.safeParse(request('x'.repeat(GRAPH_ISOLATION_LIMITS.fixtureBytes + 1)))
      .success,
  ).toBe(false);
});
it('checks UTF8 bytes and hashes for every graph input and the complete trusted wrapper artifact', () => {
  const original = request();
  expect(
    GraphRequestSchema.safeParse({
      ...original,
      fixtures: [{ ...original.fixtures[0], body: 'changed' }],
    }).success,
  ).toBe(false);
  expect(
    GraphRequestSchema.safeParse({
      ...original,
      fixtures: [{ ...original.fixtures[0], id: '../oracle' }],
    }).success,
  ).toBe(false);
  const code = 'x'.repeat(65537);
  const bigger = { ...original, artifact: { ...original.artifact, code, sha256: hash(code) } };
  expect(GraphRequestSchema.safeParse(bigger).success).toBe(true);
  expect(ParserRequestSchema.safeParse(bigger).success).toBe(false);
  const unicode = 'é'.repeat(GRAPH_ISOLATION_LIMITS.artifactBytes / 2 + 1);
  expect(
    GraphRequestSchema.safeParse({
      ...original,
      artifact: { ...original.artifact, code: unicode, sha256: hash(unicode) },
    }).success,
  ).toBe(false);
  expect(
    GraphRequestSchema.safeParse({
      ...original,
      artifact: { ...original.artifact, code: 'changed' },
    }).success,
  ).toBe(false);
});
it('adds only a fixed host-owned digest runner entry with unchanged container resource and network restrictions', () => {
  const args = dockerCreateArguments(
    config,
    'ble-parser-00000000-0000-0000-0000-000000000000',
    '/tmp/graph-input',
    'graph-digest-runner.mjs',
  );
  expect(args.at(-1)).toBe('/input/graph-digest-runner.mjs');
  for (const flag of [
    '--pull=never',
    '--network=none',
    '--read-only',
    '--user=65534:65534',
    '--memory=268435456',
    '--pids-limit=32',
    '--max-old-space-size=64',
  ])
    expect(args).toContain(flag);
  expect(args.filter((value) => value.startsWith('type=bind'))).toEqual([
    'type=bind,source=/tmp/graph-input,target=/input,readonly',
  ]);
  expect(args.join(' ')).not.toContain('oracle');
  expect(() =>
    dockerCreateArguments(
      config,
      'ble-parser-00000000-0000-0000-0000-000000000000',
      '/tmp/graph-input',
      'candidate.mjs',
    ),
  ).toThrow();
});
it('rejects malformed graph requests before runtime work even when cancellation is already requested', async () => {
  const runner = createParserIsolation();
  const invalid = { ...request(), artifact: { ...artifact(), sha256: '0'.repeat(64) } };
  await expect(runner.executeGraphDigest(invalid, AbortSignal.abort())).rejects.toThrow();
  await expect(
    runner.compileTransition(invalid.artifact, '/unused', AbortSignal.abort()),
  ).rejects.toThrow();
});

it('distinguishes clean graph rejection from OOM, CPU kills, crashes and resource caps', () => {
  const control = {
    code: 0,
    signal: null,
    timedOut: false,
    outputExceeded: false,
    cancelled: false,
  };
  expect(graphProcessFailureCode(control)).toBeNull();
  expect(graphProcessFailureCode({ ...control, code: 1 })).toBe('candidate-failed');
  for (const code of [null, 2, 124, 134, 137, 139])
    expect(graphProcessFailureCode({ ...control, code })).toBe('candidate-process-failed');
  for (const signal of ['SIGKILL', 'SIGABRT', 'SIGSEGV'])
    expect(graphProcessFailureCode({ ...control, code: 1, signal })).toBe(
      'candidate-process-failed',
    );
  expect(graphProcessFailureCode({ ...control, code: 1, timedOut: true })).toBe('wall-time-cap');
  expect(graphProcessFailureCode({ ...control, code: 1, outputExceeded: true })).toBe('output-cap');
  expect(graphProcessFailureCode({ ...control, code: 1, cancelled: true })).toBe('cancelled');
});
