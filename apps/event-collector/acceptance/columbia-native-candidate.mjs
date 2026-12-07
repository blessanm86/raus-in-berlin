import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMaintenanceStore } from '../dist/maintenance/candidates.js';
import {
  COLUMBIA_NATIVE_DRIVER,
  columbiaNativeCaseBindings,
  loadColumbiaArchive,
  planColumbiaNativeReplay,
} from '../dist/maintenance/columbia-native-replay.js';
import { dispatchLegacyRepair } from '../dist/maintenance/legacy-worker-dispatch.js';
import { readLegacyBlob } from '../dist/maintenance/legacy-replacement.js';
import { canonical, digest } from '../dist/maintenance/venue-data.js';
import { git } from '../../../scripts/model-policy/verify-repair-merge.mjs';
import profiles from './legacy-native-control-profiles.json' with { type: 'json' };
import { runRecordedNativeReplay } from './legacy-recorded-native.mjs';

const [evidenceDirectory, trainingOutcome, runtimePath, compilerDirectory, ...extra] =
  process.argv.slice(2);
assert(
  evidenceDirectory && trainingOutcome && runtimePath && compilerDirectory && !extra.length,
  'Usage: columbia-native-candidate.mjs WORKING_EVIDENCE_DIR PROSPECTIVE_OUTCOME_JSON RUNTIME_JSON COMPILER_DIR',
);
assert(!process.env.OPENROUTER_API_KEY);
const root = fileURLToPath(new URL('../../../', import.meta.url));
const store = createMaintenanceStore(resolve(evidenceDirectory, 'evidence'));
const [failed, previous] = await Promise.all([
  loadColumbiaArchive(store, 'reproduction'),
  loadColumbiaArchive(store, 'previousGood'),
]);
const expected = JSON.parse(await readFile(trainingOutcome, 'utf8'));
const trainingOutcomeHash = await store.put(canonical(expected));

// Altered archive variants are synthetic controls for replay plumbing only.
async function syntheticRole(archive, split) {
  const {
    expected,
    receiptHash: _receipt,
    reportHash: _report,
    compressedReportHash: _compressed,
    ...row
  } = archive.row;
  const id = 'synthetic-' + split;
  const runId = 'run:' + id;
  const [pin] = row.responses;
  const original = await store.blob(pin.bodyHash);
  const marker = Buffer.from('<!-- ' + id + ' -->');
  // Keep the original byte count by replacing an existing inert comment with a padded marker.
  const html = original.toString('utf8');
  assert(Buffer.from(html).equals(original));
  const comment = [...html.matchAll(/<!--[\s\S]*?-->/g)].find(
    (match) => match[0].length >= marker.length && /^[\x20-\x7e\s]+$/.test(match[0]),
  );
  assert(comment, 'Synthetic variant needs an existing padded comment');
  const replacement = marker.toString().padEnd(comment[0].length, ' ');
  const body = Buffer.from(
    html.slice(0, comment.index) + replacement + html.slice(comment.index + comment[0].length),
  );
  assert.equal(body.length, original.length);
  const bodyHash = await store.put(body);
  const sidecar = JSON.parse(await store.blob(pin.sidecarHash));
  const sidecarHash = await store.put(
    JSON.stringify({ ...sidecar, runId, sha256: bodyHash }, null, 2),
  );
  const outcome = JSON.parse(
    JSON.stringify(expected, (_key, value) =>
      value === row.runId ? runId : value === pin.bodyHash ? bodyHash : value,
    ),
  );
  return {
    ...row,
    id,
    split,
    productionGroup: id,
    runId,
    origin: 'synthetic',
    responses: [{ sidecarHash, bodyHash }],
    expected: outcome,
  };
}

