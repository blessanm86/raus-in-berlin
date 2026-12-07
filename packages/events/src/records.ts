import { z } from 'zod';
import {
  SchemaVersionSchema,
  NonEmptyTextSchema,
  HttpUrlSchema,
  InstantSchema,
  ContentHashSchema,
  VenueIdSchema,
  LocationIdSchema,
  SourceIdSchema,
  OccurrenceIdSchema,
  SourceOccurrenceIdSchema,
  RunIdSchema,
  RevisionIdSchema,
  uniqueArray,
} from './primitives.js';
import { EventScheduleSchema } from './time.js';
import { EventTypeSchema, MusicGenreSchema, TAXONOMY_VERSION } from './taxonomy.js';

export const EvidenceRefSchema = z.strictObject({
  sourceId: SourceIdSchema,
  runId: RunIdSchema,
  url: HttpUrlSchema,
  captureHash: ContentHashSchema,
  locator: NonEmptyTextSchema,
  excerpt: NonEmptyTextSchema.nullable(),
});
export const SourceLabelSchema = z.strictObject({
  field: NonEmptyTextSchema,
  value: NonEmptyTextSchema,
});
export const LifecycleSchema = z.enum([
  'scheduled',
  'cancelled',
  'postponed',
  'rescheduled',
  'unknown',
]);
export const AvailabilitySchema = z.enum(['available', 'sold_out', 'unknown']);
export const FreshnessSchema = z
  .strictObject({
    state: z.enum(['current', 'missing', 'stale', 'unknown']),
    lastConfirmedAt: InstantSchema.nullable(),
    lastAttemptAt: InstantSchema.nullable(),
    warnings: z.array(NonEmptyTextSchema),
  })
  .superRefine((v, ctx) => {
    if (v.state === 'current' && v.lastConfirmedAt === null)
      ctx.addIssue({ code: 'custom', message: 'Current freshness needs a confirmation timestamp' });
    if (
      v.lastConfirmedAt !== null &&
      v.lastAttemptAt !== null &&
      Date.parse(v.lastConfirmedAt) > Date.parse(v.lastAttemptAt)
    )
      ctx.addIssue({ code: 'custom', message: 'Confirmation cannot follow the last attempt' });
  });
export const LocationSchema = z
  .strictObject({
    schemaVersion: SchemaVersionSchema,
    id: LocationIdSchema,
    aliases: uniqueArray(LocationIdSchema),
    name: NonEmptyTextSchema,
    venueId: VenueIdSchema.nullable(),
    parentLocationId: LocationIdSchema.nullable(),
    address: NonEmptyTextSchema.nullable(),
    sourceUrls: uniqueArray(HttpUrlSchema),
  })
  .refine((v) => !v.aliases.includes(v.id), 'Location cannot alias itself');
export const VenueSchema = z
  .strictObject({
    schemaVersion: SchemaVersionSchema,
    id: VenueIdSchema,
    aliases: uniqueArray(VenueIdSchema),
    name: NonEmptyTextSchema,
    locationIds: uniqueArray(LocationIdSchema),
    state: z.enum(['enabled', 'disabled', 'blocked']),
    blockedReason: NonEmptyTextSchema.nullable(),
    sourceUrls: uniqueArray(HttpUrlSchema),
  })
  .refine((v) => v.state !== 'blocked' || v.blockedReason !== null, 'Blocked venue needs a reason')
  .refine((v) => !v.aliases.includes(v.id), 'Venue cannot alias itself');

export const NoticeSchema = z.strictObject({
  kind: z.enum(['cancellation', 'postponement', 'reschedule', 'relocation', 'other']),
  text: NonEmptyTextSchema,
  priorSchedule: EventScheduleSchema.nullable(),
  priorLocationIds: uniqueArray(LocationIdSchema),
  replacementOccurrenceId: OccurrenceIdSchema.nullable(),
  evidence: z.array(EvidenceRefSchema).min(1),
});
export const EventFactsSchema = z
  .strictObject({
    kind: z.enum(['performance', 'notice']),
    title: NonEmptyTextSchema,
    description: NonEmptyTextSchema.nullable(),
    schedule: EventScheduleSchema,
    locationIds: uniqueArray(LocationIdSchema),
    lifecycle: LifecycleSchema,
    availability: AvailabilitySchema,
    sourceLabels: z.array(SourceLabelSchema),
    notices: z.array(NoticeSchema),
  })
  .superRefine((v, ctx) => {
    if (v.kind === 'performance' && v.schedule.show === null)
      ctx.addIssue({
        code: 'custom',
        path: ['schedule', 'show'],
        message: 'Performance needs a known show date; retain undated material as a notice',
      });
    if (v.kind === 'notice' && v.notices.length === 0)
      ctx.addIssue({ code: 'custom', path: ['notices'], message: 'Notice record needs a notice' });
  });
