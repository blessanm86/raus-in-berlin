import { ProviderRegistrySchema, SourceIdSchema, LocationIdSchema } from '@raus-in-berlin/events';
export const HOME = 'https://www.columbiahalle.berlin/';
export const DE = HOME + 'veranstaltungen.html',
  EN = HOME + 'events.html';
export const VERSION = 'columbiahalle-contao-v2';
export const SOURCE = SourceIdSchema.parse('source:columbiahalle-programme');
export const LOCATION = LocationIdSchema.parse('location:columbiahalle');
export const hosts = ['www.columbiahalle.berlin'];
/** Staged fragment only: BLE153 source acceptance and a reviewed registry rollout must precede production activation. */
export const columbiahalleRegistry = ProviderRegistrySchema.parse({
  schemaVersion: 1,
  venues: [
    {
      schemaVersion: 1,
      id: 'venue:columbiahalle',
      aliases: [],
      name: 'Columbiahalle',
      locationIds: [LOCATION],
      state: 'enabled',
      blockedReason: null,
      sourceUrls: [DE, EN],
    },
  ],
  locations: [
    {
      schemaVersion: 1,
      id: LOCATION,
      aliases: [],
      name: 'Columbiahalle',
      venueId: 'venue:columbiahalle',
      parentLocationId: null,
      address: 'Columbiadamm 13-21, 10965 Berlin',
      sourceUrls: [HOME + 'kontakt.html'],
    },
  ],
  sources: [
    {
      schemaVersion: 1,
      id: SOURCE,
      adapterVersion: VERSION,
      origin: 'venue-owned',
      venuePageUrl: DE,
      delegationUrl: null,
      allowedHosts: hosts,
      entryUrls: [DE, EN],
      servedVenueIds: ['venue:columbiahalle'],
      servedLocationIds: [LOCATION],
      discovery: 'html',
      terminationRule:
        'Complete direct month/event rows in both unfiltered non-slider Contao modules; every native identity/calendar link parsed, slider references resolved, no unsupported continuation; shared selected fields agree and native-ID union closes.',
      emptyResultRule:
        'Unexplained empty programme is rejected; bounded empty output requires both complete nonempty unfiltered roots.',
      maxRequests: 12,
      maxDurationMs: 60000,
    },
  ],
  providers: [
    {
      schemaVersion: 1,
      id: 'provider:columbiahalle',
      venueId: 'venue:columbiahalle',
      sourceIds: [SOURCE],
      locationIds: [LOCATION],
      state: 'enabled',
      blockedReason: null,
      coverageContractVersion: VERSION,
      acceptanceUnit: 'whole-provider',
      fixturePaths: ['apps/event-collector/tests/fixtures/columbiahalle-audit/manifest.json'],
    },
  ],
});
