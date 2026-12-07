import { gunzipSync } from 'node:zlib';
import {
  CollectionScopeSchema,
  InstantSchema,
  ProviderResultSchema,
  RunIdSchema,
} from '@raus-in-berlin/events';
import { z } from 'zod';
import { SourceRuntimePolicySchema } from '../sources/runtime-policy.js';
import type { createMaintenanceStore } from './candidates.js';
import { GraphRequestSchema, LEGACY_SAVED_GRAPH_CAPTURE_BYTES } from './isolation.js';
import { canonical, digest } from './venue-data.js';

const sha = z.string().regex(/^[a-f0-9]{64}$/);
const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
export const NativeReplayPinsSchema = z.strictObject({
  bundle: sha,
  inventory: sha,
  compilerDependencies: sha,
  compilerSources: sha,
});

const nativeUrl = (host: string) =>
  z
    .url()
    .max(2048)
    .refine((value) => {
      const url = new URL(value);
      return url.origin === 'https://' + host && !url.username && !url.password && !url.hash;
    });
const sidecarSchema = z
  .strictObject({
    requestedUrl: z.url().max(2048),
    finalUrl: z.url().max(2048),
    requestAccept: z.enum([
      'text/html',
      'application/json',
      'application/json,text/html,text/plain;q=0.9',
    ]),
    status: z
      .number()
      .int()
      .min(200)
      .max(299)
      .refine((status) => ![204, 205, 206].includes(status)),
    contentType: z.string().min(1).max(256),
    attempts: z.literal(1),
    safePaginationHeaders: z.partialRecord(
      z.enum(['link', 'x-wp-total', 'x-wp-totalpages']),
      z.string().max(4096),
    ),
    capturedAt: InstantSchema,
    sourceRuntime: SourceRuntimePolicySchema,
    runId: RunIdSchema,
    sha256: sha,
    bytes: z.number().int().min(1).max(LEGACY_SAVED_GRAPH_CAPTURE_BYTES),
  })
  .refine(
    (response) => response.requestedUrl === response.finalUrl,
    'Recorded driver requires a direct one-attempt response',
  );

const splits = ['training', 'held-out', 'changed-layout', 'previous-good'] as const;
const continuationSchema = z.strictObject({
  url: nativeUrl('privatclub-berlin.de'),
  method: z.literal('GET'),
  accept: z.literal('text/html'),
  credentials: z.literal('omit'),
  redirect: z.literal('manual'),
});
const pageOneSchema = z.strictObject({
  count: z.number().int().min(1).max(100),
  observationsHash: sha,
});
export const prefixReviewSchema = z.strictObject({
  continuation: continuationSchema,
  pageOne: pageOneSchema,
});
export const capturePinSchema = z.strictObject({ sidecarHash: sha, bodyHash: sha });
export const OriginalNativeGraphReviewSchema = z.strictObject({
  kind: z.literal('original-native-graph-review'),
  caseHash: sha,
  reviewedBy: z.string().trim().min(1).max(256),
  evidenceHashes: z.array(sha).min(1).max(8),
});

export const nativeCaseFields = {
  id,
  split: z.enum([...splits, 'reproduction']),
  productionGroup: id,
  origin: z.enum(['original', 'synthetic']),
  runId: RunIdSchema,
  referenceTime: InstantSchema,
  scope: CollectionScopeSchema,
  sourceStartedAt: InstantSchema,
  sourceFinishedAt: InstantSchema,
  providerFinishedAt: InstantSchema,
  expected: ProviderResultSchema,
};

