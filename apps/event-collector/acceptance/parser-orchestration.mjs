// Explicit real-Docker integration with genuine SDK and fake upstream HTTP only.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { createCollectorTelemetry } from '../dist/observability/telemetry.js';
import { budgetLedgerPath } from '../dist/models/budget.js';
import {
  canonical,
  CandidateSchema,
  createMaintenanceStore,
  FixtureSuiteSchema,
  freezeFixtureSuite,
  InvestigationSchema,
} from '../dist/maintenance/candidates.js';
import { orchestrateGeneration } from '../dist/maintenance/orchestrate.js';
const [configFile, compilerDirectory, directory, reportFile] = process.argv.slice(2);
if (!configFile || !compilerDirectory || !directory || !reportFile)
  throw new Error(
    'Provide runtime config, compiler lib, shared ignored directory and new report file',
  );
const isolation = JSON.parse(await readFile(configFile, 'utf8')),
  store = createMaintenanceStore(join(directory, 'objects')),
  stamp = Date.now(),
  output = z.strictObject({ title: z.string(), status: z.enum(['scheduled', 'cancelled']) }),
  cases = [];
for (const [index, split] of [
  'training',
  'held-out',
  'changed-layout',
  'previous-good',
].entries()) {
  const value = {
    title: split === 'held-out' ? 'HELDOUT-ANSWER-NOT-FOR-MODEL' : `Synthetic${index}`,
    status: split === 'previous-good' ? 'cancelled' : 'scheduled',
  };
  cases.push({
    id: `fixture_${index}`,
    productionGroup: `production_${index}`,
    split,
    features: ['discovery', 'pagination', 'rooms', 'status', 'change-notes', 'time'],
    bodyHash: await store.put(canonical(split === 'changed-layout' ? { programme: value } : value)),
    sourceUrl: `https://example.test/?eventdate_id=${index}`,
    expectation: { kind: 'value', value },
  });
}
cases.push({
  id: 'unsupported',
  productionGroup: 'unsupported',
  split: 'changed-layout',
  features: [],
  bodyHash: await store.put('unsupported synthetic layout'),
  sourceUrl: 'https://example.test/unsupported',
  expectation: { kind: 'reject' },
});
const suiteHash = await freezeFixtureSuite(
  store,
  FixtureSuiteSchema.parse({
    schemaVersion: 1,
    kind: 'fixture-suite',
    version: 'orchestration-v1',
    sourceId: 'source:fixture',
    adapterContract:
      'Pure captured JSON parser, literal status preserved; unsupported layout must throw.',
    outputSchema: z.toJSONSchema(output),
    cases,
  }),
);
const investigationHash = await store.save(InvestigationSchema, {
  schemaVersion: 1,
  kind: 'investigation',
  id: 'simulation',
  sourceId: 'source:fixture',
  originatingRunId: 'run:synthetic-origin',
  evidenceHashes: [cases[0].bodyHash],
  cause: 'parser-layout',
  diagnosis: 'Synthetic integration only; no live venue failure.',
  investigatedBy: 'SYNTHETIC-NOT-HUMAN-ADJUDICATION',
  investigatedAt: new Date().toISOString(),
});
const settings = {
  model: 'anthropic/claude-sonnet-5.5',
  allowedProviders: ['Anthropic'],
  reasoningEffort: 'medium',
  temperature: 0,
  maxOutputTokens: 4096,
  timeoutMs: 5000,
  maxPromptBytes: 262144,
  maxResponseBytes: 65536,
};
const pricing = [
  {
    id: 'SIMULATED-PRICE-NOT-MARKET',
    model: settings.model,
    providers: ['Anthropic'],
    inputNanoUsdPerToken: '0',
    outputNanoUsdPerToken: '0',
    fixedNanoUsd: '1000000000',
    maxInputTokens: 1000000,
    maxOutputTokens: 10000,
    inputTokensPerWireByte: 1,
    inputProtocolOverheadTokens: 100,
    tokenBoundEvidence: 'Synthetic fixed reservation',
    pricingEvidence: 'SIMULATION ONLY NOT MARKET PRICING',
    reviewedBy: 'SYNTHETIC-TEST',
    reviewedAt: '2026-01-01T00:00:00Z',
    validUntil: '2030-01-01T00:00:00Z',
    allChargesIncluded: true,
    outputCapIncludesReasoning: true,
  },
];
const code =
    'export function parse(input: {fixtureId:string;body:string}): unknown {const root:unknown=JSON.parse(input.body);if(typeof root==="object"&&root!==null&&"programme"in root)return root.programme;return root;}',
  content = JSON.stringify({ schemaVersion: 1, language: 'erasable-typescript-module', code });
