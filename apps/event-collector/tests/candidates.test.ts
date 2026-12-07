import { mkdtemp, chmod, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  CandidateSchema,
  canonical,
  createMaintenanceStore,
  digest,
  evaluateReplayCase,
  extractModelArtifact,
  FixtureSuiteSchema,
  freezeFixtureSuite,
  InvestigationSchema,
  loadVerifiedCandidate,
  prepareGeneration,
  PromotionSchema,
  ReplaySchema,
  replayCandidate,
  retainCandidate,
  reviewPromotion,
  type FixtureSuite,
} from '../src/maintenance/candidates.js';
import { stableJson } from '../src/storage/master.js';
import { createDurableAttemptGate } from '../src/models/budget.js';
import { createParserIsolation } from '../src/maintenance/isolation.js';
const directories: string[] = [],
  now = () => '2026-10-24T20:00:00.000Z';
const output = z.strictObject({ title: z.string(), status: z.enum(['scheduled', 'cancelled']) });
async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'ble43-unit-'));
  directories.push(root);
  const directory = join(root, '.local/event-collector/maintenance/test'),
    store = createMaintenanceStore(directory);
  const cases: FixtureSuite['cases'] = [];
  for (const [index, split] of [
    'training',
    'held-out',
    'changed-layout',
    'previous-good',
  ].entries())
    cases.push({
      id: `fixture_${index}`,
      productionGroup: `production_${index}`,
      split: split as FixtureSuite['cases'][number]['split'],
      features:
        index === 0 ? ['discovery', 'pagination', 'rooms', 'status', 'change-notes', 'time'] : [],
      bodyHash: await store.put(`PUBLIC-${split}-SOURCE-${index}`),
      sourceUrl: `https://example.test/programme?eventdate_id=${index}`,
      expectation: {
        kind: 'value',
        value: {
          title: split === 'held-out' ? 'HELDOUT-ANSWER-DO-NOT-LEAK' : 'event',
          status: 'scheduled',
        },
      },
    });
  const suite = FixtureSuiteSchema.parse({
    schemaVersion: 1,
    kind: 'fixture-suite',
    version: 'suite1',
    sourceId: 'source:fixture',
    adapterContract: 'Pure parse captured body; preserve literal facts.',
    outputSchema: z.toJSONSchema(output),
    cases,
  });
  const suiteHash = await freezeFixtureSuite(store, suite),
    investigation = {
      schemaVersion: 1 as const,
      kind: 'investigation' as const,
      id: 'investigation1',
      sourceId: suite.sourceId,
      originatingRunId: 'run:fixture',
      evidenceHashes: [cases[0]!.bodyHash],
      cause: 'parser-layout' as const,
      diagnosis: 'Synthetic layout failure, no live incident.',
      investigatedBy: 'SYNTHETIC-UNIT-TEST',
      investigatedAt: now(),
    };
  const investigationHash = await store.save(InvestigationSchema, investigation),
    prepared = await prepareGeneration(store, {
      suiteHash,
      investigationHash,
      promptVersion: 'prompt1',
      settings: { model: 'synthetic-no-call' },
      trainingFailures: { fixture_0: { error: 'missing title' } },
    });
  const candidateHash = await retainCandidate(store, {
    version: 'candidate1',
    envelopeHash: prepared.envelopeHash,
    origin: 'synthetic',
    rawOutput: 'INVALID OR UNREVIEWED RAW OUTPUT',
    artifact: {
      language: 'erasable-typescript-module',
      code: 'export function parse(input: {body: string; fixtureId: string}): unknown {return JSON.parse(input.body)}',
    },
    attempts: [],
    createdAt: now(),
  });
  return {
    directory,
    store,
    suite,
    suiteHash,
    investigation,
    investigationHash,
    prepared,
    candidateHash,
  };
}
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});
describe('candidate gates (ordinary tests never execute candidate code)', () => {
  it('prepares only training evidence with SDK-compatible prompt hashes', async () => {
    const { prepared } = await setup();
    const text = canonical(prepared.input);
    expect(text).toContain('PUBLIC-training-SOURCE');
    expect(text).not.toContain('PUBLIC-held-out');
    expect(text).not.toContain('HELDOUT-ANSWER');
    expect(prepared.promptHash).toBe(
      digest(stableJson([prepared.request.system, prepared.request.input])),
    );
  });
  it('triages non-parser causes away and rejects non-training failures', async () => {
    const { store, suiteHash, investigation, investigationHash } = await setup();
    const blocked = await store.save(InvestigationSchema, {
      ...investigation,
      cause: 'access-block',
    });
    await expect(
      prepareGeneration(store, {
        suiteHash,
        investigationHash: blocked,
        promptVersion: 'p1',
        settings: {},
        trainingFailures: {},
      }),
    ).rejects.toThrow('non-parser');
    await expect(
      prepareGeneration(store, {
        suiteHash,
        investigationHash,
        promptVersion: 'p1',
        settings: {},
        trainingFailures: { fixture_1: 'answer' },
      }),
    ).rejects.toThrow('Non-training');
  });
  it('rejects reduced suites, duplicate IDs and training/held-out production overlap', async () => {
    const { suite } = await setup();
    expect(FixtureSuiteSchema.safeParse({ ...suite, cases: suite.cases.slice(0, 3) }).success).toBe(
      false,
    );
    expect(
      FixtureSuiteSchema.safeParse({
        ...suite,
        cases: suite.cases.map((c) => ({ ...c, productionGroup: 'same' })),
      }).success,
    ).toBe(false);
    expect(
      FixtureSuiteSchema.safeParse({ ...suite, cases: [...suite.cases, suite.cases[0]] }).success,
    ).toBe(false);
  });
  it('retains rejected raw bytes, publishes idempotently and refuses truncated existing objects', async () => {
    const { store, directory, candidateHash } = await setup(),
      candidate = await store.load(candidateHash, CandidateSchema);
    expect((await store.blob(candidate.rawOutputHash)).toString()).toContain('UNREVIEWED');
    const hash = await store.put('prior adapter');
    expect(await store.put('prior adapter')).toBe(hash);
    await chmod(join(directory, `${hash}.blob`), 0o600);
    await writeFile(join(directory, `${hash}.blob`), 'truncated');
    await expect(store.blob(hash)).rejects.toThrow('hash mismatch');
    await expect(store.put('prior adapter')).rejects.toThrow('hash mismatch');
    expect(await readFile(join(directory, `${hash}.blob`), 'utf8')).toBe('truncated');
  });
  it('retains malformed output without an artifact and requires durable model provenance', async () => {
    const { store, prepared } = await setup();
    const options = {
      version: 'invalid1',
      envelopeHash: prepared.envelopeHash,
      rawOutput: 'not code',
      artifact: null,
      attempts: [],
      createdAt: now(),
    };
    const hash = await retainCandidate(store, { ...options, origin: 'synthetic' });
    expect((await store.load(hash, CandidateSchema)).artifact).toBeNull();
    await expect(retainCandidate(store, { ...options, origin: 'model-output' })).rejects.toThrow(
      'durable',
    );
  });
  it('binds model artifacts to strict raw response bytes rather than caller edits', async () => {
    const { store, prepared } = await setup();
    const rawOutput = JSON.stringify({
      schemaVersion: 1,
      language: 'erasable-typescript-module',
      code: 'original',
    });
    expect(extractModelArtifact(rawOutput)?.code).toBe('original');
    expect(extractModelArtifact('prose or fenced code')).toBeNull();
    await expect(
      retainCandidate(store, {
        version: 'edited',
        envelopeHash: prepared.envelopeHash,
        origin: 'model-output',
        rawOutput,
        artifact: { language: 'erasable-typescript-module', code: 'edited' },
        attempts: [],
        createdAt: now(),
      }),
    ).rejects.toThrow('extraction mismatch');
  });
  it('retains billed invalid output and unknown holds against genuine durable parser receipts', async () => {
    const { store, suiteHash, investigationHash, directory } = await setup();
    const settings = {
      model: 'fixture/model',
      allowedProviders: ['Fixture'],
      reasoningEffort: 'medium' as const,
      temperature: 0,
      maxOutputTokens: 100,
      timeoutMs: 1000,
      maxPromptBytes: 10000,
      maxResponseBytes: 10000,
    };
    const prepared = await prepareGeneration(store, {
      suiteHash,
      investigationHash,
      promptVersion: 'p-ledger',
      settings,
      trainingFailures: {},
    });
    const pricing = [
      {
        id: 'SIMULATED-PRICE-NOT-MARKET',
        model: settings.model,
        providers: ['Fixture'],
        inputNanoUsdPerToken: '0',
        outputNanoUsdPerToken: '0',
        fixedNanoUsd: '1000000000',
        maxInputTokens: 100000,
        maxOutputTokens: 1000,
        inputTokensPerWireByte: 1,
        inputProtocolOverheadTokens: 100,
        tokenBoundEvidence: 'synthetic fixture',
        pricingEvidence: 'synthetic fixed bound, not market price',
        reviewedBy: 'UNIT-TEST',
        reviewedAt: '2026-01-01T00:00:00Z',
        validUntil: '2030-01-01T00:00:00Z',
        allChargesIncluded: true as const,
        outputCapIncludesReasoning: true as const,
      },
    ];
    for (const known of [true, false]) {
      const gate = createDurableAttemptGate({
        ledgerDirectory: join(directory, 'ledgers'),
        runId: `run:simulation-${known}`,
        purpose: 'parser-repair',
        parserCapNanoUsd: '1000000000',
        pricing,
        clock: () => new Date(now()),
      });
      const identity = {
        attemptId: `attempt-${known}`,
        workId: 'candidate',
        operation: 'parser-repair' as const,
        requestBodyBytes: 2000,
        promptVersion: 'p-ledger',
        promptHash: prepared.promptHash,
        schemaHash: null,
        settingsHash: prepared.settingsHash,
        settings,
      };
      const reservation = await gate.authorize(identity),
        metadata = {
          generationId: `gen-synthetic-${known}`,
          responseModel: settings.model,
          actualProvider: 'Fixture',
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          costUsd: known ? 0.25 : null,
          routingMetadata: null,
          statusCode: 200,
          retryAfter: null,
        };
      await gate.settle({
        identity,
        reservationId: reservation.reservationId,
        ok: false,
        value: null,
        text: 'malformed prose',
        error: 'invalid-output',
        charge: known ? 'known' : 'unknown',
        metadata,
        settlementRecorded: false,
        observerFailed: false,
      });
      const ledgerHash = await store.put(await readFile(gate.ledgerPath));
      const attempt = {
        attemptId: identity.attemptId,
        reservationId: reservation.reservationId,
        generationId: metadata.generationId,
        responseModel: metadata.responseModel,
        provider: metadata.actualProvider,
        promptHash: prepared.promptHash,
        settingsHash: prepared.settingsHash,
        charge: known ? ('known' as const) : ('unknown' as const),
        costNanoUsd: known ? '250000000' : null,
        usage: metadata.usage,
        ledgerHash,
      };
      const candidateHash = await retainCandidate(store, {
        version: `invalid-${known}`,
        envelopeHash: prepared.envelopeHash,
        origin: 'model-output',
        rawOutput: 'malformed prose',
        artifact: null,
        attempts: [attempt],
        createdAt: now(),
      });
      expect((await store.load(candidateHash, CandidateSchema)).attempts[0]).toMatchObject({
        generationId: metadata.generationId,
        charge: attempt.charge,
        costNanoUsd: attempt.costNanoUsd,
        usage: metadata.usage,
      });
      await expect(
        retainCandidate(store, {
          version: 'tampered',
          envelopeHash: prepared.envelopeHash,
          origin: 'model-output',
          rawOutput: 'malformed prose',
          artifact: null,
          attempts: [{ ...attempt, generationId: 'edited' }],
          createdAt: now(),
        }),
      ).rejects.toThrow('receipt mismatch');
    }
  });
  it('persists unavailable replay without dispatch and compilation fails closed too', async () => {
    const { store, candidateHash, suiteHash } = await setup();
    const hash = await replayCandidate(store, {
      candidateHash,
      approvedSuiteHash: suiteHash,
      compilerDirectory: '/not-used',
      output,
      now,
    });
    expect(await store.load(hash, ReplaySchema)).toMatchObject({
      outcome: 'unavailable',
      compilation: null,
      results: [],
    });
    const code = 'throw new Error("NEVER RUN")';
    expect(
      await createParserIsolation().compile(
        { language: 'erasable-typescript-module', code, sha256: digest(code) },
        '/not-used',
      ),
    ).toMatchObject({ status: 'unavailable' });
  });
  it('binds replay to the exact frozen suite and schema', async () => {
    const { store, candidateHash, suite, suiteHash } = await setup();
    const altered = await freezeFixtureSuite(store, { ...suite, version: 'suite2' });
    await expect(
      replayCandidate(store, {
        candidateHash,
        approvedSuiteHash: altered,
        compilerDirectory: '/not-used',
        output,
        now,
      }),
    ).rejects.toThrow('suite mismatch');
    await expect(
      replayCandidate(store, {
        candidateHash,
        approvedSuiteHash: suiteHash,
        compilerDirectory: '/not-used',
        output: z.string(),
        now,
      }),
    ).rejects.toThrow('schema mismatch');
  });
  it('reconstructs the official envelope and rejects a reduced model-input record', async () => {
    const { store, candidateHash } = await setup(),
      candidate = await store.load(candidateHash, CandidateSchema);
    const envelope = JSON.parse((await store.blob(candidate.envelopeHash)).toString()) as {
      input: { training: unknown[] };
      system: string;
      promptHash: string;
    };
    envelope.input.training = [];
    envelope.promptHash = digest(stableJson([envelope.system, canonical(envelope.input)]));
    const envelopeHash = await store.put(canonical(envelope)),
      tampered = await store.save(CandidateSchema, {
        ...candidate,
        envelopeHash,
        promptHash: envelope.promptHash,
      });
    await expect(loadVerifiedCandidate(store, tampered)).rejects.toThrow(
      'Official generation envelope',
    );
    expect(
      PromotionSchema.shape.review.safeParse({
        mode: 'review-attestation',
        reviewerKind: 'agent',
        reviewer: 'explicit reviewing agent',
        reviewedAt: now(),
        reason: 'code/evidence review',
        evidenceHash: candidate.rawOutputHash,
        attestation:
          'I reviewed this exact candidate, fixture suite, replay and prior adapter; promote this version.',
      }).success,
    ).toBe(true);
  });
  it('compares complete critical facts and never treats a cap as expected layout rejection', async () => {
    const { suite } = await setup(),
      item = suite.cases[3]!;
    expect(
      evaluateReplayCase(item, {
        status: 'accepted',
        value: { title: 'event', status: 'scheduled' },
      }).passed,
    ).toBe(true);
    expect(
      evaluateReplayCase(item, {
        status: 'accepted',
        value: { title: 'event', status: 'cancelled' },
      }).passed,
    ).toBe(false);
    const layout = { ...suite.cases[2]!, expectation: { kind: 'reject' as const } };
    expect(evaluateReplayCase(layout, { status: 'rejected', code: 'wall-time-cap' }).passed).toBe(
      false,
    );
    expect(
      evaluateReplayCase(layout, { status: 'rejected', code: 'candidate-failed' }).passed,
    ).toBe(true);
  });
  it('cannot promote unavailable replay or replace prior adapter bytes', async () => {
    const { store, candidateHash, suiteHash } = await setup(),
      replayHash = await replayCandidate(store, {
        candidateHash,
        approvedSuiteHash: suiteHash,
        compilerDirectory: '/not-used',
        output,
        now,
      });
    const prior = await store.put('PRIOR ADAPTER'),
      manifest = await store.put('{}');
    await expect(
      reviewPromotion(store, {
        candidateHash,
        replayHash,
        approvedSuiteHash: suiteHash,
        adapterVersion: 'v2',
        previousAdapter: {
          version: 'v1',
          artifact: { language: 'javascript-module', codeHash: prior },
          manifestHash: manifest,
        },
        review: {
          mode: 'simulation',
          reviewerKind: 'simulation',
          reviewer: 'SYNTHETIC-NOT-HUMAN-APPROVAL',
          reviewedAt: now(),
          reason: 'test',
          evidenceHash: manifest,
          attestation:
            'I reviewed this exact candidate, fixture suite, replay and prior adapter; promote this version.',
        },
      }),
    ).rejects.toThrow('acceptance required');
    expect((await store.blob(prior)).toString()).toBe('PRIOR ADAPTER');
  });
});
