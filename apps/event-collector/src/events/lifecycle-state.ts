import { z } from 'zod';
import {
  SourceOccurrenceIdSchema,
  InstantSchema,
  RunIdSchema,
  CanonicalOccurrenceSchema,
  RevisionSchema,
} from '@raus-in-berlin/events';
export const ObservationHealthSchema = z
  .strictObject({
    observationId: SourceOccurrenceIdSchema,
    health: z.enum(['current', 'missing', 'stale', 'unknown']),
    missingSince: InstantSchema.nullable(),
    lastCheckedAt: InstantSchema.nullable(),
    lastAttemptAt: InstantSchema.nullable(),
  })
  .superRefine((s, ctx) => {
    if (s.health === 'missing' && s.missingSince === null)
      ctx.addIssue({ code: 'custom', message: 'Missing observation requires missingSince' });
    if (s.health === 'current' && s.missingSince !== null)
      ctx.addIssue({ code: 'custom', message: 'Reappearance must clear missingSince' });
    if (
      s.missingSince !== null &&
      (s.lastCheckedAt === null || Date.parse(s.missingSince) > Date.parse(s.lastCheckedAt))
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Missing timestamp requires a later accepted check',
      });
    if (
      s.lastCheckedAt !== null &&
      (s.lastAttemptAt === null || Date.parse(s.lastCheckedAt) > Date.parse(s.lastAttemptAt))
    )
      ctx.addIssue({ code: 'custom', message: 'Check cannot follow attempt' });
  });
export const LifecycleStateSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    observations: z.array(ObservationHealthSchema),
    archive: z.array(
      z.strictObject({
        retiredAt: InstantSchema,
        runId: RunIdSchema,
        occurrence: CanonicalOccurrenceSchema,
        revisions: z.array(RevisionSchema),
      }),
    ),
  })
  .superRefine((s, ctx) => {
    if (new Set(s.observations.map((o) => o.observationId)).size !== s.observations.length)
      ctx.addIssue({ code: 'custom', message: 'Duplicate observation health' });
    if (new Set(s.archive.map((a) => a.occurrence.id)).size !== s.archive.length)
      ctx.addIssue({ code: 'custom', message: 'Duplicate retired canonical identity' });
    for (const item of s.archive) {
      if (
        Date.parse(item.retiredAt) < Date.parse(item.occurrence.updatedAt) ||
        item.revisions.some((r) => Date.parse(r.recordedAt) > Date.parse(item.retiredAt))
      )
        ctx.addIssue({ code: 'custom', message: 'Retirement cannot precede retained history' });
      const revisions = item.revisions.map((r) => r.revision).sort((a, b) => a - b);
      const base = item.occurrence.revisionBase ?? 1;
      if (
        item.revisions.some((r) => r.occurrenceId !== item.occurrence.id) ||
        revisions.length !== item.occurrence.revision - base ||
        revisions.some((number, index) => number !== base + index + 1) ||
        new Set(item.revisions.map((r) => r.id)).size !== item.revisions.length
      )
        ctx.addIssue({
          code: 'custom',
          message: 'Retired history must be contiguous and belong to its canonical ID',
        });
    }
  });
export type LifecycleState = z.infer<typeof LifecycleStateSchema>;
export const emptyLifecycleState = (): LifecycleState => ({
  schemaVersion: 1,
  observations: [],
  archive: [],
});
