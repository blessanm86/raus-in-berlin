import assert from 'node:assert/strict';
import { SourceOutcomeSchema } from '@raus-in-berlin/events';
import { canonical, digest, type MaintenanceStore } from '../dist/maintenance/candidates.js';
import {
  dispatchGeneratedRepairAuthor,
  GeneratedRepairApprovalSchema,
  simulateGeneratedRepairAuthor,
} from '../dist/maintenance/generated-repair-author.js';
import {
  ReplayGraphManifestSchema,
  ReplayInputSchema,
  VenueBundleResponseSchema,
  VenueReplaySuiteSchema,
  type VenueBundle,
} from '../dist/maintenance/venue-contract.js';
import {
  freezeVenueReplaySuite,
  replayVenueBundle,
  VenueReplayReportSchema,
} from '../dist/maintenance/venue-replay.js';
import {
  createGeneratedAdapter,
  generatedVenueRegistry,
} from '../dist/maintenance/venue-runtime.js';
import { replayCases, ReplayOutcomeMismatch } from './venue-acceptance.ts';

async function reproduceVenueFailure(
  store: MaintenanceStore,
  {
    suiteHash,
    incidentId,
    expectedFailure,
    coldEvidenceHash,
  }: {
    suiteHash: string;
    incidentId: string;
    expectedFailure: unknown;
    /** From the trusted cold handoff, never from the author or the suite expectation. */
    coldEvidenceHash?: string;
  },
) {
  const suite = await store.load(suiteHash, VenueReplaySuiteSchema);
  assert.equal(
    await freezeVenueReplaySuite(store, suite),
    suiteHash,
    'Suite reconstruction mismatch',
  );
  const baseline = await store.load(suite.bundleHash, VenueBundleResponseSchema);
  assert.equal(baseline.registry.sources.length, 1, 'Installed replay requires one source');
  const installed = (bundle: VenueBundle) => ({
    adapter: createGeneratedAdapter(bundle),
    registry: generatedVenueRegistry(bundle),
  });
  const installedBaseline = installed(baseline);
  const incident = suite.cases.find(({ id }) => id === incidentId);
  assert(
    incident?.split === 'training' &&
      incident.expectation.value.source.status === 'success' &&
      incident.expectation.value.source.observations.length > 0,
    'The author-visible incident must be training with independently expected recovered facts',
  );
  const failure = SourceOutcomeSchema.parse(expectedFailure);
  assert.equal(
    failure.adapterVersion,
    installedBaseline.registry.sources[0]!.adapterVersion,
    'Expected baseline failure must match the effective installed adapter version',
  );
  const diagnostic = failure.diagnostics[0];
  const loadInput = async (inputHash: string) => {
    const raw: unknown = JSON.parse((await store.blob(inputHash)).toString());
    const manifest = ReplayGraphManifestSchema.safeParse(raw);
    if (!manifest.success) return ReplayInputSchema.parse(raw);
    const { responses, ...context } = manifest.data;
    return ReplayInputSchema.parse({
      ...context,
      responses: await Promise.all(
        responses.map(async (r) => ({ ...r, body: (await store.blob(r.captureHash)).toString() })),
      ),
    });
  };
  const input = await loadInput(incident.inputHash);
  assert(
    input.previous === null || input.previous.adapterVersion === failure.adapterVersion,
    'Incident prior must match the effective installed adapter version',
  );
  assert(
    failure.status !== 'success' &&
      failure.sourceId === input.sourceId &&
      failure.runId === input.runId &&
      canonical(failure.requestedScope) === canonical(input.scope) &&
      input.responses.every(({ status }) => status === 200) &&
      diagnostic &&
      diagnostic.evidence.some((e) =>
        input.responses.some((r) => r.captureHash === e.captureHash && r.url === e.url),
      ),
    'Expected baseline failure must identify its first diagnostic on the frozen successful responses',
  );
  if (coldEvidenceHash !== undefined) {
    const manifest = ReplayGraphManifestSchema.parse(
      JSON.parse((await store.blob(incident.inputHash)).toString()),
    );
    assert.equal(
      digest(canonical({ input: manifest, expectedFailure: failure })),
      coldEvidenceHash,
      'Recorded clock must be bound to the cold graph and failure',
    );
    assert(
      manifest.responses.length === 1 &&
        manifest.referenceTime === failure.startedAt &&
        manifest.responses.every(
          ({ fetchedAt }) =>
            fetchedAt &&
            Date.parse(failure.startedAt) <= Date.parse(fetchedAt) &&
            Date.parse(fetchedAt) <= Date.parse(failure.finishedAt),
        ),
      'Recorded cold capture falls outside the source clock',
    );
  }
  try {
    await replayCases(
      installedBaseline,
      [{ id: incident.id, input, expected: failure }],
      coldEvidenceHash === undefined ? undefined : failure.finishedAt,
    );
  } catch (error) {
    throw Error(
      error instanceof ReplayOutcomeMismatch
        ? 'Baseline did not reproduce the expected failure'
        : 'Baseline replay could not run against the frozen graph',
      { cause: error },
    );
  }
  return { suite, baseline, incident, input, failure, diagnostic, installed, loadInput };
}

