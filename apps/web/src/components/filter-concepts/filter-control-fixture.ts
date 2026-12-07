import type { EventCatalogue, EventPreview } from '../../lib/events';
import type { FilterOptions } from '../../lib/filter-state';

/** Synthetic control cases, never collector facts. Expectations below are independent of the matcher. */
export const filterVenues: FilterOptions['venues'] = [
  { id: 'venue:fixture-astra', name: 'Astra Kulturhaus' },
  { id: 'venue:fixture-badehaus', name: 'Badehaus' },
  { id: 'venue:fixture-theatre', name: 'Fixture Theatre' },
];
const [astra, badehaus, theatre] = filterVenues;
const typeLabels: Record<string, string> = {
  concert: 'Concert',
  club_night: 'Club night',
  theatre_performance: 'Theatre',
  comedy: 'Comedy',
  talk_reading: 'Reading',
};
const genreLabels: Record<string, string> = {
  rock: 'Rock',
  jazz_blues: 'Jazz / Blues',
  electronic: 'Electronic',
  pop: 'Pop',
};
function event(
  number: number,
  name: string,
  day: string,
  venues: typeof filterVenues,
  type = '',
  genre = '',
  endDay = day,
): EventPreview {
  return {
    id: `fixture:${String(number).padStart(2, '0')}`,
    name: `Synthetic ${name}`,
    venue: venues.map((venue) => venue.name).join(' · '),
    venueIds: venues.map((venue) => venue.id),
    startsAt: `${day}T18:00:00Z`,
    day,
    endDay,
    timeLabel: '19:00',
    timeDateTime: `${day}T18:00:00Z`,
    tags: [...(type ? [`type:${type}`] : []), ...(genre ? [`genre:${genre}`] : [])],
    genre: [typeLabels[type], genreLabels[genre]].filter(Boolean).join(' · '),
    sourceLinks: [
      { url: `https://example.org/synthetic/${number}`, label: 'Synthetic venue source' },
    ],
  };
}
export const filterCatalogue: EventCatalogue = {
  referenceDate: '2026-11-18',
  events: [
    event(
      8,
      'Overnight Session',
      '2026-11-17',
      [badehaus!],
      'club_night',
      'electronic',
      '2026-11-18',
    ),
    event(1, 'Quartz', '2026-11-18', [astra!], 'concert', 'rock'),
    event(3, 'After Hours', '2026-11-18', [badehaus!], 'club_night', 'rock'),
    event(6, 'Laugh Lines', '2026-11-18', [theatre!], 'comedy'),
    event(7, 'Open Programme', '2026-11-18', [badehaus!]),
    event(2, 'Blue Hour', '2026-11-19', [astra!], 'concert', 'jazz_blues'),
    event(4, 'Shared Stage', '2026-11-20', [astra!, badehaus!], 'concert', 'rock'),
    event(5, 'The Play', '2026-11-21', [theatre!], 'theatre_performance'),
    event(9, 'Pop Session', '2026-11-24', [astra!], 'concert', 'pop'),
    event(10, 'Winter Reading', '2026-12-20', [theatre!], 'talk_reading'),
  ],
};

// Literal expected memberships: do not derive these with matchesFilters or the fixture's fields.
export const filterOracle = {
  all: [
    'fixture:01',
    'fixture:02',
    'fixture:03',
    'fixture:04',
    'fixture:05',
    'fixture:06',
    'fixture:07',
    'fixture:08',
    'fixture:09',
    'fixture:10',
  ],
  astra: ['fixture:01', 'fixture:02', 'fixture:04', 'fixture:09'],
  badehaus: ['fixture:03', 'fixture:04', 'fixture:07', 'fixture:08'],
  venueUnion: [
    'fixture:01',
    'fixture:02',
    'fixture:03',
    'fixture:04',
    'fixture:07',
    'fixture:08',
    'fixture:09',
  ],
  rock: ['fixture:01', 'fixture:03', 'fixture:04'],
  rockConcert: ['fixture:01', 'fixture:04'],
  today: ['fixture:01', 'fixture:03', 'fixture:06', 'fixture:07', 'fixture:08'],
  todayBadehaus: ['fixture:03', 'fixture:07', 'fixture:08'],
  quartz: ['fixture:01'],
} as const;
