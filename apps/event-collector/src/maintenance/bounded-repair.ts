import { randomUUID } from 'node:crypto';
import { link, mkdir, open, readFile, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import {
  CollectionScopeSchema,
  InstantSchema,
  ProviderIdSchema,
  SourceIdSchema,
  RunIdSchema,
} from '@raus-in-berlin/events';
import { DetailedReportSchema } from '../collector/report.js';
import { RunSummarySchema, summarizeRun } from '../storage/master.js';
import { SourceRuntimePolicySchema } from '../sources/runtime-policy.js';
import { SourceTransport } from '../sources/transport.js';
import { collect, type CollectServices } from '../collector/collect.js';
import { BudgetDenied } from '../models/budget.js';
import { createMaintenanceStore, InvestigationSchema } from './candidates.js';
import { dispatchLegacyRepair } from './legacy-worker-dispatch.js';
import { LEGACY_BASELINE_CAPTURE_BYTES } from './isolation.js';
import {
  LegacyReplacementBaselineSchema,
  readLegacyBlob,
  verifyLegacyGitBaseline,
} from './legacy-replacement.js';
import {
  LegacyWorkerApprovalSchema,
  prepareLegacyWorkerAttempt,
  type LegacyRepairIteration,
} from './legacy-worker-receipt.js';
import {
  loadNativeReplayFixture,
  NativeReplayCasesSchema,
  NativeReplayPinsSchema,
  planNativeReplay,
} from './recorded-native-replay.js';
import {
  COLUMBIA_NATIVE_DRIVER,
  COLUMBIA_NATIVE_PROFILE,
  ColumbiaNativeCasesSchema,
  ColumbiaNativePinsSchema,
  loadColumbiaArchive,
  planColumbiaNativeReplay,
} from './columbia-native-replay.js';
import {
  PRIVATCLUB_PREFIX_DRIVER,
  PrivatclubPrefixCasesSchema,
  planPrivatclubPrefixReplay,
  privatclubPrefixWorkerTask,
} from './privatclub-prefix-replay.js';
import { loadReplayReport } from './replay-report.js';
import { canonical, digest } from './venue-data.js';

export { MAX_FAILURE_REPORT_BYTES } from './replay-report.js';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const commit = z.string().regex(/^[a-f0-9]{40}$/);
const label = z.string().min(1).max(256);
const retryLimits = SourceRuntimePolicySchema.extend({
  maxRequests: z.number().int().min(1).max(1000),
  runTimeoutMs: z.number().int().min(1).max(300_000),
});
export const FailureRepairApprovalSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    kind: z.literal('failure-repair'),
    reviewedBy: label,
    authorityRunHash: hash,
    reportHash: hash,
    compressedReportHash: hash.optional(),
    investigationHash: hash,
    attributionHash: hash.optional(),
    replayCasesHash: hash,
    dossierHash: hash.optional(),
    replayDriver: z.enum([
      'gretchen-recorded-v1',
      'privatclub-native-v1',
      PRIVATCLUB_PREFIX_DRIVER,
      COLUMBIA_NATIVE_DRIVER,
    ]),
    nativeReplayPins: z.union([NativeReplayPinsSchema, ColumbiaNativePinsSchema]).optional(),
    runId: RunIdSchema,
    providerId: ProviderIdSchema,
    sourceId: SourceIdSchema,
    originCodeCommit: commit,
    adapterVersion: label,
    failureCode: label,
    maxCandidates: z.literal(1),
    maxDispatchAttempts: z.number().int().min(1).max(3),
    maxConcurrency: z.literal(1),
    retryCeiling: retryLimits,
    worker: LegacyWorkerApprovalSchema,
  })
  .refine(
    (value) =>
      (value.worker.origin === 'synthetic' || !value.dossierHash) &&
      (value.maxDispatchAttempts === 1 || !!value.dossierHash),
    'Iterated repair requires an offline dossier approval',
  )
  .refine((value) => {
    if (value.replayDriver === 'gretchen-recorded-v1') return !value.nativeReplayPins;
    return (
      !!value.nativeReplayPins &&
      'gitFiles' in value.nativeReplayPins === (value.replayDriver === COLUMBIA_NATIVE_DRIVER)
    );
  }, 'Native replay requires the exact driver runtime and compiler pins');

