import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { createOpenRouterAdapter, type AttemptResult } from '../../dist/models/openrouter.js';
import { createDurableAttemptGate } from '../../dist/models/budget.js';
import { stableJson } from '../../dist/storage/master.js';
import {
  FixtureSchema,
  ReceiptSchema,
  TaskAuditSchema,
  ScorerAuditSchema,
  type Receipt,
  type ManualTrace,
  type Mode,
  type FixtureCase,
} from './contracts.ts';
export const SDK_VERSION = '1.4.25',
  EVALITE_VERSION = '1.0.0-beta.16',
  TASK_VERSION = 'offline-sdk-task-v1',
  SCORER_VERSION = 'offline-sdk-expectations-v1';
export const REFERENCE_TIME = '2026-10-24T12:00:00.000Z';
export const settings = {
  model: 'anthropic/claude-sonnet-5.5',
  allowedProviders: ['Anthropic'],
  reasoningEffort: 'medium' as const,
  temperature: 0,
  maxOutputTokens: 256,
  timeoutMs: 1000,
  maxPromptBytes: 4096,
  maxResponseBytes: 4096,
};
export const digest = (value: string | Uint8Array) =>
  createHash('sha256').update(value).digest('hex');
const schema = z.strictObject({
  tag: z.enum(['concert', 'unknown']),
  evidence: z.literal('published concert'),
});
export async function loadFixture() {
  return FixtureSchema.parse(
    JSON.parse(await readFile(new URL('../fixtures/sdk-cases.json', import.meta.url), 'utf8')),
  );
}
export function safeReceipt(result: AttemptResult<unknown>): Receipt {
  const token = (key: string) =>
    typeof result.metadata.usage?.[key] === 'number'
      ? (result.metadata.usage[key] as number)
      : null;
  return ReceiptSchema.parse({
    attemptId: result.identity.attemptId,
    workId: result.identity.workId,
    reservationId: result.reservationId,
    generationId: result.metadata.generationId,
    promptHash: result.identity.promptHash,
    schemaHash: result.identity.schemaHash,
    settingsHash: result.identity.settingsHash,
    ok: result.ok,
    error: result.error,
    charge: result.charge,
    responseModel: result.metadata.responseModel,
    actualProvider: result.metadata.actualProvider,
    statusCode: result.metadata.statusCode,
    usage: {
      inputTokens: token('prompt_tokens'),
      outputTokens: token('completion_tokens'),
      totalTokens: token('total_tokens'),
    },
    costUsd: result.metadata.costUsd,
    settlementRecorded: result.settlementRecorded,
    observerFailed: result.observerFailed,
    value: result.value,
  });
}
/** Pure safe trace projection; Evalite's reportTrace is injected only by the thin framework adapter. */
export function manualTrace(receipt: Receipt, start: number, end: number): ManualTrace {
  const { inputTokens, outputTokens, totalTokens } = receipt.usage;
  return {
    input: {
      attemptId: receipt.attemptId,
      workId: receipt.workId,
      promptHash: receipt.promptHash,
      settingsHash: receipt.settingsHash,
    },
    output: {
      generationId: receipt.generationId,
      ok: receipt.ok,
      error: receipt.error,
      charge: receipt.charge,
      costUsd: receipt.costUsd,
    },
    ...(inputTokens !== null && outputTokens !== null && totalTokens !== null
      ? { usage: { inputTokens, outputTokens, totalTokens } }
      : {}),
    start,
    end,
  };
}
/** Fake responses still traverse the genuine SDK, reservation/settlement and local output validation. */
export function createOfflineTask(options: {
  directory: string;
  runId: string;
  mode: Mode;
  reportTrace(trace: ManualTrace): void;
}) {
  const gate = createDurableAttemptGate({
    ledgerDirectory: join(options.directory, 'simulated-ledger'),
    runId: options.runId,
    purpose: 'classification',
    clock: () => new Date(REFERENCE_TIME),
    pricing: [
      {
        id: 'OFFLINE-SIMULATION-NOT-MARKET-PRICING-v1',
        model: settings.model,
        providers: ['Anthropic'],
        inputNanoUsdPerToken: '0',
        outputNanoUsdPerToken: '0',
        fixedNanoUsd: '100000000',
        maxInputTokens: 100000,
        maxOutputTokens: 1000,
        inputTokensPerWireByte: 1,
        inputProtocolOverheadTokens: 100,
        tokenBoundEvidence:
          'Synthetic bounded fake HTTP envelope; not a production token/pricing review',
        pricingEvidence: 'Synthetic fixed $0.10 reservation; NEVER authorize a real request',
        reviewedBy: 'offline-fixture-only-not-human-acceptance',
        reviewedAt: '2026-01-01T00:00:00Z',
        validUntil: '2030-01-01T00:00:00Z',
        allChargesIncluded: true,
        outputCapIncludesReasoning: true,
      },
    ],
  });
  let activeCase: FixtureCase | null = null,
    observed: AttemptResult<unknown> | null = null;
  let activeStart = 0;
  let observedTrace: ManualTrace | null = null;
  const task = createOpenRouterAdapter({
    apiKey: 'dummy-offline-key',
    gate,
    maxConcurrent: 1,
    fetcher: async (request) => {
      if (!activeCase) throw new Error('No approved fake case');
      const req = request as Request;
      if (req.url !== 'https://openrouter.ai/api/v1/chat/completions')
        throw new Error('Unexpected SDK route');
      return Response.json({
        id: `gen-offline-${activeCase.id}`,
        model: settings.model,
        provider: 'Anthropic',
        object: 'chat.completion',
        created: 1,
        system_fingerprint: null,
        choices: [
          {
            index: 0,
            finish_reason: 'stop',
            message: { role: 'assistant', content: activeCase.content },
          },
        ],
        usage: {
          prompt_tokens: 12,
          completion_tokens: 7,
          total_tokens: 19,
          ...(activeCase.costUsd === null ? {} : { cost: activeCase.costUsd }),
          completion_tokens_details: { reasoning_tokens: 2 },
        },
      });
    },
    observer: (result) => {
      observed = result;
      observedTrace = manualTrace(safeReceipt(result), activeStart, performance.now());
      options.reportTrace(observedTrace);
    },
  });
  return {
    ledgerPath: gate.ledgerPath,
    async task(input: FixtureCase): Promise<Receipt> {
      activeCase = input;
      observed = null;
      observedTrace = null;
      activeStart = performance.now();
      const result = await task.attempt({
        attemptId: `attempt:${input.id}:1`,
        workId: `task:${input.id}`,
        operation: 'classification',
        promptVersion: TASK_VERSION,
        system: 'Offline compatibility fixture; use only explicit source evidence.',
        input: 'published concert',
        settings,
        output: { kind: 'json', name: 'offline_compatibility', schema },
      });
      if (!observed) throw new Error('SDK observer did not retain receipt');
      const receipt = safeReceipt(result);
      if (!observedTrace || receipt.observerFailed) throw new Error('Manual SDK trace failed');
      const trace = observedTrace;
      const failed = options.mode === 'task-fail' && input.id === 'valid';
      const audit = TaskAuditSchema.parse({
        schemaVersion: 1,
        outcomeId: `outcome:${input.id}:1`,
        caseId: input.id,
        taskVersion: TASK_VERSION,
        status: failed ? 'failed' : 'success',
        receipt,
        traces: [trace],
      });
      await mkdir(join(options.directory, 'outcomes'), { recursive: true });
      await writeFile(
        join(options.directory, 'outcomes', `${input.id}.task.json`),
        stableJson(audit),
        { flag: 'wx', mode: 0o600 },
      );
      if (failed) throw new Error('Intentional offline task failure after receipt retention');
      return receipt;
    },
    async score(input: FixtureCase, receipt: Receipt) {
      const failed = options.mode === 'scorer-fail' && input.id === 'valid';
      const matches =
        receipt.error === input.expectedError &&
        receipt.charge === input.expectedCharge &&
        receipt.costUsd === input.costUsd &&
        receipt.ok === (input.expectedError === null) &&
        !receipt.observerFailed &&
        receipt.responseModel === settings.model &&
        receipt.actualProvider === 'Anthropic';
      const score =
        failed || (options.mode === 'threshold-fail' && input.id === 'valid')
          ? 0
          : matches &&
              receipt.generationId === `gen-offline-${input.id}` &&
              receipt.usage.totalTokens === 19 &&
              receipt.settlementRecorded
            ? 1
            : 0;
      const audit = ScorerAuditSchema.parse({
        schemaVersion: 1,
        caseId: input.id,
        scorerId: SCORER_VERSION,
        status: failed ? 'failed' : 'success',
        score,
        metadata: {
          outcomeId: `outcome:${input.id}:1`,
          attemptId: receipt.attemptId,
          expectedError: input.expectedError,
          actualError: receipt.error,
        },
      });
      await writeFile(
        join(options.directory, 'outcomes', `${input.id}.scorer.json`),
        stableJson(audit),
        { flag: 'wx', mode: 0o600 },
      );
      if (failed) throw new Error('Intentional offline scorer failure after audit retention');
      return { name: SCORER_VERSION, score, metadata: audit.metadata };
    },
  };
}