const exporter = new InMemorySpanExporter(),
  telemetry = createCollectorTelemetry({
    enabled: true,
    providerIds: ['provider:fixture'],
    spanExporter: exporter,
    exportTimeoutMs: 100,
    shutdownTimeoutMs: 1000,
  }),
  results = [];
const allowedCases = ['retry', 'cap', 'unknown', 'evidence', 'settlement', 'route', 'deadline'],
  selected = process.argv[6] ? process.argv[6].split(',') : allowedCases;
if (!selected.length || selected.some((name) => !allowedCases.includes(name)))
  throw new Error('Invalid synthetic cases');
try {
  for (const name of selected) {
    const runId = `run:simulation-${name}-${stamp}`,
      ledgerDirectory = join(directory, 'ledgers', name);
    let calls = 0,
      failedEvidence = false;
    const wrappedStore =
      name !== 'evidence'
        ? store
        : {
            ...store,
            async put(body) {
              if (typeof body === 'string') {
                try {
                  const parsed = JSON.parse(body);
                  if (parsed?.id === 'gen-evidence-1' && !failedEvidence) {
                    failedEvidence = true;
                    throw new Error('INJECTED-EVIDENCE-FAILURE');
                  }
                } catch (error) {
                  if (error.message === 'INJECTED-EVIDENCE-FAILURE') throw error;
                }
              }
              return store.put(body);
            },
          };
    const now = Date.now(),
      request = {
        schemaVersion: 1,
        runId,
        explicitRequest: true,
        requestedBy: 'SYNTHETIC-TEST-NOT-PAID-AUTHORIZATION',
        requestedAt: new Date(now - 1000).toISOString(),
        validUntil: new Date(now + 600000).toISOString(),
        mode: 'offline-simulation',
        authorization: 'offline-simulation-only',
        operation: 'parser-repair',
        providerId: 'provider:fixture',
        originatingErrorCode: 'layout-changed',
        suiteHash,
        investigationHash,
        promptVersion: 'synthetic-generation-v1',
        trainingFailures: { fixture_0: { error: 'synthetic layout mismatch' } },
        settings: name === 'deadline' ? { ...settings, timeoutMs: 1 } : settings,
        capNanoUsd: name === 'cap' ? '1000000000' : '3000000000',
        pricing,
        maxAttempts: 3,
        maxElapsedMs: name === 'deadline' ? 10 : 120000,
        maxDelayMs: 1000,
      };
    const fetcher = async (input) => {
      calls++;
      const body = JSON.parse(await input.clone().text());
      if (canonical(body).includes('HELDOUT-ANSWER')) throw new Error('Held-out answer leaked');
      if (name === 'settlement')
        await writeFile(
          budgetLedgerPath(ledgerDirectory, runId, 'parser-repair'),
          '{INJECTED-CORRUPT-SIMULATION-LEDGER',
        );
      return Response.json({
        id: `gen-${name}-${calls}`,
        model: settings.model,
        provider: name === 'route' ? 'WrongProvider' : 'Anthropic',
        created: 1,
        object: 'chat.completion',
        system_fingerprint: null,
        choices: [
          {
            index: 0,
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content:
                (name === 'retry' && calls === 1) || name === 'cap' || name === 'evidence'
                  ? 'malformed prose'
                  : content,
            },
          },
        ],
        usage: {
          prompt_tokens: 20,
          completion_tokens: 10,
          total_tokens: 30,
          ...(name === 'unknown' ? {} : { cost: 0.25 }),
        },
      });
    };
    const outcome = await orchestrateGeneration({
      store: wrappedStore,
      request,
      apiKey: 'DUMMY-KEY-NEVER-EXPORT',
      ledgerDirectory,
      compilerDirectory,
      isolation,
      fetcher,
      signals: telemetry,
    });
    let fallbackRetained = false;
    for (const hash of outcome.report.attemptHashes) {
      const attempt = JSON.parse((await store.blob(hash)).toString());
      if (attempt.responseFallbackText?.includes('gen-evidence-1')) fallbackRetained = true;
    }
    const routeArtifactNull =
      name !== 'route' ||
      (outcome.report.candidateHashes.length === 1 &&
        (await store.load(outcome.report.candidateHashes[0], CandidateSchema)).artifact === null);
    const pass =
      name === 'retry'
        ? outcome.report.status === 'ready-for-review' &&
          calls === 2 &&
          outcome.report.candidateHashes.length === 2 &&
          outcome.report.replayHashes.length === 1
        : name === 'cap'
          ? outcome.report.code === 'budget-denied' &&
            calls === 1 &&
            outcome.report.candidateHashes.length === 1
          : name === 'unknown'
            ? outcome.report.code === 'charge-unknown' && calls === 1
            : name === 'evidence'
              ? outcome.report.status === 'accounting-hold' && calls === 1 && fallbackRetained
              : name === 'settlement'
                ? outcome.report.status === 'accounting-hold' &&
                  calls === 1 &&
                  outcome.report.attemptHashes.length === 1
                : name === 'route'
                  ? outcome.report.code === 'route-rejected' &&
                    calls === 1 &&
                    outcome.report.replayHashes.length === 0 &&
                    routeArtifactNull
                  : outcome.report.status === 'cancelled' && calls === 0;
    results.push({ name, calls, ...outcome, fallbackRetained, routeArtifactNull, pass });
    console.log(
      JSON.stringify({
        name,
        calls,
        status: outcome.report.status,
        code: outcome.report.code,
        pass,
      }),
    );
  }
  await telemetry.flush();
  const spans = exporter
      .getFinishedSpans()
      .map((span) => ({ name: span.name, attributes: span.attributes })),
    safeTelemetry =
      !JSON.stringify(spans).includes('DUMMY-KEY') &&
      !JSON.stringify(spans).includes('HELDOUT-ANSWER') &&
      !JSON.stringify(spans).includes('malformed prose');
  const passed =
    results.length === selected.length &&
    results.every(
      (r) =>
        r.pass &&
        r.report.automaticPromotion === false &&
        r.report.providerId === 'provider:fixture' &&
        r.report.originatingErrorCode === 'layout-changed' &&
        r.report.originatingRunId === 'run:synthetic-origin',
    ) &&
    safeTelemetry &&
    spans.some(
      (s) =>
        s.name === 'collector.repair' &&
        s.attributes['collector.originating.run.id'] === 'run:synthetic-origin',
    );
  await writeFile(
    reportFile,
    JSON.stringify(
      {
        schemaVersion: 1,
        kind: 'SYNTHETIC-REAL-DOCKER-FAKE-SDK-HTTP-NO-PAID-CALLS',
        suiteHash,
        investigationHash,
        results,
        spans,
        safeTelemetry,
        passed,
      },
      null,
      2,
    ) + '\n',
    { flag: 'wx', mode: 0o400 },
  );
  console.log(JSON.stringify({ reportFile, passed }));
  process.exitCode = passed ? 0 : 2;
} finally {
  await telemetry.shutdown();
}