export const NativeReplayCaseSchema = z
  .strictObject({
    ...nativeCaseFields,
    responses: z.array(capturePinSchema).min(1).max(2),
    prefix: prefixReviewSchema.optional(),
    incumbent: ProviderResultSchema.optional(),
    originalReviewHash: sha.optional(),
  })
  .superRefine((row, ctx) => {
    const source = row.expected.sources[0];
    const accept = row.split !== 'reproduction' && row.split !== 'changed-layout';
    if (
      row.expected.providerId !== 'provider:privatclub' ||
      row.expected.sources.length !== 1 ||
      source?.sourceId !== 'source:privatclub-programme' ||
      source.adapterVersion !== 'privatclub-programme-v1' ||
      row.expected.runId !== row.runId ||
      source.startedAt !== row.sourceStartedAt ||
      source.finishedAt !== row.sourceFinishedAt ||
      row.expected.startedAt !== row.sourceStartedAt ||
      row.expected.finishedAt !== row.providerFinishedAt ||
      canonical(row.expected.requestedScope) !== canonical(row.scope) ||
      canonical(source.requestedScope) !== canonical(row.scope) ||
      row.sourceFinishedAt !== row.providerFinishedAt ||
      source.requestCount !== row.responses.length ||
      row.expected.disposition !== (accept ? 'accepted' : 'quarantined') ||
      source.scopeComplete !== accept ||
      (!accept && !['partial', 'failed'].includes(source.status)) ||
      (row.prefix && (row.split !== 'reproduction' || row.responses.length !== 1)) ||
      (row.incumbent && (row.split !== 'training' || row.responses.length !== 2)) ||
      (row.originalReviewHash && row.origin !== 'original')
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'Expected complete provider outcome does not match the frozen case',
      });
    }
  });

export const NativeReplayCasesSchema = z
  .array(NativeReplayCaseSchema)
  .min(5)
  .max(9)
  .superRefine((cases, ctx) => {
    const reproduce = cases.filter((row) => row.split === 'reproduction');
    if (
      reproduce.length !== 1 ||
      splits.some((split) => !cases.some((row) => row.split === split)) ||
      new Set(cases.map((row) => row.id)).size !== cases.length ||
      new Set(cases.map((row) => row.productionGroup)).size !== cases.length ||
      new Set(cases.map((row) => row.runId)).size !== cases.length ||
      new Set(cases.flatMap((row) => row.responses.map((response) => response.bodyHash))).size !==
        cases.reduce((sum, row) => sum + row.responses.length, 0)
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'Require exact reproduction and independently disjoint candidate replay splits',
      });
    }
  });

type Store = ReturnType<typeof createMaintenanceStore>;
type BlobStore = Pick<Store, 'blob'>;

export type NativeControlProfile = {
  providerDirectory: string;
  sourceId: string;
  adapterVersion: string;
  host: string;
  maxRequests: number;
  responseBytes: number;
  graphBytes: number;
};

export const NativeControlCaseSchema = z.strictObject({
  ...nativeCaseFields,
  split: z.enum(['reproduction', 'previous-good']),
  origin: z.literal('original'),
  responses: z.array(capturePinSchema).min(1).max(33),
  receiptHash: sha,
  reportHash: sha,
  compressedReportHash: sha.optional(),
});

export async function loadNativeControlFixture(
  store: BlobStore,
  raw: unknown,
  profile: NativeControlProfile,
) {
  const row = NativeControlCaseSchema.parse(raw);
  const { receiptHash, reportHash, compressedReportHash, ...fixture } = row;
  assertNativeProfileOutcome(row, profile, row.split === 'previous-good');
  const receipt = await store.blob(receiptHash);
  const reportBytes = await store.blob(compressedReportHash ?? reportHash);
  const report = compressedReportHash
    ? gunzipSync(reportBytes, { maxOutputLength: 64 * 1024 * 1024 })
    : reportBytes;
  if (
    digest(receipt) !== receiptHash ||
    digest(report) !== reportHash ||
    (compressedReportHash && digest(reportBytes) !== compressedReportHash)
  ) {
    throw new Error('Native control provenance drift');
  }
  const { collection, sourceRuntime } = JSON.parse(report.toString('utf8'));
  const original = collection.results.filter(
    (result: { providerId: string }) => result.providerId === row.expected.providerId,
  );
  if (
    collection.startedAt !== row.referenceTime ||
    collection.runId !== row.runId ||
    original.length !== 1 ||
    canonical(ProviderResultSchema.parse(original[0])) !== canonical(row.expected)
  ) {
    throw new Error('Native control does not match the original report');
  }
  return loadNativeReplayFixture(
    store,
    fixture,
    SourceRuntimePolicySchema.parse(sourceRuntime),
    'provider-result',
    profile,
  );
}

