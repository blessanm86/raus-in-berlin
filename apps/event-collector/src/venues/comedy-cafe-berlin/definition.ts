import { ProviderRegistrySchema, SourceIdSchema, LocationIdSchema } from '@raus-in-berlin/events';
export const HOME = 'https://www.comedycafeberlin.com/',
  API = HOME + 'wp-json/tribe/events/v1/events',
  PROGRAMME = HOME + 'schedule/photo/';
export const VERSION = 'comedy-cafe-tribe-v2',
  SOURCE = SourceIdSchema.parse('source:comedy-cafe-berlin-programme');
export const MAIN = LocationIdSchema.parse('location:comedy-cafe-berlin'),
  STUDIOS = LocationIdSchema.parse('location:comedy-cafe-berlin-studios'),
  hosts = ['www.comedycafeberlin.com'];
/** Staged source fragment; native acceptance and reviewed registry rollout precede default activation. */
export const comedyCafeRegistry = ProviderRegistrySchema.parse({
  schemaVersion: 1,
  venues: [
    {
      schemaVersion: 1,
      id: 'venue:comedy-cafe-berlin',
      aliases: [],
      name: 'Comedy Café Berlin',
      locationIds: [MAIN, STUDIOS],
      state: 'enabled',
      blockedReason: null,
      sourceUrls: [PROGRAMME],
    },
  ],
  locations: [
    {
      schemaVersion: 1,
      id: MAIN,
      aliases: [],
      name: 'Comedy Café Berlin',
      venueId: 'venue:comedy-cafe-berlin',
      parentLocationId: null,
      address: 'Roseggerstr. 17, 12059 Berlin',
      sourceUrls: [HOME + 'venue/comedy-cafe-berlin/'],
    },
    {
      schemaVersion: 1,
      id: STUDIOS,
      aliases: [],
      name: 'CCB Studios',
      venueId: 'venue:comedy-cafe-berlin',
      parentLocationId: null,
      address: 'Hasenheide 12, 10967 Berlin',
      sourceUrls: [HOME + 'venue/ccb-studios/'],
    },
  ],
  sources: [
    {
      schemaVersion: 1,
      id: SOURCE,
      adapterVersion: VERSION,
      origin: 'venue-owned',
      venuePageUrl: PROGRAMME,
      delegationUrl: null,
      allowedHosts: hosts,
      entryUrls: [API],
      servedVenueIds: ['venue:comedy-cafe-berlin'],
      servedLocationIds: [MAIN, STUDIOS],
      discovery: 'api',
      terminationRule:
        'Strict starts_after previous-day overlap without implicit upper bound; stable total/total_pages, sequential reconstructed frozen-query pages and explicit terminal next absence; all official photo programme pages close and exact upcoming URL/native selected-field inventory agrees.',
      emptyResultRule:
        'Unexplained wholly empty API/programme rejected; bounded emptiness follows complete nonempty current programme and frozen-date filtering.',
      maxRequests: 80,
      maxDurationMs: 120000,
    },
  ],
  providers: [
    {
      schemaVersion: 1,
      id: 'provider:comedy-cafe-berlin',
      venueId: 'venue:comedy-cafe-berlin',
      sourceIds: [SOURCE],
      locationIds: [MAIN, STUDIOS],
      state: 'enabled',
      blockedReason: null,
      coverageContractVersion: VERSION,
      acceptanceUnit: 'whole-provider',
      fixturePaths: ['apps/event-collector/tests/fixtures/comedy-cafe-berlin-audit/manifest.json'],
    },
  ],
});
