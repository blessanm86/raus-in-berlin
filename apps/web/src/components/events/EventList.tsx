import type { EventPreview } from '../../lib/events';
import { dateRangeLabel } from '../../lib/events';
import { EventCard } from './EventCard';

export function EventList({ events }: { events: EventPreview[] }) {
  return (
    <section aria-labelledby="event-list-heading" className="tw-browse">
      <div className="tw-list-heading mb-[22px] flex items-end justify-between gap-3">
        <h2
          id="event-list-heading"
          className="text-[23px] font-bold tracking-[-1px] min-[701px]:text-2xl"
        >
          On the horizon{' '}
          <sup className="ml-[6px] font-mono text-[11px] tracking-normal">
            {String(events.length).padStart(2, '0')}
          </sup>
        </h2>
        <p className="max-w-[85px] text-right text-[8px] tracking-[1px] min-[701px]:max-w-none min-[701px]:text-[10px]">
          {dateRangeLabel(events)}
        </p>
      </div>
      <div className="grid grid-cols-1 gap-[25px] min-[701px]:grid-cols-2 min-[1101px]:grid-cols-4">
        {events.map((event, index) => (
          <EventCard key={event.id} event={event} color={(index % 4) as 0 | 1 | 2 | 3} />
        ))}
        {events.length === 0 && (
          <p className="col-span-full border border-ink p-10">No events in this preview.</p>
        )}
      </div>
    </section>
  );
}
