import { z } from 'zod';
import { LEGACY_SAVED_GRAPH_CAPTURE_BYTES } from './isolation.js';
import type { MaintenanceStore } from './candidates.js';
import {
  assertFailureFamily,
  assertNativeProfileOutcome,
  capturePinSchema,
  loadNativeControlFixture,
  loadNativeReplayFixture,
  nativeCaseFields,
  NativeControlCaseSchema,
  NativeReplayPinsSchema,
  OriginalNativeGraphReviewSchema,
  prefixReviewSchema,
} from './recorded-native-replay.js';
import { canonical, digest } from './venue-data.js';

export const PRIVATCLUB_PREFIX_DRIVER = 'privatclub-native-prefix-v1';
export const PRIVATCLUB_PREVIOUS_COMMIT = 'acae4793b0139be2c0f135b332dc230985f47382';
export const PRIVATCLUB_PREFIX_PROFILE = {
  providerDirectory: 'privatclub',
  sourceId: 'source:privatclub-programme',
  adapterVersion: 'privatclub-programme-v1',
  host: 'privatclub-berlin.de',
  maxRequests: 2,
  responseBytes: LEGACY_SAVED_GRAPH_CAPTURE_BYTES,
  graphBytes: 2 * LEGACY_SAVED_GRAPH_CAPTURE_BYTES,
};

const sha = capturePinSchema.shape.bodyHash;
const archive = NativeControlCaseSchema.extend({ responses: z.tuple([capturePinSchema]) });
const previous = NativeControlCaseSchema.extend({
  split: z.literal('previous-good'),
  responses: z.tuple([capturePinSchema, capturePinSchema]),
});
const roleEvidence = {
  ...nativeCaseFields,
  responses: z.tuple([capturePinSchema, capturePinSchema]),
};
export const PrivatclubPrefixCasesSchema = z.strictObject({
  reproduction: archive.extend({ split: z.literal('reproduction') }),
  prefix: prefixReviewSchema,
  previousGood: previous,
  previousGoodPins: NativeReplayPinsSchema,
  heldOut: z.strictObject({
    ...roleEvidence,
    split: z.literal('held-out'),
    originalReviewHash: sha.optional(),
  }),
  syntheticLayout: z.strictObject({
    ...roleEvidence,
    split: z.literal('changed-layout'),
    origin: z.literal('synthetic'),
    responses: z.tuple([capturePinSchema]),
  }),
  trainingExcerpt: z
    .strictObject({
      startByte: z.number().int().min(0).max(LEGACY_SAVED_GRAPH_CAPTURE_BYTES),
      endByte: z.number().int().min(1).max(LEGACY_SAVED_GRAPH_CAPTURE_BYTES),
    })
    .refine(
      (range) => range.endByte > range.startByte && range.endByte - range.startByte <= 32_768,
    ),
});

type Store = Pick<MaintenanceStore, 'load' | 'blob'>;
type Request = Awaited<ReturnType<typeof loadNativeReplayFixture>>;
const root = 'https://privatclub-berlin.de/';
const profile = PRIVATCLUB_PREFIX_PROFILE;

function validateGraph(request: Request) {
  const { responses } = JSON.parse(request.fixtures[0]!.body);
  if (
    responses[0].sidecar.requestedUrl !== root ||
    responses.some(
      ({ sidecar }: { sidecar: { status: number; contentType: string } }) =>
        sidecar.status !== 200 || !/^text\/html(?:\s*;|$)/i.test(sidecar.contentType),
    )
  ) {
    throw new Error('Privatclub prefix profile requires direct HTML programme responses');
  }
}

function rename(request: Request, id: string): Request {
  return { ...request, fixtures: [{ ...request.fixtures[0]!, id }] };
}

