import type { EventPreview } from './events';

/** Synthetic display stress only: never collector facts or production data. */
export function usabilityEvents(today: string): EventPreview[] {
  return [75, 50, 3].flatMap((count, offset) => {
    const date = new Date(`${today}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() + offset);
    const day = date.toISOString().slice(0, 10);
    return Array.from({ length: count }, (_, index): EventPreview => ({
      id: `synthetic-usability-${offset}-${index}`,
      name:
        index === 0
          ? `Synthetic ${'extraordinarilylongunbrokentitle'.repeat(5)}`
          : `Synthetic programme ${offset + 1} / ${index + 1}`,
      venue:
        index === 0
          ? 'Synthetic venue with an unusually long room and neighbourhood name in Berlin'
          : 'Synthetic venue',
      startsAt: `${day}T18:00:00Z`,
      day,
      endDay: day,
      genre: index === 1 ? '' : 'Concert · Rock',
      tags: index === 1 ? [] : ['type:concert', 'genre:rock'],
      timeLabel: index === 1 ? 'N/A' : index === 2 ? '02:30 · DST ambiguous' : '19:00',
      timeDateTime: index === 1 || index === 2 ? null : `${day}T18:00:00Z`,
      ...(index === 2 ? { scheduleNote: 'Synthetic time uncertainty; check the venue.' } : {}),
      statusLabels:
        index === 3
          ? ['Cancelled']
          : index === 4
            ? ['Postponed']
            : index === 5
              ? ['Rescheduled']
              : index === 6
                ? ['Sold out']
                : [],
      sourceLinks: [
        { url: 'https://example.org/synthetic-programme', label: 'Synthetic venue source' },
      ],
    }));
  });
}
