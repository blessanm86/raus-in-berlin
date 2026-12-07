import { berlinDate } from '../lib/public-events.ts';

/** Fictional listings for local builds and previews; never staged for a release. */
export function exampleProgramme(generatedAt: string) {
  const localDate = berlinDate(generatedAt);
  const names = [
    'Attic',
    'Gallery',
    'Hall',
    'Loft',
    'Pavilion',
    'Stage',
    'Studio',
    'Theatre',
    'Workshop',
    'Yard',
  ];
  const venues = names.map((name) => ({
    id: `venue:example-${name.toLowerCase()}`,
    name: `Example ${name}`,
  }));
  const locations = venues.map((venue) => ({
    id: venue.id.replace('venue:', 'location:'),
    venueId: venue.id,
    name: venue.name,
    address: null,
  }));
  const source = { sourceId: 'source:example-programme', url: 'https://example.org/programme' };
  const event = {
    aliases: [],
    kind: 'performance',
    description: null,
    lifecycle: 'scheduled',
    availability: 'available',
    sourceLabels: [],
    sourceLinks: [source],
    ticketUrls: ['https://example.org/tickets'],
    notices: [],
    provenance: [],
    freshness: {
      state: 'current',
      lastConfirmedAt: generatedAt,
      lastAttemptAt: generatedAt,
      missingSince: null,
      lastCheckedAt: generatedAt,
      warnings: [],
    },
  };
  const emptySchedule = { show: null, doors: null, end: null, rawDateText: null };
  const forDay = (offset: number) => {
    const date = new Date(`${localDate}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() + offset);
    return date.toISOString().slice(0, 10);
  };
  const events = [65, 60, 12].flatMap((count, day) =>
    Array.from({ length: count }, (_, index) => ({
      ...event,
      id: `event:example-${day}-${index}`,
      title: `Berlin sample ${day + 1} · ${String(index + 1).padStart(2, '0')}`,
      locationIds: [locations[index % locations.length]!.id],
      availability: index === 1 ? 'sold_out' : 'available',
      schedule: {
        ...emptySchedule,
        show: {
          localDate: forDay(day === 2 ? 35 : day),
          localTime: null,
          timezone: 'Europe/Berlin',
          resolution: 'date_only',
          instant: null,
          offset: null,
          rawText: forDay(day === 2 ? 35 : day),
        },
      },
      classification: {
        state: 'validated',
        eventTypes: [index % 2 ? 'concert' : 'talk_reading'],
        musicGenres: index % 2 ? ['rock'] : [],
        unresolvedHeads: [],
      },
    })),
  );
  return {
    schemaVersion: 1,
    generatedAt,
    timezone: 'Europe/Berlin',
    localDate,
    scope: { locationIds: locations.map(({ id }) => id) },
    venues,
    locations,
    events,
    notices: [
      {
        ...events[0]!,
        id: 'event:example-notice',
        title: 'Sample programme notice',
        kind: 'notice',
        schedule: emptySchedule,
        notices: [
          {
            kind: 'other',
            text: 'These are fictional listings.',
            priorSchedule: null,
            priorLocationIds: [],
            replacementOccurrenceId: null,
            sources: [source],
          },
        ],
      },
    ],
    coverage: [
      {
        providerId: 'provider:example-programme',
        venueId: venues[0]!.id,
        state: 'enabled',
        selected: true,
        health: 'healthy',
        lastAttemptAt: generatedAt,
        lastAcceptedAt: generatedAt,
        sources: [
          {
            sourceId: source.sourceId,
            status: 'success',
            lastAttemptAt: generatedAt,
            scopeComplete: true,
            partitions: [
              {
                scope: { kind: 'all-published' },
                locationIds: [locations[0]!.id],
                complete: true,
                termination: 'source-end',
                recordCount: 7,
                detailFailureCount: 0,
              },
            ],
          },
        ],
      },
    ],
  };
}
