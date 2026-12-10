export const MAX_VENUE_RESPONSE_BYTES = 2 * 1024 * 1024;
export const MAX_VENUE_GRAPH_BYTES = 128 * 1024 * 1024;
export const MAX_VENUE_GRAPH_REQUESTS = 3000;
// Squarespace returns the full upcoming partition together with embedded past listings.
export const ZIG_ZAG_RESPONSE_LIMIT = {
  sourceId: 'source:zig-zag-jazz-club-programme',
  bytes: 4 * 1024 * 1024,
} as const;

export const venueResponseLimit = (sourceId: string) =>
  sourceId === ZIG_ZAG_RESPONSE_LIMIT.sourceId
    ? ZIG_ZAG_RESPONSE_LIMIT.bytes
    : MAX_VENUE_RESPONSE_BYTES;
