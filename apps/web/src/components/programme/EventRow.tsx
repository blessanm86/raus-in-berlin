import type { EventPreview } from '../../lib/events';
import { displayEventTitle } from '../../lib/display-title';
const timeFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Berlin',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
export function EventRow({ event, idPrefix = '' }: { event: EventPreview; idPrefix?: string }) {
  const primary = event.sourceLinks?.[0];
  const title = displayEventTitle(event.name);
  const dateTime = event.timeDateTime === undefined ? event.startsAt : event.timeDateTime;
  const time = event.timeLabel ?? timeFormat.format(new Date(event.startsAt));
  return (
    <li
      id={`${idPrefix}${event.id}`}
      className="wg-event"
      data-event-id={event.id}
      data-event-day={event.day ?? event.startsAt.slice(0, 10)}
      data-end-day={event.endDay}
      data-venue-ids={event.venueIds ? JSON.stringify(event.venueIds) : undefined}
      data-event-title={event.name}
      data-event-venue={event.venue}
      data-genre={event.genre}
      data-tags={event.tags ? JSON.stringify(event.tags) : undefined}
      data-expires-at={event.expiresAt}
      data-expires-on={event.expiresOn}
    >
      <div className="wg-event-main">
        {event.genre && event.genre !== 'N/A' && (
          <span className="wg-event-genre">{event.genre}</span>
        )}
        <h3>
          {primary ? (
            <a href={primary.url} data-outbound="event">
              {title}
            </a>
          ) : (
            title
          )}
        </h3>
        {Boolean(event.statusLabels?.length) && (
          <p className="wg-event-status">{event.statusLabels!.join(' · ')}</p>
        )}
        {event.scheduleNote && <p className="wg-event-note">{event.scheduleNote}</p>}
      </div>
      <p className="wg-venue">{event.venue}</p>
      {dateTime ? (
        <time className="wg-time" dateTime={dateTime}>
          {time}
        </time>
      ) : (
        <span className="wg-time">{time}</span>
      )}
    </li>
  );
}