/** The host supplies the frozen suite bound to the trusted installed bundle and an independent
 * failed outcome for its incident. Only candidateParser comes from the author. */
export async function verifyVenueRepair(
  store: MaintenanceStore,
  options: Parameters<typeof reproduceVenueFailure>[1] & {
    candidateParser: string;
    compilerDirectory: string;
  },
) {
  return verifyRepairCandidate(store, options, await reproduceVenueFailure(store, options));
}

async function verifyRepairCandidate(
  store: MaintenanceStore,
  {
    suiteHash,
    incidentId,
    coldEvidenceHash,
    candidateParser,
    compilerDirectory,
  }: Parameters<typeof verifyVenueRepair>[1],
  {
    suite,
    baseline,
    incident,
    input,
    failure,
    diagnostic,
    installed,
    loadInput,
  }: Awaited<ReturnType<typeof reproduceVenueFailure>>,
) {
  const candidate = VenueBundleResponseSchema.parse({
    ...baseline,
    parser: { ...baseline.parser, code: candidateParser },
  });
  const candidateBundleHash = await store.save(VenueBundleResponseSchema, candidate);
  // The installed runtime translates its proven prior to the authored source version.
  // Mirror that translation only for isolated replay, retaining the pinned incident input
  // for the installed baseline and candidate comparisons.
  let cases = suite.cases;
  if (input.previous) {
    const manifest = JSON.parse((await store.blob(incident.inputHash)).toString());
    const inputHash = await store.put(
      canonical({
        ...manifest,
        previous: {
          ...input.previous,
          adapterVersion: baseline.registry.sources[0]!.adapterVersion,
        },
      }),
    );
    cases = cases.map((row) => (row === incident ? { ...row, inputHash } : row));
  }
  const candidateSuiteHash = await freezeVenueReplaySuite(store, {
    ...suite,
    cases,
    bundleHash: candidateBundleHash,
  });
  const replayHash = await replayVenueBundle(store, {
    bundleHash: candidateBundleHash,
    suiteHash: candidateSuiteHash,
    compilerDirectory,
    hosted: true,
  });
  const report = await store.load(replayHash, VenueReplayReportSchema);
  if (report.outcome !== 'passed') {
    const failed = report.results.filter(({ passed }) => !passed);
    throw Error(
      `Candidate graph replay ${report.outcome}: ${failed.map(({ id }) => id).join(', ') || 'isolation or compilation did not pass'} (report ${replayHash})`,
      { cause: { replayHash, outcome: report.outcome, failed } },
    );
  }
  const adapter = installed(candidate);
  for (const row of suite.cases)
    await replayCases(adapter, [
      { id: row.id, input: await loadInput(row.inputHash), expected: row.expectation.value.source },
    ]);

  return {
    baselineBundleHash: suite.bundleHash,
    suiteHash,
    incidentId,
    baselineDiagnostic: diagnostic.code,
    expectedFailureHash: digest(canonical(failure)),
    ...(coldEvidenceHash !== undefined && { coldEvidenceHash }),
    candidateBundleHash,
    candidateSuiteHash,
    replayHash,
    installedCases: suite.cases.length,
  };
}

/** Operator only. Supply `cold` from a fresh, authenticated readIncidentHandoff, an
 * independently frozen suite, and a separately pinned approval of only the public evidence.
 * This issues an opaque private receipt after verification. It has no staging or install path. */