const repairDossier = z.object({
  schemaVersion: z.literal(1),
  key: hash,
  runId: RunIdSchema,
  providerId: ProviderIdSchema,
  disposition: z.literal('quarantined'),
  diagnostics: z.json(),
  sources: z
    .array(
      z.object({
        sourceId: SourceIdSchema,
        adapterVersion: label,
        scope: CollectionScopeSchema,
        diagnostics: z.json(),
        captures: z
          .array(
            z.object({
              failing: z.object({
                captureHash: hash,
                runId: RunIdSchema,
                status: z.string(),
                url: z.string().max(2048),
                excerpt: z.string().max(257).nullable(),
                locator: z.string().max(257),
                htmlContext: z
                  .array(z.object({ hint: z.string(), html: z.string() }))
                  .max(4)
                  .default([]),
                bodyPreview: z.string().nullable().default(null),
              }),
            }),
          )
          .max(2),
      }),
    )
    .max(16),
});

const splits = ['training', 'held-out', 'changed-layout', 'previous-good'] as const;
export const FailureReplayCasesSchema = z
  .array(
    z.strictObject({
      id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/),
      split: z.enum(splits),
      productionGroup: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/),
      bodyHash: hash,
      referenceTime: InstantSchema,
      scope: CollectionScopeSchema,
      expected: z.record(z.string(), z.json()),
    }),
  )
  .min(4)
  .max(8)
  .refine(
    (cases) =>
      splits.every((split) => cases.some((row) => row.split === split)) &&
      new Set(cases.map((row) => row.id)).size === cases.length &&
      new Set(cases.map((row) => row.bodyHash)).size === cases.length &&
      !cases.some(
        (row) =>
          row.split === 'held-out' &&
          cases.some(
            (other) => other.split === 'training' && other.productionGroup === row.productionGroup,
          ),
      ) &&
      cases.every(
        (row) =>
          row.expected.captureHash === row.bodyHash &&
          Array.isArray(row.expected.observationFacts) &&
          ((row.expected.disposition === 'accepted' && row.expected.scopeComplete === true) ||
            (row.split === 'changed-layout' &&
              row.expected.disposition === 'quarantined' &&
              row.expected.scopeComplete === false &&
              row.expected.health === 'degraded' &&
              row.expected.sourceStatus === 'partial' &&
              row.expected.acceptedPartitions === 0 &&
              Array.isArray(row.expected.ids) &&
              row.expected.ids.length === 0 &&
              row.expected.observationFacts.length === 0 &&
              Array.isArray(row.expected.partitionComplete) &&
              row.expected.partitionComplete.length === 1 &&
              row.expected.partitionComplete[0] === false &&
              Array.isArray(row.expected.evidenceHashes) &&
              row.expected.evidenceHashes.length === 0 &&
              canonical(row.expected.diagnostics) ===
                canonical([
                  'failed',
                  'transport-policy',
                  'scope-unproven',
                  'required-room-missing',
                  'unexplained-empty',
                  'programme-footer-cardinality',
                ]))),
      ),
    'Require full independent expectations for all four replay splits',
  );

export const FailureAttributionSchema = z.strictObject({
  schemaVersion: z.literal(1),
  reportHash: hash,
  reviewedBy: label,
  // Legacy reports retain the review count but do not serialize review members.
  identityReviews: z
    .array(
      z.strictObject({
        observations: z
          .array(z.strictObject({ id: label, sourceId: SourceIdSchema }))
          .min(2)
          .max(32),
      }),
    )
    .max(256),
});

export function recordedRepairFixture(
  row: z.infer<typeof FailureReplayCasesSchema>[number],
  html: string,
) {
  const url = 'https://www.gretchen-club.de/';
  const requests = [{ url, accept: 'text/html', credentials: 'omit', redirect: 'manual' }];
  if (
    row.expected.providerId !== 'provider:gretchen' ||
    row.expected.requestCount !== 1 ||
    !row.expected.requests ||
    canonical(row.expected.requests) !== canonical(requests)
  ) {
    throw new Error('Frozen case is incompatible with the single-response replay driver');
  }
  const body = JSON.stringify({
    url,
    body: html,
    referenceTime: row.referenceTime,
    scope: row.scope,
    includeFacts: true,
  });
  if (Buffer.byteLength(body) > LEGACY_BASELINE_CAPTURE_BYTES)
    throw new Error('Encoded replay case exceeds driver bounds');
  return { id: row.id, body, sha256: digest(body) };
}

export const FailureRetryApprovalSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    kind: z.literal('failure-retry'),
    reviewedBy: label,
    repairApprovalHash: hash,
    providerId: ProviderIdSchema,
    attemptReceiptHash: hash,
    replayEvidenceHash: hash,
    reviewHash: hash,
    installationCommit: commit,
    acceptedMainCommit: commit,
    requestedAt: z.iso.datetime(),
    validUntil: z.iso.datetime(),
    limits: retryLimits,
    maxAttempts: z.literal(1),
  })
  .refine((value) => {
    const duration = Date.parse(value.validUntil) - Date.parse(value.requestedAt);
    return duration > 0 && duration <= 86_400_000;
  }, 'Invalid retry approval interval');

