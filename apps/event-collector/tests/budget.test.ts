import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile, readdir, rm, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { Fetcher } from '@openrouter/sdk/lib/http.js';
import { inspectMasterLock, recoverMasterLock } from '../src/storage/recovery.js';
import {
  createDurableAttemptGate,
  readBudgetLedger,
  exposureNanoUsd,
  usdToNanoCeil,
  attemptWithRetries,
  BudgetLedgerSchema,
  reservationBound,
} from '../src/models/budget.js';
import type { PricingPolicy } from '../src/models/budget.js';
import { createOpenRouterAdapter } from '../src/models/openrouter.js';
import type { AttemptIdentity, AttemptResult, AttemptRequest } from '../src/models/openrouter.js';
import { stableJson } from '../src/storage/master.js';
// Deliberately synthetic fixed $1 bound. These are test fixtures, never market-price defaults.
const policy: PricingPolicy = {
  id: 'test-only-policy',
  model: 'fixture/model',
  providers: ['Fixture'],
  inputNanoUsdPerToken: '0',
  outputNanoUsdPerToken: '0',
  fixedNanoUsd: '1000000000',
  maxInputTokens: 100000,
  maxOutputTokens: 1000,
  inputTokensPerWireByte: 1,
  inputProtocolOverheadTokens: 100,
  tokenBoundEvidence: 'Synthetic fixture reviewed bound',
  pricingEvidence: 'Synthetic fixed $1 fixture; not a market price',
  reviewedBy: 'offline-test-reviewer',
  reviewedAt: '2026-01-01T00:00:00Z',
  validUntil: '2030-01-01T00:00:00Z',
  allChargesIncluded: true,
  outputCapIncludesReasoning: true,
};
const settings = {
  model: 'fixture/model',
  allowedProviders: ['Fixture'],
  reasoningEffort: 'medium' as const,
  temperature: 0,
  maxOutputTokens: 100,
  timeoutMs: 1000,
  maxPromptBytes: 2000,
  maxResponseBytes: 2000,
};
const identity = (id: string, workId = id): AttemptIdentity => ({
  attemptId: id,
  workId,
  requestBodyBytes: 100,
  operation: 'classification',
  promptVersion: 'fixture-v1',
  promptHash: 'a'.repeat(64),
  schemaHash: null,
  settingsHash: createHash('sha256').update(stableJson(settings)).digest('hex'),
  settings: structuredClone(settings),
});
function outcome(
  i: AttemptIdentity,
  reservationId: string,
  cost: number | null,
  error: AttemptResult<unknown>['error'] = null,
): AttemptResult<unknown> {
  return {
    identity: i,
    reservationId,
    ok: error === null,
    value: null,
    text: null,
    error,
    charge: cost === null ? 'unknown' : 'known',
    settlementRecorded: false,
    observerFailed: false,
    metadata: {
      generationId: 'gen:fixture',
      responseModel: settings.model,
      actualProvider: 'Fixture',
      usage: {},
      costUsd: cost,
      routingMetadata: null,
      statusCode: error === 'rate-limit' ? 429 : 200,
      retryAfter: null,
    },
  };
}
const dirs: string[] = [];
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'model-budget-'));
  dirs.push(directory);
  return directory;
}
const options = (directory: string) => ({
  ledgerDirectory: directory,
  runId: 'run:fixture',
  purpose: 'classification' as const,
  pricing: [structuredClone(policy)],
});
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});
const modelRequest = (): AttemptRequest<{ tag: string }> => ({
  attemptId: 'attempt:sdk',
  workId: 'event:fixture',
  operation: 'classification',
  promptVersion: 'fixture-v1',
  system: 'Return a tag',
  input: 'published concert',
  settings: structuredClone(settings),
  output: { kind: 'json', name: 'fixture', schema: z.strictObject({ tag: z.string() }) },
});
const wire = (
  content = '{"tag":"concert"}',
  cost = 0.25,
  model = settings.model,
  provider = 'Fixture',
) =>
  Response.json({
    id: 'gen:fixture',
    model,
    provider,
    created: 1,
    object: 'chat.completion',
    system_fingerprint: null,
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost },
  });
