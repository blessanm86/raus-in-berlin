import { z } from 'zod';
import {
  SchemaVersionSchema,
  ProviderIdSchema,
  SourceIdSchema,
  VenueIdSchema,
  LocationIdSchema,
  NonEmptyTextSchema,
  HttpUrlSchema,
  uniqueArray,
} from './primitives.js';
import { VenueSchema, LocationSchema } from './records.js';
import { EventCatalogSchema } from './catalog.js';

export const SourceDefinitionSchema = z
  .strictObject({
    schemaVersion: SchemaVersionSchema,
    id: SourceIdSchema,
    adapterVersion: NonEmptyTextSchema,
    origin: z.enum(['venue-owned', 'venue-delegated']),
    venuePageUrl: HttpUrlSchema,
    delegationUrl: HttpUrlSchema.nullable(),
    allowedHosts: uniqueArray(z.string().regex(/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/)).min(1),
    entryUrls: uniqueArray(HttpUrlSchema).min(1),
    servedVenueIds: uniqueArray(VenueIdSchema).min(1),
    servedLocationIds: uniqueArray(LocationIdSchema),
    discovery: z.enum(['feed', 'api', 'html', 'browser']),
    terminationRule: NonEmptyTextSchema,
    emptyResultRule: NonEmptyTextSchema,
    maxRequests: z.number().int().positive(),
    maxDurationMs: z.number().int().positive(),
  })
  .superRefine((s, ctx) => {
    if (s.origin === 'venue-delegated' && s.delegationUrl === null)
      ctx.addIssue({
        code: 'custom',
        message: 'Delegated source requires the venue embed/link relationship',
      });
    for (const url of s.entryUrls)
      if (!URL.canParse(url) || !s.allowedHosts.includes(new URL(url).hostname))
        ctx.addIssue({ code: 'custom', message: 'Entry URL is outside allowed hosts' });
  });
export const ProviderDefinitionSchema = z
  .strictObject({
    schemaVersion: SchemaVersionSchema,
    id: ProviderIdSchema,
    venueId: VenueIdSchema,
    sourceIds: uniqueArray(SourceIdSchema).min(1),
    locationIds: uniqueArray(LocationIdSchema),
    state: z.enum(['enabled', 'disabled', 'blocked']),
    blockedReason: NonEmptyTextSchema.nullable(),
    coverageContractVersion: NonEmptyTextSchema,
    acceptanceUnit: z.enum(['whole-provider', 'independent-partitions']),
    fixturePaths: uniqueArray(NonEmptyTextSchema).min(1),
  })
  .refine(
    (p) => p.state !== 'blocked' || p.blockedReason !== null,
    'Blocked provider requires a reason',
  );

export const ProviderRegistrySchema = z
  .strictObject({
    schemaVersion: SchemaVersionSchema,
    venues: z.array(VenueSchema),
    locations: z.array(LocationSchema),
    sources: z.array(SourceDefinitionSchema),
    providers: z.array(ProviderDefinitionSchema),
  })
  .superRefine((r, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
    const domain = EventCatalogSchema.safeParse({
      schemaVersion: 1,
      venues: r.venues,
      locations: r.locations,
      sourceOccurrences: [],
      occurrences: [],
      revisions: [],
    });
    if (!domain.success)
      for (const issue of domain.error.issues)
        ctx.addIssue({ code: 'custom', message: issue.message, path: issue.path });
    for (const [name, ids] of [
      ['source', r.sources.map((s) => s.id)],
      ['provider', r.providers.map((p) => p.id)],
      ['provider venue', r.providers.map((p) => p.venueId)],
    ] as const) {
      if (new Set<string>(ids).size !== ids.length) fail(`Duplicate ${name} identity`);
    }
    const venues = new Set(r.venues.map((v) => v.id));
    const locations = new Map(r.locations.map((l) => [l.id, l]));
    const sources = new Map(r.sources.map((s) => [s.id, s]));
    for (const source of r.sources) {
      for (const id of source.servedVenueIds)
        if (!venues.has(id)) fail(`Unknown served venue: ${id}`);
      for (const id of source.servedLocationIds) {
        const location = locations.get(id);
        if (
          !location ||
          (location.venueId !== null && !source.servedVenueIds.includes(location.venueId))
        )
          fail(`Invalid served location: ${id}`);
      }
    }
    for (const provider of r.providers) {
      if (!venues.has(provider.venueId)) fail(`Unknown provider venue: ${provider.venueId}`);
      for (const id of provider.locationIds)
        if (locations.get(id)?.venueId !== provider.venueId)
          fail(`Provider location belongs to another venue: ${id}`);
      for (const id of provider.sourceIds)
        if (!sources.get(id)?.servedVenueIds.includes(provider.venueId))
          fail(`Source does not serve provider venue: ${id}`);
    }
  });
export type SourceDefinition = z.infer<typeof SourceDefinitionSchema>;
export type ProviderDefinition = z.infer<typeof ProviderDefinitionSchema>;
export type ProviderRegistry = z.infer<typeof ProviderRegistrySchema>;
