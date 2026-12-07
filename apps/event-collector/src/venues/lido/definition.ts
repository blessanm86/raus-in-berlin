import { LocationIdSchema, ProviderRegistrySchema, SourceIdSchema } from '@raus-in-berlin/events';
export const HOME = 'https://www.lido-berlin.de/';
export const SOURCE = SourceIdSchema.parse('source:lido-programme');
export const VERSION = 'lido-rails-listing-v2';
export const LOCATION = LocationIdSchema.parse('location:lido');
export const OFFSITE = {
  KESSELHAUS: LocationIdSchema.parse('location:lido-offsite-kesselhaus'),
  'COLUMBIA THEATER': LocationIdSchema.parse('location:lido-offsite-columbia-theater'),
  'FESTSAAL KREUZBERG': LocationIdSchema.parse('location:lido-offsite-festsaal-kreuzberg'),
};
/** Candidate-only accepted fragment; importing it does not activate production defaults. */
export const lidoRegistry = ProviderRegistrySchema.parse({
  schemaVersion: 1,
  venues: [
    {
      schemaVersion: 1,
      id: 'venue:lido',
      aliases: [],
      name: 'Lido',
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
      name: 'Lido',
      venueId: 'venue:lido',
      parentLocationId: null,
      address: 'Cuvrystraße 7, 10997 Berlin',
      sourceUrls: [HOME],
    },
    ...Object.entries(OFFSITE).map(([name, id]) => ({
      schemaVersion: 1 as const,
      id,
      aliases: [],
      name:
        name === 'KESSELHAUS'
          ? 'Kesselhaus'
          : name === 'COLUMBIA THEATER'
            ? 'Columbia Theater'
            : 'Festsaal Kreuzberg',
      venueId: null,
      parentLocationId: null,
      address: null,
      sourceUrls: [HOME],
    })),
  ],
  sources: [
    {
      schemaVersion: 1,
      id: SOURCE,
      adapterVersion: VERSION,
      origin: 'venue-owned',
      venuePageUrl: HOME,
      delegationUrl: null,
      allowedHosts: ['www.lido-berlin.de'],
      entryUrls: [HOME],
      servedVenueIds: ['venue:lido'],
      servedLocationIds: [LOCATION, ...Object.values(OFFSITE)],
      discovery: 'html',
      terminationRule:
        'All unfiltered root and actual advertised month/open-tail selectors close and agree on selected rows; teaser-only and competing-slot identity details resolve; no guessed archive traversal or future cutoff.',
      emptyResultRule:
        'Unexplained empty source is rejected. Bounded empty results require complete nonempty root/selector graph.',
      maxRequests: 64,
      maxDurationMs: 180000,
    },
  ],
  providers: [
    {
      schemaVersion: 1,
      id: 'provider:lido',
      venueId: 'venue:lido',
      sourceIds: [SOURCE],
      locationIds: [LOCATION],
      state: 'enabled',
      blockedReason: null,
      coverageContractVersion: VERSION,
      acceptanceUnit: 'whole-provider',
      fixturePaths: [
        'apps/event-collector/tests/fixtures/lido-audit/manifest.json',
        'apps/event-collector/tests/lido-adapter.test.ts',
      ],
    },
  ],
});
