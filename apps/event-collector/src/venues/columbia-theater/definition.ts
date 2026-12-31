import { ProviderRegistrySchema, SourceIdSchema, LocationIdSchema } from '@raus-in-berlin/events';
export const HOME = 'https://columbia-theater.de/';
export const VERSION = 'columbia-theater-programme-v1';
export const SOURCE = SourceIdSchema.parse('source:columbia-theater-programme');
export const LOCATION = LocationIdSchema.parse('location:columbia-theater');
export const METROPOL = LocationIdSchema.parse('location:columbia-theater-offsite-metropol');
export const HOLE44 = LocationIdSchema.parse('location:columbia-theater-offsite-hole44');
export const FRANNZ = LocationIdSchema.parse('location:columbia-theater-offsite-frannz');
export const LIDO = LocationIdSchema.parse('location:columbia-theater-offsite-lido');
export const columbiaTheaterRegistry = ProviderRegistrySchema.parse({
  schemaVersion: 1,
  venues: [
    {
      schemaVersion: 1,
      id: 'venue:columbia-theater',
      aliases: [],
      name: 'Columbia Theater',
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
      name: 'Columbia Theater',
      venueId: 'venue:columbia-theater',
      parentLocationId: null,
      address: null,
      sourceUrls: [HOME],
    },
    {
      schemaVersion: 1,
      id: METROPOL,
      aliases: [],
      name: 'METROPOL',
      venueId: null,
      parentLocationId: null,
      address: null,
      sourceUrls: [HOME, 'https://metropol-berlin.de/'],
    },
    {
      schemaVersion: 1,
      id: HOLE44,
      aliases: [],
      name: 'Hole44',
      venueId: null,
      parentLocationId: null,
      address: null,
      sourceUrls: [HOME, 'https://hole-berlin.de/'],
    },
    {
      schemaVersion: 1,
      id: FRANNZ,
      aliases: [],
      name: 'Frannz Club',
      venueId: null,
      parentLocationId: null,
      address: null,
      sourceUrls: [HOME, 'https://frannz.eu/'],
    },
    {
      schemaVersion: 1,
      id: LIDO,
      aliases: [],
      name: 'Lido',
      venueId: null,
      parentLocationId: null,
      address: null,
      sourceUrls: [HOME, 'https://www.lido-berlin.de/'],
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
      allowedHosts: ['columbia-theater.de'],
      entryUrls: [HOME],
      servedVenueIds: ['venue:columbia-theater'],
      servedLocationIds: [LOCATION, METROPOL, HOLE44, FRANNZ, LIDO],
      discovery: 'html',
      terminationRule:
        'Atomic unfiltered closed events section and native card/projection bijection, canonical URL/visible date agreement and explicit footer; no continuation or unexplained empty inventory.',
      emptyResultRule:
        'No whole-source empty representation established; bounded emptiness requires complete nonempty source inventory.',
      maxRequests: 8,
      maxDurationMs: 120000,
    },
  ],
  providers: [
    {
      schemaVersion: 1,
      id: 'provider:columbia-theater',
      venueId: 'venue:columbia-theater',
      sourceIds: [SOURCE],
      locationIds: [LOCATION],
      state: 'enabled',
      blockedReason: null,
      coverageContractVersion: VERSION,
      acceptanceUnit: 'whole-provider',
      fixturePaths: ['apps/event-collector/tests/fixtures/columbia-theater/manifest.json'],
    },
  ],
});
