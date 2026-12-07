import { ProviderRegistrySchema, SourceIdSchema, LocationIdSchema } from '@raus-in-berlin/events';
export const HOME = 'https://www.schokoladen-mitte.de/';
export const CALENDAR = HOME + 'calendar';
export const SOURCE = SourceIdSchema.parse('source:schokoladen-programme');
export const LOCATION = LocationIdSchema.parse('location:schokoladen');
export const VERSION = 'schokoladen-calendar-html-v2';
/** Reviewed fragment: BLE-51 registers it alongside Heimathafen without changing either source contract. */
export const schokoladenRegistry = ProviderRegistrySchema.parse({
  schemaVersion: 1,
  venues: [
    {
      schemaVersion: 1,
      id: 'venue:schokoladen',
      aliases: [],
      name: 'Schokoladen',
      locationIds: [LOCATION],
      state: 'enabled',
      blockedReason: null,
      sourceUrls: [HOME],
    },
  ],
  locations: [
    {
      schemaVersion: 1,
      id: LOCATION,
      aliases: [],
      name: 'Schokoladen',
      venueId: 'venue:schokoladen',
      parentLocationId: null,
      address: 'Ackerstraße 169, 10115 Berlin',
      sourceUrls: [HOME],
    },
  ],
  sources: [
    {
      schemaVersion: 1,
      id: SOURCE,
      adapterVersion: VERSION,
      origin: 'venue-owned',
      venuePageUrl: HOME,
      delegationUrl: null,
      allowedHosts: ['www.schokoladen-mitte.de', 'schokoladen-mitte.de'],
      entryUrls: [CALENDAR],
      servedVenueIds: ['venue:schokoladen'],
      servedLocationIds: [LOCATION],
      discovery: 'api',
      terminationRule:
        'All calendar ID/date rows reconcile unambiguously with all linked HTML programme pages; terminal next link absent and every advertised page visited. No month horizon.',
      emptyResultRule: 'Empty calendar plus explicit empty programme marker and no continuation.',
      maxRequests: 100,
      maxDurationMs: 120000,
    },
  ],
  providers: [
    {
      schemaVersion: 1,
      id: 'provider:schokoladen',
      venueId: 'venue:schokoladen',
      sourceIds: [SOURCE],
      locationIds: [LOCATION],
      state: 'enabled',
      blockedReason: null,
      coverageContractVersion: VERSION,
      acceptanceUnit: 'whole-provider',
      fixturePaths: ['apps/event-collector/tests/fixtures/schokoladen-audit/manifest.json'],
    },
  ],
});
