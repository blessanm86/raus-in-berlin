import { z } from 'zod';
import {
  SchemaVersionSchema,
  SourceIdSchema,
  ProviderIdSchema,
  LocationIdSchema,
  RunIdSchema,
  InstantSchema,
  NonEmptyTextSchema,
  HttpUrlSchema,
  uniqueArray,
} from './primitives.js';
import { LocalDateSchema } from './time.js';
import { EvidenceRefSchema, SourceOccurrenceSchema } from './records.js';
import { ProviderRegistrySchema } from './providers.js';

const bounds = { from: LocalDateSchema.nullable(), to: LocalDateSchema.nullable() };
export const CollectionScopeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('all-published') }),
  z
    .strictObject({ kind: z.literal('date-bounded'), ...bounds })
    .refine(
      (s) =>
        (s.from !== null || s.to !== null) && (s.from === null || s.to === null || s.from <= s.to),
      'Provide at least one date bound in calendar order',
    ),
]);
export const DiagnosticSchema = z.strictObject({
  code: NonEmptyTextSchema,
  message: NonEmptyTextSchema,
  evidence: z.array(EvidenceRefSchema),
});
export const CoveragePartitionSchema = z
  .strictObject({
    id: NonEmptyTextSchema,
    scope: CollectionScopeSchema,
    locationIds: uniqueArray(LocationIdSchema),
    complete: z.boolean(),
    termination: z.enum([
      'source-end',
      'explicit-empty',
      'request-cap',
      'time-cap',
      'loop',
      'failed',
      'unknown',
    ]),
    terminationEvidence: z.array(EvidenceRefSchema),
    visitedUrls: uniqueArray(HttpUrlSchema),
    publishedDateExtrema: z.strictObject(bounds),
    recordCount: z.number().int().nonnegative(),
    duplicateCount: z.number().int().nonnegative(),
    detailFailureCount: z.number().int().nonnegative(),
    emptyEvidence: z.array(EvidenceRefSchema),
    warnings: z.array(DiagnosticSchema),
  })
  .superRefine((p, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
    if (
      p.publishedDateExtrema.from !== null &&
      p.publishedDateExtrema.to !== null &&
      p.publishedDateExtrema.from > p.publishedDateExtrema.to
    )
      fail('Published date extrema are reversed');
    if (
      p.complete &&
      (!['source-end', 'explicit-empty'].includes(p.termination) ||
        p.terminationEvidence.length === 0 ||
        p.visitedUrls.length === 0 ||
        p.detailFailureCount > 0)
    )
      fail('Complete coverage needs proven termination and no required-detail failures');
    if (p.complete && p.recordCount === 0 && p.emptyEvidence.length === 0)
      fail('Empty complete coverage requires affirmative source evidence');
  });
export const SourceOutcomeSchema = z
  .strictObject({
    schemaVersion: SchemaVersionSchema,
    sourceId: SourceIdSchema,
    adapterVersion: NonEmptyTextSchema,
    runId: RunIdSchema,
    startedAt: InstantSchema,
    finishedAt: InstantSchema,
    requestedScope: CollectionScopeSchema,
    status: z.enum(['success', 'partial', 'failed', 'blocked']),
    scopeComplete: z.boolean(),
    scopeEvidence: z.array(EvidenceRefSchema),
    requestCount: z.number().int().nonnegative(),
    partitions: z.array(CoveragePartitionSchema),
    observations: z.array(SourceOccurrenceSchema),
    diagnostics: z.array(DiagnosticSchema),
  })
  .superRefine((s, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
    if (Date.parse(s.startedAt) > Date.parse(s.finishedAt))
      fail('Source outcome timestamps reversed');
    if (new Set(s.partitions.map((p) => p.id)).size !== s.partitions.length)
      fail('Duplicate source partition');
    if (
      s.status === 'success' &&
      (!s.scopeComplete ||
        !s.scopeEvidence.length ||
        s.partitions.length === 0 ||
        s.partitions.some((p) => !p.complete))
    )
      fail('Source success requires complete coverage');
    if (s.status !== 'success' && s.diagnostics.length === 0)
      fail('Incomplete source needs a diagnostic');
    if (
      new Set(s.observations.map((o) => o.id)).size !== s.observations.length ||
      new Set(s.observations.map((o) => o.identity.occurrenceKey)).size !== s.observations.length
    )
      fail('Duplicate source observation identity');
    if (s.observations.some((o) => o.identity.sourceId !== s.sourceId))
      fail('Observation belongs to another source');
    const refs = [
      ...s.scopeEvidence,
      ...s.partitions.flatMap((p) => [
        ...p.terminationEvidence,
        ...p.emptyEvidence,
        ...p.warnings.flatMap((w) => w.evidence),
      ]),
    ];
    refs.push(...s.diagnostics.flatMap((d) => d.evidence));
    if (refs.some((e) => e.sourceId !== s.sourceId || e.runId !== s.runId))
      fail('Outcome evidence must belong to its source/run');
  });