export function assertNativeProfileOutcome(
  row: NativeCase,
  profile: NativeControlProfile,
  accepted: boolean,
) {
  const [source] = row.expected.sources;
  const clock = [
    row.referenceTime,
    row.sourceStartedAt,
    row.sourceFinishedAt,
    row.providerFinishedAt,
  ].map(Date.parse);
  if (
    !source ||
    row.expected.sources.length !== 1 ||
    row.expected.providerId !== 'provider:' + profile.providerDirectory ||
    source.sourceId !== profile.sourceId ||
    source.adapterVersion !== profile.adapterVersion ||
    row.expected.runId !== row.runId ||
    source.runId !== row.runId ||
    row.expected.startedAt !== row.sourceStartedAt ||
    source.startedAt !== row.sourceStartedAt ||
    source.finishedAt !== row.sourceFinishedAt ||
    row.expected.finishedAt !== row.providerFinishedAt ||
    clock.some((time, index) => index > 0 && time < clock[index - 1]!) ||
    canonical(row.scope) !== canonical(source.requestedScope) ||
    canonical(row.scope) !== canonical(row.expected.requestedScope) ||
    row.responses.length > profile.maxRequests ||
    source.requestCount !== row.responses.length ||
    row.expected.disposition !== (accepted ? 'accepted' : 'quarantined') ||
    source.scopeComplete !== accepted ||
    (accepted ? source.status !== 'success' : !['partial', 'failed'].includes(source.status))
  ) {
    throw new Error('Native outcome does not match the reviewed profile and clocks');
  }
}

type NativeCase = z.infer<typeof NativeReplayCaseSchema>;
type Runtime = z.infer<typeof SourceRuntimePolicySchema>;

