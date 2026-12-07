import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createMaintenanceStore } from '../src/maintenance/candidates.js';
import { verifiedVenueWorker } from '../src/maintenance/venue-install.js';
import {
  WorkerRequestSchema,
  WorkerReportSchema,
  orchestrateVenueWorker,
} from '../src/maintenance/venue-worker.js';
const roots: string[] = [];
const settings = {
  model: 'anthropic/claude-sonnet-5.5',
  allowedProviders: ['Anthropic'],
  reasoningEffort: 'medium' as const,
  temperature: 0,
  maxOutputTokens: 100,
  timeoutMs: 1000,
  maxPromptBytes: 100000,
  maxResponseBytes: 100000,
};
const pricing = [
  {
    id: 'SYNTHETIC-NOT-MARKET',
    model: settings.model,
    providers: ['Anthropic'],
    inputNanoUsdPerToken: '0',
    outputNanoUsdPerToken: '0',
    fixedNanoUsd: '1000000000',
    maxInputTokens: 1000000,
    maxOutputTokens: 1000,
    inputTokensPerWireByte: 1,
    inputProtocolOverheadTokens: 100,
    tokenBoundEvidence: 'synthetic',
    pricingEvidence: 'simulation only',
    reviewedBy: 'TEST',
    reviewedAt: '2020-01-01T00:00:00Z',
    validUntil: '2090-01-01T00:00:00Z',
    allChargesIncluded: true,
    outputCapIncludesReasoning: true,
  },
];
const fetchReply = {
  kind: 'fetch',
  requests: [
    {
      url: 'https://official.example/events',
      representation: 'html',
      reason: 'official-listing-discovery',
    },
  ],
};
function reply(content: unknown, provider = 'Anthropic', cost: number | null = 0.25) {
  return JSON.stringify({
    id: 'gen-synthetic',
    model: settings.model,
    provider,
    created: 1,
    object: 'chat.completion',
    system_fingerprint: null,
    choices: [
      {
        index: 0,
        finish_reason: 'stop',
        message: { role: 'assistant', content: JSON.stringify(content) },
      },
    ],
    usage: {
      prompt_tokens: 10,
      completion_tokens: 2,
      total_tokens: 12,
      ...(cost === null ? {} : { cost }),
    },
  });
}
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'ble265-worker-'));
  roots.push(root);
  const store = createMaintenanceStore(join(root, '.local/event-collector/maintenance/case'));
  const time = Date.now();
  const request = WorkerRequestSchema.parse({
    schemaVersion: 1,
    runId: 'run:worker',
    authorizationId: 'auth-synthetic',
    explicitRequest: true,
    requestedBy: 'UNIT-TEST',
    requestedAt: new Date(time - 1000).toISOString(),
    validUntil: new Date(time + 3600000).toISOString(),
    mode: 'offline-simulation',
    authorization: 'offline-simulation-only',
    operation: 'venue-development',
    providerId: 'provider:synthetic',
    promptVersion: 'v1',
    task: {
      seedUrls: ['https://official.example/events'],
      instructions: 'Synthetic provider test only',
      approvedContract: {},
    },
    allowedHosts: ['official.example'],
    settings,
    capNanoUsd: '4000000000',
    pricing,
    maxModelAttempts: 1,
    maxSourceRequests: 4,
    maxSourceBytes: 10000,
    maxSourceResponseBytes: 1000,
    maxElapsedMs: 10000,
  });
  const modelFetcher = vi.fn(
    async () =>
      new Response(reply(fetchReply), { headers: { 'content-type': 'application/json' } }),
  );
  const sourceFetcher = vi.fn(
    async () => new Response('synthetic programme', { headers: { 'content-type': 'text/html' } }),
  );
  return {
    root,
    store,
    request,
    modelFetcher,
    sourceFetcher,
    options: {
      store,
      request,
      ledgerDirectory: join(root, 'ledgers'),
      captureRoot: join(root, 'captures'),
      modelFetcher,
      sourceFetcher,
    },
  };
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
it('requires explicit bounded authorization, selected route and public official hosts before SDK dispatch', async () => {
  const f = await fixture();
  for (const change of [
    { explicitRequest: false },
    { operation: 'parser-repair' },
    { authorization: 'user-requested-paid-operation' },
    { settings: { ...settings, allowedProviders: ['Other'] } },
    { allowedHosts: ['127.0.0.1'] },
    { task: { ...f.request.task, seedUrls: ['http://official.example/events'] } },
  ]) {
    expect(
      (await orchestrateVenueWorker({ ...f.options, request: { ...f.request, ...change } })).report
        .code,
    ).toBe('input-invalid');
  }
  expect(f.modelFetcher).not.toHaveBeenCalled();
  expect(f.sourceFetcher).not.toHaveBeenCalled();
});
it('blocks expired auth, unprovided simulation transports and custom live fetchers without dispatch', async () => {
  const f = await fixture();
  expect(
    (
      await orchestrateVenueWorker({
        ...f.options,
        clock: () => new Date(Date.parse(f.request.validUntil) + 1),
      })
    ).report.code,
  ).toBe('authorization-expired');
  const { sourceFetcher: _, ...missing } = f.options;
  expect((await orchestrateVenueWorker(missing)).report.code).toBe('simulation-fetchers-required');
  expect(
    (
      await orchestrateVenueWorker({
        ...f.options,
        request: {
          ...f.request,
          mode: 'live-paid',
          authorization: 'user-requested-paid-operation',
        },
      })
    ).report.code,
  ).toBe('live-fetcher-forbidden');
  expect(f.modelFetcher).not.toHaveBeenCalled();
});
it('retains real SDK response, ledger receipt, source capture and synthetic origin; run IDs cannot reuse auth', async () => {
  const f = await fixture();
  const result = await orchestrateVenueWorker(f.options);
  expect(result.report.code).toBe('model-attempt-limit');
  expect(result.report.origin).toBe('synthetic');
  expect(result.report.productionEligible).toBe(false);
  expect(result.report.accounting).toEqual({ knownNanoUsd: '250000000', unknownHolds: 0 });
  expect(result.report.attemptHashes).toHaveLength(1);
  expect(result.report.sourceHashes).toHaveLength(1);
  const retained = JSON.parse((await f.store.blob(result.report.attemptHashes[0]!)).toString());
  expect(JSON.parse((await f.store.blob(retained.rawResponseHash)).toString()).id).toBe(
    'gen-synthetic',
  );
  const source = JSON.parse((await f.store.blob(result.report.sourceHashes[0]!)).toString());
  expect((await f.store.blob(source.bodyHash)).toString()).toBe('synthetic programme');
  expect(JSON.parse((await f.store.blob(source.provenanceHash)).toString()).requestedUrl).toBe(
    'https://official.example/events',
  );
  expect(
    (
      await orchestrateVenueWorker({
        ...f.options,
        request: { ...f.request, runId: 'run:changed' },
      })
    ).report.code,
  ).toBe('authorization-reused');
  expect(f.modelFetcher).toHaveBeenCalledTimes(1);
  expect(await f.store.load(result.reportHash!, WorkerReportSchema)).toEqual(result.report);
});
it('rejects a wrong actual provider before any source request while retaining billed accounting', async () => {
  const f = await fixture();
  f.modelFetcher.mockImplementation(
    async () =>
      new Response(reply(fetchReply, 'Other'), { headers: { 'content-type': 'application/json' } }),
  );
  const result = await orchestrateVenueWorker(f.options);
  expect(result.report.code).toBe('route-rejected');
  expect(result.report.accounting.knownNanoUsd).toBe('250000000');
  expect(f.sourceFetcher).not.toHaveBeenCalled();
});
it('halts unknown charges and prevents further model/source dispatch', async () => {
  const f = await fixture();
  f.modelFetcher.mockImplementation(
    async () =>
      new Response(reply(fetchReply, 'Anthropic', null), {
        headers: { 'content-type': 'application/json' },
      }),
  );
  const result = await orchestrateVenueWorker({
    ...f.options,
    request: { ...f.request, maxModelAttempts: 3 },
  });
  expect(result.report.status).toBe('accounting-hold');
  expect(result.report.code).toBe('charge-unknown');
  expect(result.report.accounting.unknownHolds).toBe(1);
  expect(f.modelFetcher).toHaveBeenCalledTimes(1);
  expect(f.sourceFetcher).not.toHaveBeenCalled();
});
it.each([
  [403, 'source-access-block'],
  [503, 'source-outage'],
] as const)(
  'routes HTTP %i away from generation and retains its failed source capture',
  async (status, code) => {
    const f = await fixture();
    f.sourceFetcher.mockImplementation(
      async () => new Response('synthetic source error', { status }),
    );
    const result = await orchestrateVenueWorker({
      ...f.options,
      request: { ...f.request, maxModelAttempts: 3 },
    });
    expect(result.report.code).toBe(code);
    expect(result.report.sourceHashes).toHaveLength(1);
    expect(f.modelFetcher).toHaveBeenCalledTimes(1);
  },
);
it('routes transport failure away, caps retry attempts and never asks model to invent missing evidence', async () => {
  const f = await fixture();
  f.sourceFetcher.mockImplementation(async () => {
    throw new Error('private transport detail');
  });
  const result = await orchestrateVenueWorker({
    ...f.options,
    request: { ...f.request, maxModelAttempts: 3, maxSourceRequests: 3 },
  });
  expect(result.report.code).toBe('source-transient');
  expect(f.sourceFetcher).toHaveBeenCalledTimes(3);
  expect(f.modelFetcher).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(result)).not.toContain('private transport detail');
});
it('enforces aggregate source bytes and request limits across tools through SourceTransport', async () => {
  const f = await fixture();
  f.modelFetcher.mockImplementation(
    async () =>
      new Response(
        reply({ ...fetchReply, requests: [...fetchReply.requests, ...fetchReply.requests] }),
        { headers: { 'content-type': 'application/json' } },
      ),
  );
  f.sourceFetcher.mockImplementation(async () => new Response('12345678'));
  const result = await orchestrateVenueWorker({
    ...f.options,
    request: { ...f.request, maxSourceBytes: 10, maxSourceResponseBytes: 10 },
  });
  expect(result.report.code).toBe('source-limit');
  expect(result.report.sourceHashes).toHaveLength(1);
  expect(f.sourceFetcher).toHaveBeenCalledTimes(2);
  const other = await fixture();
  const limited = await orchestrateVenueWorker({
    ...other.options,
    request: { ...other.request, maxSourceRequests: 1, maxModelAttempts: 2 },
  });
  expect(limited.report.code).toBe('source-limit');
  expect(other.sourceFetcher).toHaveBeenCalledTimes(1);
});
it('enforces response and financial caps without a second physical SDK request', async () => {
  const f = await fixture();
  f.modelFetcher.mockImplementation(async () => new Response('x'.repeat(1000)));
  const limited = await orchestrateVenueWorker({
    ...f.options,
    request: { ...f.request, settings: { ...settings, maxResponseBytes: 100 } },
  });
  expect(limited.report.code).toBe('accounting-unrecorded');
  expect(limited.report.accounting.unknownHolds).toBe(1);
  const other = await fixture();
  const denied = await orchestrateVenueWorker({
    ...other.options,
    request: { ...other.request, capNanoUsd: '999999999' },
  });
  expect(denied.report.code).toBe('budget-denied');
  expect(other.modelFetcher).not.toHaveBeenCalled();
  expect(other.sourceFetcher).not.toHaveBeenCalled();
});
function syntheticBundle() {
  const url = 'https://official.example/events';
  return {
    schemaVersion: 1,
    format: 'state-machine-v1',
    slug: 'synthetic',
    providerId: 'provider:synthetic',
    version: 'v1',
    registry: {
      schemaVersion: 1,
      venues: [
        {
          schemaVersion: 1,
          id: 'venue:synthetic',
          aliases: [],
          name: 'Synthetic fixture',
          locationIds: [],
          state: 'enabled',
          blockedReason: null,
          sourceUrls: [url],
        },
      ],
      locations: [],
      sources: [
        {
          schemaVersion: 1,
          id: 'source:synthetic',
          adapterVersion: 'v1',
          origin: 'venue-owned',
          venuePageUrl: url,
          delegationUrl: null,
          allowedHosts: ['official.example'],
          entryUrls: [url],
          servedVenueIds: ['venue:synthetic'],
          servedLocationIds: [],
          discovery: 'html',
          terminationRule: 'explicit end',
          emptyResultRule: 'explicit empty',
          maxRequests: 4,
          maxDurationMs: 1000,
        },
      ],
      providers: [
        {
          schemaVersion: 1,
          id: 'provider:synthetic',
          venueId: 'venue:synthetic',
          sourceIds: ['source:synthetic'],
          locationIds: [],
          state: 'enabled',
          blockedReason: null,
          coverageContractVersion: 'v1',
          acceptanceUnit: 'whole-provider',
          fixturePaths: ['fixtures/synthetic'],
        },
      ],
    },
    contract: {
      schemaVersion: 1,
      providerId: 'provider:synthetic',
      initialState: null,
      stateBytes: 1024,
      sources: [
        {
          sourceId: 'source:synthetic',
          entryRepresentation: null,
          requiredFields: ['title'],
          detailTriggers: [],
          terminationRule: 'explicit end',
          emptyResultRule: 'explicit empty',
        },
      ],
    },
    parser: {
      language: 'javascript-module',
      code: '/** @param {any} input @returns {any} */\nexport function transition(input){return input;}\n',
    },
  };
}
it('binds exact generated bundle and raw output after public-source exploration, without executing or promoting it', async () => {
  const f = await fixture();
  const bundle = syntheticBundle();
  let call = 0;
  f.modelFetcher.mockImplementation(
    async () =>
      new Response(reply(call++ === 0 ? fetchReply : { kind: 'bundle', bundle }), {
        headers: { 'content-type': 'application/json' },
      }),
  );
  const result = await orchestrateVenueWorker({
    ...f.options,
    request: { ...f.request, maxModelAttempts: 2 },
  });
  expect(result.report.status).toBe('ready-for-validation');
  expect(result.report.productionEligible).toBe(false);
  expect(result.report.attemptHashes).toHaveLength(2);
  expect(JSON.parse((await f.store.blob(result.report.bundleHash!)).toString())).toEqual(bundle);
  expect(JSON.parse((await f.store.blob(result.report.rawOutputHash!)).toString())).toEqual({
    kind: 'bundle',
    bundle,
  });
  expect(f.sourceFetcher).toHaveBeenCalledTimes(1);
});
it('claims an authorization atomically across concurrent invocations', async () => {
  const f = await fixture();
  const reports = await Promise.all([
    orchestrateVenueWorker(f.options),
    orchestrateVenueWorker({ ...f.options, request: { ...f.request, runId: 'run:other' } }),
  ]);
  expect(reports.map((r) => r.report.code).sort()).toEqual([
    'authorization-reused',
    'model-attempt-limit',
  ]);
  expect(f.modelFetcher).toHaveBeenCalledTimes(1);
});
it('retains bounded response fallback and stops after a transient evidence callback failure', async () => {
  const f = await fixture();
  const original = f.store.put;
  let failed = false;
  const store = {
    ...f.store,
    put: async (bytes: string | Uint8Array) => {
      if (!failed && typeof bytes === 'string' && bytes.includes('"chat.completion"')) {
        failed = true;
        throw new Error('private CAS error');
      }
      return original(bytes);
    },
  };
  const result = await orchestrateVenueWorker({ ...f.options, store });
  expect(result.report.code).toBe('accounting-unrecorded');
  expect(result.report.attemptHashes).toHaveLength(1);
  const receipt = JSON.parse((await f.store.blob(result.report.attemptHashes[0]!)).toString());
  expect(JSON.parse(receipt.responseFallbackText).id).toBe('gen-synthetic');
  expect(result.report.accounting.knownNanoUsd).toBe('250000000');
  expect(f.modelFetcher).toHaveBeenCalledTimes(1);
  expect(f.sourceFetcher).not.toHaveBeenCalled();
  expect(JSON.stringify(result)).not.toContain('private CAS error');
});
it('counts retry response bodies in aggregate wire budget rather than counting retained final captures', async () => {
  const f = await fixture();
  f.sourceFetcher
    .mockImplementationOnce(async () => new Response('12345678', { status: 503 }))
    .mockImplementation(async () => new Response('abcdefgh'));
  const result = await orchestrateVenueWorker({
    ...f.options,
    request: { ...f.request, maxSourceBytes: 10, maxSourceResponseBytes: 10 },
  });
  expect(result.report.code).toBe('source-limit');
  expect(f.sourceFetcher).toHaveBeenCalledTimes(2);
  expect(result.report.sourceHashes).toHaveLength(0);
  expect(result.report.transportHashes).toHaveLength(1);
  const exchange = JSON.parse((await f.store.blob(result.report.transportHashes[0]!)).toString());
  expect(exchange.status).toBe(503);
  expect((await f.store.blob(exchange.bodyHash)).toString()).toBe('12345678');
});
it('rejects generated registry hosts outside the explicit authorization even after valid exploration', async () => {
  const f = await fixture();
  const bundle = syntheticBundle();
  bundle.registry.sources[0]!.allowedHosts.push('unapproved.example');
  let turn = 0;
  f.modelFetcher.mockImplementation(
    async () =>
      new Response(reply(turn++ === 0 ? fetchReply : { kind: 'bundle', bundle }), {
        headers: { 'content-type': 'application/json' },
      }),
  );
  const result = await orchestrateVenueWorker({
    ...f.options,
    request: { ...f.request, maxModelAttempts: 2 },
  });
  expect(result.report.code).toBe('input-invalid');
  expect(result.report.bundleHash).toBeNull();
  expect(f.sourceFetcher).toHaveBeenCalledTimes(1);
});
it('requires genuine runtime preflight directly at the live worker API before SDK or source dispatch', async () => {
  const f = await fixture();
  const { modelFetcher: _, sourceFetcher: __, ...options } = f.options;
  const calls = vi.spyOn(globalThis, 'fetch');
  try {
    const result = await orchestrateVenueWorker({
      ...options,
      apiKey: 'SYNTHETIC-DUMMY-NOT-REAL',
      request: { ...f.request, mode: 'live-paid', authorization: 'user-requested-paid-operation' },
    });
    expect(result.report.code).toBe('isolation-unavailable');
    expect(result.report.attemptHashes).toHaveLength(0);
    expect(result.report.accounting).toEqual({ knownNanoUsd: '0', unknownHolds: 0 });
    const preflight = JSON.parse((await f.store.blob(result.report.preflightHash!)).toString());
    expect(preflight.mode).toBe('live-paid');
    expect(preflight.verification.verified).toBe(false);
    expect(calls).not.toHaveBeenCalled();
    expect(f.modelFetcher).not.toHaveBeenCalled();
    expect(f.sourceFetcher).not.toHaveBeenCalled();
  } finally {
    calls.mockRestore();
  }
});
it('does not probe isolation before missing live credentials are rejected', async () => {
  const f = await fixture();
  const { modelFetcher: _, sourceFetcher: __, ...options } = f.options;
  const result = await orchestrateVenueWorker({
    ...options,
    request: { ...f.request, mode: 'live-paid', authorization: 'user-requested-paid-operation' },
  });
  expect(result.report.code).toBe('credentials-required');
  expect(result.report.preflightHash).toBeNull();
  expect(f.modelFetcher).not.toHaveBeenCalled();
});