export const EventFieldSchema = EventFactsSchema.keyof();
export const ProvenanceSchema = z.strictObject({
  field: EventFieldSchema,
  evidence: z.array(EvidenceRefSchema).min(1),
});

export const SourceIdentitySchema = z
  .strictObject({
    sourceId: SourceIdSchema,
    occurrenceKey: NonEmptyTextSchema,
    keyStrength: z.enum(['native_performance_id', 'occurrence_url', 'fallback']),
    nativePerformanceId: NonEmptyTextSchema.nullable(),
    productionId: NonEmptyTextSchema.nullable(),
    aliases: uniqueArray(NonEmptyTextSchema),
  })
  .superRefine((v, ctx) => {
    if (v.keyStrength === 'native_performance_id' && v.nativePerformanceId === null)
      ctx.addIssue({
        code: 'custom',
        message: 'Native occurrence identity requires a performance ID, not a production ID',
      });
    if (v.keyStrength === 'occurrence_url' && !HttpUrlSchema.safeParse(v.occurrenceKey).success)
      ctx.addIssue({ code: 'custom', message: 'Occurrence URL identity needs an HTTP(S) URL key' });
    if (v.aliases.includes(v.occurrenceKey))
      ctx.addIssue({ code: 'custom', message: 'Current occurrence key cannot also be an alias' });
  });
export const SourceOccurrenceSchema = z
  .strictObject({
    schemaVersion: SchemaVersionSchema,
    id: SourceOccurrenceIdSchema,
    identity: SourceIdentitySchema,
    eventUrl: HttpUrlSchema,
    detailUrl: HttpUrlSchema.nullable(),
    ticketUrls: uniqueArray(HttpUrlSchema),
    // Current published URLs, distinct from exact URLs pinned by identity claims.
    currentTicketUrls: uniqueArray(HttpUrlSchema).optional(),
    facts: EventFactsSchema,
    evidence: z.array(EvidenceRefSchema).min(1),
    payloadHash: ContentHashSchema,
    firstSeenAt: InstantSchema,
    lastSeenAt: InstantSchema,
    lastConfirmedAt: InstantSchema.nullable(),
    lastConfirmedRunId: RunIdSchema.nullable(),
  })
  .superRefine((v, ctx) => {
    if (v.currentTicketUrls?.some((url) => !v.ticketUrls.includes(url)))
      ctx.addIssue({
        code: 'custom',
        path: ['currentTicketUrls'],
        message: 'Current ticket URLs must be present in retained ticket URLs',
      });
    if (Date.parse(v.firstSeenAt) > Date.parse(v.lastSeenAt))
      ctx.addIssue({ code: 'custom', message: 'First seen must not follow last seen' });
    if ((v.lastConfirmedAt === null) !== (v.lastConfirmedRunId === null))
      ctx.addIssue({
        code: 'custom',
        message: 'Confirmation timestamp and run must be present together',
      });
    if (
      v.lastConfirmedAt !== null &&
      (Date.parse(v.lastConfirmedAt) < Date.parse(v.firstSeenAt) ||
        Date.parse(v.lastConfirmedAt) > Date.parse(v.lastSeenAt))
    )
      ctx.addIssue({ code: 'custom', message: 'Confirmation must fall within the seen interval' });
    if (
      [...v.evidence, ...v.facts.notices.flatMap((n) => n.evidence)].some(
        (e) => e.sourceId !== v.identity.sourceId,
      )
    )
      ctx.addIssue({ code: 'custom', message: 'Observation evidence must belong to its source' });
  });

