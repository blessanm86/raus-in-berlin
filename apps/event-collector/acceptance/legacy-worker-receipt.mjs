import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createDurableAttemptGate } from '../dist/models/budget.js';
import { createOpenRouterAdapter } from '../dist/models/openrouter.js';
import { createMaintenanceStore } from '../dist/maintenance/candidates.js';
import {
  LegacyReplayBindingSchema,
  LegacyWorkerApprovalSchema,
  LegacyWorkerAttemptReceiptSchema,
  prepareLegacyWorkerAttempt,
  verifyLegacyWorkerReplay,
} from '../dist/maintenance/legacy-worker-receipt.js';

export async function recordSyntheticLegacyAttempt(directory, baseline, fixture) {
  const store = createMaintenanceStore(
    join(directory, '.local/event-collector/maintenance/synthetic-receipt'),
  );
  const now = Date.now();
  const iso = (ms) => new Date(ms).toISOString();
  const model = 'anthropic/claude-sonnet-5.5';
  const provider = 'Anthropic';
  const approval = {
    schemaVersion: 1,
    origin: 'synthetic',
    authorizationId: 'offline-legacy-replacement',
    requestedAt: iso(now - 1000),
    validUntil: iso(now + 60_000),
    baselineHash: fixture.baselineHash,
    task: 'Exercise the exact replacement receipt using the offline fixture.',
    settings: {
      model,
      allowedProviders: [provider],
      reasoningEffort: 'medium',
      temperature: 0,
      maxOutputTokens: 8192,
      timeoutMs: 3000,
      maxPromptBytes: 65_536,
      maxResponseBytes: 262_144,
    },
    capNanoUsd: '1000000000',
    pricing: [
      {
        id: 'synthetic-not-market',
        model,
        providers: [provider],
        inputNanoUsdPerToken: '0',
        outputNanoUsdPerToken: '0',
        fixedNanoUsd: '1000000000',
        maxInputTokens: 500_000,
        maxOutputTokens: 8192,
        inputTokensPerWireByte: 1,
        inputProtocolOverheadTokens: 100,
        reviewedAt: iso(now - 60_000),
        validUntil: iso(now + 120_000),
        tokenBoundEvidence: 'Offline fixture',
        pricingEvidence: 'Synthetic fixed price',
        reviewedBy: 'Offline acceptance',
        allChargesIncluded: true,
        outputCapIncludesReasoning: true,
      },
    ],
  };
  const approvedRequestHash = await store.save(LegacyWorkerApprovalSchema, approval);
  const { request, runId } = prepareLegacyWorkerAttempt(approval, baseline);
  const durable = createDurableAttemptGate({
    ledgerDirectory: join(directory, 'offline-ledger'),
    runId,
    purpose: 'legacy-repair',
    parserCapNanoUsd: approval.capNanoUsd,
    pricing: approval.pricing,
  });
  let rawResponseHash;
  let reservedLedgerHash;
  let calls = 0;
  const content = fixture.artifactBytes.toString('utf8');
  const wire = {
    id: 'offline-sdk-fixture',
    model,
    provider,
    object: 'chat.completion',
    created: 1,
    system_fingerprint: null,
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
    usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, cost: 0.25 },
  };
  const adapter = createOpenRouterAdapter({
    apiKey: 'OFFLINE-FIXTURE',
    maxConcurrent: 1,
    gate: {
      async authorize(identity) {
        const reservation = await durable.authorize(identity);
        reservedLedgerHash = await store.put(await readFile(durable.ledgerPath));
        return reservation;
      },
      settle: (result) => durable.settle(result),
    },
    captureResponse: async (raw) => {
      rawResponseHash = await store.put(raw);
    },
    fetcher: async (req) => {
      calls++;
      const sent = await req.json();
      assert.equal(sent.model, model);
      assert.deepEqual(sent.provider.only, [provider]);
      assert.equal(sent.provider.allow_fallbacks, false);
      return Response.json(wire);
    },
  });
  const result = await adapter.attempt(request);
  assert(result.ok && result.settlementRecorded && result.responseEvidenceRecorded && calls === 1);
  assert.equal(result.text, content);
  assert(rawResponseHash && reservedLedgerHash);
  const receipt = {
    schemaVersion: 1,
    origin: 'synthetic',
    approvalHash: approvedRequestHash,
    reservationId: result.reservationId,
    rawResponseHash,
    rawOutputHash: await store.put(result.text),
    ledgerHash: await store.put(await readFile(durable.ledgerPath)),
    receivedAt: new Date().toISOString(),
  };
  return {
    store,
    approval,
    approvedRequestHash,
    receipt,
    reservedLedgerHash,
    wire,
    artifactBytes: await store.blob(receipt.rawOutputHash),
  };
}