export async function runVerifiedGeneratedRepair(
  options: Omit<Parameters<typeof dispatchGeneratedRepairAuthor>[0], 'format'> &
    (
      | { decision: 'healthy' }
      | {
          decision: 'parser-layout';
          incidentId: string;
          cold: {
            input: unknown;
            expectedFailure: unknown;
            coldEvidenceHash: string;
            body: Uint8Array;
          };
        }
    ),
) {
  if (options.decision === 'healthy') return { status: 'skipped' } as const;
  assert(
    options.decision === 'parser-layout',
    'Only a parser-layout incident qualifies for repair',
  );
  const { store, cold, incidentId, compilerDirectory } = options;
  const approval = GeneratedRepairApprovalSchema.parse(options.approval);
  assert.equal(digest(canonical(approval)), options.approvedHash, 'Repair approval mismatch');
  const input = ReplayGraphManifestSchema.parse(cold.input);
  const failure = SourceOutcomeSchema.parse(cold.expectedFailure);
  const { coldEvidenceHash } = cold;
  assert(
    coldEvidenceHash === digest(canonical({ input, expectedFailure: failure })) &&
      approval.incidentKey === coldEvidenceHash,
    'Repair approval must bind the authenticated cold evidence',
  );
  const { suiteHash } = approval;
  const suite = await store.load(suiteHash, VenueReplaySuiteSchema);
  assert.equal(
    suite.cases.find(({ id }) => id === incidentId)?.inputHash,
    digest(canonical(input)),
    'Frozen incident differs from the authenticated graph',
  );
  assert(
    input.responses.length === 1 && input.responses[0]!.captureHash === digest(cold.body),
    'Cold response bytes differ from the authenticated graph',
  );
  await store.put(cold.body);
  const context = {
    suiteHash,
    incidentId,
    expectedFailure: failure,
    coldEvidenceHash,
    compilerDirectory,
  };
  const reproduced = await reproduceVenueFailure(store, context);
  assert(
    approval.publicEvidence.incumbentParser === reproduced.baseline.parser.code &&
      approval.publicEvidence.diagnostic === reproduced.diagnostic.code,
    'Public evidence must describe the installed parser and recorded failure',
  );
  const author = await dispatchGeneratedRepairAuthor({
    ...options,
    approval,
    format: reproduced.baseline.format,
  });
  if (author.status !== 'candidate') return author;
  const { parser, evidence } = author;
  let proof;
  try {
    proof = await verifyRepairCandidate(store, { ...context, candidateParser: parser }, reproduced);
  } catch (error) {
    return { status: 'verification-failed', evidence, error } as const;
  }
  const modelReceiptHash = await store.put(
    canonical({
      ...evidence,
      origin: 'model-output',
      productionEligible: true,
    }),
  );
  return { status: 'verified-model-output', parser, proof, modelReceiptHash } as const;
}

/** Compose the synthetic author with independent saved-input verification. Neither
 * verifier input nor private expectations are model input, and nothing is staged. */
export async function simulateVerifiedGeneratedRepair(
  options: Parameters<typeof simulateGeneratedRepairAuthor>[0] & {
    verifier?: Omit<Parameters<typeof verifyVenueRepair>[1], 'candidateParser'>;
  },
) {
  if (options.decision === 'healthy') return { status: 'skipped' } as const;
  const approval = GeneratedRepairApprovalSchema.parse(options.approval);
  const verifier = options.verifier;
  assert(
    verifier && approval.suiteHash === verifier.suiteHash,
    'Approval must bind the verifier suite',
  );
  const suite = await options.store.load(verifier.suiteHash, VenueReplaySuiteSchema);
  const baseline = await options.store.load(suite.bundleHash, VenueBundleResponseSchema);
  const failure = SourceOutcomeSchema.parse(verifier.expectedFailure);
  assert(
    baseline.registry.sources.length === 1 &&
      failure.status !== 'success' &&
      approval.publicEvidence.incumbentParser === baseline.parser.code &&
      approval.publicEvidence.diagnostic === failure.diagnostics[0]?.code,
    'Public evidence must describe the installed parser and recorded failure',
  );
  const author = await simulateGeneratedRepairAuthor({ ...options, approval });
  if (author.status !== 'candidate') return author;
  const proof = await verifyVenueRepair(options.store, {
    ...verifier,
    expectedFailure: failure,
    candidateParser: author.parser,
  });
  return {
    status: 'verified-synthetic',
    parser: author.parser,
    receipt: author.receipt,
    proof,
  } as const;
}
