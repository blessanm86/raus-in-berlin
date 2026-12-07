import type { EventPreview } from './events.ts';
import type { FilterRecord } from './filter-state.ts';
import { eventDay } from './programme-batches.ts';

// Positions in each chunk are shared by the compact filter index and the full details.
type FilterRow = [
  day: string,
  end: string | null,
  text: string,
  venues: string[],
  types: string[],
  genres: string[],
];
export interface ProgrammeData {
  initial: EventPreview[];
  index: [path: string | null, rows: FilterRow[]][];
}

export function filterRow(event: EventPreview): FilterRow {
  const day = eventDay(event);
  const tags = event.tags ?? [];
  return [
    day,
    event.endDay && event.endDay !== day ? event.endDay : null,
    `${event.name} ${event.venue}`,
    event.venueIds ?? [],
    tags.filter((tag) => tag.startsWith('type:')).map((tag) => tag.slice(5)),
    tags.filter((tag) => tag.startsWith('genre:')).map((tag) => tag.slice(6)),
  ];
}

export interface ProgrammeListing {
  day: string;
  read: () => EventPreview | undefined;
  load?: (() => Promise<void> | undefined) | undefined;
}

export class ProgrammeChunkMissing extends Error {}

export function programmeRecords({ initial, index }: ProgrammeData) {
  return index.flatMap(([path, rows]) => {
    let events = path === null ? initial : undefined;
    let pending: Promise<void> | undefined;
    const load =
      path === null
        ? undefined
        : () =>
            events
              ? undefined
              : (pending ??= (async () => {
                  const response = await fetch(path);
                  if (response.status === 404)
                    throw new ProgrammeChunkMissing(`Programme chunk not found: ${path}`);
                  if (!response.ok) throw new Error(`Programme chunk returned ${response.status}`);
                  const result: EventPreview[] = await response.json();
                  if (!Array.isArray(result) || result.length !== rows.length)
                    throw new Error('Invalid programme chunk');
                  events = result;
                })().finally(() => {
                  pending = undefined;
                }));
    return rows.map(([day, end, text, venues, types, genres], position) => {
      const record: FilterRecord = {
        id: `${path}:${position}`,
        startDate: day,
        endDate: end ?? day,
        text,
        venues,
        types,
        genres,
      };
      const listing: ProgrammeListing = { day, read: () => events?.[position], load };
      return { record, listing };
    });
  });
}