const cases = {
  trainingOutcomeHash,
  heldOut: await syntheticRole(previous, 'held-out'),
  changedLayout: await syntheticRole(failed, 'changed-layout'),
};
const fresh = () => structuredClone(cases);
const bindings = await columbiaNativeCaseBindings(store, cases, 'synthetic');
assert.deepEqual(
  bindings.map((row) => row.id),
  [
    failed.row.id,
    'columbia-training',
    'synthetic-held-out',
    'synthetic-changed-layout',
    previous.row.id,
    'columbia-previous-good-candidate',
  ],
);
assert.equal(bindings[0].fixtureHash, bindings[1].fixtureHash);
assert.notEqual(bindings[0].expectedHash, bindings[1].expectedHash);
assert.equal(bindings[4].fixtureHash, bindings[5].fixtureHash);
assert.equal(bindings[4].expectedHash, bindings[5].expectedHash);
await assert.rejects(planColumbiaNativeReplay(store, cases, 'model-output'), /reviewed original/);
const overlap = fresh();
overlap.changedLayout.responses = overlap.heldOut.responses;
await assert.rejects(
  planColumbiaNativeReplay(store, overlap, 'synthetic'),
  /independently disjoint/,
);
const wrongOracle = fresh();
wrongOracle.trainingOutcomeHash = bindings[0].expectedHash;
await assert.rejects(planColumbiaNativeReplay(store, wrongOracle, 'synthetic'));
const unproven = fresh();
unproven.heldOut.origin = 'original';
await assert.rejects(
  planColumbiaNativeReplay(store, unproven, 'model-output'),
  /reviewed original/,
);

