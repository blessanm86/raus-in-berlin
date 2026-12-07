/** Weekly collection allows one extra day for a delayed scheduled runner.
 * Source coverage stays independent. */
export const STALE_AFTER_MS = 8 * 24 * 60 * 60 * 1000;
export const snapshotIsStale = (generatedAt: string, now: number) =>
  now - Date.parse(generatedAt) > STALE_AFTER_MS;