const parserCodes = new Set([
  'invalid-source-layout',
  'missing-selected-schema',
  'invalid-selected-schema',
  'programme-footer-cardinality',
  'programme-main-cardinality',
  'programme-dates-cardinality',
]);
const reviewedExtractorCodes = new Map<string, { code: string; closure?: string }>([
  ['source:gretchen-programme', { code: 'availability-context-conflict' }],
  [
    'source:privatclub-programme',
    { code: 'unknown-selected-status', closure: 'programme-page-closure-incomplete' },
  ],
  [
    'source:tempodrom-programme',
    { code: 'unsupported-reschedule-notice', closure: 'calendar-detail-closure-incomplete' },
  ],
  [
    'source:bi-nuu-programme',
    { code: 'unsupported-inventory-fields', closure: 'inventory-detail-closure-incomplete' },
  ],
  [
    'source:lido-programme',
    { code: 'missing-relocation-notice', closure: 'lido-required-graph-incomplete' },
  ],
  ['source:columbia-theater-programme', { code: 'unaudited-cancellation-notice' }],
]);
const parserConsequences = new Set([
  'failed',
  'scope-unproven',
  'required-room-missing',
  'unexplained-empty',
  'required-detail-failed',
]);

export function bindFailure(
  approval: z.infer<typeof FailureRepairApprovalSchema>,
  report: z.infer<typeof DetailedReportSchema>,
  authority: z.infer<typeof RunSummarySchema>,
  investigation: z.infer<typeof InvestigationSchema>,
  attribution?: z.infer<typeof FailureAttributionSchema>,
) {
  const provider = report.collection.results.find((row) => row.providerId === approval.providerId);
  const source = provider?.sources.find((row) => row.sourceId === approval.sourceId);
  const audited = reviewedExtractorCodes.get(approval.sourceId);
  const definition = authority.registry.providers.find((row) => row.id === approval.providerId);
  const targetSources = new Set<string>(definition?.sourceIds);
  const registeredSources = new Set<string>(authority.registry.sources.map((row) => row.id));
  const unrelated = (id: string) => registeredSources.has(id) && !targetSources.has(id);
  const unapprovedClassifications = new Set(
    report.classifications
      .filter(
        (row) =>
          row.status === 'pending' &&
          row.attemptIds.length === 0 &&
          row.diagnostics.some((item) => item.code === 'contract-unapproved'),
      )
      .map((row) => row.occurrenceId),
  );
  const reviewKeys = new Set(
    attribution?.identityReviews.map((row) =>
      canonical(row.observations.map((item) => item.id).sort()),
    ),
  );
  // This archived report retains only the count. The members remain unknown.
  // Only the checkout repair and isolated source retry may use this exception.
  const archivedPrivatclubReviewCount =
    !approval.attributionHash &&
    approval.replayDriver === PRIVATCLUB_PREFIX_DRIVER &&
    approval.reportHash === 'a415e6a949d43fe7a59d5ff1507809844067cba353b10ab1057a36b7c244573d' &&
    approval.runId === 'run:4f6cca0b-fad0-4b3f-885b-c80c99bd4b5a' &&
    approval.providerId === 'provider:privatclub' &&
    approval.sourceId === 'source:privatclub-programme' &&
    approval.adapterVersion === 'privatclub-programme-v1' &&
    approval.failureCode === 'unknown-selected-status' &&
    provider?.disposition === 'quarantined' &&
    provider.acceptedPartitions.length === 0 &&
    source &&
    !source.scopeComplete &&
    source.scopeEvidence.length === 0 &&
    source.observations.length === 0 &&
    source.partitions.every((partition) => !partition.complete) &&
    report.quarantinedIdentities.length === 0 &&
    report.summary.identityReviews === 2;
  const attributionValid = attribution
    ? attribution.reportHash === approval.reportHash &&
      attribution.identityReviews.length === report.summary.identityReviews &&
      reviewKeys.size === attribution.identityReviews.length &&
      attribution.identityReviews.every(
        (row) =>
          new Set(row.observations.map((item) => item.id)).size === row.observations.length &&
          row.observations.every((item) => unrelated(item.sourceId)),
      )
    : report.summary.identityReviews === 0 || archivedPrivatclubReviewCount;
  if (
    !report.committed ||
    report.commitOutcome !== 'committed' ||
    report.collection.runId !== approval.runId ||
    canonical(summarizeRun(report.collection)) !== canonical(authority) ||
    !report.summary.requestedProviders.includes(approval.providerId) ||
    report.summary.accountingPending ||
    !attributionValid ||
    report.quarantinedIdentities.some((row) => !unrelated(row.identity.sourceId)) ||
    report.diagnostics.some(
      (row) =>
        row.code !== 'contract-unapproved' ||
        row.providerId !== undefined ||
        !row.occurrenceId ||
        !unapprovedClassifications.has(row.occurrenceId),
    ) ||
    provider?.disposition !== 'quarantined' ||
    provider.reasons.some(
      (reason) => !['source-not-accepted', 'required-room-missing'].includes(reason.code),
    ) ||
    !source ||
    source.adapterVersion !== approval.adapterVersion ||
    !['partial', 'failed'].includes(source.status) ||
    provider.sources.some((row) => row !== source && row.status !== 'success') ||
    !(parserCodes.has(approval.failureCode) || audited?.code === approval.failureCode) ||
    investigation.originatingRunId !== approval.runId ||
    investigation.sourceId !== approval.sourceId ||
    !['parser-layout', 'source-schema'].includes(investigation.cause)
  ) {
    throw new Error('Failure does not qualify for parser repair');
  }
  const captures = new Set(
    source.diagnostics
      .filter((row) => row.code === approval.failureCode)
      .flatMap((row) => row.evidence.map((item) => item.captureHash)),
  );
  if (
    !captures.size ||
    investigation.evidenceHashes.some((value) => !captures.has(value)) ||
    source.diagnostics.some(
      (row) =>
        row.code !== approval.failureCode &&
        !parserConsequences.has(row.code) &&
        !(audited?.code === approval.failureCode && row.code === audited.closure) &&
        !(row.code === 'transport-policy' && row.evidence.length === 0),
    ) ||
    source.partitions.some((part) => ['request-cap', 'time-cap', 'loop'].includes(part.termination))
  ) {
    throw new Error('Failure evidence is missing or includes another cause');
  }
  return [...captures];
}

