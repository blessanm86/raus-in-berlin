import { useMemo, useState } from 'react';
import { EVENT_TYPES, MUSIC_GENRES } from '@raus-in-berlin/events';
import { exampleProgramme } from '../../data/example-programme';
import { snapshotToCatalogue, berlinDate } from '../../lib/public-events';
import type { EventCatalogue } from '../../lib/events';
import {
  emptyFilters,
  matchesFilters,
  type FilterOptions,
  type FilterRecord,
} from '../../lib/filter-state';
import { ProgrammeFilterControls } from '../filters/ProgrammeFilterControls';
import { ProgrammeTheme } from '../programme/ProgrammeTheme';
import { ProgrammeHeader } from '../programme/ProgrammeHeader';
import { EventDay } from '../programme/EventDay';
const snapshot = exampleProgramme('2026-11-09T12:00:00.000Z');
export const referenceDay = berlinDate(snapshot.generatedAt);
const publishedCatalogue = snapshotToCatalogue(snapshot, `${referenceDay}T00:00:00Z`);
const publishedVenues = snapshot.venues;
type Props = { catalogue?: EventCatalogue; venues?: FilterOptions['venues'] };
/** Frozen preview of production controls; explicit fixtures isolate control behavior from source inventory. */
export function FilterConcepts({
  catalogue = publishedCatalogue,
  venues = publishedVenues,
}: Props = {}) {
  const [state, setState] = useState(emptyFilters);
  const today = catalogue.referenceDate;
  const { records, options, maximum } = useMemo(() => {
    const records = new Map<string, FilterRecord>(
      catalogue.events.map((event) => {
        const startDate = event.day ?? event.startsAt.slice(0, 10);
        const tags = event.tags ?? [];
        return [
          String(event.id),
          {
            id: String(event.id),
            startDate,
            endDate: event.endDay ?? startDate,
            venues: event.venueIds ?? [],
            types: tags.filter((t) => t.startsWith('type:')).map((t) => t.slice(5)),
            genres: tags.filter((t) => t.startsWith('genre:')).map((t) => t.slice(6)),
            text: `${event.name} ${event.venue}`,
          } satisfies FilterRecord,
        ];
      }),
    );
    const options = {
      venues: venues
        .filter((venue) => catalogue.events.some((event) => event.venueIds?.includes(venue.id)))
        .sort((a, b) => a.name.localeCompare(b.name)),
      types: EVENT_TYPES,
      genres: MUSIC_GENRES,
    };
    const maximum = [...records.values()].reduce(
      (latest, event) => (event.endDate > latest ? event.endDate : latest),
      today,
    );
    return { records, options, maximum };
  }, [catalogue, venues, today]);
  const results = catalogue.events.filter((event) =>
    matchesFilters(records.get(String(event.id))!, state, today),
  );
  const grouped = Map.groupBy(results, (event) => event.day ?? event.startsAt.slice(0, 10));
  return (
    <ProgrammeTheme referenceDate={today}>
      <div className="wg-shell fp-proposal">
        <ProgrammeHeader />
        <main>
          <div className="wg-intro">
            <h1>What’s on in Berlin</h1>
          </div>
          <ProgrammeFilterControls
            state={state}
            onChange={setState}
            today={today}
            maximum={maximum}
            options={options}
            countFor={(candidate) =>
              catalogue.events.filter((event) =>
                matchesFilters(records.get(String(event.id))!, candidate, today),
              ).length
            }
          />
          <div className="wg-days">
            {Array.from(grouped, ([day, events]) => (
              <EventDay key={day} day={day} events={events} />
            ))}
          </div>
          {!results.length && (
            <div className="wg-empty">
              <h2>No matching listings</h2>
              <p>
                Try a wider date range or remove a selection. Our saved programme does not cover
                every event in Berlin.
              </p>
              <button type="button" onClick={() => setState(emptyFilters())}>
                Show all upcoming events
              </button>
            </div>
          )}
        </main>
      </div>
    </ProgrammeTheme>
  );
}
