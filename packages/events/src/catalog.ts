import { z } from 'zod';
import { SchemaVersionSchema } from './primitives.js';
import {
  VenueSchema,
  LocationSchema,
  SourceOccurrenceSchema,
  CanonicalOccurrenceSchema,
  RevisionSchema,
} from './records.js';

/** Validation bundle for domain references, not the durable master or a storage implementation. */
export const EventCatalogSchema = z
  .strictObject({
    schemaVersion: SchemaVersionSchema,
    venues: z.array(VenueSchema),
    locations: z.array(LocationSchema),
    sourceOccurrences: z.array(SourceOccurrenceSchema),
    occurrences: z.array(CanonicalOccurrenceSchema),
    revisions: z.array(RevisionSchema),
  })
  .superRefine((v, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
    function identities(records: { id: string; aliases?: string[] }[], label: string) {
      const seen = new Set<string>();
      for (const record of records)
        for (const key of [record.id, ...(record.aliases ?? [])]) {
          if (seen.has(key)) fail(`Duplicate ${label} ID or alias: ${key}`);
          seen.add(key);
        }
    }
    identities(v.venues, 'venue');
    identities(v.locations, 'location');
    identities(v.sourceOccurrences, 'observation');
    identities(v.occurrences, 'occurrence');
    identities(v.revisions, 'revision');
    const venues = new Map(v.venues.map((r) => [r.id, r]));
    const locations = new Map(v.locations.map((r) => [r.id, r]));
    const observations = new Map(v.sourceOccurrences.map((r) => [r.id, r]));
    const occurrences = new Map(v.occurrences.map((r) => [r.id, r]));
    const occurrenceReferences = new Set(v.occurrences.flatMap((r) => [r.id, ...r.aliases]));
    const keys = new Set<string>();
    for (const observation of v.sourceOccurrences) {
      for (const key of [observation.identity.occurrenceKey, ...observation.identity.aliases]) {
        const scoped = JSON.stringify([observation.identity.sourceId, key]);
        if (keys.has(scoped)) fail(`Duplicate source occurrence key or alias: ${scoped}`);
        keys.add(scoped);
      }
    }
    for (const venue of v.venues)
      for (const id of venue.locationIds) {
        const location = locations.get(id);
        if (!location || location.venueId !== venue.id)
          fail(`Venue location must exist and belong to venue: ${id}`);
      }
    for (const location of v.locations) {
      if (location.venueId !== null && !venues.has(location.venueId))
        fail(`Unknown location venue: ${location.venueId}`);
      const visited = new Set<string>([location.id]);
      let parentId = location.parentLocationId;
      while (parentId !== null) {
        if (visited.has(parentId)) {
          fail(`Location parent cycle: ${location.id}`);
          break;
        }
        visited.add(parentId);
        const parent = locations.get(parentId);
        if (!parent) {
          fail(`Unknown parent location: ${parentId}`);
          break;
        }
        if (parent.venueId !== location.venueId)
          fail(`Parent location belongs to a different venue: ${parentId}`);
        parentId = parent.parentLocationId;
      }
    }
    const referenced = new Set<string>();
    for (const occurrence of v.occurrences) {
      const sourceIds = new Set<string>();
      for (const id of occurrence.sourceOccurrenceIds) {
        const observation = observations.get(id);
        if (!observation) fail(`Unknown source occurrence: ${id}`);
        else sourceIds.add(observation.identity.sourceId);
        if (referenced.has(id)) fail(`Observation linked to multiple canonical occurrences: ${id}`);
        referenced.add(id);
      }
      const evidenceRefs = [
        ...occurrence.provenance.flatMap((p) => p.evidence),
        ...occurrence.facts.notices.flatMap((n) => n.evidence),
      ];
      for (const evidence of evidenceRefs) {
        if (!sourceIds.has(evidence.sourceId))
          fail(`Provenance source is not linked to occurrence: ${evidence.sourceId}`);
      }
    }
    for (const record of [...v.sourceOccurrences, ...v.occurrences]) {
      for (const id of record.facts.locationIds)
        if (!locations.has(id)) fail(`Unknown event location: ${id}`);
      for (const notice of record.facts.notices) {
        for (const id of notice.priorLocationIds)
          if (!locations.has(id)) fail(`Unknown prior location: ${id}`);
        if (
          notice.replacementOccurrenceId !== null &&
          !occurrenceReferences.has(notice.replacementOccurrenceId)
        )
          fail(`Unknown replacement occurrence: ${notice.replacementOccurrenceId}`);
      }
    }
    for (const revision of v.revisions) {
      const occurrence = occurrences.get(revision.occurrenceId);
      if (!occurrence) fail(`Unknown revision occurrence: ${revision.occurrenceId}`);
      else if (revision.revision > occurrence.revision)
        fail(`Revision exceeds current occurrence revision: ${revision.id}`);
    }
    for (const occurrence of v.occurrences) {
      const numbers = v.revisions
        .filter((r) => r.occurrenceId === occurrence.id)
        .map((r) => r.revision)
        .sort((a, b) => a - b);
      const base = occurrence.revisionBase ?? 1;
      if (
        numbers.length !== occurrence.revision - base ||
        numbers.some((n, i) => n !== base + i + 1)
      )
        fail(`Revision history is not contiguous for ${occurrence.id}`);
    }
  });
export type EventCatalog = z.infer<typeof EventCatalogSchema>;
