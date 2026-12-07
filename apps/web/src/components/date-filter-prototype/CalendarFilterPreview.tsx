import { useState } from 'react';
import { CalendarDateFilter, type DateFilterValue } from './CalendarDateFilter';
import { ProgrammeTheme } from '../programme/ProgrammeTheme';
import { ProgrammeHeader } from '../programme/ProgrammeHeader';
import { EventDay } from '../programme/EventDay';
import { busyCatalogue } from '../../lib/busy-catalogue';
import { addCalendarDays, inRange } from '../../lib/date-range';

/** November demo data lives only in this Storybook preview. */
const events = busyCatalogue.events.map((event) => {
  const offset = Math.round(
    (Date.parse(`${event.startsAt.slice(0, 10)}T12:00:00Z`) - Date.parse('2026-10-30T12:00:00Z')) /
      86_400_000,
  );
  return {
    ...event,
    startsAt: `${addCalendarDays('2026-11-08', offset)}${event.startsAt.slice(10)}`,
  };
});
export function CalendarFilterPreview() {
  const [value, setValue] = useState<DateFilterValue | undefined>();
  const filtered = value
    ? events.filter((event) => inRange(event.startsAt.slice(0, 10), value.range))
    : events;
  const groups = Map.groupBy(filtered, (event) => event.startsAt.slice(0, 10));
  return (
    <ProgrammeTheme>
      <div className="wg-shell">
        <ProgrammeHeader />
        <main>
          <div className="cd-preview-intro">
            <h1>Good nights. Zero excuses.</h1>
            <p>Fictional events · 8–10 November 2026</p>
          </div>
          <div className="cd-preview-toolbar">
            <CalendarDateFilter
              value={value}
              onChange={setValue}
              today="2026-11-08"
              maximum="2030-12-31"
            />
            <p role="status" aria-label="Matching events" aria-live="polite">
              {filtered.length} events
            </p>
          </div>
          {groups.size ? (
            <div className="wg-days">
              {Array.from(groups, ([day, events]) => (
                <EventDay key={day} day={day} events={events} />
              ))}
            </div>
          ) : (
            <p className="cd-preview-empty">
              No events on these dates. Clear the date filter or choose another range.
            </p>
          )}
        </main>
      </div>
    </ProgrammeTheme>
  );
}