/** Publish a durable one-use claim before any external side effect. Incomplete claims stay fenced. */
async function claim(directory: string, namespace: string, key: string, value: unknown) {
  const path = join(directory, 'claims');
  await mkdir(path, { recursive: true, mode: 0o700 });
  const authority = resolve(directory);
  const root = authority.split('/.local/event-collector/maintenance/')[0];
  if (!root || authority === root) throw new Error('Expected an ignored maintenance authority');
  for (let current = authority; ; current = dirname(current)) {
    const parent = await open(current, 'r');
    try {
      await parent.sync();
    } finally {
      await parent.close();
    }
    if (current === root) break;
  }
  const temporary = join(path, '.' + randomUUID());
  const target = join(path, namespace + '-' + digest(key) + '.json');
  try {
    const file = await open(temporary, 'wx', 0o600);
    try {
      await file.writeFile(canonical(value));
      await file.sync();
    } finally {
      await file.close();
    }
    await link(temporary, target);
    const dir = await open(path, 'r');
    try {
      await dir.sync();
    } finally {
      await dir.close();
    }
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function loadFailureRepair(
  directory: string,
  approvalHash: string,
  rawBaseline: unknown,
) {
  const store = createMaintenanceStore(join(directory, 'evidence'));
  const approval = await store.load(approvalHash, FailureRepairApprovalSchema);
  // Incumbent control profiles do not establish an independent candidate protocol.
  const columbia = approval.replayDriver === COLUMBIA_NATIVE_DRIVER;
  const privatclubPrefix = approval.replayDriver === PRIVATCLUB_PREFIX_DRIVER;
  if (
    (privatclubPrefix && approval.providerId !== 'provider:privatclub') ||
    ['provider:lido', 'provider:bi-nuu'].includes(approval.providerId) ||
    columbia !== (approval.providerId === 'provider:columbia-theater')
  ) {
    throw new Error('Independent candidate replay capability unavailable for this native profile');
  }
  if (
    canonical(approval.worker.failureContext ?? null) !==
    canonical({
      reportHash: approval.reportHash,
      authorityRunHash: approval.authorityRunHash,
      investigationHash: approval.investigationHash,
    })
  )
    throw new Error('Worker prompt is not bound to this failure');
  const { baseline } = prepareLegacyWorkerAttempt(approval.worker, rawBaseline);
  const [report, run, investigation, attribution] = await Promise.all([
    loadReplayReport(store, approval),
    store.load(approval.authorityRunHash, RunSummarySchema),
    store.load(approval.investigationHash, InvestigationSchema),
    approval.attributionHash
      ? store.load(approval.attributionHash, FailureAttributionSchema)
      : undefined,
  ]);
  const captures = bindFailure(approval, report, run, investigation, attribution);
  const failedProvider = report.collection.results.find(
    (row) => row.providerId === approval.providerId,
  );
  let replayCases: z.infer<typeof FailureReplayCasesSchema> = [];
  let nativeCases: z.infer<typeof NativeReplayCasesSchema> = [];
  let columbiaCases: z.infer<typeof ColumbiaNativeCasesSchema> | undefined;
  let privatclubPrefixCases: z.infer<typeof PrivatclubPrefixCasesSchema> | undefined;
  if (privatclubPrefix) {
    privatclubPrefixCases = await store.load(approval.replayCasesHash, PrivatclubPrefixCasesSchema);
    const { reproduction } = privatclubPrefixCases;
    if (
      digest(canonical(privatclubPrefixCases)) !== approval.replayCasesHash ||
      reproduction.reportHash !== approval.reportHash ||
      reproduction.referenceTime !== report.collection.startedAt ||
      canonical(reproduction.expected) !== canonical(failedProvider) ||
      canonical(captures) !== canonical(reproduction.responses.map((pin) => pin.bodyHash))
    ) {
      throw new Error('Privatclub prefix replay requires the exact original quarantined failure');
    }
    await planPrivatclubPrefixReplay(store, privatclubPrefixCases, {
      origin: approval.worker.origin,
      failureCode: approval.failureCode,
    });
  } else if (columbia) {
    columbiaCases = await store.load(approval.replayCasesHash, ColumbiaNativeCasesSchema);
    const { row } = await loadColumbiaArchive(store, 'reproduction');
    if (
      digest(canonical(columbiaCases)) !== approval.replayCasesHash ||
      approval.sourceId !== COLUMBIA_NATIVE_PROFILE.sourceId ||
      approval.adapterVersion !== COLUMBIA_NATIVE_PROFILE.adapterVersion ||
      approval.failureCode !== 'unaudited-cancellation-notice' ||
      row.reportHash !== approval.reportHash ||
      row.referenceTime !== report.collection.startedAt ||
      canonical(row.expected) !== canonical(failedProvider) ||
      canonical(captures) !== canonical(row.responses.map((pin) => pin.bodyHash))
    ) {
      throw new Error('Columbia replay requires the exact original quarantined failure');
    }
    await planColumbiaNativeReplay(store, columbiaCases, approval.worker.origin);
  } else if (approval.replayDriver === 'privatclub-native-v1') {
    nativeCases = await store.load(approval.replayCasesHash, NativeReplayCasesSchema);
    const reproduction = nativeCases.find((row) => row.split === 'reproduction')!;
    if (
      digest(canonical(nativeCases)) !== approval.replayCasesHash ||
      reproduction.origin !== 'original' ||
      reproduction.referenceTime !== report.collection.startedAt ||
      canonical(reproduction.expected) !== canonical(failedProvider) ||
      captures.some((value) => !reproduction.responses.some((row) => row.bodyHash === value))
    ) {
      throw new Error(
        'Native replay requires the original failure and independently retained candidate graphs',
      );
    }
    await loadNativeReplayFixture(store, reproduction, report.sourceRuntime);
    await planNativeReplay(store, nativeCases, {
      origin: approval.worker.origin,
      failureCode: approval.failureCode,
    });
  } else {
    replayCases = await store.load(approval.replayCasesHash, FailureReplayCasesSchema);
    const failedScope = failedProvider?.requestedScope;
    if (
      digest(canonical(replayCases)) !== approval.replayCasesHash ||
      replayCases.some((row) => row.expected.providerId !== approval.providerId) ||
      investigation.evidenceHashes.some(
        (value) =>
          !replayCases.some(
            (row) =>
              row.split === 'training' &&
              row.bodyHash === value &&
              row.referenceTime === report.collection.startedAt &&
              canonical(row.scope) === canonical(failedScope),
          ),
      )
    )
      throw new Error('Frozen replay must include the exact failed captures and run scope');
    await Promise.all(
      [...new Set([...captures, ...replayCases.map((row) => row.bodyHash)])].map(async (value) => {
        const body = await store.blob(value);
        if (body.length === 0 || body.length > LEGACY_BASELINE_CAPTURE_BYTES)
          throw new Error('Failure replay capture exceeds bounds');
        new TextDecoder('utf-8', { fatal: true }).decode(body);
      }),
    );
  }
  const definition = baseline.dependencies.find(
    (file) =>
      file.path ===
      'apps/event-collector/src/venues/' + baseline.providerDirectory + '/definition.ts',
  );
  const provider = run.registry.providers.find((row) => row.id === baseline.providerId);
  if (
    !definition ||
    !provider ||
    baseline.commit !== approval.originCodeCommit ||
    baseline.providerId !== approval.providerId ||
    canonical([...baseline.sourceIds].sort()) !== canonical([...provider.sourceIds].sort()) ||
    !baseline.sourceIds.includes(approval.sourceId)
  )
    throw new Error('Wrong accepted provider baseline');
  // Stable across alternate reports, edits to the approval, and re-issued worker IDs.
  const failureKey = canonical([
    approval.runId,
    approval.providerId,
    approval.sourceId,
    approval.adapterVersion,
  ]);
  return {
    store,
    approval,
    baseline,
    definition,
    provider,
    failureKey,
    captures,
    replayCases,
    nativeCases,
    columbiaCases,
    privatclubPrefixCases,
  };
}

type DispatchResult = Awaited<ReturnType<typeof dispatchLegacyRepair>>;
type SyntheticEvaluation =
  | { status: 'passed' }
  | { status: 'compile-error'; diagnostics: string }
  | {
      status: 'replay-mismatch';
      caseId: string;
      actual: Record<string, LegacyRepairIteration['dossier']>;
    };

export async function runFailureRepair(
  options: Omit<Parameters<typeof dispatchLegacyRepair>[0], 'approval' | 'approvalHash'> & {
    repairApprovalHash: string;
    verifyReplayCapability?: (
      failure: Awaited<ReturnType<typeof loadFailureRepair>>,
    ) => Promise<void>;
    evaluateSyntheticCandidate?: (
      candidate: Extract<DispatchResult, { status: 'recorded' }>,
    ) => Promise<SyntheticEvaluation>;
  },
): Promise<
  | (DispatchResult & { attempts?: DispatchResult[] })
  | { status: 'blocked'; reason: string; attempts: DispatchResult[] }
  | { status: 'parked'; reason: string }
> {
  const { evidenceDirectory: directory, repairApprovalHash, checkout } = options;
  const failure = await loadFailureRepair(directory, repairApprovalHash, options.baseline);
  const { store, approval, baseline, definition, failureKey, replayCases } = failure;
  verifyLegacyGitBaseline(checkout, baseline);
  if (
    digest(readLegacyBlob(checkout, definition.gitBlobSha)) !== baseline.registryHash ||
    approval.worker.origin !== (options.fetcher ? 'synthetic' : 'model-output') ||
    Date.now() < Date.parse(approval.worker.requestedAt) ||
    Date.now() >= Date.parse(approval.worker.validUntil)
  )
    throw new Error('Repair preflight refused');
  const native = approval.replayDriver !== 'gretchen-recorded-v1';
  if (native || approval.worker.origin === 'model-output' || options.verifyReplayCapability) {
    const provider = failure.columbiaCases
      ? 'columbia-theater'
      : native
        ? 'privatclub'
        : 'gretchen';
    if (
      !options.verifyReplayCapability ||
      baseline.providerDirectory !== provider ||
      baseline.providerId !== 'provider:' + provider ||
      baseline.sourceIds.join(',') !== 'source:' + provider + '-programme' ||
      approval.adapterVersion !== provider + '-programme-v1'
    )
      throw new Error('Qualified recorded replay driver unavailable');
    for (const row of replayCases) {
      const html = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
        await store.blob(row.bodyHash),
      );
      recordedRepairFixture(row, html);
    }
    if (failure.privatclubPrefixCases) {
      const { reproduction, trainingExcerpt } = failure.privatclubPrefixCases;
      const body = await store.blob(reproduction.responses[0].bodyHash);
      const providerPath = 'apps/event-collector/src/venues/privatclub/';
      const sourceFiles = [...baseline.targets, ...baseline.dependencies]
        .filter((file) => file.path.startsWith(providerPath))
        .sort((a, b) => a.path.localeCompare(b.path, 'en'))
        .map(({ path, gitBlobSha }) => ({
          path,
          source: readLegacyBlob(checkout, gitBlobSha),
        }));
      if (approval.worker.task !== privatclubPrefixWorkerTask(body, trainingExcerpt, sourceFiles)) {
        throw new Error(
          'Privatclub worker task must contain only the approved original excerpt and target files',
        );
      }
    }
    await options.verifyReplayCapability(failure);
    if (Date.now() >= Date.parse(approval.worker.validUntil))
      throw new Error('Repair approval expired during replay preflight');
  }
  let dossier: LegacyRepairIteration['dossier'] | undefined;
  if (approval.dossierHash) {
    // Offline only: the injected evaluator does not qualify native or paid candidate replay.
    if (native || !options.fetcher || !options.evaluateSyntheticCandidate)
      throw new Error('Offline repair evaluator unavailable');
    const bytes = await store.blob(approval.dossierHash).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return null;
    });
    if (!bytes)
      return { status: 'parked' as const, reason: 'request-fresh-authorized-scoped-collection' };
    if (bytes.length > 128 * 1024) throw new Error('Repair dossier exceeds byte bounds');
    const input = repairDossier.parse(
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
    );
    if (
      input.runId !== approval.runId ||
      input.providerId !== approval.providerId ||
      input.key !== digest(JSON.stringify([approval.runId, approval.providerId]))
    )
      throw new Error('Unrelated repair dossier');
    const source = input.sources.find(
      (row) => row.sourceId === approval.sourceId && row.adapterVersion === approval.adapterVersion,
    );
    const failing = source?.captures
      .map((row) => row.failing)
      .filter(
        (row) =>
          row.runId === approval.runId &&
          failure.captures.includes(row.captureHash) &&
          row.status === 'verified',
      );
    if (!source || !failing?.length)
      return { status: 'parked' as const, reason: 'request-fresh-authorized-scoped-collection' };
    dossier = {
      runId: input.runId,
      providerId: input.providerId,
      diagnostics: input.diagnostics,
      source: {
        sourceId: source.sourceId,
        adapterVersion: source.adapterVersion,
        scope: source.scope,
        diagnostics: source.diagnostics,
        failing,
      },
    };
  }
  const binding = { repairApprovalHash, failureKey };
  await claim(directory, 'authorization', approval.worker.authorizationId, binding);
  await claim(directory, 'failure', failureKey, binding);
  const dispatch = {
    ...options,
    baseline,
    approval: approval.worker,
    approvalHash: digest(canonical(approval.worker)),
  };
  const result =
    dossier === undefined ? await dispatchLegacyRepair(dispatch) : await iterate(dossier);
  await claim(directory, 'repair-result', failureKey, { ...binding, result });
  return result;

  async function iterate(
    dossier: LegacyRepairIteration['dossier'],
  ): Promise<
    { attempts: DispatchResult[] } & (DispatchResult | { status: 'blocked'; reason: string })
  > {
    const attempts: DispatchResult[] = [];
    let feedback: LegacyRepairIteration['feedback'];
    for (let number = 1; number <= approval.maxDispatchAttempts; number++) {
      let attempt: DispatchResult;
      try {
        attempt = await dispatchLegacyRepair(dispatch, {
          number,
          dossier,
          ...(feedback === undefined ? {} : { feedback }),
        });
      } catch (error) {
        if (!(error instanceof BudgetDenied)) throw error;
        return { status: 'blocked' as const, reason: 'repair-reservation-denied', attempts };
      }
      attempts.push(attempt);
      // No compiler/replay feedback or further requests on unknown accounting or a failed worker gate.
      if (attempt.status !== 'recorded') return { ...attempt, attempts };
      const check = await options.evaluateSyntheticCandidate!(attempt);
      if (check.status === 'passed') return { ...attempt, attempts };
      if (check.status === 'compile-error') feedback = check;
      else {
        const training = replayCases.find(
          (row) => row.split === 'training' && row.id === check.caseId,
        );
        // Failure on any blind control stops without disclosing its inputs or oracle.
        if (!training)
          return { status: 'blocked' as const, reason: 'non-training-replay-mismatch', attempts };
        const { expected } = training,
          { actual } = check;
        const differences = [...new Set([...Object.keys(expected), ...Object.keys(actual)])]
          .sort()
          .flatMap((field) => {
            const before = Object.hasOwn(expected, field) ? expected[field] : undefined;
            const after = Object.hasOwn(actual, field) ? actual[field] : undefined;
            return canonical(before) === canonical(after)
              ? []
              : [
                  {
                    field,
                    ...(before === undefined ? {} : { expected: before }),
                    ...(after === undefined ? {} : { actual: after }),
                  },
                ];
          });
        if (!differences.length) throw new Error('Replay reported a mismatch without differences');
        feedback = { status: check.status, caseId: check.caseId, differences };
      }
    }
    return { status: 'blocked' as const, reason: 'repair-attempt-limit', attempts };
  }
}

