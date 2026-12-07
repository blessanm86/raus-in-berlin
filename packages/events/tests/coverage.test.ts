import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import {
  CollectionScopeSchema,
  ProviderRegistrySchema,
  CoveragePartitionSchema,
  ProviderResultSchema,
  SourceOutcomeSchema,
  CollectionReportSchema,
} from '@raus-in-berlin/events';

const domain = JSON.parse(
  readFileSync(new URL('./fixtures/catalog.json', import.meta.url), 'utf8'),
);
const evidence = domain.sourceOccurrences[0].evidence[0];
const all = { kind: 'all-published' };
const source = {
  schemaVersion: 1,
  id: 'source:programme',
  adapterVersion: '1',
  origin: 'venue-owned',
  venuePageUrl: 'https://example.invalid',
  delegationUrl: null,
  allowedHosts: ['example.invalid'],
  entryUrls: ['https://example.invalid/programme'],
  servedVenueIds: ['venue:fixture'],
  servedLocationIds: ['location:hall', 'location:studio'],
  discovery: 'api',
  terminationRule: 'Follow next until null',
  emptyResultRule: 'Explicit total zero',
  maxRequests: 100,
  maxDurationMs: 60000,
};
const provider = {
  schemaVersion: 1,
  id: 'provider:fixture',
  venueId: 'venue:fixture',
  sourceIds: ['source:programme'],
  locationIds: ['location:hall', 'location:studio'],
  state: 'enabled',
  blockedReason: null,
  coverageContractVersion: '1',
  acceptanceUnit: 'whole-provider',
  fixturePaths: ['tests/fixtures/catalog.json'],
};
const registry = {
  schemaVersion: 1,
  venues: domain.venues,
  locations: domain.locations,
  sources: [source],
  providers: [provider],
};
const partition = {
  id: 'programme',
  scope: all,
  locationIds: ['location:hall', 'location:studio'],
  complete: true,
  termination: 'source-end',
  terminationEvidence: [evidence],
  visitedUrls: ['https://example.invalid/programme'],
  publishedDateExtrema: { from: '2026-10-25', to: '2026-10-25' },
  recordCount: 1,
  duplicateCount: 0,
  detailFailureCount: 0,
  emptyEvidence: [],
  warnings: [],
};
const outcome = {
  schemaVersion: 1,
  sourceId: 'source:programme',
  adapterVersion: '1',
  runId: 'run:fixture',
  startedAt: '2026-10-18T17:00:00Z',
  finishedAt: '2026-10-18T18:00:00Z',
  requestedScope: all,
  status: 'success',
  scopeComplete: true,
  scopeEvidence: [evidence],
  requestCount: 1,
  partitions: [partition],
  observations: domain.sourceOccurrences,
  diagnostics: [],
};
const result = {
  schemaVersion: 1,
  providerId: 'provider:fixture',
  runId: 'run:fixture',
  requestedScope: all,
  startedAt: outcome.startedAt,
  finishedAt: outcome.finishedAt,
  disposition: 'accepted',
  health: 'healthy',
  sources: [outcome],
  acceptedPartitions: [{ sourceId: 'source:programme', partitionId: 'programme' }],
  reasons: [],
};
const report = {
  schemaVersion: 1,
  runId: 'run:fixture',
  startedAt: outcome.startedAt,
  finishedAt: outcome.finishedAt,
  registry,
  results: [result],
};
const diagnostic = {
  code: 'request_cap',
  message: 'Request ceiling reached',
  evidence: [evidence],
};