const profile = profiles['columbia-theater'];
const [{ commit, pins }] = profile.controls;
const providerPath = 'apps/event-collector/src/venues/columbia-theater/';
const targets = profile.targets.map((file) => ({ path: providerPath + file }));
const baseline = {
  commit,
  providerId: 'provider:columbia-theater',
  providerDirectory: 'columbia-theater',
  sourceIds: [profile.sourceId],
  targets,
};
const inputs = {
  root,
  checkout: root,
  cases,
  store,
  runtimePath: resolve(runtimePath),
  compilerDirectory: resolve(compilerDirectory),
};
const inspected = await runRecordedNativeReplay({ ...inputs, profile, baseline, inspect: true });
assert.deepEqual(inspected.pins, pins);
const isTarget = (file) => targets.some((target) => target.path === file.path);
const { files } = inspected;
const exactBaseline = {
  ...baseline,
  schemaVersion: 1,
  tree: git(root, 'rev-parse', commit + '^{tree}'),
  registryHash: digest(
    readLegacyBlob(root, git(root, 'rev-parse', commit + ':' + providerPath + 'definition.ts')),
  ),
  targets: files.filter(isTarget),
  dependencies: files.filter((file) => !isTarget(file)),
};
const gate = {
  driver: COLUMBIA_NATIVE_DRIVER,
  failureCode: 'unaudited-cancellation-notice',
  origin: 'synthetic',
};
await assert.rejects(
  runRecordedNativeReplay({
    ...inputs,
    baseline: exactBaseline,
    pins: { ...pins, inventory: '0'.repeat(64) },
    gate,
  }),
);
const report = await runRecordedNativeReplay({ ...inputs, baseline: exactBaseline, pins, gate });
assert.deepEqual(
  report.controls,
  [bindings[0], bindings[4]].map(({ id, ...row }) => ({ fixtureId: id, ...row })),
);
// A synthetic SDK response with a harmless source change must still fail the training oracle.
const checkout = await mkdtemp(resolve(evidenceDirectory, 'synthetic-checkout-'));
try {
  git(root, 'clone', '--quiet', '--shared', '--no-checkout', '--', root, checkout);
  git(checkout, 'update-ref', '--no-deref', 'HEAD', commit);
  const baselineHash = digest(canonical(exactBaseline));
  const adapter = exactBaseline.targets.find((file) => file.path === providerPath + 'adapter.ts');
  const source =
    'Object.getPrototypeOf(globalThis);\n' + readLegacyBlob(checkout, adapter.gitBlobSha);
  const artifact = {
    schemaVersion: 1,
    format: 'legacy-typescript-replacement-v1',
    providerId: exactBaseline.providerId,
    baselineHash,
    replacements: [{ path: adapter.path, beforeGitBlobSha: adapter.gitBlobSha, source }],
  };
  const model = 'anthropic/claude-sonnet-5.5';
  const provider = 'Anthropic';
  const now = Date.now();
  const iso = (ms) => new Date(now + ms).toISOString();
  const approval = {
    schemaVersion: 1,
    origin: 'synthetic',
    authorizationId: 'ble306-offline-' + randomUUID(),
    requestedAt: iso(-1000),
    validUntil: iso(60000),
    baselineHash,
    task: 'Synthetic no-op for replay qualification.',
    settings: {
      model,
      allowedProviders: [provider],
      reasoningEffort: 'medium',
      temperature: 0,
      maxOutputTokens: 8192,
      timeoutMs: 3000,
      maxPromptBytes: 65536,
      maxResponseBytes: 262144,
    },
    capNanoUsd: '1000000000',
    pricing: [
      {
        id: 'offline',
        model,
        providers: [provider],
        inputNanoUsdPerToken: '0',
        outputNanoUsdPerToken: '0',
        fixedNanoUsd: '1000000000',
        maxInputTokens: 500000,
        maxOutputTokens: 8192,
        inputTokensPerWireByte: 1,
        inputProtocolOverheadTokens: 100,
        reviewedAt: iso(-60000),
        validUntil: iso(120000),
        tokenBoundEvidence: 'Offline fixture',
        pricingEvidence: 'Synthetic fixed price',
        reviewedBy: 'Offline qualification',
        allChargesIncluded: true,
        outputCapIncludesReasoning: true,
      },
    ],
  };
  const approvedRequestHash = digest(canonical(approval));
  let syntheticCalls = 0;
  const receipt = await dispatchLegacyRepair({
    checkout,
    evidenceDirectory: resolve(evidenceDirectory),
    approval,
    approvalHash: approvedRequestHash,
    baseline: exactBaseline,
    apiKey: 'synthetic-only',
    async fetcher() {
      syntheticCalls++;
      return Response.json({
        id: 'ble306-synthetic-response',
        model,
        provider,
        object: 'chat.completion',
        created: 1,
        system_fingerprint: null,
        choices: [
          {
            index: 0,
            finish_reason: 'stop',
            message: { role: 'assistant', content: JSON.stringify(artifact) },
          },
        ],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, cost: 0.25 },
      });
    },
  });
  assert.equal(receipt.status, 'recorded', JSON.stringify(receipt));
  assert.equal(syntheticCalls, 1);
  const { attemptReceiptHash } = receipt;
  const suiteHash = await store.put(
    canonical({
      schemaVersion: 2,
      replayDriver: COLUMBIA_NATIVE_DRIVER,
      repairApprovalHash: digest('synthetic qualification'),
      approvedRequestHash,
      attemptReceiptHash,
      replayCasesHash: digest(canonical(cases)),
      pins,
      failureCode: gate.failureCode,
    }),
  );
  await assert.rejects(
    runRecordedNativeReplay({
      ...inputs,
      baseline: exactBaseline,
      pins,
      gate,
      attempt: { approvedRequestHash, attemptReceiptHash, suiteHash },
    }),
    /columbia-training: exact native replay result differs/,
  );
} finally {
  await rm(checkout, { recursive: true, force: true });
}

console.log(
  JSON.stringify({
    origin: 'synthetic-role-controls',
    trainingObservations: expected.sources[0].observations.length,
    syntheticCandidate: 'rejected-at-exact-training-outcome',
    paidReadiness: 'blocked-missing-original-role-evidence',
    ...report,
  }),
);
