import { ProviderRegistrySchema, SourceIdSchema, LocationIdSchema } from '@raus-in-berlin/events';
export const HOME = 'https://privatclub-berlin.de/';
export const VERSION = 'privatclub-programme-v1';
export const SOURCE = SourceIdSchema.parse('source:privatclub-programme');
export const LOCATION = LocationIdSchema.parse('location:privatclub');
export const hosts = ['privatclub-berlin.de'];
/** Accepted fragment only; production activation requires a separate guarded registry rollout. */
export const privatclubRegistry = ProviderRegistrySchema.parse({
  schemaVersion: 1,
  venues: [
    {
      schemaVersion: 1,
      id: 'venue:privatclub',
      aliases: [],
      name: 'Privatclub',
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
      name: 'Privatclub',
      venueId: 'venue:privatclub',
      parentLocationId: null,
      address: 'Skalitzer Straße 85-86, 10997 Berlin',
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
      allowedHosts: hosts,
      entryUrls: [HOME],
      servedVenueIds: ['venue:privatclub'],
      servedLocationIds: [LOCATION],
      discovery: 'html',
      terminationRule:
        'Complete unfiltered native-card/selected JSON-LD bijection per page; follow literal next-page footer links in sequential order to a nonempty terminal footer with no next link and correct predecessor. Never infer closure from a request cap or arbitrary date horizon.',
      emptyResultRule:
        'Unexplained empty programme is rejected; a bounded scope may be empty only after a complete nonempty official inventory closes.',
      maxRequests: 20,
      maxDurationMs: 120000,
    },
  ],
  providers: [
    {
      schemaVersion: 1,
      id: 'provider:privatclub',
      venueId: 'venue:privatclub',
      sourceIds: [SOURCE],
      locationIds: [LOCATION],
      state: 'enabled',
      blockedReason: null,
      coverageContractVersion: VERSION,
      acceptanceUnit: 'whole-provider',
      fixturePaths: ['apps/event-collector/tests/fixtures/privatclub/manifest.json'],
    },
  ],
});
