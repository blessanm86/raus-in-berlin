import type { EventSchedule } from '@raus-in-berlin/events';

export function finalPerformanceDay({ show, end }: EventSchedule): string | undefined {
  if (!show) return undefined;
  // A clocked overnight show remains a performance on its start day.
  return show.resolution === 'date_only' &&
    end?.resolution === 'date_only' &&
    end.localDate >= show.localDate
    ? end.localDate
    : show.localDate;
}

export function performanceOverlaps(
  schedule: EventSchedule,
  from: string | null,
  to: string | null,
) {
  const first = schedule.show?.localDate;
  const last = finalPerformanceDay(schedule);
  return (
    first !== undefined && last !== undefined && (!from || last >= from) && (!to || first <= to)
  );
}
