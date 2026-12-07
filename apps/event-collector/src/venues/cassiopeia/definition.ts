import { ProviderRegistrySchema, SourceIdSchema, LocationIdSchema } from '@raus-in-berlin/events';
export const HOME = 'https://www.cassiopeia-berlin.de/';
export const VERSION = 'cassiopeia-html-v1';
export const CLUB = SourceIdSchema.parse('source:cassiopeia-club');
export const GARDEN = SourceIdSchema.parse('source:cassiopeia-sommergarten');
export const BUILDING = LocationIdSchema.parse('location:cassiopeia');
export const GARDEN_LOCATION = LocationIdSchema.parse('location:cassiopeia-sommergarten');
export const hosts = ['www.cassiopeia-berlin.de', 'cassiopeia-berlin.de'];
/** Independent reviewed fragment; BLE-55 owns default production registry enablement. */
export const cassiopeiaRegistry = ProviderRegistrySchema.parse({
  schemaVersion: 1,
  venues: [
    {
      schemaVersion: 1,
      id: 'venue:cassiopeia',
      aliases: [],
      name: 'Cassiopeia',
      locationIds: [BUILDING, GARDEN_LOCATION],
      state: 'enabled',
      blockedReason: null,
      sourceUrls: [HOME],
    },
  ],
  locations: [
    {
      schemaVersion: 1,
      id: BUILDING,
      aliases: [],
      name: 'Cassiopeia Berlin',
      venueId: 'venue:cassiopeia',
      parentLocationId: null,
      address: 'Revaler Straße 99, 10245 Berlin',
      sourceUrls: [HOME + 'eventlocation'],
    },
    {
      schemaVersion: 1,
      id: GARDEN_LOCATION,
      aliases: [],
      name: 'Cassiopeia Sommergarten',
      venueId: 'venue:cassiopeia',
      parentLocationId: BUILDING,
      address: 'Revaler Straße 99, 10245 Berlin',
      sourceUrls: [HOME + 'sommergarten'],
    },
  ],
  sources: [
    { id: CLUB, path: 'club', location: BUILDING },
    { id: GARDEN, path: 'sommergarten', location: GARDEN_LOCATION },
  ].map((source) => ({
    schemaVersion: 1,
    id: source.id,
    adapterVersion: VERSION,
    origin: 'venue-owned',
    venuePageUrl: HOME + source.path,
    delegationUrl: null,
    allowedHosts: hosts,
    entryUrls: [HOME + source.path],
    servedVenueIds: ['venue:cassiopeia'],
    servedLocationIds: [source.location],
    discovery: 'html',
    terminationRule:
      'All actual unfiltered pages with matching page/total labels and next/previous identity; all linked event details validated. No month/category horizon.',
    emptyResultRule:
      'Visible event-list-wrapper w-dyn-empty event message, zero cards, no continuation. Other menu/gallery/booking emptiness is not programme proof.',
    maxRequests: 160,
    maxDurationMs: 180000,
  })),
  providers: [
    {
      schemaVersion: 1,
      id: 'provider:cassiopeia',
      venueId: 'venue:cassiopeia',
      sourceIds: [CLUB, GARDEN],
      locationIds: [BUILDING, GARDEN_LOCATION],
      state: 'enabled',
      blockedReason: null,
      coverageContractVersion: VERSION,
      acceptanceUnit: 'whole-provider',
      fixturePaths: ['apps/event-collector/tests/fixtures/cassiopeia-audit/manifest.json'],
    },
  ],
});
