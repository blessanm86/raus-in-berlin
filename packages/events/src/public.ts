import { z } from 'zod';
import {
  InstantSchema,
  HttpUrlSchema,
  NonEmptyTextSchema,
  OccurrenceIdSchema,
  SourceIdSchema,
  VenueIdSchema,
  LocationIdSchema,
  ProviderIdSchema,
  uniqueArray,
} from './primitives.js';
import { EventTimeSchema, LocalDateSchema } from './time.js';
import { LifecycleSchema, AvailabilitySchema, EventFieldSchema } from './records.js';
import { EventTypeSchema, MusicGenreSchema } from './taxonomy.js';
import { CollectionScopeSchema } from './coverage.js';

export const PublicUrlSchema = HttpUrlSchema.refine((value) => {
  const url = new URL(value);
  return (
    !url.username &&
    !url.password &&
    ![...url.searchParams.keys(), ...new URLSearchParams(url.hash.slice(1)).keys()].some((key) =>
      /^(?:auth|authorization|password|passwd|secret|clientsecret|signature|token|accesstoken|refreshtoken|idtoken|authtoken|sessiontoken|apitoken|apikey|key|xamzsignature|xamzcredential|xamzsecuritytoken|xgoogsignature|xgoogcredential)$/i.test(
        key.replace(/[_-]/g, ''),
      ),
    )
  );
}, 'Public links must not contain credentials');
export const PublicTimeSchema = z
  .strictObject({
    localDate: EventTimeSchema.shape.localDate,
    localTime: EventTimeSchema.shape.localTime,
    timezone: EventTimeSchema.shape.timezone,
    resolution: EventTimeSchema.shape.resolution,
    instant: EventTimeSchema.shape.instant,
    offset: EventTimeSchema.shape.offset,
    rawText: EventTimeSchema.shape.rawText,
  })
  .superRefine((value, ctx) => {
    const checked = EventTimeSchema.safeParse({ ...value, interpretation: 'Public source time' });
    if (!checked.success)
      for (const issue of checked.error.issues)
        ctx.addIssue({ code: 'custom', message: issue.message, path: issue.path });
  });
export const PublicScheduleSchema = z.strictObject({
  show: PublicTimeSchema.nullable(),
  doors: PublicTimeSchema.nullable(),
  end: PublicTimeSchema.nullable(),
  rawDateText: NonEmptyTextSchema.nullable(),
});
export const PublicEvidenceSchema = z.strictObject({
  sourceId: SourceIdSchema,
  url: PublicUrlSchema,
});
export const PublicNoticeSchema = z.strictObject({
  kind: z.enum(['cancellation', 'postponement', 'reschedule', 'relocation', 'other']),
  text: NonEmptyTextSchema,
  priorSchedule: PublicScheduleSchema.nullable(),
  priorLocationIds: uniqueArray(LocationIdSchema),
  replacementOccurrenceId: OccurrenceIdSchema.nullable(),
  sources: z.array(PublicEvidenceSchema),
});
export const PublicWarningSchema = z.enum([
  'missing',
  'stale',
  'unverified',
  'source-degraded',
  'classification-pending',
  'classification-invalid',
  'location-unknown',
]);
export const PublicOccurrenceSchema = z
  .strictObject({
    id: OccurrenceIdSchema,
    aliases: uniqueArray(OccurrenceIdSchema),
    kind: z.enum(['performance', 'notice']),
    title: NonEmptyTextSchema,
    description: NonEmptyTextSchema.nullable(),
    schedule: PublicScheduleSchema,
    locationIds: uniqueArray(LocationIdSchema),
    lifecycle: LifecycleSchema,
    availability: AvailabilitySchema,
    sourceLabels: z.array(z.strictObject({ field: NonEmptyTextSchema, value: NonEmptyTextSchema })),
    sourceLinks: z.array(PublicEvidenceSchema),
    ticketUrls: uniqueArray(PublicUrlSchema),
    notices: z.array(PublicNoticeSchema),
    provenance: z.array(
      z.strictObject({ field: EventFieldSchema, sources: z.array(PublicEvidenceSchema) }),
    ),
    freshness: z.strictObject({
      state: z.enum(['current', 'missing', 'stale', 'unknown']),
      lastConfirmedAt: InstantSchema.nullable(),
      lastAttemptAt: InstantSchema.nullable(),
      missingSince: InstantSchema.nullable(),
      lastCheckedAt: InstantSchema.nullable(),
      warnings: uniqueArray(PublicWarningSchema),
    }),
    classification: z.strictObject({
      state: z.enum(['validated', 'pending', 'invalid', 'unclassified']),
      eventTypes: uniqueArray(EventTypeSchema),
      musicGenres: uniqueArray(MusicGenreSchema),
      unresolvedHeads: uniqueArray(z.enum(['eventTypes', 'musicGenres'])),
    }),
  })
  .superRefine((event, ctx) => {
    if (event.kind === 'performance' && event.schedule.show === null)
      ctx.addIssue({ code: 'custom', message: 'Public performances require a show date' });
    if (event.kind === 'notice' && !event.notices.length)
      ctx.addIssue({ code: 'custom', message: 'Public notices require notice text' });
    if (event.freshness.state === 'current' && event.freshness.lastConfirmedAt === null)
      ctx.addIssue({ code: 'custom', message: 'Current public record needs a confirmation time' });
  });
