import { createHash } from 'node:crypto';

export const sha256 = (value: string | Uint8Array) =>
  createHash('sha256').update(value).digest('hex');

export const germanMonths = Object.freeze([
  'Januar',
  'Februar',
  'März',
  'April',
  'Mai',
  'Juni',
  'Juli',
  'August',
  'September',
  'Oktober',
  'November',
  'Dezember',
]);
export const germanShortMonths = Object.freeze(germanMonths.map((month) => month.slice(0, 3)));

/** Exact 1-based month, or zero when the selected spelling isn't present. */
export const germanMonthNumber = (month: string, abbreviated = false) =>
  (abbreviated ? germanShortMonths : germanMonths).indexOf(month) + 1;

/** Assemble already matched German date parts; the caller owns grammar and year inference. */
export function dateFromParts(day: string, month: string, year: string): string {
  return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
}