it('sends an Anthropic-compatible schema while binding the exact decoded bundle to its receipt', async () => {
  const f = await fixture();
  const fixtureBundle = syntheticBundle();
  const bundle = {
    ...fixtureBundle,
    contract: { ...fixtureBundle.contract, initialState: { nested: [{ selected: true }, null] } },
  };
  const replies = [
    { response: fetchReply },
    { response: { kind: 'bundle', bundleJson: JSON.stringify(bundle) } },
  ];
  let calls = 0;
  const deliveredSystems: string[] = [];
  const result = await orchestrateVenueWorker({
    ...f.options,
    request: { ...f.request, responseFormat: 'bundle-json-v1', maxModelAttempts: 2 },
    modelFetcher: async (input, init) => {
      const wire = JSON.parse(
        input instanceof Request ? await input.clone().text() : String(init?.body ?? ''),
      );
      const system = wire.messages.find((message: { role: string }) => message.role === 'system');
      deliveredSystems.push(system?.content);
      const shape = wire.response_format.json_schema.schema;
      expect(shape.type).toBe('object');
      expect(shape.additionalProperties).toBe(false);
      expect(shape.properties.response.anyOf).toHaveLength(2);
      expect(JSON.stringify(shape)).not.toMatch(
        /"\$(?:ref|defs)"|"oneOf"|"(?:minLength|maxLength|minimum|maximum|maxItems|pattern)"/,
      );
      return new Response(reply(replies[calls++]), {
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  expect(calls).toBe(2);
  for (const system of deliveredSystems) {
    expect(system).toContain('export function transition(input, helpers)');
    expect(system).toContain(
      'registry.providers[].coverageContractVersion must equal bundle.version',
    );
  }
  expect(f.sourceFetcher).toHaveBeenCalledTimes(1);
  expect(result.report.status).toBe('ready-for-validation');
  expect(JSON.parse((await f.store.blob(result.report.rawOutputHash!)).toString())).toEqual(
    replies[1],
  );
  const proof = await verifiedVenueWorker(f.store, result.reportHash!);
  expect(proof.bundle).toEqual(bundle);
  expect(proof.request.responseFormat).toBe('bundle-json-v1');
  expect(proof.report.productionEligible).toBe(false);
  const changedBundle = {
    ...bundle,
    contract: { ...bundle.contract, initialState: { nested: [] } },
  };
  const changedHash = await f.store.put(JSON.stringify(changedBundle));
  const changedReport = await f.store.save(WorkerReportSchema, {
    ...result.report,
    bundleHash: changedHash,
  });
  await expect(verifiedVenueWorker(f.store, changedReport)).rejects.toThrow(
    'Edited or substituted model bundle',
  );
});

it.each([
  ['malformed JSON', '{'],
  ['invalid bundle', JSON.stringify({ schemaVersion: 1, format: 'state-machine-v1' })],
])('rejects %s inside the wire envelope with settled accounting', async (_name, bundleJson) => {
  const f = await fixture();
  let calls = 0;
  const result = await orchestrateVenueWorker({
    ...f.options,
    request: { ...f.request, responseFormat: 'bundle-json-v1', maxModelAttempts: 2 },
    modelFetcher: async () => {
      const response = ++calls === 1 ? fetchReply : { kind: 'bundle', bundleJson };
      return new Response(reply({ response }), { headers: { 'content-type': 'application/json' } });
    },
  });
  expect(result.report.code).toBe('model-failed');
  expect(result.report.bundleHash).toBeNull();
  expect(result.report.attemptHashes).toHaveLength(2);
  expect(result.report.accounting).toEqual({ knownNanoUsd: '500000000', unknownHolds: 0 });
});