export const PublicCoveragePartitionSchema = z.strictObject({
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
  recordCount: z.number().int().nonnegative(),
  detailFailureCount: z.number().int().nonnegative(),
});
export const PublicProviderCoverageSchema = z.strictObject({
  providerId: ProviderIdSchema,
  venueId: VenueIdSchema,
  state: z.enum(['enabled', 'disabled', 'blocked']),
  selected: z.boolean(),
  health: z.enum(['healthy', 'degraded', 'failed', 'blocked', 'not-collected']),
  lastAttemptAt: InstantSchema.nullable(),
  lastAcceptedAt: InstantSchema.nullable(),
  sources: z.array(
    z.strictObject({
      sourceId: SourceIdSchema,
      status: z.enum(['success', 'partial', 'failed', 'blocked', 'not-attempted']),
      lastAttemptAt: InstantSchema.nullable(),
      scopeComplete: z.boolean(),
      partitions: z.array(PublicCoveragePartitionSchema),
    }),
  ),
});
export const PublicSnapshotSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    generatedAt: InstantSchema,
    timezone: z.literal('Europe/Berlin'),
    localDate: LocalDateSchema,
    scope: z.strictObject({ locationIds: uniqueArray(LocationIdSchema) }),
    venues: z.array(z.strictObject({ id: VenueIdSchema, name: NonEmptyTextSchema })),
    locations: z.array(
      z.strictObject({
        id: LocationIdSchema,
        venueId: VenueIdSchema.nullable(),
        name: NonEmptyTextSchema,
        address: NonEmptyTextSchema.nullable(),
      }),
    ),
    events: z.array(PublicOccurrenceSchema),
    notices: z.array(PublicOccurrenceSchema),
    coverage: z.array(PublicProviderCoverageSchema),
  })
  .superRefine((snapshot, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
    const records = [...snapshot.events, ...snapshot.notices];
    for (const ids of [
      records.flatMap((e) => [e.id, ...e.aliases]),
      snapshot.venues.map((v) => v.id),
      snapshot.locations.map((l) => l.id),
      snapshot.coverage.map((p) => p.providerId),
    ])
      if (new Set<string>(ids).size !== ids.length) fail('Duplicate public identity');
    const locations = new Set(snapshot.locations.map((l) => l.id));
    const venues = new Set(snapshot.venues.map((v) => v.id));
    if (
      snapshot.scope.locationIds.some((id) => !locations.has(id)) ||
      records.some((e) =>
        [...e.locationIds, ...e.notices.flatMap((n) => n.priorLocationIds)].some(
          (id) => !locations.has(id),
        ),
      ) ||
      snapshot.locations.some((l) => l.venueId !== null && !venues.has(l.venueId)) ||
      snapshot.coverage.some((p) => !venues.has(p.venueId))
    )
      fail('Public snapshot has dangling location/venue references');
    if (
      snapshot.coverage.some(
        (p) =>
          new Set(p.sources.map((s) => s.sourceId)).size !== p.sources.length ||
          p.sources.some((s) =>
            s.partitions.some((part) => part.locationIds.some((id) => !locations.has(id))),
          ),
      )
    )
      fail('Public coverage has duplicate sources or unknown locations');
    if (
      snapshot.events.some((e) => e.schedule.show === null) ||
      snapshot.notices.some((e) => e.kind !== 'notice' || e.schedule.show !== null)
    )
      fail('Dated events and undated notices must remain separate');
  });
export type PublicSnapshot = z.infer<typeof PublicSnapshotSchema>;
export type PublicOccurrence = z.infer<typeof PublicOccurrenceSchema>;
