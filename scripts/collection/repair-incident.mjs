import assert from 'node:assert/strict';
import { deriveIndependentRepairExpectation } from '../../apps/event-collector/acceptance/independent-repair-expectation.ts';
import { runVerifiedGeneratedRepair } from '../../apps/event-collector/acceptance/venue-repair-verification.ts';
import { VenueBundleResponseSchema } from '../../apps/event-collector/dist/maintenance/venue-contract.js';
import { canonical, digest } from '../../apps/event-collector/dist/maintenance/venue-data.js';
import { freezeVenueReplaySuite } from '../../apps/event-collector/dist/maintenance/venue-replay.js';
import { stageModelSuccessor } from './stage-agent-successor.mjs';

// Host-only. readCurrent authenticates the same ordinary incident against current main,
// issue and checkpoint authority each time. Never accept policy or controls from the queue.
export async function repairIncident({
  readCurrent,
  plan,
  pricing,
  store,
  journalStore,
  apiKey,
  compilerDirectory,
  repository,
  baseCommit,
  outputDirectory,
}) {
  const cold = (await readCurrent())?.verifier;
  const prior = cold?.corroboration;
  if (!prior || prior.native.requestAccept !== 'text/html' || cold.input.previous !== null)
    return { status: 'parked', reason: 'missing-evidence' };
  const { recipe, excerpt, controls, publicFixture, predecessorPromotionHash, version } = plan;
  const { bundle } = recipe.installed;
  const { native, outcome } = prior;
  // The earlier page corroborates inventory only. It is not the failed adapter's previous input.
  const derived = await deriveIndependentRepairExpectation(recipe, {
    prior: {
      report: prior.report,
      input: {
        runId: outcome.runId,
        sourceId: outcome.sourceId,
        scope: outcome.requestedScope,
        referenceTime: outcome.startedAt,
        previous: null,
        responses: [
          {
            url: native.finalUrl,
            requestedUrl: native.requestedUrl,
            status: native.status,
            representation: 'html',
            contentType: native.contentType,
            captureHash: native.sha256,
            attempts: native.attempts,
            fetchedAt: native.capturedAt,
            safePaginationHeaders: native.safePaginationHeaders,
            body: prior.body.toString('utf8'),
          },
        ],
      },
    },
    failed: {
      report: cold.report,
      input: {
        ...cold.input,
        responses: [{ ...cold.input.responses[0], body: cold.body.toString('utf8') }],
      },
    },
  });
  if (derived.status !== 'derived') return derived;
  assert.equal(canonical(derived.expectedFailure), canonical(cold.expectedFailure));
  assert.equal(digest(publicFixture.bytes), publicFixture.sha256);
  const bundleHash = await store.save(VenueBundleResponseSchema, bundle);
  assert.equal(bundleHash, recipe.bundleHash);
  const incidentId = 'cold-incident';
  await store.put(cold.body);
  const cases = [
    {
      id: incidentId,
      split: 'training',
      productionGroup: incidentId,
      inputHash: await store.put(canonical(cold.input)),
      expectation: derived.expectation,
    },
  ];
  for (const { id, split, productionGroup, input, expected } of controls) {
    assert.equal(input.responses.length, 1);
    cases.push({
      id,
      split,
      productionGroup,
      inputHash: await store.put(canonical(input)),
      expectation: {
        kind: 'value',
        value: {
          source: { ...expected, adapterVersion: bundle.registry.sources[0].adapterVersion },
          requests: [
            { url: input.responses[0].url, kind: 'page', representation: 'html', reason: null },
          ],
        },
      },
    });
  }
  const suiteHash = await freezeVenueReplaySuite(store, {
    schemaVersion: 1,
    kind: 'venue-graph-suite',
    bundleHash,
    cases,
  });
  // Only static reviewed bytes cross the model boundary. Repeated deliveries use the
  // same attempt ID, so the durable reservation gate cannot bill a second time.
  const approval = {
    incidentKey: cold.coldEvidenceHash,
    attempt: 1,
    suiteHash,
    pricing,
    reviewedBy: pricing.reviewedBy,
    validUntil: pricing.validUntil,
    publicEvidence: {
      disclosure: 'reviewed-public-only',
      diagnostic: recipe.failure,
      excerpt,
      incumbentParser: bundle.parser.code,
    },
  };
  const result = await runVerifiedGeneratedRepair({
    decision: 'parser-layout',
    incidentId,
    cold,
    store,
    journalStore,
    apiKey,
    compilerDirectory,
    approval,
    approvedHash: digest(canonical(approval)),
  });
  if (result.status !== 'verified-model-output') return { status: result.status };
  const current = (await readCurrent())?.verifier;
  if (
    !current ||
    current.coldEvidenceHash !== cold.coldEvidenceHash ||
    current.corroboration?.native.sha256 !== native.sha256 ||
    canonical(current.corroboration.report) !== canonical(prior.report)
  )
    return { status: 'parked', reason: 'superseded' };
  const staged = await stageModelSuccessor({
    store,
    cold: current,
    proof: result.proof,
    modelReceiptHash: result.modelReceiptHash,
    candidateParser: result.parser,
    approvedParserHash: digest(result.parser),
    compilerDirectory,
    repository,
    baseCommit,
    outputDirectory,
    predecessorPromotionHash,
    version,
    publicFixture,
  });
  return { status: 'staged', staged };
}
