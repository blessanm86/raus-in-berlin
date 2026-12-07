import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  createMaintenanceStore,
  FixtureSuiteSchema,
  freezeFixtureSuite,
  InvestigationSchema,
  outputSchemaMatches,
} from '../src/maintenance/candidates.js';
import {
  dispatchDeadline,
  GenerationRequestSchema,
  investigateFailure,
  orchestrateGeneration,
  parserResponseRouteApproved,
} from '../src/maintenance/orchestrate.js';
import { createOpenRouterAdapter } from '../src/models/openrouter.js';
import { runMaintenanceCommand } from '../src/maintenance/command.js';
const roots: string[] = [],
  time = '2026-10-25T05:00:00.000Z';
const settings = {
  model: 'anthropic/claude-sonnet-5.5',
  allowedProviders: ['Anthropic'],
  reasoningEffort: 'medium' as const,
  temperature: 0,
  maxOutputTokens: 100,
  timeoutMs: 1000,
  maxPromptBytes: 10000,
  maxResponseBytes: 10000,
};
const pricing = [
  {
    id: 'SYNTHETIC-NOT-MARKET',
    model: settings.model,
    providers: ['Anthropic'],
    inputNanoUsdPerToken: '0',
    outputNanoUsdPerToken: '0',
    fixedNanoUsd: '1000000000',
    maxInputTokens: 100000,
    maxOutputTokens: 1000,
    inputTokensPerWireByte: 1,
    inputProtocolOverheadTokens: 100,
    tokenBoundEvidence: 'synthetic',
    pricingEvidence: 'simulation only',
    reviewedBy: 'UNIT-TEST-NOT-REAL-PRICING',
    reviewedAt: '2026-01-01T00:00:00Z',
    validUntil: '2030-01-01T00:00:00Z',
    allChargesIncluded: true,
    outputCapIncludesReasoning: true,
  },
];
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'ble131-'));
  roots.push(root);
  const store = createMaintenanceStore(join(root, '.local/event-collector/maintenance/case'));
  const cases = [];
  for (const [index, split] of [
    'training',
    'held-out',
    'changed-layout',
    'previous-good',
  ].entries())
    cases.push({
      id: `case_${index}`,
      productionGroup: `production_${index}`,
      split,
      features: ['discovery', 'pagination', 'rooms', 'status', 'change-notes', 'time'],
      bodyHash: await store.put(`public body${index}`),
      sourceUrl: 'https://example.test',
      expectation: { kind: 'value', value: 'expected' },
    });
  const suiteHash = await freezeFixtureSuite(
    store,
    FixtureSuiteSchema.parse({
      schemaVersion: 1,
      kind: 'fixture-suite',
      version: 'v1',
      sourceId: 'source:fixture',
      adapterContract: 'synthetic pure parser',
      outputSchema: z.toJSONSchema(z.string()),
      cases,
    }),
  );
  const investigation = {
    schemaVersion: 1,
    kind: 'investigation',
    id: 'fixture',
    sourceId: 'source:fixture',
    originatingRunId: 'run:origin',
    evidenceHashes: [cases[0]!.bodyHash],
    cause: 'parser-layout',
    diagnosis: 'fixture only',
    investigatedBy: 'TEST',
    investigatedAt: time,
  };
  const investigationHash = await store.save(InvestigationSchema, investigation);
  const request = GenerationRequestSchema.parse({
    schemaVersion: 1,
    runId: 'run:parser1',
    explicitRequest: true,
    requestedBy: 'UNIT-TEST',
    requestedAt: '2026-10-25T00:00:00Z',
    validUntil: '2026-10-26T00:00:00Z',
    mode: 'offline-simulation',
    authorization: 'offline-simulation-only',
    operation: 'parser-repair',
    providerId: 'provider:fixture',
    originatingErrorCode: 'layout-changed',
    suiteHash,
    investigationHash,
    promptVersion: 'v1',
    trainingFailures: {},
    settings,
    capNanoUsd: '2000000000',
    pricing,
    maxAttempts: 3,
    maxElapsedMs: 10000,
    maxDelayMs: 1000,
  });
  const fetcher = vi.fn(async () => {
    throw new Error('MUST NOT DISPATCH');
  });
  return {
    root,
    store,
    request,
    investigation,
    fetcher,
    options: {
      store,
      request,
      apiKey: 'DUMMY',
      ledgerDirectory: join(root, 'ledgers'),
      compilerDirectory: '/not-used',
      fetcher,
      clock: () => new Date(time),
    },
  };
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
it('requires explicit request and separate budget, never dispatches by default', async () => {
  const { options, fetcher, request } = await fixture();
  for (const input of [
    undefined,
    { ...request, explicitRequest: false },
    { ...request, capNanoUsd: undefined },
    { ...request, operation: 'classification' },
  ])
    expect((await orchestrateGeneration({ ...options, request: input })).report.status).toBe(
      'blocked',
    );
  expect(fetcher).not.toHaveBeenCalled();
});
it('triages every non-parser cause away before credentials/isolation', async () => {
  const { options, request, store, investigation, fetcher } = await fixture();
  for (const cause of [
    'transient-network',
    'access-block',
    'source-outage',
    'discovery-coverage',
    'classification',
    'storage',
    'unknown',
  ]) {
    const info = await investigateFailure(store, { ...investigation, cause });
    expect(info.parserEligible).toBe(false);
    expect(
      (
        await orchestrateGeneration({
          ...options,
          apiKey: '',
          request: { ...request, investigationHash: info.investigationHash },
        })
      ).report.status,
    ).toBe('triaged');
  }
  expect(fetcher).not.toHaveBeenCalled();
});
it('blocks missing credentials, expired authorization, cancellation and unavailable isolation', async () => {
  const { options, fetcher, request } = await fixture();
  expect((await orchestrateGeneration({ ...options, apiKey: '' })).report.code).toBe(
    'credentials-required',
  );
  expect(
    (await orchestrateGeneration({ ...options, clock: () => new Date('2026-10-27T00:00:00Z') }))
      .report.code,
  ).toBe('authorization-expired');
  expect(
    (await orchestrateGeneration({ ...options, signal: AbortSignal.abort() })).report.status,
  ).toBe('cancelled');
  expect((await orchestrateGeneration(options)).report.code).toBe('isolation-unavailable');
  expect(fetcher).not.toHaveBeenCalled();
  expect(request.operation).toBe('parser-repair');
});
it('requires simulation fetcher and refuses custom live transport or other model/provider', async () => {
  const { options, request, fetcher } = await fixture();
  const { fetcher: _, ...without } = options;
  expect((await orchestrateGeneration(without)).report.code).toBe('simulation-fetcher-required');
  expect(
    (
      await orchestrateGeneration({
        ...options,
        request: { ...request, mode: 'live-paid', authorization: 'user-requested-paid-operation' },
      })
    ).report.code,
  ).toBe('live-fetcher-forbidden');
  expect(
    GenerationRequestSchema.safeParse({
      ...request,
      settings: { ...settings, allowedProviders: ['Other'] },
    }).success,
  ).toBe(false);
  expect(fetcher).not.toHaveBeenCalled();
});
it('CLI help and invalid live request cannot discover ambient credentials or dispatch', async () => {
  const out: string[] = [];
  expect(
    await runMaintenanceCommand(['--help'], {
      stdout: (v) => out.push(v),
      stderr: (v) => out.push(v),
    }),
  ).toBe(0);
  expect(
    await runMaintenanceCommand(['generate'], {
      stdout: (v) => out.push(v),
      stderr: (v) => out.push(v),
    }),
  ).toBe(2);
  expect(out.join()).not.toContain('DUMMY');
});
it('genuine SDK preserves billed raw body before malformed output and records evidence failure', async () => {
  let calls = 0;
  const raw = JSON.stringify({
    id: 'gen-fixture',
    model: settings.model,
    provider: 'Anthropic',
    created: 1,
    object: 'chat.completion',
    system_fingerprint: null,
    choices: [
      {
        index: 0,
        finish_reason: 'stop',
        message: { role: 'assistant', content: 'malformed prose' },
      },
    ],
    usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12, cost: 0.25 },
  });
  for (const fail of [false, true]) {
    const bodies: string[] = [];
    const adapter = createOpenRouterAdapter({
      apiKey: 'DUMMY',
      maxConcurrent: 1,
      gate: { authorize: async () => ({ reservationId: 'test' }), settle: async () => {} },
      fetcher: async () => {
        calls++;
        return new Response(raw, { headers: { 'content-type': 'application/json' } });
      },
      captureResponse: (body) => {
        bodies.push(body);
        if (fail) throw new Error('sensitive-error-never-exported');
      },
    });
    const result = await adapter.attempt({
      attemptId: 'attempt',
      operation: 'parser-repair',
      promptVersion: 'v1',
      system: 'fixture',
      input: 'fixture',
      settings,
      output: { kind: 'json', name: 'fixture', schema: z.string() },
    });
    expect(bodies).toEqual([raw]);
    expect(result.charge).toBe('known');
    expect(result.settlementRecorded).toBe(true);
    expect(result.responseEvidenceRecorded).toBe(!fail);
    expect(JSON.stringify(result)).not.toContain('sensitive-error');
  }
  expect(calls).toBe(2);
});

