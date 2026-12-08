import { z } from 'zod';
import {
  InstantSchema,
  NonEmptyTextSchema,
  PublicProviderCoverageSchema,
  VenueIdSchema,
} from './dist/index.js';

// Collector tooling and web builds share this schema. Keep it outside src/:
// generated venue installations pin the exact emitted events runtime directory.
export const weeklyStatusFile = 'weekly-status.json';
export const weeklyStatusRunLimit = 52;
export const weeklyStatusByteLimit = 1024 * 1024;
const unique = (ids: string[]) => new Set(ids).size === ids.length;
const WeeklyStatusVenueSchema = z.strictObject({
  venueId: VenueIdSchema,
  name: NonEmptyTextSchema,
  health: PublicProviderCoverageSchema.shape.health,
  acceptedEventCount: z.int().nonnegative().nullable(),
  lastAcceptedAt: InstantSchema.nullable(),
});
export const WeeklyStatusRunSchema = z
  .strictObject({
    runId: z.string().regex(/^[1-9]\d{0,19}$/),
    actionsUrl: z.string(),
    trigger: z.enum(['vercel', 'github-fallback']),
    startedAt: InstantSchema,
    finishedAt: InstantSchema,
    outcome: z.enum(['published', 'guard-stopped', 'failed', 'stopped']),
    stopCode: z
      .enum([
        'publication-guard-failed',
        'master-unknown-metadata',
        'generated-transition-isolation-failed',
        'collection-failed',
        'collection-not-started',
        'collection-not-published',
      ])
      .nullable(),
    backfilled: z.boolean(),
    venues: z.array(WeeklyStatusVenueSchema),
  })
  .refine(
    (run) =>
      run.actionsUrl === `https://github.com/blessanm86/raus-in-berlin/actions/runs/${run.runId}` &&
      Date.parse(run.startedAt) <= Date.parse(run.finishedAt) &&
      unique(run.venues.map((venue) => venue.venueId)),
  );
export const WeeklyStatusHistorySchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    runs: z.array(WeeklyStatusRunSchema).max(weeklyStatusRunLimit),
  })
  .refine((history) => unique(history.runs.map((run) => run.runId)));
export type WeeklyStatusHistory = z.infer<typeof WeeklyStatusHistorySchema>;