export async function planPrivatclubPrefixReplay(
  store: Store,
  raw: unknown,
  { origin, failureCode }: { origin: 'model-output' | 'synthetic'; failureCode: string },
) {
  const cases = PrivatclubPrefixCasesSchema.parse(raw);
  const { reproduction, prefix, previousGood, heldOut, syntheticLayout } = cases;
  const rows = [reproduction, previousGood, heldOut, syntheticLayout];
  if (rows.some((row) => row.sourceFinishedAt !== row.providerFinishedAt)) {
    throw new Error('Privatclub saved graph requires the shared source and provider finish clock');
  }
  const pins = rows.flatMap((row) =>
    row.responses.flatMap((pin) => [pin.bodyHash, pin.sidecarHash]),
  );
  for (const key of ['id', 'runId', 'productionGroup'] as const) {
    if (new Set(rows.map((row) => row[key])).size !== rows.length)
      throw new Error('Privatclub role graphs must be disjoint');
  }
  if (
    new Set(pins).size !== pins.length ||
    reproduction.reportHash === previousGood.reportHash ||
    reproduction.receiptHash === previousGood.receiptHash
  ) {
    throw new Error('Privatclub role graphs must be disjoint');
  }
  const { originalReviewHash, ...heldFixture } = heldOut;
  if (
    (origin === 'model-output' || heldOut.origin === 'original') &&
    (heldOut.origin !== 'original' || !originalReviewHash)
  ) {
    throw new Error('Privatclub requires independently reviewed original held-out evidence');
  }
  if (
    origin === 'model-output' &&
    (failureCode !== 'unknown-selected-status' ||
      !reproduction.referenceTime.startsWith('2026-11-24T') ||
      !previousGood.referenceTime.startsWith('2026-11-19T') ||
      previousGood.expected.sources[0]?.observations.length !== 112)
  ) {
    throw new Error(
      'Privatclub requires the authenticated November failure and previous-good archive',
    );
  }
  if (originalReviewHash) {
    const review = await store.load(originalReviewHash, OriginalNativeGraphReviewSchema);
    const hashes = [originalReviewHash, ...review.evidenceHashes];
    const reserved = new Set([
      ...pins,
      ...[reproduction, previousGood].flatMap((row) => [
        row.receiptHash,
        row.reportHash,
        row.compressedReportHash,
      ]),
    ]);
    if (
      review.caseHash !== digest(canonical(heldFixture)) ||
      new Set(hashes).size !== hashes.length ||
      hashes.some((hash) => reserved.has(hash))
    )
      throw new Error('Privatclub original review drift or overlap');
    for (const hash of review.evidenceHashes) await store.blob(hash);
  }

  const [failedRequest, previousRequest, heldRequest, layoutRequest] = await Promise.all([
    loadNativeControlFixture(store, reproduction, profile),
    loadNativeControlFixture(store, previousGood, profile),
    loadNativeReplayFixture(store, heldFixture, undefined, 'provider-result', profile),
    loadNativeReplayFixture(store, syntheticLayout, undefined, 'provider-result', profile),
  ]);
  for (const request of [failedRequest, previousRequest, heldRequest, layoutRequest])
    validateGraph(request);
  for (const row of rows) {
    const source = row.expected.sources[0]!;
    const captures = new Set(row.responses.map((response) => response.bodyHash));
    const refs = [
      ...row.expected.reasons.flatMap((reason) => reason.evidence),
      ...source.observations.flatMap((item) =>
        item.facts.notices.flatMap((notice) => notice.evidence),
      ),
    ];
    if (
      refs.some(
        (ref) =>
          ref.runId !== row.runId ||
          ref.sourceId !== profile.sourceId ||
          !captures.has(ref.captureHash),
      )
    ) {
      throw new Error('Privatclub outcome evidence does not belong to its replay graph');
    }
  }
  const [first] = JSON.parse(failedRequest.fixtures[0]!.body).responses;
  assertFailureFamily(reproduction, first.sidecar, failureCode);
  if (prefix.continuation.url === root || first.sidecar.sourceRuntime.maxRequests < 2) {
    throw new Error('Saved prefix cannot reach the reviewed continuation');
  }
  for (const row of [previousGood, heldOut]) {
    assertNativeProfileOutcome(row, profile, true);
    if (!row.expected.acceptedPartitions.length || !row.expected.sources[0]!.observations.length) {
      throw new Error('Privatclub positive role requires complete nonempty acceptance');
    }
  }
  assertNativeProfileOutcome(syntheticLayout, profile, false);
  const layout = syntheticLayout.expected.sources[0]!;
  if (
    syntheticLayout.expected.acceptedPartitions.length ||
    layout.observations.length ||
    layout.scopeEvidence.length ||
    layout.partitions.length !== 1 ||
    layout.partitions.some(
      (partition) =>
        partition.complete ||
        partition.termination !== 'failed' ||
        partition.terminationEvidence.length ||
        partition.emptyEvidence.length,
    )
  ) {
    throw new Error('Synthetic layout control must fail closed');
  }

  const failed = failedRequest.fixtures[0]!;
  const prefixBody = JSON.stringify({ ...JSON.parse(failed.body), mode: 'failed-prefix' });
  const prefixRequest = {
    ...failedRequest,
    fixtures: [{ id: 'privatclub-candidate-prefix', body: prefixBody, sha256: digest(prefixBody) }],
  };
  const plan = [
    {
      bundle: 'incumbent',
      request: failedRequest,
      expectedHash: digest(canonical(reproduction.expected)),
    },
    {
      bundle: 'candidate',
      request: prefixRequest,
      expectedHash: digest(
        canonical({
          kind: 'native-failed-prefix',
          runId: reproduction.runId,
          served: reproduction.responses,
          ...prefix,
        }),
      ),
    },
    {
      bundle: 'archived-previous',
      request: previousRequest,
      expectedHash: digest(canonical(previousGood.expected)),
    },
    {
      bundle: 'candidate',
      request: rename(previousRequest, 'privatclub-candidate-previous'),
      expectedHash: digest(canonical(previousGood.expected)),
    },
    {
      bundle: 'candidate',
      request: heldRequest,
      expectedHash: digest(canonical(heldOut.expected)),
    },
    {
      bundle: 'candidate',
      request: layoutRequest,
      expectedHash: digest(canonical(syntheticLayout.expected)),
    },
  ] as const;
  if (new Set(plan.map((step) => step.request.fixtures[0]!.id)).size !== plan.length) {
    throw new Error('Duplicate Privatclub replay fixture identifiers');
  }
  return plan;
}

export async function privatclubPrefixCaseBindings(
  store: Store,
  cases: unknown,
  options: Parameters<typeof planPrivatclubPrefixReplay>[2],
) {
  return (await planPrivatclubPrefixReplay(store, cases, options)).map(
    ({ request, expectedHash }) => {
      const fixture = request.fixtures[0]!;
      return {
        id: fixture.id,
        fixtureHash: fixture.sha256,
        expectedHash,
        actualHash: expectedHash,
      };
    },
  );
}

export function privatclubPrefixWorkerTask(
  body: Buffer,
  range: { startByte: number; endByte: number },
  sourceFiles: { path: string; source: string }[],
) {
  if (range.endByte > body.length)
    throw new Error('Privatclub training excerpt is outside the original capture');
  const originalHtmlExcerpt = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
    body.subarray(range.startByte, range.endByte),
  );
  return canonical({
    task: 'Investigate the archived Privatclub parser failure and propose a narrow repair. The original acquisition stopped on page one. Preserve native discovery and fail closed when the programme cannot be proven.',
    originalHtmlExcerpt,
    sourceFiles,
  });
}
