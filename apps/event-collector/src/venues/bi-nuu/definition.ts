import { ProviderRegistrySchema, SourceIdSchema, LocationIdSchema } from '@raus-in-berlin/events';
export const HOME = 'https://binuu.de',
  EN = HOME + '/en/events',
  DE = HOME + '/de/events';
export const VERSION = 'bi-nuu-programme-v1',
  SOURCE = SourceIdSchema.parse('source:bi-nuu-programme'),
  LOCATION = LocationIdSchema.parse('location:bi-nuu');
export const biNuuRegistry = ProviderRegistrySchema.parse({
  schemaVersion: 1,
  venues: [
    {
      schemaVersion: 1,
      id: 'venue:bi-nuu',
      aliases: [],
      name: 'Bi Nuu',
      locationIds: [LOCATION],
      state: 'enabled',
      blockedReason: null,
      sourceUrls: [EN, DE],
    },
  ],
  locations: [
    {
      schemaVersion: 1,
      id: LOCATION,
      aliases: [],
      name: 'Bi Nuu',
      venueId: 'venue:bi-nuu',
      parentLocationId: null,
      address: 'U-Bahnhof Schlesisches Tor, 10997 Berlin',
      sourceUrls: [EN],
    },
  ],
  sources: [
    {
      schemaVersion: 1,
      id: SOURCE,
      adapterVersion: VERSION,
      origin: 'venue-owned',
      venuePageUrl: EN,
      delegationUrl: null,
      allowedHosts: ['binuu.de'],
      entryUrls: [EN, DE],
      servedVenueIds: ['venue:bi-nuu'],
      servedLocationIds: [LOCATION],
      discovery: 'html',
      terminationRule:
        'Both complete unfiltered SSR programme inventories must match their selected hydration records and close; follow each union occurrence detail required for published labelled doors and selected field authority. No guessed API, archive or future horizon.',
      emptyResultRule:
        'Unexplained empty inventories fail; a bounded empty selection needs complete nonempty official inventories.',
      maxRequests: 100,
      maxDurationMs: 240000,
    },
  ],
  providers: [
    {
      schemaVersion: 1,
      id: 'provider:bi-nuu',
      venueId: 'venue:bi-nuu',
      sourceIds: [SOURCE],
      locationIds: [LOCATION],
      state: 'enabled',
      blockedReason: null,
      coverageContractVersion: VERSION,
      acceptanceUnit: 'whole-provider',
      fixturePaths: ['apps/event-collector/tests/fixtures/bi-nuu/manifest.json'],
    },
  ],
});