export const PartitionRefSchema = z.strictObject({
  sourceId: SourceIdSchema,
  partitionId: NonEmptyTextSchema,
});
export const ProviderResultSchema = z
  .strictObject({
    schemaVersion: SchemaVersionSchema,
    providerId: ProviderIdSchema,
    runId: RunIdSchema,
    requestedScope: CollectionScopeSchema,
    startedAt: InstantSchema,
    finishedAt: InstantSchema,
    disposition: z.enum(['accepted', 'partial', 'quarantined', 'blocked']),
    health: z.enum(['healthy', 'degraded', 'failed', 'blocked']),
    sources: z.array(SourceOutcomeSchema),
    acceptedPartitions: uniqueArray(PartitionRefSchema),
    reasons: z.array(DiagnosticSchema),
  })
  .superRefine((p, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
    if (Date.parse(p.startedAt) > Date.parse(p.finishedAt)) fail('Provider timestamps reversed');
    if (new Set(p.sources.map((s) => s.sourceId)).size !== p.sources.length)
      fail('Duplicate provider source outcome');
    if (p.sources.some((s) => s.runId !== p.runId)) fail('Source outcome belongs to another run');
    for (const ref of p.acceptedPartitions) {
      const source = p.sources.find((s) => s.sourceId === ref.sourceId);
      const partition = source?.partitions.find((part) => part.id === ref.partitionId);
      if (source && ['failed', 'blocked'].includes(source.status))
        fail('Failed/blocked source cannot promote partitions');
      if (!partition?.complete) fail('Only existing complete partitions can be accepted');
    }
    if (p.disposition === 'accepted') {
      if (
        !p.sources.length ||
        p.sources.some((s) => s.status !== 'success') ||
        p.acceptedPartitions.length !== p.sources.reduce((n, s) => n + s.partitions.length, 0) ||
        p.reasons.length ||
        p.health !== 'healthy'
      )
        fail('Whole-provider acceptance requires every source/partition to succeed');
    } else {
      if (!p.reasons.length || p.health === 'healthy')
        fail('Non-acceptance requires reasons and unhealthy state');
      if (['quarantined', 'blocked'].includes(p.disposition) && p.acceptedPartitions.length)
        fail('Quarantined/blocked results cannot promote candidate partitions');
      if (p.disposition === 'partial' && !p.acceptedPartitions.length)
        fail('Partial acceptance must identify its accepted partitions');
    }
  });

/** Compose definitions with results to validate required-source and per-provider routing. */
export const CollectionReportSchema = z
  .strictObject({
    schemaVersion: SchemaVersionSchema,
    runId: RunIdSchema,
    startedAt: InstantSchema,
    finishedAt: InstantSchema,
    registry: ProviderRegistrySchema,
    results: z.array(ProviderResultSchema),
  })
  .superRefine((r, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
    if (Date.parse(r.startedAt) > Date.parse(r.finishedAt)) fail('Run timestamps reversed');
    if (new Set(r.results.map((p) => p.providerId)).size !== r.results.length)
      fail('Duplicate provider result');
    for (const result of r.results) {
      const definition = r.registry.providers.find((p) => p.id === result.providerId);
      if (!definition) {
        fail('Unknown result provider');
        continue;
      }
      if (result.runId !== r.runId) fail('Provider result belongs to another run');
      if (definition.state !== 'enabled' && result.disposition !== 'blocked')
        fail('Disabled/blocked provider cannot collect');
      if (
        result.disposition === 'partial' &&
        definition.acceptanceUnit !== 'independent-partitions'
      )
        fail('Provider has not opted into independent partition acceptance');
      if (
        result.disposition === 'accepted' &&
        definition.sourceIds.some((id) => !result.sources.some((s) => s.sourceId === id))
      )
        fail('Required source missing from accepted provider');
      const acceptedLocations = new Set(
        result.sources.flatMap((s) =>
          s.partitions
            .filter((p) =>
              result.acceptedPartitions.some(
                (ref) => ref.sourceId === s.sourceId && ref.partitionId === p.id,
              ),
            )
            .flatMap((p) => p.locationIds),
        ),
      );
      if (
        result.disposition === 'accepted' &&
        definition.locationIds.some((id) => !acceptedLocations.has(id))
      )
        fail('Accepted coverage omits a required provider room');
      for (const source of result.sources) {
        const sourceDefinition = r.registry.sources.find((s) => s.id === source.sourceId);
        if (!definition.sourceIds.includes(source.sourceId) || !sourceDefinition) {
          fail('Undeclared provider source');
          continue;
        }
        if (source.adapterVersion !== sourceDefinition.adapterVersion)
          fail('Adapter version mismatch');
        if (JSON.stringify(source.requestedScope) !== JSON.stringify(result.requestedScope))
          fail('Source requested scope differs from provider scope');
        for (const partition of source.partitions)
          for (const id of partition.locationIds)
            if (
              !definition.locationIds.includes(id) ||
              !sourceDefinition.servedLocationIds.includes(id)
            )
              fail('Coverage belongs to another provider/source room');
        for (const observation of source.observations)
          for (const id of observation.facts.locationIds)
            if (!sourceDefinition.servedLocationIds.includes(id))
              fail('Observation location outside declared source scope');
      }
    }
  });
export type CollectionScope = z.infer<typeof CollectionScopeSchema>;
export type Diagnostic = z.infer<typeof DiagnosticSchema>;
export type CoveragePartition = z.infer<typeof CoveragePartitionSchema>;
export type SourceOutcome = z.infer<typeof SourceOutcomeSchema>;
export type ProviderResult = z.infer<typeof ProviderResultSchema>;
export type CollectionReport = z.infer<typeof CollectionReportSchema>;

export interface ProviderAdapter<Services> {
  readonly definition: import('./providers.js').ProviderDefinition;
  collect(
    request: { runId: import('./primitives.js').RunId; scope: CollectionScope },
    services: Services,
  ): Promise<ProviderResult>;
}
export interface SourceAdapter<Services> {
  readonly definition: import('./providers.js').SourceDefinition;
  collect(
    request: { runId: import('./primitives.js').RunId; scope: CollectionScope },
    services: Services,
  ): Promise<SourceOutcome>;
}
