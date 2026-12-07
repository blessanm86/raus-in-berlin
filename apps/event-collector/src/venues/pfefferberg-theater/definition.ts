import { LocationIdSchema, ProviderRegistrySchema, SourceIdSchema } from '@raus-in-berlin/events';
export const HOME = 'https://pfefferberg-theater.de/';
export const VERSION = 'pfefferberg-html-v2';
export const BUILDING = LocationIdSchema.parse('location:pfefferberg-theater');
export const THEATERSAAL = LocationIdSchema.parse('location:pfefferberg-theatersaal');
export const GLASPALAST = LocationIdSchema.parse('location:pfefferberg-glaspalast');
export const calendars = [
  {
    id: SourceIdSchema.parse('source:pfefferberg-theatersaal'),
    path: 'spielplan/kalender/',
    heading: 'Theatersaal',
    location: THEATERSAAL,
  },
  {
    id: SourceIdSchema.parse('source:pfefferberg-glaspalast'),
    path: 'spielplan/maerchenimglaspalast26_27/',
    heading: 'Märchen im Glaspalast',
    location: GLASPALAST,
  },
  {
    id: SourceIdSchema.parse('source:pfefferberg-special'),
    path: 'spielplan/sonderveranstaltungen/',
    heading: 'Sonderveranstaltungen',
    location: BUILDING,
  },
] as const;
/** Reviewed independent fragment. BLE-66 owns production registration after acceptance. */
export const pfefferbergRegistry = ProviderRegistrySchema.parse({
  schemaVersion: 1,
  venues: [
    {
      schemaVersion: 1,
      id: 'venue:pfefferberg-theater',
      aliases: [],
      name: 'Pfefferberg Theater',
      locationIds: [BUILDING, THEATERSAAL, GLASPALAST],
      state: 'enabled',
      blockedReason: null,
      sourceUrls: [HOME],
    },
  ],
  locations: [
    { id: BUILDING, name: 'Pfefferberg Theater', parent: null, path: '' },
    {
      id: THEATERSAAL,
      name: 'Pfefferberg Theater — Theatersaal',
      parent: BUILDING,
      path: 'spielplan/kalender/',
    },
    {
      id: GLASPALAST,
      name: 'Pfefferberg Theater — Glaspalast',
      parent: BUILDING,
      path: 'maerchenimglaspalast/',
    },
  ].map((l) => ({
    schemaVersion: 1,
    id: l.id,
    aliases: [],
    name: l.name,
    venueId: 'venue:pfefferberg-theater',
    parentLocationId: l.parent,
    address: 'Schönhauser Allee 176, 10119 Berlin',
    sourceUrls: [HOME + l.path],
  })),
  sources: calendars.map((c) => ({
    schemaVersion: 1,
    id: c.id,
    adapterVersion: VERSION,
    origin: 'venue-owned',
    venuePageUrl: HOME + c.path,
    delegationUrl: null,
    allowedHosts: ['pfefferberg-theater.de', 'www.pfefferberg-theater.de'],
    entryUrls: [HOME + c.path],
    servedVenueIds: ['venue:pfefferberg-theater'],
    servedLocationIds: [c.location],
    discovery: 'html',
    terminationRule:
      'Entire unfiltered card DOM through HTML end, including dates beyond month navigator; all in-scope linked occurrence details agree. In upcoming mode only, a strictly past resolved slot with two agreeing empty selected-date/explicit no-current-dates copies is retained as retired-context evidence, never a new observation or cancellation. Out-of-bound historical details are not fetched. Changed pagination or required-detail failure is incomplete.',
    emptyResultRule:
      'No reviewed whole-calendar empty representation: empty source fails closed. A date-bounded empty subset requires a complete nonempty inventory and required details.',
    maxRequests: 1000,
    maxDurationMs: 180000,
  })),
  providers: [
    {
      schemaVersion: 1,
      id: 'provider:pfefferberg-theater',
      venueId: 'venue:pfefferberg-theater',
      sourceIds: calendars.map((c) => c.id),
      locationIds: [BUILDING, THEATERSAAL, GLASPALAST],
      state: 'enabled',
      blockedReason: null,
      coverageContractVersion: VERSION,
      acceptanceUnit: 'whole-provider',
      fixturePaths: ['apps/event-collector/tests/fixtures/pfefferberg-audit/manifest.json'],
    },
  ],
});
