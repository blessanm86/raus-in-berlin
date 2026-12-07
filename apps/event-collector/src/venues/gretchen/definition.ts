import { ProviderRegistrySchema, SourceIdSchema, LocationIdSchema } from '@raus-in-berlin/events';
export const HOME = 'https://www.gretchen-club.de/';
export const VERSION = 'gretchen-programme-v1';
export const SOURCE = SourceIdSchema.parse('source:gretchen-programme');
export const LOCATION = LocationIdSchema.parse('location:gretchen');
export const BOX1 = LocationIdSchema.parse('location:gretchen-box1');
export const BOX2 = LocationIdSchema.parse('location:gretchen-box2');
export const HUXLEYS = LocationIdSchema.parse('location:gretchen-offsite-huxleys');
export const gretchenRegistry = ProviderRegistrySchema.parse({
  schemaVersion: 1,
  venues: [
    {
      schemaVersion: 1,
      id: 'venue:gretchen',
      aliases: [],
      name: 'Gretchen',
      locationIds: [LOCATION, BOX1, BOX2],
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
      name: 'Gretchen',
      venueId: 'venue:gretchen',
      parentLocationId: null,
      address: null,
      sourceUrls: [HOME],
    },
    ...[BOX1, BOX2].map((id, i) => ({
      schemaVersion: 1,
      id,
      aliases: [],
      name: `Gretchen BOX${i + 1}`,
      venueId: 'venue:gretchen',
      parentLocationId: LOCATION,
      address: null,
      sourceUrls: [HOME],
    })),
    {
      schemaVersion: 1,
      id: HUXLEYS,
      aliases: [],
      name: 'Huxleys am Hermannplatz',
      venueId: null,
      parentLocationId: null,
      address: null,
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
      allowedHosts: ['www.gretchen-club.de'],
      entryUrls: [HOME],
      servedVenueIds: ['venue:gretchen'],
      servedLocationIds: [LOCATION, BOX1, BOX2, HUXLEYS],
      discovery: 'html',
      terminationRule:
        'Closed atomic unfiltered dates inventory, selected detail-link/native-ID closure, featured views resolve to cards, complete document/footer and no continuation.',
      emptyResultRule:
        'Whole-source emptiness unproved; bounded emptiness requires complete nonempty programme.',
      maxRequests: 8,
      maxDurationMs: 120000,
    },
  ],
  providers: [
    {
      schemaVersion: 1,
      id: 'provider:gretchen',
      venueId: 'venue:gretchen',
      sourceIds: [SOURCE],
      locationIds: [LOCATION, BOX1, BOX2],
      state: 'enabled',
      blockedReason: null,
      coverageContractVersion: VERSION,
      acceptanceUnit: 'whole-provider',
      fixturePaths: ['apps/event-collector/tests/fixtures/gretchen/manifest.json'],
    },
  ],
});