test('report roundtrips a proven full published programme without an invented cutoff', () => {
  expect(CollectionReportSchema.parse(report)).toEqual(report);
});
test.each([
  { kind: 'date-bounded', from: '2026-01-01', to: null },
  { kind: 'date-bounded', from: null, to: '2027-01-01' },
  { kind: 'date-bounded', from: '2026-01-01', to: '2027-01-01' },
])('date filters support both and single bounds %j', (scope) =>
  expect(CollectionScopeSchema.parse(scope)).toEqual(scope),
);
test.each([
  { kind: 'date-bounded', from: null, to: null },
  { kind: 'date-bounded', from: '2026-02-29', to: null },
  { kind: 'date-bounded', from: '2027-01-01', to: '2026-01-01' },
  { kind: 'all-published', to: '2099-01-01' },
])('scope rejects invalid/implicit cutoffs %j', (scope) =>
  expect(CollectionScopeSchema.safeParse(scope).success).toBe(false),
);
test('one provider may require multiple independent source definitions', () => {
  const r = structuredClone(registry);
  const other = { ...source, id: 'source:details' };
  r.sources.push(other);
  r.providers[0]!.sourceIds.push(other.id);
  expect(ProviderRegistrySchema.safeParse(r).success).toBe(true);
  const incomplete = structuredClone(report);
  incomplete.registry = r;
  expect(CollectionReportSchema.safeParse(incomplete).success).toBe(false);
});
test('shared source keeps two venue providers and their rooms separate', () => {
  const r = structuredClone(registry);
  r.venues.push({
    ...r.venues[0],
    id: 'venue:second',
    aliases: [],
    locationIds: ['location:second'],
  });
  r.locations.push({
    ...r.locations[0],
    id: 'location:second',
    aliases: [],
    venueId: 'venue:second',
  });
  r.sources[0]!.servedVenueIds.push('venue:second');
  r.sources[0]!.servedLocationIds.push('location:second');
  r.providers.push({
    ...provider,
    id: 'provider:second',
    venueId: 'venue:second',
    locationIds: ['location:second'],
  });
  expect(ProviderRegistrySchema.parse(r).providers).toHaveLength(2);
  r.providers[1]!.venueId = 'venue:fixture';
  expect(ProviderRegistrySchema.safeParse(r).success).toBe(false);
});
test.each(['request-cap', 'time-cap', 'loop', 'failed', 'unknown'])(
  'termination %s cannot prove completeness',
  (termination) => {
    expect(CoveragePartitionSchema.safeParse({ ...partition, termination }).success).toBe(false);
  },
);
test('empty success needs positive empty-programme and termination evidence', () => {
  const empty = {
    ...partition,
    recordCount: 0,
    termination: 'explicit-empty',
    emptyEvidence: [evidence],
  };
  expect(CoveragePartitionSchema.safeParse(empty).success).toBe(true);
  expect(CoveragePartitionSchema.safeParse({ ...empty, emptyEvidence: [] }).success).toBe(false);
  expect(CoveragePartitionSchema.safeParse({ ...empty, terminationEvidence: [] }).success).toBe(
    false,
  );
});
test('successful HTTP/schema-valid observations do not prove complete scope', () => {
  expect(SourceOutcomeSchema.safeParse({ ...outcome, scopeComplete: false }).success).toBe(false);
  expect(SourceOutcomeSchema.safeParse({ ...outcome, scopeEvidence: [] }).success).toBe(false);
  expect(SourceOutcomeSchema.safeParse({ ...outcome, partitions: [] }).success).toBe(false);
  expect(CoveragePartitionSchema.safeParse({ ...partition, detailFailureCount: 1 }).success).toBe(
    false,
  );
});
test('quarantine retains candidates but cannot promote them', () => {
  const rejected = {
    ...result,
    disposition: 'quarantined',
    health: 'failed',
    acceptedPartitions: [],
    reasons: [diagnostic],
  };
  expect(ProviderResultSchema.parse(rejected).sources[0]?.observations).toHaveLength(1);
  expect(
    ProviderResultSchema.safeParse({ ...rejected, acceptedPartitions: result.acceptedPartitions })
      .success,
  ).toBe(false);
});
test('partial acceptance requires opted-in complete partitions', () => {
  const r = structuredClone(report);
  r.results[0]!.disposition = 'partial';
  r.results[0]!.health = 'degraded';
  r.results[0]!.reasons = [diagnostic] as never[];
  expect(CollectionReportSchema.safeParse(r).success).toBe(false);
  r.registry.providers[0]!.acceptanceUnit = 'independent-partitions';
  expect(CollectionReportSchema.safeParse(r).success).toBe(true);
  r.results[0]!.sources[0]!.partitions[0]!.complete = false;
  expect(CollectionReportSchema.safeParse(r).success).toBe(false);
});
test.each([
  (r: any) => {
    r.results[0].sources[0].partitions[0].locationIds = ['location:hall'];
  },
  (r: any) => {
    r.results[0].sources[0].partitions[0].visitedUrls = [];
  },
  (r: any) => {
    r.results[0].sources[0].adapterVersion = 'wrong';
  },
  (r: any) => {
    r.results[0].sources[0].runId = 'run:another';
  },
  (r: any) => {
    r.results[0].sources[0].scopeEvidence[0].runId = 'run:another';
  },
  (r: any) => {
    r.results[0].sources[0].partitions[0].locationIds = ['location:another'];
  },
  (r: any) => {
    r.results[0].acceptedPartitions[0].partitionId = 'missing';
  },
  (r: any) => {
    r.registry.providers[0].state = 'disabled';
  },
  (r: any) => {
    r.results[0].sources[0].requestedScope = { kind: 'date-bounded', from: '2026-01-01', to: null };
  },
  (r: any) => {
    r.registry.sources[0].entryUrls = ['https://unrelated.invalid'];
  },
  (r: any) => {
    r.registry.sources[0].entryUrls = ['not-a-url'];
  },
  (r: any) => {
    r.registry.sources[0].origin = 'venue-delegated';
  },
  (r: any) => {
    r.registry.providers[0].sourceIds = ['source:missing'];
  },
  (r: any) => {
    r.results.push(structuredClone(r.results[0]));
  },
])('invalid routing/evidence/registry is rejected without throwing %#', (mutate) => {
  const r = structuredClone(report);
  mutate(r);
  expect(CollectionReportSchema.safeParse(r).success).toBe(false);
});
test.each([
  ProviderRegistrySchema,
  ProviderResultSchema,
  SourceOutcomeSchema,
  CollectionReportSchema,
])('future versions and unknown fields are rejected', (schema) => {
  const value =
    schema === ProviderRegistrySchema
      ? registry
      : schema === ProviderResultSchema
        ? result
        : schema === SourceOutcomeSchema
          ? outcome
          : report;
  expect(schema.safeParse({ ...value, schemaVersion: 2 }).success).toBe(false);
  expect(schema.safeParse({ ...value, typo: true }).success).toBe(false);
});