it('requires actual response route proof and clamps dispatch to request authorization', () => {
  expect(
    parserResponseRouteApproved(
      { responseModel: settings.model, actualProvider: 'Anthropic' },
      settings,
    ),
  ).toBe(true);
  for (const metadata of [
    { responseModel: settings.model, actualProvider: 'Other' },
    { responseModel: 'wrong-model', actualProvider: 'Anthropic' },
    { responseModel: null, actualProvider: null },
  ])
    expect(parserResponseRouteApproved(metadata, settings)).toBe(false);
  expect(dispatchDeadline('2030-01-01T00:00:00Z', '2026-10-26T00:00:00Z')).toBe(
    '2026-10-26T00:00:00.000Z',
  );
});

it('normalizes only JSON-schema required sets, never enum or literal domain arrays', () => {
  expect(
    outputSchemaMatches(
      { type: 'object', required: ['a', 'b'] },
      { type: 'object', required: ['b', 'a'] },
    ),
  ).toBe(true);
  expect(
    outputSchemaMatches({ const: { required: ['a', 'b'] } }, { const: { required: ['b', 'a'] } }),
  ).toBe(false);
  expect(outputSchemaMatches({ enum: ['a', 'b'] }, { enum: ['b', 'a'] })).toBe(false);
  expect(outputSchemaMatches({ required: ['a', 'b'] }, { required: ['a'] })).toBe(false);
});

it('returns a fixed undurable storage report and no dispatch when request persistence fails', async () => {
  const { options, fetcher } = await fixture();
  const store = {
    ...options.store,
    put: async () => {
      throw new Error('SECRET-STORAGE-ERROR');
    },
    save: async () => {
      throw new Error('SECRET-STORAGE-ERROR');
    },
  };
  const result = await orchestrateGeneration({ ...options, store });
  expect(result.reportHash).toBeNull();
  expect(result.report.code).toBe('storage-unavailable');
  expect(JSON.stringify(result)).not.toContain('SECRET');
  expect(fetcher).not.toHaveBeenCalled();
});