export async function requireRecordedRepair(
  directory: string,
  failureKey: string,
  approval: Pick<
    z.infer<typeof FailureRetryApprovalSchema>,
    'repairApprovalHash' | 'attemptReceiptHash'
  >,
) {
  const receipt = z
    .object({
      repairApprovalHash: hash,
      failureKey: z.literal(failureKey),
      result: z.object({
        status: z.literal('recorded'),
        attemptReceiptHash: hash,
        artifactHash: hash,
        approvalHash: hash,
        charge: z.literal('known'),
      }),
    })
    .parse(
      JSON.parse(
        await readFile(
          join(directory, 'claims', 'repair-result-' + digest(failureKey) + '.json'),
          'utf8',
        ),
      ),
    );
  if (
    receipt.repairApprovalHash !== approval.repairApprovalHash ||
    receipt.result.attemptReceiptHash !== approval.attemptReceiptHash
  )
    throw new Error('Unrelated repair receipt');
  return receipt.result;
}

export async function runFailureRetry<T>(options: {
  directory: string;
  failureKey: string;
  approval: z.infer<typeof FailureRetryApprovalSchema>;
  approvalHash: string;
  ceiling: z.infer<typeof retryLimits>;
  execute: (signal: AbortSignal) => Promise<T>;
}) {
  const { approval, directory, failureKey, approvalHash, ceiling } = options;
  const deadline = Date.parse(approval.validUntil);
  if (
    digest(canonical(approval)) !== approvalHash ||
    Date.now() < Date.parse(approval.requestedAt) ||
    deadline - Date.now() < approval.limits.runTimeoutMs ||
    approval.limits.maxRequests > ceiling.maxRequests ||
    approval.limits.runTimeoutMs > ceiling.runTimeoutMs
  )
    throw new Error('Retry exceeds approved bounds');
  const binding = { approvalHash, failureKey };
  await claim(directory, 'retry', failureKey, binding);
  if (deadline - Date.now() < approval.limits.runTimeoutMs)
    throw new Error('Retry window closed before dispatch');
  const result = await options.execute(AbortSignal.timeout(approval.limits.runTimeoutMs));
  await claim(directory, 'retry-result', failureKey, { ...binding, result });
  return result;
}

