const formatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Berlin',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
  timeZoneName: 'longOffset',
});

export function berlinTimeAt(instant: number | Date) {
  const parts = formatter.formatToParts(instant);
  const part = (name: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === name)?.value;
  return {
    date: `${part('year')}-${part('month')}-${part('day')}`,
    time: `${part('hour')}:${part('minute')}:${part('second')}`,
    offset: part('timeZoneName')?.replace('GMT', '') || '+00:00',
  };
}

export function possibleInstants(date: string, time: string) {
  const normalized = time.length === 5 ? `${time}:00` : time;
  const guess = Date.parse(`${date}T${normalized}Z`);
  if (!Number.isFinite(guess)) return [];
  const offsets = new Set(
    [-86400000, 0, 86400000].map((delta) => berlinTimeAt(guess + delta).offset),
  );
  return [...offsets]
    .map((offset) => {
      // Historical Berlin offsets can include seconds; ISO Date.parse cannot parse those offsets.
      const match = /^([+-])(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(offset);
      if (!match) return NaN;
      const seconds =
        (Number(match[2]) * 3600 + Number(match[3]) * 60 + Number(match[4] ?? 0)) *
        (match[1] === '-' ? -1 : 1);
      return guess - seconds * 1000;
    })
    .filter((ms) => {
      if (!Number.isFinite(ms)) return false;
      const wall = berlinTimeAt(ms);
      return wall.date === date && wall.time === normalized;
    });
}

/** Resolve a literal Berlin clock without selecting one side of a DST overlap. */
export function resolveBerlinCivilTime(
  date: string,
  time: string | null,
  offsets?: readonly string[],
) {
  if (time === null) return { resolution: 'date_only' as const, instant: null, offset: null };
  const candidates = possibleInstants(date, time).filter(
    (ms) => !offsets || offsets.includes(berlinTimeAt(ms).offset),
  );
  if (candidates.length !== 1)
    return {
      resolution: candidates.length ? ('ambiguous' as const) : ('nonexistent' as const),
      instant: null,
      offset: null,
    };
  const ms = candidates[0]!;
  return {
    resolution: 'resolved' as const,
    instant: new Date(ms).toISOString(),
    offset: berlinTimeAt(ms).offset,
  };
}

/** Preserve existing adapters' minute precision and modern CET/CEST offsets. */
export function resolveLegacyBerlinTime(date: string, time: string | null) {
  if (time !== null && !/^\d{2}:\d{2}$/.test(time))
    return { resolution: 'nonexistent' as const, instant: null, offset: null };
  return resolveBerlinCivilTime(date, time, ['+01:00', '+02:00']);
}
