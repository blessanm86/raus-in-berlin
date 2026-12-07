import { ProviderResultSchema } from '@raus-in-berlin/events';
import { z } from 'zod';
import type { MaintenanceStore } from './candidates.js';
import {
  assertNativeProfileOutcome,
  capturePinSchema,
  loadNativeControlFixture,
  loadNativeReplayFixture,
  nativeCaseFields,
  NativeControlCaseSchema,
  NativeReplayPinsSchema,
  OriginalNativeGraphReviewSchema,
} from './recorded-native-replay.js';
import { canonical, digest } from './venue-data.js';

export const COLUMBIA_NATIVE_DRIVER = 'columbia-theater-native-v1';
export const COLUMBIA_NATIVE_PROFILE = {
  providerDirectory: 'columbia-theater',
  sourceId: 'source:columbia-theater-programme',
  adapterVersion: 'columbia-theater-programme-v1',
  host: 'columbia-theater.de',
  maxRequests: 1,
  responseBytes: 343130,
  graphBytes: 343130,
} as const;
export const ColumbiaNativePinsSchema = NativeReplayPinsSchema.extend({
  gitFiles: capturePinSchema.shape.bodyHash,
});

// The two archive case digests are the independently authenticated BLE-305 controls.
export const COLUMBIA_ARCHIVES = {
  reproduction: 'f1052e371bd8cd1d1501ccc3cb25f12f615217642b5019363aae981a1eb47d63',
  previousGood: 'a100a674a0eb1aadb1e370057a375eab63f6670f786700d6defc0aa251db96a0',
} as const;
const trainingOutcome = 'ad1e70540cf5a9dd6b4f4745561f5b21dd6f0783a9e3d2300a4712581d9e8fa9';

const roleCase = z.strictObject({
  ...nativeCaseFields,
  responses: z.tuple([capturePinSchema]),
  split: z.enum(['held-out', 'changed-layout']),
  originalReviewHash: capturePinSchema.shape.bodyHash.optional(),
});
export const ColumbiaNativeCasesSchema = z.strictObject({
  trainingOutcomeHash: z.literal(trainingOutcome),
  heldOut: roleCase.refine((row) => row.split === 'held-out'),
  changedLayout: roleCase.refine((row) => row.split === 'changed-layout'),
});

type Store = Pick<MaintenanceStore, 'load' | 'blob'>;
type Archive = z.infer<typeof NativeControlCaseSchema>;
const rootUrl = 'https://columbia-theater.de/';
type Request = Awaited<ReturnType<typeof loadNativeReplayFixture>>;
type PlanStep = {
  bundle: 'incumbent' | 'archived-previous' | 'candidate';
  request: Request;
  expectedHash: string;
  verifyRoleTransport: boolean;
};

function validateRootGraph(request: Request) {
  const fixture = JSON.parse(request.fixtures[0]!.body);
  const [{ sidecar }] = fixture.responses;
  if (
    fixture.responses.length !== 1 ||
    sidecar.requestedUrl !== rootUrl ||
    sidecar.status !== 200 ||
    !/^text\/html(?:\s*;|$)/i.test(sidecar.contentType)
  ) {
    throw new Error('Columbia replay requires one direct root HTML response');
  }
}

function validateOutcomeEvidence(row: Pick<Archive, 'expected' | 'responses' | 'runId'>) {
  const source = row.expected.sources[0]!;
  const evidence = [
    ...row.expected.reasons.flatMap((item) => item.evidence),
    ...source.observations.flatMap((item) =>
      item.facts.notices.flatMap((notice) => notice.evidence),
    ),
  ];
  if (
    evidence.some(
      (item) =>
        item.sourceId !== COLUMBIA_NATIVE_PROFILE.sourceId ||
        item.runId !== row.runId ||
        item.url !== rootUrl ||
        item.captureHash !== row.responses[0]?.bodyHash,
    )
  ) {
    throw new Error('Columbia outcome evidence does not belong to the original response');
  }
}

export async function loadColumbiaArchive(store: Store, split: 'reproduction' | 'previousGood') {
  const hash = COLUMBIA_ARCHIVES[split];
  const row = await store.load(hash, NativeControlCaseSchema);
  if (
    digest(canonical(row)) !== hash ||
    row.split !== (split === 'reproduction' ? 'reproduction' : 'previous-good')
  ) {
    throw new Error('Columbia original archive case drift');
  }
  const request = await loadNativeControlFixture(store, row, COLUMBIA_NATIVE_PROFILE);
  validateRootGraph(request);
  validateOutcomeEvidence(row);
  return { row, request };
}

function archiveObjects(row: Archive) {
  return [
    row.receiptHash,
    row.reportHash,
    ...(row.compressedReportHash ? [row.compressedReportHash] : []),
  ];
}

