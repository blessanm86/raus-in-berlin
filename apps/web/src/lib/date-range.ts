/** ISO calendar days: arithmetic stays independent of DST and browser timezone. */
export function validDay(day: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(day) &&
    Number.isFinite(Date.parse(`${day}T12:00:00Z`)) &&
    new Date(`${day}T12:00:00Z`).toISOString().slice(0, 10) === day
  );
}
export function berlinToday(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  return ['year', 'month', 'day']
    .map((type) => parts.find((part) => part.type === type)!.value)
    .join('-');
}
export function rangeBounds(today: string, maximum?: string) {
  if (!validDay(today)) throw new Error('Expected a valid current calendar date');
  if (maximum !== undefined) {
    if (!validDay(maximum) || maximum < today)
      throw new Error('Expected a valid maximum date on or after today');
    return { min: today, max: maximum };
  }
  const date = new Date(`${today}T12:00:00Z`);
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 7, 0, 12));
  const end = new Date(
    Date.UTC(
      last.getUTCFullYear(),
      last.getUTCMonth(),
      Math.min(date.getUTCDate(), last.getUTCDate()),
      12,
    ),
  );
  return { min: today, max: end.toISOString().slice(0, 10) };
}
export interface DateRange {
  from: string;
  to: string;
}
export function rangeError(range: DateRange, today: string, maximum?: string): string {
  const bounds = rangeBounds(today, maximum);
  if (!validDay(range.from) || !validDay(range.to))
    return 'Enter both a valid From date and To date.';
  if (range.from < bounds.min || range.to < bounds.min) return 'Choose dates on or after today.';
  if (range.from > bounds.max || range.to > bounds.max)
    return maximum
      ? 'Choose dates within the published programme.'
      : 'Choose dates no more than six months ahead.';
  if (range.to < range.from) return 'To date must be on or after From date.';
  return '';
}
export const inRange = (day: string, range: DateRange) => day >= range.from && day <= range.to;
export const readableDay = (day: string) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(new Date(`${day}T12:00:00Z`));

export type DateShortcut = 'today' | 'tomorrow' | 'weekend' | 'week' | 'month';
export function addCalendarDays(day: string, days: number) {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
export function shortcutRange(shortcut: DateShortcut, today: string): DateRange {
  if (shortcut === 'tomorrow')
    return { from: addCalendarDays(today, 1), to: addCalendarDays(today, 1) };
  const weekday = new Date(`${today}T12:00:00Z`).getUTCDay();
  if (shortcut === 'weekend') {
    const friday = weekday === 0 ? -2 : weekday === 6 ? -1 : (5 - weekday + 7) % 7;
    return {
      from: addCalendarDays(today, Math.max(0, friday)),
      to: addCalendarDays(today, friday + 2),
    };
  }
  return {
    from: today,
    to: addCalendarDays(today, shortcut === 'week' ? 6 : shortcut === 'month' ? 29 : 0),
  };
}
export function compactRange(range: DateRange, reference?: string) {
  const format = (day: string, year = false) =>
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'UTC',
      day: 'numeric',
      month: 'short',
      ...(year ? { year: 'numeric' } : {}),
    }).format(new Date(`${day}T12:00:00Z`));
  const crossYear = range.from.slice(0, 4) !== range.to.slice(0, 4);
  const showYear =
    crossYear ||
    Boolean(
      reference &&
      (range.from.slice(0, 4) !== reference.slice(0, 4) ||
        range.to.slice(0, 4) !== reference.slice(0, 4)),
    );
  if (range.from === range.to) return format(range.from, showYear);
  return `${format(range.from, showYear)} – ${format(range.to, showYear)}`;
}
