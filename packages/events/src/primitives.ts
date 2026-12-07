import { z } from 'zod';

export const SCHEMA_VERSION = 1 as const;
export const SchemaVersionSchema = z.literal(SCHEMA_VERSION);
export const NonEmptyTextSchema = z
  .string()
  .min(1)
  .refine((s) => s.trim().length > 0, 'Text must not be blank');
export const HttpUrlSchema = z.url({ protocol: /^https?$/ });
export const InstantSchema = z.iso.datetime({ offset: true });
export const ContentHashSchema = z.string().regex(/^[a-f0-9]{64}$/, 'Expected lowercase SHA-256');

// Allocated identifiers, never hashes of mutable titles, dates or locations.
const id = <P extends string>(prefix: P) =>
  z.string().regex(new RegExp(`^${prefix}:[a-zA-Z0-9][a-zA-Z0-9._-]*$`));
export const VenueIdSchema = id('venue').brand<'VenueId'>();
export const LocationIdSchema = id('location').brand<'LocationId'>();
export const ProviderIdSchema = id('provider').brand<'ProviderId'>();
export const SourceIdSchema = id('source').brand<'SourceId'>();
export const OccurrenceIdSchema = id('event').brand<'OccurrenceId'>();
export const SourceOccurrenceIdSchema = id('observation').brand<'SourceOccurrenceId'>();
export const RunIdSchema = id('run').brand<'RunId'>();
export const RevisionIdSchema = id('revision').brand<'RevisionId'>();
export type VenueId = z.infer<typeof VenueIdSchema>;
export type LocationId = z.infer<typeof LocationIdSchema>;
export type ProviderId = z.infer<typeof ProviderIdSchema>;
export type SourceId = z.infer<typeof SourceIdSchema>;
export type OccurrenceId = z.infer<typeof OccurrenceIdSchema>;
export type SourceOccurrenceId = z.infer<typeof SourceOccurrenceIdSchema>;
export type RunId = z.infer<typeof RunIdSchema>;
export type RevisionId = z.infer<typeof RevisionIdSchema>;

export function uniqueArray<T extends z.ZodType>(schema: T) {
  return z
    .array(schema)
    .refine(
      (items) => new Set(items.map((item) => JSON.stringify(item))).size === items.length,
      'Duplicate values',
    );
}
