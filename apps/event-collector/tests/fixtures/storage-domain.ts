import { readFileSync } from 'node:fs';
const domain = JSON.parse(readFileSync(new URL('../../../../packages/events/tests/fixtures/catalog.json', import.meta.url), 'utf8'));
const evidence = domain.sourceOccurrences[0].evidence[0];
const all = { kind: 'all-published' };
const source = {
  schemaVersion: 1, id: 'source:programme', adapterVersion: '1', origin: 'venue-owned',
  venuePageUrl: 'https://example.invalid', delegationUrl: null, allowedHosts: ['example.invalid'], entryUrls: ['https://example.invalid/programme'],
  servedVenueIds: ['venue:fixture'], servedLocationIds: ['location:hall', 'location:studio'], discovery: 'api',
  terminationRule: 'Follow next until null', emptyResultRule: 'Explicit total zero', maxRequests: 100, maxDurationMs: 60000,
};
const provider = { schemaVersion: 1, id: 'provider:fixture', venueId: 'venue:fixture', sourceIds: ['source:programme'], locationIds: ['location:hall', 'location:studio'], state: 'enabled', blockedReason: null, coverageContractVersion: '1', acceptanceUnit: 'whole-provider', fixturePaths: ['tests/fixtures/catalog.json'] };
const registry = { schemaVersion: 1, venues: domain.venues, locations: domain.locations, sources: [source], providers: [provider] };
const partition = { id: 'programme', scope: all, locationIds: ['location:hall', 'location:studio'], complete: true, termination: 'source-end', terminationEvidence: [evidence], visitedUrls: ['https://example.invalid/programme'], publishedDateExtrema: { from: '2026-10-25', to: '2026-10-25' }, recordCount: 1, duplicateCount: 0, detailFailureCount: 0, emptyEvidence: [], warnings: [] };
const outcome = { schemaVersion: 1, sourceId: 'source:programme', adapterVersion: '1', runId: 'run:fixture', startedAt: '2026-10-18T17:00:00Z', finishedAt: '2026-10-18T18:00:00Z', requestedScope: all, status: 'success', scopeComplete: true, scopeEvidence: [evidence], requestCount: 1, partitions: [partition], observations: domain.sourceOccurrences, diagnostics: [] };
const result = { schemaVersion: 1, providerId: 'provider:fixture', runId: 'run:fixture', requestedScope: all, startedAt: outcome.startedAt, finishedAt: outcome.finishedAt, disposition: 'accepted', health: 'healthy', sources: [outcome], acceptedPartitions: [{ sourceId: 'source:programme', partitionId: 'programme' }], reasons: [] };
const report = { schemaVersion: 1, runId: 'run:fixture', startedAt: outcome.startedAt, finishedAt: outcome.finishedAt, registry, results: [result] };
export { domain, report };