export async function loadNativeReplayFixture(
  store: BlobStore,
  row: NativeCase,
  expectedRuntime?: Runtime,
  mode: 'provider-result' | 'failed-prefix' = 'provider-result',
  profile?: NativeControlProfile,
) {
  const host = nativeUrl(profile?.host ?? 'privatclub-berlin.de');
  const perResponse = profile?.responseBytes ?? LEGACY_SAVED_GRAPH_CAPTURE_BYTES;
  let total = 0;
  let previous = -Infinity;
  let runtime = expectedRuntime && canonical(expectedRuntime);
  const responses = [];
  for (const pin of row.responses) {
    const [metadata, body] = await Promise.all([
      store.blob(pin.sidecarHash),
      store.blob(pin.bodyHash),
    ]);
    total += body.length;
    if (
      metadata.length > 8192 ||
      body.length > perResponse ||
      (profile && total > profile.graphBytes)
    ) {
      throw new Error('Native replay response exceeds bounds');
    }
    const sidecar = sidecarSchema.parse(
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(metadata)),
    );
    const timestamp = Date.parse(sidecar.capturedAt);
    const runtimeKey = canonical(sidecar.sourceRuntime);
    if (
      !host.safeParse(sidecar.requestedUrl).success ||
      !host.safeParse(sidecar.finalUrl).success ||
      (profile &&
        (new URL(sidecar.requestedUrl).href !== sidecar.requestedUrl ||
          sidecar.requestAccept !== 'text/html' ||
          digest(metadata) !== pin.sidecarHash ||
          digest(body) !== pin.bodyHash ||
          row.responses.length > sidecar.sourceRuntime.maxRequests)) ||
      sidecar.runId !== row.runId ||
      sidecar.bytes !== body.length ||
      sidecar.sha256 !== pin.bodyHash ||
      timestamp < previous ||
      (runtime && runtime !== runtimeKey)
    ) {
      throw new Error('Recorded response does not match the native replay run, clock or runtime');
    }
    previous = timestamp;
    runtime = runtimeKey;
    responses.push({ sidecar, sidecarHash: pin.sidecarHash, body: body.toString('base64') });
  }
  const source = row.expected.sources[0]!;
  const visits = source.partitions.flatMap((partition) => partition.visitedUrls);
  const captures = new Map(responses.map(({ sidecar }) => [sidecar.requestedUrl, sidecar.sha256]));
  const evidence = [
    ...source.scopeEvidence,
    ...source.diagnostics.flatMap((item) => item.evidence),
    ...source.partitions.flatMap((partition) => [
      ...partition.terminationEvidence,
      ...partition.emptyEvidence,
      ...partition.warnings.flatMap((item) => item.evidence),
    ]),
    ...source.observations.flatMap((item) => item.evidence),
  ];
  if (
    captures.size !== responses.length ||
    new Set(captures.values()).size !== responses.length ||
    canonical(visits) !== canonical([...captures.keys()]) ||
    evidence.some(
      (item) =>
        item.runId !== row.runId ||
        (profile && item.sourceId !== profile.sourceId) ||
        captures.get(item.url) !== item.captureHash,
    )
  ) {
    throw new Error('Ordered native graph is not closed by the expected coverage visits');
  }
  const {
    id,
    expected: _expected,
    prefix: _prefix,
    incumbent: _incumbent,
    originalReviewHash: _review,
    responses: _pins,
    ...input
  } = row;
  const body = JSON.stringify({
    ...input,
    responses,
    ...(mode === 'failed-prefix' ? { mode } : {}),
  });
  const code = "export {parse} from './legacy-baseline.cjs';";
  return GraphRequestSchema.parse({
    schemaVersion: 1,
    artifact: { language: 'javascript-module', code, sha256: digest(code) },
    fixtures: [{ id, body, sha256: digest(body) }],
  });
}

