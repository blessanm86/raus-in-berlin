import { LocationIdSchema, ProviderRegistrySchema, SourceIdSchema } from '@raus-in-berlin/events';
export const HOME = 'https://www.astra-berlin.de/';
export const ARCHIVE = HOME + 'events';
export const SOURCE = SourceIdSchema.parse('source:astra-kulturhaus-programme');
export const VERSION = 'astra-html-v20';
export const BUILDING = LocationIdSchema.parse('location:astra-kulturhaus');
export const LIDO = LocationIdSchema.parse('location:astra-offsite-lido');
export const COLUMBIA_THEATER = LocationIdSchema.parse('location:astra-offsite-columbia-theater');
export const OFFSITE: Readonly<Record<string, ReturnType<typeof LocationIdSchema.parse>>> = {
  'COLUMBIA THEATER': COLUMBIA_THEATER,
  LIDO: LIDO,
  ...Object.fromEntries(
    [
      'Columbiahalle',
      'C-Halle',
      'SO36',
      'Postbahnhof',
      'K17',
      'Huxleys',
      'Tempodrom',
      'Bi Nuu',
      'Frannz Club',
      'Schwuz',
      'C-Club + Crystal',
      'Gretchen',
      'Badehaus',
      'Heimathafen Neukölln',
      'C-Club',
      'Kesselhaus',
      'Festsaal Kreuzberg',
      'Metropol',
      'HOLE44',
      'Uber Eats Music Hall',
      'Colombiahalle',
      'Cassoiopeia',
    ].map((name) => [
      name.toUpperCase(),
      LocationIdSchema.parse(
        'location:astra-offsite-' + name.toLowerCase().replace(/[^a-z0-9-]+/g, '-'),
      ),
    ]),
  ),
};
const extraLocations = [
  ['Tempodrom', '2013-04-08--s-eels-s-'],
  ['Bi Nuu', '2015-04-18-astra--astra--party--hits----verlegt-ins-bi-nuu-'],
  ['Frannz Club', '2013-04-18--s-karl-hyde-s-'],
  ['Schwuz', '2014-10-27-sebastien-tellier-'],
  ['C-Club + Crystal', '2015-05-07-pirate-satellite-festival'],
  ['Gretchen', '2015-07-01-the-gaslamp-killer-experience-with-the-heliocentrics'],
  ['Badehaus', '2016-07-01-the-electro-swing-revolution'],
  ['Heimathafen Neukölln', '2013-12-16-tosca'],
  ['C-Club', '2014-04-28-k-ci---jojo---band'],
  ['Kesselhaus', '2020-03-11-eno'],
  ['Festsaal Kreuzberg', '2017-08-24-ty-segall'],
  ['Metropol', '2019-09-27-kate-nash-1'],
  ['HOLE44', '2022-07-01-converge--bloodmoon'],
  ['Uber Eats Music Hall', '2024-11-07-the-last-dinner'],
  ['Colombiahalle', '2017-09-22-portugal--the-man'],
  ['Cassoiopeia', '2022-10-17-cordae'],
  ['Columbiahalle', '2009-12-18-k-i-z-'],
  ['C-Halle', '2010-02-05-milow'],
  ['SO36', '2010-05-21-dinosaur-jr-'],
  ['Postbahnhof', '2010-09-16-jason-derulo'],
  ['K17', '2011-10-06-the-rock-n-roll-wrestling-bash'],
  ['Huxleys', '2009-11-03-lily-allen'],
].map(([name, path]) => ({
  schemaVersion: 1 as const,
  id: OFFSITE[name!.toUpperCase()]!,
  aliases: [],
  name: name!,
  venueId: null,
  parentLocationId: null,
  address: null,
  sourceUrls: [HOME + 'events/' + path],
}));
/** Reviewed upcoming listing-first fragment; explicit historical replay remains opt-in. */
export const astraRegistry = ProviderRegistrySchema.parse({
  schemaVersion: 1,
  venues: [
    {
      schemaVersion: 1,
      id: 'venue:astra-kulturhaus',
      aliases: [],
      name: 'Astra Kulturhaus',
      locationIds: [BUILDING],
      state: 'enabled',
      blockedReason: null,
      sourceUrls: [HOME],
    },
  ],
  locations: [
    ...extraLocations,
    {
      schemaVersion: 1,
      id: BUILDING,
      aliases: [],
      name: 'Astra Kulturhaus',
      venueId: 'venue:astra-kulturhaus',
      parentLocationId: null,
      address: 'Revaler Straße 99, 10245 Berlin',
      sourceUrls: [HOME],
    },
    {
      schemaVersion: 1,
      id: COLUMBIA_THEATER,
      aliases: [],
      name: 'Columbia Theater',
      venueId: null,
      parentLocationId: null,
      address: null,
      sourceUrls: [HOME + 'events/2026-11-25-wasia-project'],
    },
    {
      schemaVersion: 1,
      id: LIDO,
      aliases: [],
      name: 'Lido',
      venueId: null,
      parentLocationId: null,
      address: null,
      sourceUrls: [
        HOME + 'events/2012-11-20--small-live-cafe-tour-2012-small--nyappy-go-around-the-world--',
      ],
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
      allowedHosts: ['www.astra-berlin.de'],
      entryUrls: [HOME],
      servedVenueIds: ['venue:astra-kulturhaus'],
      servedLocationIds: [BUILDING, ...Object.values(OFFSITE)],
      discovery: 'html',
      terminationRule:
        'Upcoming: complete unfiltered home and all actual advertised selectors intersecting the frozen Berlin date bounds, including the open-ended coming tail. Resolve only missing or ambiguous required facts via linked detail; never archive or detail navigation. Explicit historical/backfill scopes retain legacy archive traversal.',
      emptyResultRule:
        'No audited whole-source empty representation: missing/empty home or archive fails closed. Bounded empty ranges require complete nonempty source traversal.',
      maxRequests: 1000,
      maxDurationMs: 300000,
    },
  ],
  providers: [
    {
      schemaVersion: 1,
      id: 'provider:astra-kulturhaus',
      venueId: 'venue:astra-kulturhaus',
      sourceIds: [SOURCE],
      locationIds: [BUILDING],
      state: 'enabled',
      blockedReason: null,
      coverageContractVersion: VERSION,
      acceptanceUnit: 'whole-provider',
      fixturePaths: [
        'apps/event-collector/tests/astra-upcoming.test.ts',
        'apps/event-collector/tests/fixtures/astra-audit/examples.json',
        'apps/event-collector/tests/fixtures/astra-audit/title-apostrophe.json',
        'apps/event-collector/tests/fixtures/astra-audit/title-ampersand.json',
        'apps/event-collector/tests/fixtures/astra-audit/description-layout.json',
        'apps/event-collector/tests/fixtures/astra-audit/empty-detail.json',
        'apps/event-collector/tests/fixtures/astra-audit/title-break.json',
        'apps/event-collector/tests/fixtures/astra-audit/midnight-conflicts.json',
        'apps/event-collector/tests/fixtures/astra-audit/title-br-grammar.json',
        'apps/event-collector/tests/fixtures/astra-audit/title-escaping.json',
        'apps/event-collector/tests/fixtures/astra-audit/presentation-relocation.json',
      ],
    },
  ],
});
