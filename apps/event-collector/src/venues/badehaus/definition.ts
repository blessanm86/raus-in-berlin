import { ProviderRegistrySchema, SourceIdSchema, LocationIdSchema } from '@raus-in-berlin/events';
export const HOME = 'https://badehaus-berlin.com/';
export const VERSION = 'badehaus-html-v2';
export const SOURCE = SourceIdSchema.parse('source:badehaus-programme');
export const LOCATION = LocationIdSchema.parse('location:badehaus');
export const BINUU = LocationIdSchema.parse('location:badehaus-offsite-binuu');
export const hosts = ['badehaus-berlin.com'];
export const CALENDARS = ['events', 'concerts', 'parties', 'highlights'] as const;
export const CATEGORIES = ['concert', 'party', 'quiz', 'session', 'interactive'] as const;
/** Independent fragment; default enablement belongs to BLE-147 acceptance. */
export const badehausRegistry = ProviderRegistrySchema.parse({
  schemaVersion: 1,
  venues: [
    {
      schemaVersion: 1,
      id: 'venue:badehaus',
      aliases: [],
      name: 'Badehaus',
      locationIds: [LOCATION],
      state: 'enabled',
      blockedReason: null,
      sourceUrls: [HOME + 'events/'],
    },
  ],
  locations: [
    {
      schemaVersion: 1,
      id: LOCATION,
      aliases: [],
      name: 'Badehaus Berlin',
      venueId: 'venue:badehaus',
      parentLocationId: null,
      address: 'Revaler Straße 99, Berlin',
      sourceUrls: [HOME + 'events/'],
    },
    {
      schemaVersion: 1,
      id: BINUU,
      aliases: [],
      name: 'BiNuu',
      venueId: null,
      parentLocationId: null,
      address: null,
      sourceUrls: [HOME + 'events/jugo-uergens/'],
    },
  ],
  sources: [
    {
      schemaVersion: 1,
      id: SOURCE,
      adapterVersion: VERSION,
      origin: 'venue-owned',
      venuePageUrl: HOME + 'events/',
      delegationUrl: null,
      allowedHosts: hosts,
      entryUrls: CALENDARS.map((c) => HOME + c + '/'),
      servedVenueIds: ['venue:badehaus'],
      servedLocationIds: [LOCATION, BINUU],
      discovery: 'html',
      terminationRule:
        'All four published calendars, every ALL native occurrence detail, and positively linked Concert/Party/Quiz/Session/Interactive taxonomy pages through validated sequential pagination; calendar/category unions reconcile to ALL. No unlinked date horizon.',
      emptyResultRule:
        'Only explicit Keine Veranstaltungen in expected calendar/taxonomy content with no cards or continuation. Unexplained empty ALL is rejected for review.',
      maxRequests: 160,
      maxDurationMs: 180000,
    },
  ],
  providers: [
    {
      schemaVersion: 1,
      id: 'provider:badehaus',
      venueId: 'venue:badehaus',
      sourceIds: [SOURCE],
      locationIds: [LOCATION],
      state: 'enabled',
      blockedReason: null,
      coverageContractVersion: VERSION,
      acceptanceUnit: 'whole-provider',
      fixturePaths: ['apps/event-collector/tests/fixtures/badehaus/manifest.json'],
    },
  ],
});
