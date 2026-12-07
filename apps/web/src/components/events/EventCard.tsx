import { eventLabels } from '../../lib/events';
import type { EventPreview } from '../../lib/events';

export interface EventCardProps {
  event: EventPreview;
  color?: 0 | 1 | 2 | 3;
}

export function EventCard({ event, color = 0 }: EventCardProps) {
  const labels = eventLabels(event);
  return (
    <article className={`tw-event tw-event-${color} relative flex flex-col`}>
      <p className="tw-tag text-[9px] uppercase tracking-[1px]">{event.genre}</p>
      <h3 className="tw-event-title font-display">{event.name}</h3>
      <p className="tw-venue">{event.venue}</p>
      <time dateTime={event.startsAt} className="tw-event-bottom flex items-center justify-between">
        <span>
          {labels.day} <b className="ml-[7px]">{labels.date}</b>
        </span>
        <b>{labels.time}</b>
      </time>
      <span className="tw-serial">BER / {String(event.id).padStart(4, '0')}</span>
    </article>
  );
}
