import { z } from 'zod';
import { uniqueArray } from './primitives.js';

export const TAXONOMY_VERSION = 1 as const;
export const EVENT_TYPES = [
  { id: 'concert', label: 'Concert' },
  { id: 'comedy', label: 'Comedy' },
  { id: 'club_night', label: 'Club night' },
  { id: 'theatre_performance', label: 'Theatre/performance' },
  { id: 'talk_reading', label: 'Talk/reading' },
  { id: 'other', label: 'Other' },
] as const;
export const MUSIC_GENRES = [
  { id: 'rock', label: 'Rock' },
  { id: 'indie_alternative', label: 'Indie/alternative' },
  { id: 'pop', label: 'Pop' },
  { id: 'electronic', label: 'Electronic' },
  { id: 'hip_hop', label: 'Hip-hop' },
  { id: 'rnb_soul', label: 'R&B/soul' },
  { id: 'jazz_blues', label: 'Jazz/blues' },
  { id: 'punk_hardcore', label: 'Punk/hardcore' },
  { id: 'metal', label: 'Metal' },
  { id: 'folk_world', label: 'Folk/world' },
  { id: 'classical', label: 'Classical' },
] as const;
export const EventTypeSchema = z.enum(EVENT_TYPES.map((item) => item.id));
export const MusicGenreSchema = z.enum(MUSIC_GENRES.map((item) => item.id));
export const TaxonomyTagsSchema = z.strictObject({
  eventTypes: uniqueArray(EventTypeSchema),
  musicGenres: uniqueArray(MusicGenreSchema),
});
export type EventType = z.infer<typeof EventTypeSchema>;
export type MusicGenre = z.infer<typeof MusicGenreSchema>;
export type TaxonomyTags = z.infer<typeof TaxonomyTagsSchema>;