it('uses exact integer nanoUSD with conservative decimal/exponent rounding', () => {
  expect(usdToNanoCeil(0.0000000001)).toBe(1n);
  expect(usdToNanoCeil(0.1)).toBe(100000000n);
  expect(usdToNanoCeil(0.30000000000000004)).toBe(300000001n);
  expect(usdToNanoCeil(0)).toBe(0n);
});
it('shares a canonical $5 invocation cap across all providers and retains reservations after restart', async () => {
  const directory = await fixture();
  const gate = createDurableAttemptGate(options(directory));
  for (let n = 0; n < 5; n++) await gate.authorize(identity(`attempt:${n}`));
  const restart = createDurableAttemptGate(options(directory));
  await expect(restart.authorize(identity('attempt:overflow'))).rejects.toThrow(/budget exhausted/);
  expect(exposureNanoUsd((await readBudgetLedger(gate.ledgerPath))!)).toBe(5000000000n);
  await expect(restart.authorize(identity('attempt:0'))).rejects.toThrow(/already reserved/);
});
it('writes the reservation before genuine SDK dispatch and covers exact serialized wire-body bytes', async () => {
  const directory = await fixture();
  const gate = createDurableAttemptGate(options(directory));
  const fetcher = vi.fn(async (input: Parameters<Fetcher>[0]) => {
    const request = input as Request;
    const body = await request.text();
    expect(JSON.parse(body)).toMatchObject({
      temperature: 0,
      max_completion_tokens: settings.maxOutputTokens,
    });
    const requestBodyBytes = Buffer.byteLength(body);
    const ledger = (await readBudgetLedger(gate.ledgerPath))!;
    expect(ledger.attempts[0]!.state).toBe('reserved');
    expect(ledger.attempts[0]!.identity.requestBodyBytes).toBeGreaterThanOrEqual(requestBodyBytes);
    expect(ledger.attempts[0]!.identity.requestBodyBytes).toBe(requestBodyBytes);
    return wire('not JSON');
  });
  const adapter = createOpenRouterAdapter({
    apiKey: 'dummy-offline',
    gate,
    fetcher,
    maxConcurrent: 1,
  });
  const result = await adapter.attempt(modelRequest());
  expect(result).toMatchObject({
    ok: false,
    error: 'invalid-json',
    settlementRecorded: true,
    charge: 'known',
  });
  const attempt = (await readBudgetLedger(gate.ledgerPath))!.attempts[0]!;
  expect(attempt.state).toBe('settled');
  expect(attempt.knownNanoUsd).toBe('250000000');
  expect(attempt.settlement?.metadata.generationId).toBe('gen:fixture');
});
it('uses Anthropic Sonnet 5.5 compatible wire parameters with a bound reservation and strict routing', async () => {
  const model = 'anthropic/claude-sonnet-5.5';
  const provider = 'Anthropic';
  const directory = await fixture();
  const gate = createDurableAttemptGate({
    ...options(directory),
    purpose: 'legacy-repair',
    parserCapNanoUsd: '1000000000',
    pricing: [{ ...policy, model, providers: [provider] }],
  });
  const configuration = {
    ...modelRequest().settings,
    model,
    allowedProviders: [provider],
    temperature: undefined,
    outputTokenParameter: 'max_tokens' as const,
  };
  const fetcher = vi.fn(async (input: Parameters<Fetcher>[0]) => {
    const body = await (input as Request).text();
    const wireRequest = JSON.parse(body);
    expect(wireRequest).toMatchObject({
      model,
      max_tokens: 100,
      reasoning: { effort: 'medium' },
      provider: { only: [provider], allow_fallbacks: false, require_parameters: true },
      response_format: { type: 'json_schema', json_schema: { strict: true } },
    });
    expect(wireRequest).not.toHaveProperty('temperature');
    expect(wireRequest).not.toHaveProperty('max_completion_tokens');
    const attempt = (await readBudgetLedger(gate.ledgerPath))!.attempts[0]!;
    expect(attempt.state).toBe('reserved');
    expect(attempt.identity.requestBodyBytes).toBe(Buffer.byteLength(body));
    expect(attempt.identity.settings.outputTokenParameter).toBe('max_tokens');
    return wire(undefined, undefined, model, provider);
  });
  const adapter = createOpenRouterAdapter({
    apiKey: 'dummy-offline',
    gate,
    fetcher,
    maxConcurrent: 1,
  });
  const result = await adapter.attempt({
    ...modelRequest(),
    operation: 'legacy-repair',
    settings: configuration,
  });
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(result).toMatchObject({ ok: true, charge: 'known', settlementRecorded: true });
});
it('preserves unknown charges and refuses replay instead of silently releasing their holds', async () => {
  const directory = await fixture();
  const gate = createDurableAttemptGate(options(directory));
  const id = identity('attempt:unknown');
  const receipt = await gate.authorize(id);
  await gate.settle(outcome(id, receipt.reservationId, null, 'timeout'));
  const ledger = (await readBudgetLedger(gate.ledgerPath))!;
  expect(ledger.attempts[0]!.state).toBe('unknown');
  expect(exposureNanoUsd(ledger)).toBe(1000000000n);
  await expect(gate.authorize(id)).rejects.toThrow(/already reserved/);
});
it('settles confirmed no-dispatch as zero, keeps known invalid output charges and is idempotent', async () => {
  const directory = await fixture();
  const gate = createDurableAttemptGate(options(directory));
  const id = identity('attempt:cancelled');
  const receipt = await gate.authorize(id);
  const result = outcome(id, receipt.reservationId, null, 'cancelled');
  result.charge = 'not-dispatched';
  result.metadata = {
    generationId: null,
    responseModel: null,
    actualProvider: null,
    usage: null,
    costUsd: null,
    routingMetadata: null,
    statusCode: null,
    retryAfter: null,
  };
  await gate.settle(result);
  await gate.settle(result);
  expect(exposureNanoUsd((await readBudgetLedger(gate.ledgerPath))!)).toBe(0n);
  const invalid = identity('attempt:invalid');
  const other = await gate.authorize(invalid);
  await gate.settle(outcome(invalid, other.reservationId, 0.5, 'invalid-output'));
  expect(exposureNanoUsd((await readBudgetLedger(gate.ledgerPath))!)).toBe(500000000n);
});
it('records a billed overrun and blocks all future dispatch without pretending it enforced an upstream violation', async () => {
  const directory = await fixture();
  const gate = createDurableAttemptGate(options(directory));
  const id = identity('attempt:overrun');
  const receipt = await gate.authorize(id);
  await expect(gate.settle(outcome(id, receipt.reservationId, 6, 'invalid-json'))).rejects.toThrow(
    /recorded and run blocked/,
  );
  const ledger = (await readBudgetLedger(gate.ledgerPath))!;
  expect(ledger.attempts[0]!.knownNanoUsd).toBe('6000000000');
  expect(ledger.blockedReason).not.toBeNull();
  await expect(gate.authorize(identity('attempt:later'))).rejects.toThrow(/blocked/);
});
it('denies missing/expired/unmatched/unbounded pricing and preserves the existing budget configuration', async () => {
  const directory = await fixture();
  expect(() => createDurableAttemptGate({ ...options(directory), pricing: [] })).toThrow(/pricing/);
  const expired = createDurableAttemptGate({
    ...options(directory),
    pricing: [{ ...policy, validUntil: '2026-01-02T00:00:00Z' }],
  });
  await expect(expired.authorize(identity('attempt:expired'))).rejects.toThrow(/unexpired/);
  const limited = createDurableAttemptGate({
    ...options(directory),
    pricing: [{ ...policy, maxInputTokens: 1 }],
  });
  await expect(limited.authorize(identity('attempt:too-large'))).rejects.toThrow(/bound/);
  const gate = createDurableAttemptGate(options(directory));
  await gate.authorize(identity('attempt:first'));
  const changed = createDurableAttemptGate({
    ...options(directory),
    pricing: [{ ...policy, fixedNanoUsd: '1' }],
  });
  await expect(changed.authorize(identity('attempt:reset'))).rejects.toThrow(/cannot be reset/);
});
it('freezes gate run/pricing options and keeps parser budgets in separate explicit ledgers', async () => {
  const directory = await fixture();
  const config = options(directory);
  const gate = createDurableAttemptGate(config);
  config.runId = 'run:mutated';
  config.pricing[0]!.fixedNanoUsd = '1';
  await gate.authorize(identity('attempt:frozen'));
  expect((await readBudgetLedger(gate.ledgerPath))!.runId).toBe('run:fixture');
  expect(() =>
    createDurableAttemptGate({ ...options(directory), purpose: 'parser-generation' }),
  ).toThrow();
  const parser = createDurableAttemptGate({
    ...options(directory),
    purpose: 'parser-generation',
    parserCapNanoUsd: '2000000000',
  });
  const id = { ...identity('attempt:parser'), operation: 'parser-generation' as const };
  await parser.authorize(id);
  expect(parser.ledgerPath).not.toBe(gate.ledgerPath);
  expect((await readBudgetLedger(parser.ledgerPath))!.capNanoUsd).toBe('2000000000');
});
it('fails closed on malformed ledger and keeps historical benchmark accounting byte-identical', async () => {
  const directory = await fixture();
  const gate = createDurableAttemptGate(options(directory));
  const benchmarkDirectory = join(directory, 'benchmark');
  await mkdir(benchmarkDirectory);
  const benchmarkPath = join(benchmarkDirectory, 'accounting.json');
  const historical = '{"sentinel":"original historical accounting"}\n';
  await writeFile(benchmarkPath, historical);
  await writeFile(gate.ledgerPath, '{invalid');
  await expect(gate.authorize(identity('attempt:broken'))).rejects.toThrow();
  expect(await readFile(gate.ledgerPath, 'utf8')).toBe('{invalid');
  expect(() =>
    createDurableAttemptGate({ ...options(directory), ledgerDirectory: benchmarkDirectory }),
  ).toThrow(/Historical/);
  expect(await readFile(benchmarkPath, 'utf8')).toBe(historical);
});
it('enforces persisted retry group limits and refuses changing a retry identity', async () => {
  const directory = await fixture();
  const gate = createDurableAttemptGate(options(directory));
  for (let n = 1; n <= 2; n++) {
    const id = identity(`attempt:bad:${n}`, 'work:bad');
    const r = await gate.authorize(id);
    await gate.settle(outcome(id, r.reservationId, 0.1, 'invalid-json'));
  }
  await expect(gate.authorize(identity('attempt:bad:3', 'work:bad'))).rejects.toThrow(/category/);
  const first = identity('attempt:transient:1', 'work:transient');
  const r = await gate.authorize(first);
  await gate.settle(outcome(first, r.reservationId, null, 'timeout'));
  await expect(
    gate.authorize({
      ...identity('attempt:transient:2', 'work:transient'),
      promptHash: 'b'.repeat(64),
    }),
  ).rejects.toThrow(/identity changed/);
});
it('retries with fresh durable reservations, bounded server-aware delay and no fourth physical call', async () => {
  const directory = await fixture();
  const gate = createDurableAttemptGate(options(directory));
  const fetcher = vi.fn(async () =>
    Response.json(
      { error: { code: 429, message: 'fixture' } },
      { status: 429, headers: { 'retry-after': '2' } },
    ),
  );
  const adapter = createOpenRouterAdapter({
    apiKey: 'dummy-offline',
    gate,
    fetcher,
    maxConcurrent: 1,
  });
  let now = 0;
  const delays: number[] = [];
  const results = await attemptWithRetries(adapter, modelRequest(), {
    clock: () => now,
    sleep: async (ms) => {
      delays.push(ms);
      now += ms;
    },
  });
  expect(results).toHaveLength(3);
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(delays).toEqual([2000, 2000]);
  const ledger = (await readBudgetLedger(gate.ledgerPath))!;
  expect(ledger.attempts).toHaveLength(3);
  expect(new Set(ledger.attempts.map((a) => a.id)).size).toBe(3);
  expect(exposureNanoUsd(ledger)).toBe(3000000000n);
});
it('ledger schema rejects exposure tampering and unknown settlements with a reported cost', async () => {
  const directory = await fixture();
  const gate = createDurableAttemptGate(options(directory));
  const id = identity('attempt:tamper');
  const r = await gate.authorize(id);
  await gate.settle(outcome(id, r.reservationId, null, 'timeout'));
  const ledger = (await readBudgetLedger(gate.ledgerPath))!;
  ledger.attempts[0]!.settlement!.metadata.costUsd = 0.5;
  expect(BudgetLedgerSchema.safeParse(ledger).success).toBe(false);
  ledger.attempts[0]!.reservedNanoUsd = '1';
  expect(BudgetLedgerSchema.safeParse(ledger).success).toBe(false);
});
const budgetModule = fileURLToPath(new URL('../dist/models/budget.js', import.meta.url));
const hook = `import {syncBuiltinESMExports} from 'node:module'; import fs from 'node:fs';
const {createDurableAttemptGate}=await import(${JSON.stringify(budgetModule)});`;
function spawnScript(script: string) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', hook + script], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (data) => {
    stderr += String(data);
  });
  const ready = Promise.race([
    once(child.stdout, 'data').then(([data]) => String(data)),
    once(child, 'exit').then(() => {
      throw new Error(`Child exited before evidence: ${stderr}`);
    }),
  ]);
  return { child, ready };
}
it('eight real processes cannot reserve more than the shared $5 cap', async () => {
  const directory = await fixture();
  const gate = createDurableAttemptGate(options(directory));
  const results = await Promise.all(
    Array.from({ length: 8 }, async (_, n) => {
      const script = `const gate=createDurableAttemptGate(${JSON.stringify(options(directory))});
    for(let n=0;n<100;n++){try{await gate.authorize(${JSON.stringify(identity(`process:${n}`))});process.stdout.write('authorized');break;}catch(e){if(/Master lock exists/.test(e.message)){await new Promise(r=>setTimeout(r,10));continue;}process.stdout.write('denied');break;}}`;
      const { child, ready } = spawnScript(script);
      const output = await ready;
      await once(child, 'exit');
      return output;
    }),
  );
  expect(results.filter((r) => r === 'authorized')).toHaveLength(5);
  expect(exposureNanoUsd((await readBudgetLedger(gate.ledgerPath))!)).toBe(5000000000n);
  // Eight real Node startups plus durable fsync/locking exceed the unit-test default on hosted containers.
}, 30000);
it('a real process killed after durable reservation leaves a full unknown-charge hold', async () => {
  const directory = await fixture();
  const gate = createDurableAttemptGate(options(directory));
  const { child, ready } = spawnScript(
    `setInterval(()=>{},1000);const gate=createDurableAttemptGate(${JSON.stringify(options(directory))});await gate.authorize(${JSON.stringify(identity('attempt:crashed'))});process.stdout.write('reserved');await new Promise(()=>{});`,
  );
  expect(await ready).toBe('reserved');
  child.kill('SIGKILL');
  await once(child, 'exit');
  const ledger = (await readBudgetLedger(gate.ledgerPath))!;
  expect(ledger.attempts[0]!.state).toBe('reserved');
  expect(exposureNanoUsd(ledger)).toBe(1000000000n);
  await expect(
    gate.authorize(identity('attempt:retry-crashed', 'attempt:crashed')),
  ).rejects.toThrow(/pending/);
  for (let n = 0; n < 4; n++) await gate.authorize(identity(`remaining:${n}`));
  await expect(gate.authorize(identity('attempt:overflow'))).rejects.toThrow(/exhausted/);
});
it('an interrupted reservation before atomic rename leaves the prior valid ledger authoritative', async () => {
  const directory = await fixture();
  const gate = createDurableAttemptGate(options(directory));
  await gate.authorize(identity('attempt:prior'));
  const before = await readFile(gate.ledgerPath);
  const script = `setInterval(()=>{},1000);fs.promises.rename=async()=>{process.stdout.write('staged');await new Promise(()=>{});};syncBuiltinESMExports();
  const gate=createDurableAttemptGate(${JSON.stringify(options(directory))});await gate.authorize(${JSON.stringify(identity('attempt:interrupted'))});`;
  const { child, ready } = spawnScript(script);
  expect(await ready).toBe('staged');
  child.kill('SIGKILL');
  await once(child, 'exit');
  expect(await readFile(gate.ledgerPath)).toEqual(before);
  expect((await readBudgetLedger(gate.ledgerPath))!.attempts).toHaveLength(1);
  const owner = await inspectMasterLock(gate.ledgerPath);
  await recoverMasterLock(gate.ledgerPath, owner.owner.token);
  await gate.authorize(identity('attempt:after-recovery'));
  expect(exposureNanoUsd((await readBudgetLedger(gate.ledgerPath))!)).toBe(2000000000n);
  expect((await readdir(directory)).some((p) => p.endsWith('.tmp'))).toBe(true);
});
it('server Retry-After beyond the allowed retry window stops rather than retrying early', async () => {
  const directory = await fixture();
  const gate = createDurableAttemptGate(options(directory));
  const fetcher = vi.fn(async () =>
    Response.json(
      { error: { code: 429, message: 'fixture' } },
      { status: 429, headers: { 'retry-after': '120' } },
    ),
  );
  const adapter = createOpenRouterAdapter({
    apiKey: 'dummy-offline',
    gate,
    fetcher,
    maxConcurrent: 1,
  });
  const results = await attemptWithRetries(adapter, modelRequest(), {
    maxDelayMs: 1000,
    sleep: async () => {
      throw new Error('must not sleep');
    },
  });
  expect(results).toHaveLength(1);
  expect(fetcher).toHaveBeenCalledTimes(1);
});
it('prices the full reviewed input bound plus output/reasoning ceiling and fixed charges with integer arithmetic', () => {
  const bound = reservationBound(
    identity('attempt:priced'),
    [{ ...policy, inputNanoUsdPerToken: '2', outputNanoUsdPerToken: '3', fixedNanoUsd: '5' }],
    new Date('2026-10-18T00:00:00Z'),
  );
  expect(bound.reserved).toBe(705n);
});
it('never dispatches a reservation whose pricing expires before the wire call', async () => {
  const directory = await fixture();
  const gate = createDurableAttemptGate(options(directory));
  const expiring = {
    authorize: async (id: AttemptIdentity) => ({
      ...(await gate.authorize(id)),
      dispatchNotAfter: '2020-01-01T00:00:00Z',
    }),
    settle: gate.settle,
  };
  const fetcher = vi.fn(async () => wire());
  const adapter = createOpenRouterAdapter({
    apiKey: 'dummy-offline',
    gate: expiring,
    fetcher,
    maxConcurrent: 1,
  });
  expect(await adapter.attempt(modelRequest())).toMatchObject({
    error: 'authorization-expired',
    charge: 'not-dispatched',
    settlementRecorded: true,
  });
  expect(fetcher).not.toHaveBeenCalled();
  expect(exposureNanoUsd((await readBudgetLedger(gate.ledgerPath))!)).toBe(0n);
});
it('late authorization after adapter timeout stays a durable hold discoverable by attempt ID', async () => {
  const directory = await fixture();
  const gate = createDurableAttemptGate(options(directory));
  let release: (() => void) | undefined;
  const delayed = {
    authorize: async (id: AttemptIdentity) => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return gate.authorize(id);
    },
    settle: gate.settle,
  };
  const fetcher = vi.fn(async () => wire());
  const adapter = createOpenRouterAdapter({
    apiKey: 'dummy-offline',
    gate: delayed,
    fetcher,
    maxConcurrent: 1,
    gateTimeoutMs: 10,
  });
  await expect(adapter.attempt(modelRequest())).rejects.toThrow(/unresolved/);
  release!();
  await vi.waitFor(async () =>
    expect((await readBudgetLedger(gate.ledgerPath))?.attempts[0]?.identity.attemptId).toBe(
      'attempt:sdk',
    ),
  );
  const ledger = (await readBudgetLedger(gate.ledgerPath))!;
  expect(ledger.attempts[0]!.state).toBe('reserved');
  expect(exposureNanoUsd(ledger)).toBe(1000000000n);
  expect(fetcher).not.toHaveBeenCalled();
});
it('budget denial never reaches the SDK transport', async () => {
  const directory = await fixture();
  const gate = createDurableAttemptGate(options(directory));
  for (let i = 0; i < 5; i++) await gate.authorize(identity(`held:${i}`));
  const fetcher = vi.fn(async () => wire());
  const adapter = createOpenRouterAdapter({
    apiKey: 'dummy-offline',
    gate,
    fetcher,
    maxConcurrent: 1,
  });
  await expect(adapter.attempt(modelRequest())).rejects.toThrow(/exhausted/);
  expect(fetcher).not.toHaveBeenCalled();
});
it('a bounded malformed retry uses a new reservation and stops after its second invalid response', async () => {
  const directory = await fixture();
  const gate = createDurableAttemptGate(options(directory));
  const fetcher = vi.fn(async () => wire('invalid JSON'));
  const adapter = createOpenRouterAdapter({
    apiKey: 'dummy-offline',
    gate,
    fetcher,
    maxConcurrent: 1,
  });
  const results = await attemptWithRetries(adapter, modelRequest());
  expect(results).toHaveLength(2);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(exposureNanoUsd((await readBudgetLedger(gate.ledgerPath))!)).toBe(500000000n);
});
it('records a reviewed token-bound violation and blocks spending even below the dollar reserve', async () => {
  const directory = await fixture();
  const gate = createDurableAttemptGate(options(directory));
  const id = identity('attempt:token-overrun');
  const receipt = await gate.authorize(id);
  const result = outcome(id, receipt.reservationId, 0.1);
  result.metadata.usage = { prompt_tokens: 201, completion_tokens: 5 };
  await expect(gate.settle(result)).rejects.toThrow(/recorded and run blocked/);
  expect((await readBudgetLedger(gate.ledgerPath))!.blockedReason).toMatch(/token usage/);
  await expect(gate.authorize(identity('attempt:next'))).rejects.toThrow(/blocked/);
});
it('stops transient retries when the logical delay would exhaust the total time bound', async () => {
  const directory = await fixture();
  const gate = createDurableAttemptGate(options(directory));
  const fetcher = vi.fn(async () =>
    Response.json(
      { error: { code: 429, message: 'fixture' } },
      { status: 429, headers: { 'retry-after': '2' } },
    ),
  );
  const adapter = createOpenRouterAdapter({
    apiKey: 'dummy-offline',
    gate,
    fetcher,
    maxConcurrent: 1,
  });
  const sleep = vi.fn(async () => {});
  expect(
    await attemptWithRetries(adapter, modelRequest(), {
      maxElapsedMs: 1000,
      clock: () => 0,
      sleep,
    }),
  ).toHaveLength(1);
  expect(sleep).not.toHaveBeenCalled();
  expect(fetcher).toHaveBeenCalledTimes(1);
});
