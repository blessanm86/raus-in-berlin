import { z } from 'zod';
import { InstantSchema, NonEmptyTextSchema } from './primitives.js';
import { berlinTimeAt, possibleInstants } from './civil-time.js';
export { berlinTimeAt, resolveBerlinCivilTime, resolveLegacyBerlinTime } from './civil-time.js';

export const LocalDateSchema = z.iso.date();
export const LocalTimeSchema = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/);
export const BerlinTimezoneSchema = z.literal('Europe/Berlin');

/** No time coercion, midnight defaults, year inference or automatic DST resolution. */
export const EventTimeSchema = z
  .strictObject({
    localDate: LocalDateSchema,
    localTime: LocalTimeSchema.nullable(),
    timezone: BerlinTimezoneSchema,
    resolution: z.enum(['date_only', 'unresolved', 'ambiguous', 'nonexistent', 'resolved']),
    instant: InstantSchema.nullable(),
    offset: z
      .string()
      .regex(/^[+-](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/)
      .nullable(),
    rawText: NonEmptyTextSchema.nullable(),
    interpretation: NonEmptyTextSchema,
  })
  .superRefine((value, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
    if (value.resolution === 'date_only') {
      if (value.localTime !== null || value.instant !== null || value.offset !== null)
        fail('Date-only values cannot supply a time, instant or offset');
      return;
    }
    if (value.localTime === null) {
      fail('Timed values require a local time');
      return;
    }
    const candidates = possibleInstants(value.localDate, value.localTime);
    if (value.resolution === 'resolved') {
      if (value.instant === null || value.offset === null) {
        fail('Resolved time requires an instant and explicit offset');
        return;
      }
      const ms = Date.parse(value.instant);
      if (!candidates.includes(ms) || berlinTimeAt(ms).offset !== value.offset)
        fail('Instant/offset does not match the Berlin local date and time');
    } else {
      if (value.instant !== null || value.offset !== null)
        fail('Unresolved times cannot invent an instant or offset');
      if (value.resolution === 'ambiguous' && candidates.length < 2)
        fail('Ambiguous time must be a Berlin DST overlap');
      if (value.resolution === 'nonexistent' && candidates.length !== 0)
        fail('Nonexistent time must be a Berlin DST gap');
    }
  });
export const EventScheduleSchema = z.strictObject({
  show: EventTimeSchema.nullable(),
  doors: EventTimeSchema.nullable(),
  end: EventTimeSchema.nullable(),
  rawDateText: NonEmptyTextSchema.nullable(),
});
export type EventTime = z.infer<typeof EventTimeSchema>;
export type EventSchedule = z.infer<typeof EventScheduleSchema>;