const HeadSchema = z.enum(['eventTypes', 'musicGenres']);
const tags = z.strictObject({
  eventTypes: z
    .array(z.strictObject({ id: EventTypeSchema, evidence: z.array(NonEmptyTextSchema).min(1) }))
    .refine((a) => new Set(a.map((t) => t.id)).size === a.length, 'Duplicate event types'),
  musicGenres: z
    .array(z.strictObject({ id: MusicGenreSchema, evidence: z.array(NonEmptyTextSchema).min(1) }))
    .refine((a) => new Set(a.map((t) => t.id)).size === a.length, 'Duplicate music genres'),
});
export const ClassificationSchema = z
  .strictObject({
    schemaVersion: SchemaVersionSchema,
    taxonomyVersion: z.literal(TAXONOMY_VERSION),
    rulesVersion: NonEmptyTextSchema,
    inputHash: ContentHashSchema,
    language: NonEmptyTextSchema.nullable(),
    ruleTags: tags,
    model: z
      .strictObject({
        tags,
        abstainedHeads: uniqueArray(HeadSchema),
        promptVersion: NonEmptyTextSchema,
        modelId: NonEmptyTextSchema,
        provider: NonEmptyTextSchema,
        classifiedAt: InstantSchema,
      })
      .nullable(),
    unresolvedHeads: uniqueArray(HeadSchema),
    validationState: z.enum(['pending', 'validated', 'invalid']),
    validatedAt: InstantSchema.nullable(),
    updatedAt: InstantSchema,
  })
  .superRefine((v, ctx) => {
    if ((v.validationState === 'validated') !== (v.validatedAt !== null))
      ctx.addIssue({
        code: 'custom',
        message: 'Only validated classifications have a validation timestamp',
      });
    if (v.model !== null)
      for (const head of v.model.abstainedHeads) {
        if (v.model.tags[head].length)
          ctx.addIssue({
            code: 'custom',
            message: 'Model cannot abstain and emit tags for the same head',
          });
      }
  });

export const CanonicalOccurrenceSchema = z
  .strictObject({
    schemaVersion: SchemaVersionSchema,
    id: OccurrenceIdSchema,
    aliases: uniqueArray(OccurrenceIdSchema),
    sourceOccurrenceIds: uniqueArray(SourceOccurrenceIdSchema).min(1),
    facts: EventFactsSchema,
    classification: ClassificationSchema.nullable(),
    freshness: FreshnessSchema,
    provenance: z.array(ProvenanceSchema).min(1),
    // Retention-aware anchors for independently resolved schedule slots. Legacy
    // records omit this until a reconciler can preserve their full proof baseline.
    scheduleProof: z
      .strictObject({
        show: z.array(EvidenceRefSchema),
        doors: z.array(EvidenceRefSchema),
        end: z.array(EvidenceRefSchema),
        rawDateText: z.array(EvidenceRefSchema),
      })
      .optional(),
    revision: z.number().int().positive(),
    // Explicit retention checkpoint: revisions through this number were compacted.
    // Omitted legacy records retain the original base of 1; no inferred gaps.
    revisionBase: z.number().int().positive().optional(),
    createdAt: InstantSchema,
    updatedAt: InstantSchema,
  })
  .superRefine((v, ctx) => {
    if (v.aliases.includes(v.id))
      ctx.addIssue({ code: 'custom', message: 'Occurrence cannot alias itself' });
    if ((v.revisionBase ?? 1) > v.revision)
      ctx.addIssue({
        code: 'custom',
        path: ['revisionBase'],
        message: 'Revision base cannot exceed the current revision',
      });
    if (Date.parse(v.createdAt) > Date.parse(v.updatedAt))
      ctx.addIssue({ code: 'custom', message: 'Creation must not follow update' });
    const fields = v.provenance.map((p) => p.field);
    if (new Set(fields).size !== fields.length)
      ctx.addIssue({
        code: 'custom',
        path: ['provenance'],
        message: 'Use one provenance entry per field',
      });
    if (v.scheduleProof) {
      for (const slot of ['show', 'doors', 'end', 'rawDateText'] as const)
        if (v.facts.schedule[slot] !== null && v.scheduleProof[slot].length === 0)
          ctx.addIssue({
            code: 'custom',
            path: ['scheduleProof', slot],
            message: 'Known schedule slot requires retained proof',
          });
      const refs = (evidence: z.infer<typeof EvidenceRefSchema>[]) =>
        [...new Set(evidence.map((e) => JSON.stringify(e)))].sort();
      const anchored = refs(Object.values(v.scheduleProof).flat());
      const provenance = refs(v.provenance.find((p) => p.field === 'schedule')?.evidence ?? []);
      if (JSON.stringify(anchored) !== JSON.stringify(provenance))
        ctx.addIssue({
          code: 'custom',
          path: ['scheduleProof'],
          message: 'Schedule anchors must match retained schedule provenance',
        });
    }
    const resolved = ['kind', 'title'] as string[];
    if (v.facts.description !== null) resolved.push('description');
    if (Object.values(v.facts.schedule).some((x) => x !== null)) resolved.push('schedule');
    if (v.facts.locationIds.length) resolved.push('locationIds');
    if (v.facts.lifecycle !== 'unknown') resolved.push('lifecycle');
    if (v.facts.availability !== 'unknown') resolved.push('availability');
    if (v.facts.sourceLabels.length) resolved.push('sourceLabels');
    if (v.facts.notices.length) resolved.push('notices');
    for (const field of resolved)
      if (!fields.includes(field as z.infer<typeof EventFieldSchema>))
        ctx.addIssue({
          code: 'custom',
          path: ['provenance'],
          message: `Missing provenance for ${field}`,
        });
  });
