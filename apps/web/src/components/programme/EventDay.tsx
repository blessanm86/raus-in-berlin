import type { EventPreview } from '../../lib/events';
import { EventRow } from './EventRow';

const dayFormat = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', weekday: 'long' });
const monthFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Berlin',
  month: 'long',
  year: 'numeric',
});
export function DateHeading({ day, idPrefix = '' }: { day: string; idPrefix?: string }) {
  const date = new Date(`${day}T12:00:00Z`);
  return (
    <h2 id={`${idPrefix}day-${day}`} data-date-heading={day} tabIndex={-1} className="wg-calendar">
      <time dateTime={day}>
        <span className="wg-weekday">{dayFormat.format(date)}</span>
        <span className="wg-day-number">{day.slice(8)}</span>
        <span className="wg-month">{monthFormat.format(date)}</span>
      </time>
    </h2>
  );
}

export function EventDay({
  day,
  events,
  idPrefix = '',
}: {
  day: string;
  events: EventPreview[];
  idPrefix?: string;
}) {
  return (
    <section className="wg-day" data-day-group aria-labelledby={`${idPrefix}day-${day}`}>
      <DateHeading day={day} idPrefix={idPrefix} />
      <ul className="wg-event-list">
        {events.map((event) => (
          <EventRow event={event} key={event.id} idPrefix={idPrefix} />
        ))}
      </ul>
    </section>
  );
}