// The same ordered plan drives execution and retry verification. Oracles remain on the host.
export async function planNativeReplay(
  store: Store,
  rawCases: NativeCase[],
  { origin, failureCode }: { origin: 'model-output' | 'synthetic'; failureCode: string },
) {
  const cases = NativeReplayCasesSchema.parse(rawCases);
  const reproduction = cases.find((row) => row.split === 'reproduction')!;
  if (
    !reproduction.prefix ||
    cases.some((row) => row.split === 'training' && !row.incumbent) ||
    (origin === 'model-output' &&
      cases.some((row) => row.origin !== 'original' || !row.originalReviewHash))
  ) {
    throw new Error(
      'Native replay requires an independently reviewed prefix and complete training and comparison gates',
    );
  }
  const reviewHashes = new Set<string>();
  for (const row of cases) {
    const { originalReviewHash, ...reviewedCase } = row;
    if (!originalReviewHash) continue;
    const review = await store.load(originalReviewHash, OriginalNativeGraphReviewSchema);
    if (
      review.caseHash !== digest(canonical(reviewedCase)) ||
      review.evidenceHashes.some(
        (hash) =>
          reviewHashes.has(hash) ||
          cases.some((item) =>
            item.responses.some((pin) => hash === pin.bodyHash || hash === pin.sidecarHash),
          ),
      )
    ) {
      throw new Error('Original graph review drift or overlapping acquisition evidence');
    }
    for (const hash of review.evidenceHashes) {
      await store.blob(hash);
      reviewHashes.add(hash);
    }
  }
  const plan = [];
  for (const [index, row] of cases.entries()) {
    const request = await loadNativeReplayFixture(store, row);
    const expectedHash = digest(canonical(row.expected));
    const [first, second] = JSON.parse(request.fixtures[0]!.body).responses.map(
      (response: { sidecar: z.infer<typeof sidecarSchema> }) => response.sidecar,
    );
    if (row.incumbent) {
      const failed = NativeReplayCaseSchema.parse({
        ...row,
        id: 'training-incumbent-' + index,
        split: 'reproduction',
        incumbent: undefined,
        responses: row.responses.slice(0, 1),
        expected: row.incumbent,
      });
      assertFailureFamily(failed, first, failureCode);
      if (
        second?.requestedUrl !== reproduction.prefix.continuation.url ||
        second.requestAccept !== reproduction.prefix.continuation.accept
      ) {
        throw new Error('Training must close the independently reviewed continuation');
      }
      const trainingRequest = await loadNativeReplayFixture(store, failed);
      plan.push({
        bundle: 'incumbent' as const,
        request: trainingRequest,
        expectedHash: digest(canonical(failed.expected)),
      });
    }
    const incumbent = row.split === 'reproduction' || row.split === 'previous-good';
    plan.push({
      bundle: incumbent ? ('incumbent' as const) : ('candidate' as const),
      request,
      expectedHash,
    });
    if (row === reproduction) {
      assertFailureFamily(row, first, failureCode);
      const { continuation, pageOne } = reproduction.prefix;
      if (first.requestedUrl === continuation.url || first.sourceRuntime.maxRequests < 2) {
        throw new Error('Saved prefix cannot reach the reviewed continuation');
      }
      const prefixRequest = await loadNativeReplayFixture(
        store,
        { ...row, id: 'failed-prefix-' + index },
        undefined,
        'failed-prefix',
      );
      const expected = {
        kind: 'native-failed-prefix',
        runId: row.runId,
        served: row.responses,
        continuation,
        pageOne,
      };
      plan.push({
        bundle: 'candidate' as const,
        request: prefixRequest,
        expectedHash: digest(canonical(expected)),
      });
    }
    if (row.split === 'previous-good')
      plan.push({
        bundle: 'candidate' as const,
        request: {
          ...request,
          fixtures: [{ ...request.fixtures[0]!, id: 'previous-good-candidate-' + index }],
        },
        expectedHash,
      });
  }
  if (new Set(plan.map((row) => row.request.fixtures[0]!.id)).size !== plan.length) {
    throw new Error('Duplicate native replay fixture identifiers');
  }
  return plan;
}

export function assertFailureFamily(
  row: Pick<NativeCase, 'expected'>,
  first: Pick<z.infer<typeof sidecarSchema>, 'sha256'>,
  code: string,
) {
  const source = row.expected.sources[0]!;
  const partition = source.partitions[0];
  const allowedConsequences = new Set([
    'failed',
    'transport-policy',
    'scope-unproven',
    'required-room-missing',
    'unexplained-empty',
    'programme-page-closure-incomplete',
  ]);
  const witnessed = source.diagnostics.filter((item) => item.code === code);
  if (
    source.status !== 'partial' ||
    source.observations.length !== 0 ||
    source.scopeEvidence.length !== 0 ||
    row.expected.acceptedPartitions.length !== 0 ||
    source.partitions.length !== 1 ||
    partition?.termination !== 'failed' ||
    partition.complete ||
    partition.terminationEvidence.length !== 0 ||
    witnessed.length !== 1 ||
    witnessed[0]!.evidence.length !== 1 ||
    witnessed[0]!.evidence[0]!.locator !== 'rejected-programme-fields' ||
    witnessed[0]!.evidence[0]!.captureHash !== first.sha256 ||
    source.diagnostics.some(
      (item) =>
        item.code !== code && (!allowedConsequences.has(item.code) || item.evidence.length > 0),
    )
  ) {
    throw new Error('Incumbent did not witness the same first-response parser failure family');
  }
}

export async function nativeReplayCaseBindings(
  store: Store,
  cases: NativeCase[],
  options: Parameters<typeof planNativeReplay>[2],
) {
  return (await planNativeReplay(store, cases, options)).map(({ request, expectedHash }) => {
    const fixture = request.fixtures[0]!;
    return { id: fixture.id, fixtureHash: fixture.sha256, expectedHash, actualHash: expectedHash };
  });
}
