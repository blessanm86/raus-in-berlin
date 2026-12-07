import {
  ProviderResultSchema,
  CollectionReportSchema,
  type CollectionScope,
  type ProviderRegistry,
  type SourceOutcome,
  type ProviderResult,
  type Diagnostic,
  type EvidenceRef,
} from '@raus-in-berlin/events';
const diagnostic = (code: string, evidence: EvidenceRef[] = []): Diagnostic => ({
  code,
  message: code.replaceAll('-', ' '),
  evidence,
});
/** Whole-provider acceptance is conservative even if independent partitions are configured. */
export function gateProviders(input: {
  registry: ProviderRegistry;
  runId: string;
  scope: CollectionScope;
  startedAt: string;
  finishedAt: string;
  sources: SourceOutcome[];
}): ProviderResult[] {
  const results = input.registry.providers.map((provider) => {
    const sources = input.sources
      .filter((s) => provider.sourceIds.includes(s.sourceId))
      .map((source) => ({
        ...source,
        observations: source.observations,
        partitions: source.partitions.map((p) => ({
          ...p,
          locationIds: p.locationIds.filter((id) => provider.locationIds.includes(id)),
        })),
      }));
    const reasons: Diagnostic[] = [];
    if (provider.state !== 'enabled') reasons.push(diagnostic('provider-blocked'));
    if (provider.sourceIds.some((id) => !sources.some((s) => s.sourceId === id)))
      reasons.push(diagnostic('required-source-missing'));
    if (sources.some((s) => s.status !== 'success'))
      reasons.push(diagnostic('source-not-accepted'));
    // Failed or missing sources cannot establish which rooms the finished graph covers.
    if (!reasons.length) {
      const covered = new Set(sources.flatMap((s) => s.partitions.flatMap((p) => p.locationIds)));
      if (provider.locationIds.some((id) => !covered.has(id)))
        reasons.push(diagnostic('required-room-missing'));
    }
    const accepted = reasons.length === 0;
    return ProviderResultSchema.parse({
      schemaVersion: 1,
      providerId: provider.id,
      runId: input.runId,
      requestedScope: input.scope,
      startedAt: input.startedAt,
      finishedAt: input.finishedAt,
      disposition: accepted ? 'accepted' : provider.state !== 'enabled' ? 'blocked' : 'quarantined',
      health: accepted ? 'healthy' : provider.state !== 'enabled' ? 'blocked' : 'degraded',
      sources,
      acceptedPartitions: accepted
        ? sources.flatMap((s) =>
            s.partitions.map((p) => ({ sourceId: s.sourceId, partitionId: p.id })),
          )
        : [],
      reasons,
    });
  });
  return CollectionReportSchema.parse({
    schemaVersion: 1,
    runId: input.runId,
    startedAt: input.startedAt,
    finishedAt: input.finishedAt,
    registry: input.registry,
    results,
  }).results;
}
