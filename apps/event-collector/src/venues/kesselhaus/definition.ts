import { ProviderRegistrySchema, SourceIdSchema, LocationIdSchema } from '@raus-in-berlin/events';
export const HOME = 'https://www.kesselhaus.net/';
export const CALENDAR = HOME + 'de/calendar';
export const SOURCE = SourceIdSchema.parse('source:kesselhaus-programme');
export const VERSION = 'kesselhaus-angular-calendar-v5';
export const location = (key: string) =>
  LocationIdSchema.parse(
    key === 'kesselhaus' || key === 'maschinenhaus'
      ? `location:${key}`
      : `location:kesselhaus-${key}`,
  );
export const ROOM_KEYS = [
  'kesselhaus',
  'maschinenhaus',
  'soda-biergarten',
  'soda-beach-garden',
  'kulturbrauerei',
  'club23',
  'hole44',
  'huxleys',
  'modus',
  'astra',
] as const;
const names = [
  'Kesselhaus',
  'Maschinenhaus',
  'Soda Biergarten',
  'Soda Beach Garden',
  'Kulturbrauerei',
  'Club23',
  'Hole 44',
  'Huxleys',
  'MODUS',
  'Astra',
];
/** Isolated reviewed fragment only: BLE-59 owns production registration and live acceptance. */
export const kesselhausRegistry = ProviderRegistrySchema.parse({
  schemaVersion: 1,
  venues: [
    {
      schemaVersion: 1,
      id: 'venue:kesselhaus',
      aliases: [],
      name: 'Kesselhaus',
      locationIds: [location('kesselhaus')],
      state: 'enabled',
      blockedReason: null,
      sourceUrls: [CALENDAR],
    },
  ],
  locations: ROOM_KEYS.map((key, i) => ({
    schemaVersion: 1,
    id: location(key),
    aliases: [],
    name: names[i],
    venueId: key === 'kesselhaus' ? 'venue:kesselhaus' : null,
    parentLocationId: null,
    address: null,
    sourceUrls: [CALENDAR],
  })),
  sources: [
    {
      schemaVersion: 1,
      id: SOURCE,
      adapterVersion: VERSION,
      origin: 'venue-owned',
      venuePageUrl: CALENDAR,
      delegationUrl: HOME + 'main-es2015.0c48deda5d944adb0f8f.js',
      allowedHosts: ['www.kesselhaus.net', 'firestore.googleapis.com'],
      entryUrls: [CALENDAR],
      servedVenueIds: ['venue:kesselhaus'],
      servedLocationIds: ROOM_KEYS.map(location),
      discovery: 'api',
      terminationRule:
        'Finite enabled published year/month closure; exact target-month query below 500, complete ID revision joins and required details. Neighbor preloads do not establish coverage.',
      emptyResultRule:
        'Explicit empty exact target query for every enabled month; no unexplained missing query or required detail.',
      maxRequests: 12000,
      maxDurationMs: 7200000,
    },
  ],
  providers: [
    {
      schemaVersion: 1,
      id: 'provider:kesselhaus',
      venueId: 'venue:kesselhaus',
      sourceIds: [SOURCE],
      locationIds: [location('kesselhaus')],
      state: 'enabled',
      blockedReason: null,
      coverageContractVersion: VERSION,
      acceptanceUnit: 'whole-provider',
      fixturePaths: ['apps/event-collector/tests/fixtures/kesselhaus-audit/manifest.json'],
    },
  ],
});
