import type { EventPreview } from './events.ts';
export const PROGRAMME_BATCH_SIZE = 60;
export const eventDay = (event: Pick<EventPreview, 'day' | 'startsAt'>) =>
  event.day ?? event.startsAt.slice(0, 10);
/** Complete the final date group rather than splitting a day's listings. */
export function programmeBatchEnd<T>(
  events: T[],
  limit: number,
  day: (event: T) => string,
): number {
  let end = Math.min(events.length, Math.max(0, Math.floor(limit)));
  while (end > 0 && end < events.length && day(events[end]!) === day(events[end - 1]!)) end++;
  return end;
}
/** JSON inside a script element must not permit a source title to close that element. */
export const serializeProgrammeData = (data: unknown) =>
  JSON.stringify(data).replaceAll('<', '\\u003c');