export const RevisionFieldSchema = z.enum([
  ...EventFieldSchema.options,
  'classification',
  'sourceOccurrenceIds',
  'aliases',
]);
const revisionFields = {
  ...EventFactsSchema.shape,
  classification: CanonicalOccurrenceSchema.shape.classification,
  sourceOccurrenceIds: CanonicalOccurrenceSchema.shape.sourceOccurrenceIds,
  aliases: CanonicalOccurrenceSchema.shape.aliases,
};
export const RevisionSchema = z
  .strictObject({
    schemaVersion: SchemaVersionSchema,
    id: RevisionIdSchema,
    occurrenceId: OccurrenceIdSchema,
    runId: RunIdSchema,
    revision: z.number().int().min(2),
    recordedAt: InstantSchema,
    changes: z
      .array(
        z.strictObject({
          field: RevisionFieldSchema,
          before: z.json(),
          after: z.json(),
          evidence: z.array(EvidenceRefSchema).min(1),
        }),
      )
      .min(1),
  })
  .superRefine((v, ctx) => {
    if (new Set(v.changes.map((c) => c.field)).size !== v.changes.length)
      ctx.addIssue({ code: 'custom', message: 'Duplicate changed fields' });
    for (const change of v.changes) {
      const schema = revisionFields[change.field];
      if (!schema.safeParse(change.before).success || !schema.safeParse(change.after).success)
        ctx.addIssue({ code: 'custom', message: `Invalid before/after value for ${change.field}` });
      if (JSON.stringify(change.before) === JSON.stringify(change.after))
        ctx.addIssue({ code: 'custom', message: 'Revision must change its field' });
    }
  });

export type EvidenceRef = z.infer<typeof EvidenceRefSchema>;
export type SourceLabel = z.infer<typeof SourceLabelSchema>;
export type Lifecycle = z.infer<typeof LifecycleSchema>;
export type Availability = z.infer<typeof AvailabilitySchema>;
export type Freshness = z.infer<typeof FreshnessSchema>;
export type Venue = z.infer<typeof VenueSchema>;
export type Location = z.infer<typeof LocationSchema>;
export type Notice = z.infer<typeof NoticeSchema>;
export type EventFacts = z.infer<typeof EventFactsSchema>;
export type SourceIdentity = z.infer<typeof SourceIdentitySchema>;
export type SourceOccurrence = z.infer<typeof SourceOccurrenceSchema>;
export type Classification = z.infer<typeof ClassificationSchema>;
export type CanonicalOccurrence = z.infer<typeof CanonicalOccurrenceSchema>;
export type EventField = z.infer<typeof EventFieldSchema>;
export type Provenance = z.infer<typeof ProvenanceSchema>;
export type RevisionField = z.infer<typeof RevisionFieldSchema>;
export type Revision = z.infer<typeof RevisionSchema>;