export async function planColumbiaNativeReplay(
  store: Store,
  rawCases: unknown,
  origin: 'model-output' | 'synthetic',
): Promise<PlanStep[]> {
  const cases = ColumbiaNativeCasesSchema.parse(rawCases);
  const [failed, previous, expected] = await Promise.all([
    loadColumbiaArchive(store, 'reproduction'),
    loadColumbiaArchive(store, 'previousGood'),
    store.load(cases.trainingOutcomeHash, ProviderResultSchema),
  ]);
  const {
    receiptHash: _receipt,
    reportHash: _report,
    compressedReportHash: _compressed,
    ...failedFixture
  } = failed.row;
  const training = { ...failedFixture, expected };
  if (
    digest(canonical(expected)) !== cases.trainingOutcomeHash ||
    expected.sources[0]?.observations.length !== 92
  ) {
    throw new Error('Columbia prospective training outcome drift');
  }
  assertNativeProfileOutcome(training, COLUMBIA_NATIVE_PROFILE, true);
  validateOutcomeEvidence(training);
  const trainingRequest = await loadNativeReplayFixture(
    store,
    training,
    undefined,
    'provider-result',
    COLUMBIA_NATIVE_PROFILE,
  );
  if (trainingRequest.fixtures[0]!.sha256 !== failed.request.fixtures[0]!.sha256) {
    throw new Error('Columbia training input differs from the quarantined original');
  }
  const roleCases = [cases.heldOut, cases.changedLayout];
  const allRows = [failed.row, previous.row, ...roleCases];
  if (
    new Set(allRows.map((row) => row.id)).size !== allRows.length ||
    new Set(allRows.map((row) => row.runId)).size !== allRows.length ||
    new Set(allRows.map((row) => row.productionGroup)).size !== allRows.length ||
    new Set(
      allRows.flatMap((row) => row.responses.flatMap((pin) => [pin.bodyHash, pin.sidecarHash])),
    ).size !==
      2 * allRows.length
  ) {
    throw new Error('Columbia role graphs must be independently disjoint');
  }
  const reserved = new Set([
    ...Object.values(COLUMBIA_ARCHIVES),
    cases.trainingOutcomeHash,
    ...archiveObjects(failed.row),
    ...archiveObjects(previous.row),
    ...allRows
      .flatMap((row) => [
        row.expected,
        ...row.responses.flatMap((pin) => [pin.bodyHash, pin.sidecarHash]),
      ])
      .map((value) => (typeof value === 'string' ? value : digest(canonical(value)))),
  ]);
  const plan: PlanStep[] = [];
  const add = (
    bundle: PlanStep['bundle'],
    request: Request,
    outcome: z.infer<typeof ProviderResultSchema>,
    verifyRoleTransport = false,
  ) =>
    plan.push({ bundle, request, expectedHash: digest(canonical(outcome)), verifyRoleTransport });
  add('incumbent', failed.request, failed.row.expected);
  add('candidate', rename(failed.request, 'columbia-training'), expected);
  for (const row of roleCases) {
    const { originalReviewHash, ...fixture } = row;
    if (
      (origin === 'model-output' || row.origin === 'original') &&
      (row.origin !== 'original' || !originalReviewHash)
    ) {
      throw new Error('Columbia requires reviewed original held-out and changed-layout evidence');
    }
    if (originalReviewHash) {
      const review = await store.load(originalReviewHash, OriginalNativeGraphReviewSchema);
      const hashes = [originalReviewHash, ...review.evidenceHashes];
      if (
        row.origin !== 'original' ||
        review.caseHash !== digest(canonical(fixture)) ||
        new Set(hashes).size !== hashes.length ||
        hashes.some((hash) => reserved.has(hash))
      ) {
        throw new Error('Columbia original role review drift or overlapping acquisition evidence');
      }
      for (const hash of review.evidenceHashes) await store.blob(hash);
      for (const hash of hashes) reserved.add(hash);
    }
    assertNativeProfileOutcome(row, COLUMBIA_NATIVE_PROFILE, row.split === 'held-out');
    const request = await loadNativeReplayFixture(
      store,
      fixture,
      undefined,
      'provider-result',
      COLUMBIA_NATIVE_PROFILE,
    );
    validateRootGraph(request);
    validateOutcomeEvidence(row);
    add('candidate', request, row.expected, true);
  }
  add('archived-previous', previous.request, previous.row.expected);
  add(
    'candidate',
    rename(previous.request, 'columbia-previous-good-candidate'),
    previous.row.expected,
  );
  if (new Set(plan.map((step) => step.request.fixtures[0]!.id)).size !== plan.length) {
    throw new Error('Duplicate Columbia replay fixture identifiers');
  }
  return plan;
}

function rename(request: Request, id: string): Request {
  return { ...request, fixtures: [{ ...request.fixtures[0]!, id }] };
}

export async function columbiaNativeCaseBindings(
  store: Store,
  cases: unknown,
  origin: 'model-output' | 'synthetic',
) {
  return (await planColumbiaNativeReplay(store, cases, origin)).map(({ request, expectedHash }) => {
    const fixture = request.fixtures[0]!;
    return { id: fixture.id, fixtureHash: fixture.sha256, expectedHash, actualHash: expectedHash };
  });
}