export async function recordLegacyWorkerReplay(proposal, bundleHash, cases, suiteHash) {
  const { store, approvedRequestHash, attemptReceiptHash } = proposal.workerAttempt;
  const replay = {
    schemaVersion: 1,
    origin: proposal.origin,
    baselineHash: proposal.report.baselineHash,
    artifactHash: proposal.report.artifactHash,
    files: proposal.report.replacements,
    compiledManifestHash: proposal.report.compiler.candidate.sourceManifestHash,
    compilerResolutionHash: proposal.report.compiler.candidate.resolutionHash,
    bundleHash,
    ...(suiteHash ? { suiteHash } : {}),
    cases: cases.map(({ fixtureId: id, ...row }) => ({ id, ...row })),
  };
  const replayEvidenceHash = await store.save(LegacyReplayBindingSchema, replay);
  return verifyLegacyWorkerReplay(store, {
    checkout: proposal.checkout,
    baseline: proposal.baseline,
    approvedRequestHash,
    attemptReceiptHash,
    replayEvidenceHash,
  });
}

export async function qualifyLegacyWorkerReceipt(proposal, bundleHash, cases) {
  const { store, approvedRequestHash, approval, receipt, reservedLedgerHash, wire, artifactBytes } =
    proposal.workerAttempt;
  const bound = await recordLegacyWorkerReplay(proposal, bundleHash, cases);
  const input = {
    checkout: proposal.checkout,
    baseline: proposal.baseline,
    approvedRequestHash,
    attemptReceiptHash: bound.attemptReceiptHash,
    replayEvidenceHash: bound.replayEvidenceHash,
  };
  const replay = await store.load(bound.replayEvidenceHash, LegacyReplayBindingSchema);
  assert.equal(bound.productionEligible, false);
  assert.equal(bound.knownNanoUsd, '250000000');

  async function rejectAttempt(changes, expected) {
    const attemptReceiptHash = await store.save(LegacyWorkerAttemptReceiptSchema, {
      ...receipt,
      ...changes,
    });
    await assert.rejects(
      verifyLegacyWorkerReplay(store, { ...input, attemptReceiptHash }),
      expected,
    );
  }
  await rejectAttempt(
    { rawOutputHash: await store.put(artifactBytes.toString('utf8') + '\n') },
    /Exact worker response bytes/,
  );
  await rejectAttempt(
    { rawResponseHash: await store.put(JSON.stringify({ ...wire, provider: 'Other' })) },
    /Anthropic/,
  );
  await rejectAttempt(
    { rawResponseHash: await store.put(JSON.stringify({ ...wire, model: 'different/model' })) },
    /claude-sonnet/,
  );
  await rejectAttempt({ ledgerHash: reservedLedgerHash }, /accounting did not settle/);
  await rejectAttempt({ origin: 'model-output' }, /provenance origin mismatch/);
  const changedApprovalHash = await store.save(LegacyWorkerApprovalSchema, {
    ...approval,
    task: 'Different approved task',
  });
  const changedAttemptHash = await store.save(LegacyWorkerAttemptReceiptSchema, {
    ...receipt,
    approvalHash: changedApprovalHash,
  });
  await assert.rejects(
    verifyLegacyWorkerReplay(store, {
      ...input,
      approvedRequestHash: changedApprovalHash,
      attemptReceiptHash: changedAttemptHash,
    }),
    /prompt, settings or schema mismatch/,
  );
  const changedReplayHash = await store.save(LegacyReplayBindingSchema, {
    ...replay,
    files: replay.files.map((row) => ({ ...row, sourceHash: '0'.repeat(64) })),
  });
  await assert.rejects(
    verifyLegacyWorkerReplay(store, { ...input, replayEvidenceHash: changedReplayHash }),
    /differs from the worker output/,
  );
  return {
    ...bound,
    mode: 'offline-injected-sdk',
    controls: [
      'changed-output-bytes',
      'wrong-provider',
      'wrong-model',
      'unsettled-ledger',
      'relabeled-origin',
      'wrong-prompt',
      'wrong-replayed-file',
    ],
  };
}
