import { ProviderRegistrySchema } from '@raus-in-berlin/events';

export const HOME = 'https://heimathafen-neukoelln.de/';
export const API = `${HOME}wp-json/wp/v2/`;
export const VERSION = 'heimathafen-wp-v1';
export const VENUE = 'venue:heimathafen-neukoelln';
export const SOURCE = 'source:heimathafen-programme';
const rooms = [
  ['building', 'Heimathafen Neukölln (gesamtes Haus)'],
  ['saal', 'Saal'],
  ['studio', 'Studio'],
  ['rix', 'RIX'],
  ['hof', 'Hof'],
  ['hinterhof', 'Hinterhof'],
  ['foyer', 'Foyer'],
  ['foyer-upper', 'Oberes Foyer'],
  ['foyer-lower', 'Unteres Foyer'],
] as const;
const offsite = [
  ['rbb', 'rbb Sendesaal'],
  ['lido', 'Lido'],
  ['pfefferberg', 'Pfefferberg Theater'],
  ['astra', 'Astra'],
  ['privatclub', 'Privatclub'],
  ['gretchen', 'Gretchen'],
  ['festsaal', 'Festsaal Kreuzberg'],
  ['huxleys', 'Huxleys'],
  ['hair-sweet-hair', 'Hair Sweet Hair'],
  ['m-chantal', 'Afro-Friseursalon M-Chantal'],
] as const;
export const location = (key: string) => `location:heimathafen-${key}`;
/** Reviewed registry fragment; BLE-47 registers this accepted provider in the default CLI. */
export const heimathafenRegistry = ProviderRegistrySchema.parse({
  schemaVersion: 1,
  venues: [
    {
      schemaVersion: 1,
      id: VENUE,
      aliases: [],
      name: 'Heimathafen Neukölln',
      locationIds: rooms.map(([key]) => location(key)),
      state: 'enabled',
      blockedReason: null,
      sourceUrls: [HOME],
    },
  ],
  locations: [
    ...rooms.map(([key, name]) => ({
      schemaVersion: 1,
      id: location(key),
      aliases: [],
      name,
      venueId: VENUE,
      parentLocationId: ['saal', 'studio'].includes(key) ? location('building') : null,
      address: ['building', 'saal', 'studio'].includes(key)
        ? 'Karl-Marx-Straße 141, 12043 Berlin'
        : null,
      sourceUrls: [HOME],
    })),
    ...offsite.map(([key, name]) => ({
      schemaVersion: 1,
      id: location(key),
      aliases: [],
      name,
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
      allowedHosts: ['heimathafen-neukoelln.de'],
      entryUrls: ['events_cat', 'events_tag', 'events'].map(
        (kind) => `${API}${kind}?per_page=100&page=1`,
      ),
      servedVenueIds: [VENUE],
      servedLocationIds: [...rooms, ...offsite].map(([key]) => location(key)),
      discovery: 'api',
      terminationRule:
        'All published events and custom taxonomy pages; stable X-WP-Total/TotalPages, unique IDs, next/prev links, complete final page. No date horizon or room filter.',
      emptyResultRule:
        'Explicit zero total on all-published events endpoint with empty first and final page; taxonomy inventory still complete.',
      maxRequests: 80,
      maxDurationMs: 120000,
    },
  ],
  providers: [
    {
      schemaVersion: 1,
      id: 'provider:heimathafen-neukoelln',
      venueId: VENUE,
      sourceIds: [SOURCE],
      locationIds: rooms.map(([key]) => location(key)),
      state: 'enabled',
      blockedReason: null,
      coverageContractVersion: VERSION,
      acceptanceUnit: 'whole-provider',
      fixturePaths: ['apps/event-collector/tests/fixtures/heimathafen-audit/manifest.json'],
    },
  ],
});
