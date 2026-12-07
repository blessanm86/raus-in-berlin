import { findNodes } from '../../parsing/html.js';
import { resolveLegacyBerlinTime, EventTimeSchema, type EventTime } from '@raus-in-berlin/events';
import { fail } from './html.js';
export function berlinTime(date: string, time: string | null, rawText: string): EventTime {
  const parsed = new Date(date + 'T12:00:00Z');
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== date
  )
    fail('invalid-civil-date');
  const base = {
    localDate: date,
    localTime: time,
    timezone: 'Europe/Berlin' as const,
    rawText,
    interpretation:
      'Comedy Café Berlin literal civil date and explicit schedule label; unknown clocks and DST uncertainty preserved',
  };
  if (time === null)
    return EventTimeSchema.parse({ ...base, resolution: 'date_only', instant: null, offset: null });
  if (!/^\d{2}:\d{2}$/.test(time) || Number(time.slice(0, 2)) > 23 || Number(time.slice(3)) > 59)
    fail('invalid-civil-time');
  return EventTimeSchema.parse({ ...base, ...resolveLegacyBerlinTime(date, time) });
}
