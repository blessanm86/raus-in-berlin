export const MAX_VENUE_RESPONSE_BYTES = 2 * 1024 * 1024;
// Squarespace returns the full upcoming partition together with embedded past listings.
export const ZIG_ZAG_RESPONSE_LIMIT = {
  sourceId: 'source:zig-zag-jazz-club-programme',
  bytes: 4 * 1024 * 1024,
} as const;