/** The retry runs through native collection and writes only isolated captures and evidence. */
export async function verifyRepairedProvider(options: {
  directory: string;
  registry: CollectServices['registry'];
  adapters: CollectServices['adapters'];
  approval: z.infer<typeof FailureRetryApprovalSchema>;
  signal: AbortSignal;
  fetcher?: typeof fetch;
}) {
  const { directory, registry, adapters, approval, signal } = options;
  const provider = registry.providers.find(
    (row) => row.id === approval.providerId && row.state === 'enabled',
  );
  const venue = registry.venues.find(
    (row) => row.id === provider?.venueId && row.state === 'enabled',
  );
  const adapter = adapters[approval.providerId];
  if (
    !provider ||
    !venue ||
    !adapter ||
    signal.aborted ||
    canonical(provider) !== canonical(adapter.definition)
  ) {
    throw new Error('The reviewed provider is not enabled in the accepted registry');
  }
  const path = join(directory, 'retries', digest(canonical(approval)));
  await mkdir(path, { recursive: true, mode: 0o700 });
  const clock = () => new Date().toISOString();
  const paths = {
    masterPath: join(path, 'unused-master.json'),
    reportDirectory: join(path, 'runs'),
    captureDirectory: join(path, 'captures'),
    ledgerDirectory: join(path, 'unused-ledgers'),
  };
  const hosts = [
    ...new Set(
      registry.sources
        .filter((source) => provider.sourceIds.includes(source.id))
        .flatMap((source) => source.allowedHosts),
    ),
  ];
  const result = await collect(
    {
      venueIds: [venue.id],
      dryRun: true,
      sourceMaxRequests: approval.limits.maxRequests,
      sourceRunTimeoutMs: approval.limits.runTimeoutMs,
    },
    {
      registry,
      adapters: { [provider.id]: adapter },
      paths,
      clock,
      signal,
      createRuntime: ({ runId, sourceRuntime }) => {
        const transport = new SourceTransport({
          runId,
          allowedHosts: hosts,
          captureRoot: paths.captureDirectory,
          ...sourceRuntime,
          ...(options.fetcher ? { fetch: options.fetcher } : {}),
        });
        return {
          clock,
          signal,
          transport: {
            get: (url, callerSignal, budget, representation) =>
              transport.get(
                url,
                callerSignal ? AbortSignal.any([signal, callerSignal]) : signal,
                budget,
                representation,
              ),
          },
        };
      },
    },
  );
  const [outcome] = result.collection?.results ?? [];
  const accepted =
    !signal.aborted &&
    result.collection?.results.length === 1 &&
    outcome?.providerId === provider.id &&
    outcome.disposition === 'accepted' &&
    !result.summary.identityReviews &&
    !result.summary.accountingPending &&
    !result.diagnostics.length &&
    !result.committed;
  const store = createMaintenanceStore(join(directory, 'evidence'));
  const collectionHash = result.collection ? await store.put(canonical(result.collection)) : null;
  return {
    status: accepted ? 'verified' : 'parked',
    collectionHash,
    runId: result.runId,
    providerId: provider.id,
    disposition: outcome?.disposition ?? null,
    diagnostics: result.diagnostics,
  };
}
