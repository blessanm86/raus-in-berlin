import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import {
  EventCatalogSchema,
  CanonicalOccurrenceSchema,
  SourceOccurrenceSchema,
  EventFactsSchema,
  EventTimeSchema,
  ClassificationSchema,
  VenueSchema,
  LocationSchema,
  RevisionSchema,
  EvidenceRefSchema,
  FreshnessSchema,
  EventTypeSchema,
  MusicGenreSchema,
  TaxonomyTagsSchema,
  EVENT_TYPES,
  MUSIC_GENRES,
  TAXONOMY_VERSION,
} from '@raus-in-berlin/events';

const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/catalog.json', import.meta.url), 'utf8'),
);
// Fixtures are deliberately untyped inputs: runtime validation is the boundary under test.
const fresh = () => structuredClone(fixture);
const base = fixture.occurrences[0];
const observation = fixture.sourceOccurrences[0];
const evidence = observation.evidence[0];
const dateOnly = base.facts.schedule.show;

const timed = (overrides: Record<string, unknown> = {}) => ({
  ...dateOnly,
  localDate: '2026-10-18',
  localTime: '20:00',
  resolution: 'resolved',
  instant: '2026-10-18T18:00:00Z',
  offset: '+02:00',
  ...overrides,
});

test('complete domain fixture roundtrips without changing data or inventing defaults', () => {
  expect(EventCatalogSchema.parse(JSON.parse(JSON.stringify(fixture)))).toEqual(fixture);
});
test('production taxonomy matches the approved archive exactly', () => {
  const approved = JSON.parse(
    readFileSync(new URL('./fixtures/event-taxonomy.json', import.meta.url), 'utf8'),
  );
  expect({
    taxonomy_version: TAXONOMY_VERSION,
    event_types: EVENT_TYPES,
    music_genres: MUSIC_GENRES,
    allow_multiple_event_types: true,
    allow_multiple_music_genres: true,
    allow_unknown_genres: true,
    preserve_original_venue_labels: true,
  }).toEqual(approved);
});
test('multiple supported tags and unresolved/empty genres are valid', () => {
  expect(
    TaxonomyTagsSchema.parse({ eventTypes: ['concert', 'club_night'], musicGenres: [] })
      .musicGenres,
  ).toEqual([]);
});
test.each(['workshop', 'unknown', 'CONCERT'])('taxonomy rejects invented event type %s', (id) => {
  expect(EventTypeSchema.safeParse(id).success).toBe(false);
});
test('taxonomy rejects unknown genres and duplicate tags', () => {
  expect(MusicGenreSchema.safeParse('unknown').success).toBe(false);
  expect(
    TaxonomyTagsSchema.safeParse({ eventTypes: ['concert', 'concert'], musicGenres: [] }).success,
  ).toBe(false);
});
test('unmapped labels survive unchanged and do not imply a new taxonomy ID', () => {
  expect(EventFactsSchema.parse(base.facts).sourceLabels).toEqual([
    { field: 'category', value: 'Workshop' },
  ]);
});
test('unknown statuses remain unknown; sold out is independent of cancellation and freshness', () => {
  expect(EventFactsSchema.parse(base.facts).lifecycle).toBe('unknown');
  const event = {
    ...base,
    facts: { ...base.facts, lifecycle: 'cancelled', availability: 'sold_out' },
    freshness: { ...base.freshness, state: 'missing' },
    provenance: [
      ...base.provenance,
      { field: 'lifecycle', evidence: [evidence] },
      { field: 'availability', evidence: [evidence] },
    ],
  };
  const parsed = CanonicalOccurrenceSchema.parse(event);
  expect([parsed.facts.lifecycle, parsed.facts.availability, parsed.freshness.state]).toEqual([
    'cancelled',
    'sold_out',
    'missing',
  ]);
});
test('undated notices retain prior dates/locations without manufacturing a current performance', () => {
  const notice = JSON.parse(
    readFileSync(new URL('./fixtures/undated-notice.json', import.meta.url), 'utf8'),
  );
  expect(EventFactsSchema.parse(notice).schedule.show).toBeNull();
  expect(EventFactsSchema.safeParse({ ...notice, kind: 'performance' }).success).toBe(false);
});
test('date-only and doors-only information never invent midnight or show time', () => {
  const facts = structuredClone(base.facts);
  facts.schedule.doors = timed({
    localDate: '2026-10-25',
    localTime: '19:00',
    instant: '2026-10-25T18:00:00Z',
    offset: '+01:00',
  });
  const parsed = EventFactsSchema.parse(facts);
  expect(parsed.schedule.show?.localTime).toBeNull();
  expect(parsed.schedule.show?.instant).toBeNull();
  expect(parsed.schedule.doors?.localTime).toBe('19:00');
});
test.each(['2026-02-29', '2026-04-31', '2026-13-01', '25.10.2026', '2026-1-01'])(
  'reject invalid calendar date %s',
  (date) => {
    expect(EventTimeSchema.safeParse({ ...dateOnly, localDate: date }).success).toBe(false);
  },
);
test('leap day and explicit year rollover with overnight end/doors are preserved', () => {
  expect(EventTimeSchema.parse({ ...dateOnly, localDate: '2028-02-29' }).localDate).toBe(
    '2028-02-29',
  );
  const facts = structuredClone(base.facts);
  facts.schedule.show = timed({
    localDate: '2026-12-31',
    localTime: '23:00',
    instant: '2026-12-31T22:00:00Z',
    offset: '+01:00',
  });
  facts.schedule.end = timed({
    localDate: '2027-01-01',
    localTime: '02:00',
    instant: '2027-01-01T01:00:00Z',
    offset: '+01:00',
  });
  expect(EventFactsSchema.parse(facts).schedule.end?.localDate).toBe('2027-01-01');
});
test.each(['24:00', '12:60', '20:00Z'])('reject invalid/local-time-with-zone %s', (time) => {
  expect(EventTimeSchema.safeParse(timed({ localTime: time })).success).toBe(false);
});
test('Berlin spring DST gap stays nonexistent with no guessed instant', () => {
  const gap = timed({
    localDate: '2026-03-29',
    localTime: '02:30',
    resolution: 'nonexistent',
    instant: null,
    offset: null,
  });
  expect(EventTimeSchema.parse(gap).instant).toBeNull();
  expect(
    EventTimeSchema.safeParse({
      ...gap,
      resolution: 'resolved',
      instant: '2026-03-29T01:30:00Z',
      offset: '+01:00',
    }).success,
  ).toBe(false);
});
test('Berlin autumn DST overlap stays ambiguous unless an explicit offset disambiguates it', () => {
  const overlap = timed({
    localDate: '2026-10-25',
    localTime: '02:30',
    resolution: 'ambiguous',
    instant: null,
    offset: null,
  });
  expect(EventTimeSchema.parse(overlap).instant).toBeNull();
  for (const [instant, offset] of [
    ['2026-10-25T00:30:00Z', '+02:00'],
    ['2026-10-25T01:30:00Z', '+01:00'],
  ]) {
    expect(
      EventTimeSchema.safeParse({ ...overlap, resolution: 'resolved', instant, offset }).success,
    ).toBe(true);
  }
});
test.each([
  { resolution: 'date_only' },
  { instant: null },
  { offset: '+01:00' },
  { instant: '2026-10-19T18:00:00Z' },
  { resolution: 'ambiguous', instant: null, offset: null },
  { resolution: 'nonexistent', instant: null, offset: null },
  { timezone: 'UTC' },
])('reject inconsistent time data %j', (changes) => {
  expect(EventTimeSchema.safeParse(timed(changes)).success).toBe(false);
});
test('unresolved yearless source text is preserved, never assigned a year by parsing', () => {
  const facts = JSON.parse(
    readFileSync(new URL('./fixtures/undated-notice.json', import.meta.url), 'utf8'),
  );
  facts.schedule.rawDateText = '31.12. / 01.01.';
  expect(EventFactsSchema.parse(facts).schedule).toEqual(facts.schedule);
});
test.each([
  [CanonicalOccurrenceSchema, base],
  [SourceOccurrenceSchema, observation],
  [VenueSchema, fixture.venues[0]],
  [LocationSchema, fixture.locations[0]],
  [ClassificationSchema, base.classification],
  [EventCatalogSchema, fixture],
])('reject newer/missing document versions and unknown fields', (schema, record) => {
  expect(schema.safeParse({ ...record, schemaVersion: 2 }).success).toBe(false);
  expect(schema.safeParse({ ...record, schemaVersion: undefined }).success).toBe(false);
  expect(schema.safeParse({ ...record, surprise: true }).success).toBe(false);
});
test('identity survives corrected mutable fields and keeps production distinct from performance', () => {
  const changed = structuredClone(base);
  changed.facts.title = 'Corrected title';
  changed.facts.schedule.show.localDate = '2027-01-05';
  expect(CanonicalOccurrenceSchema.parse(changed).id).toBe(base.id);
  expect(
    SourceOccurrenceSchema.safeParse({
      ...observation,
      identity: { ...observation.identity, nativePerformanceId: null },
    }).success,
  ).toBe(false);
});
test('repeated performances may share a production without sharing occurrence identity', () => {
  const data = fresh();
  const second = structuredClone(observation);
  second.id = 'observation:performance-43';
  second.identity.occurrenceKey = 'performance-43';
  second.identity.nativePerformanceId = '43';
  second.identity.aliases = [];
  second.facts.schedule.show.localDate = '2026-10-26';
  data.sourceOccurrences.push(second);
  expect(EventCatalogSchema.safeParse(data).success).toBe(true);
});
test('shared source occurrence keys are scoped by source', () => {
  const data = fresh();
  const second = structuredClone(observation);
  second.id = 'observation:other-source';
  second.identity.sourceId = 'source:other';
  second.evidence[0].sourceId = 'source:other';
  data.sourceOccurrences.push(second);
  expect(EventCatalogSchema.safeParse(data).success).toBe(true);
});
test.each(['id', 'sourceOccurrenceIds', 'provenance'])('reject invalid occurrence %s', (field) => {
  const changed = structuredClone(base);
  changed[field] = field === 'id' ? 'source:wrong-kind' : [];
  expect(CanonicalOccurrenceSchema.safeParse(changed).success).toBe(false);
});
test('classification preserves independently unresolved heads and separates model from rule evidence', () => {
  const c = structuredClone(base.classification);
  c.ruleTags.musicGenres = [{ id: 'rock', evidence: ['Rock'] }];
  c.unresolvedHeads = ['eventTypes'];
  c.model = {
    tags: { eventTypes: [], musicGenres: [] },
    abstainedHeads: ['eventTypes'],
    promptVersion: '1',
    modelId: 'exact-model',
    provider: 'openrouter',
    classifiedAt: c.updatedAt,
  };
  expect(ClassificationSchema.parse(c).ruleTags.musicGenres[0]?.id).toBe('rock');
  c.model.tags.eventTypes = [{ id: 'workshop', evidence: ['Workshop'] }];
  expect(ClassificationSchema.safeParse(c).success).toBe(false);
});
test('classification rejects unknown taxonomy version, probabilities and inconsistent validation state', () => {
  expect(
    ClassificationSchema.safeParse({ ...base.classification, taxonomyVersion: 2 }).success,
  ).toBe(false);
  expect(ClassificationSchema.safeParse({ ...base.classification, probability: 0.9 }).success).toBe(
    false,
  );
  expect(
    ClassificationSchema.safeParse({ ...base.classification, validationState: 'validated' })
      .success,
  ).toBe(false);
});
test('evidence rejects non-http URLs and malformed capture hashes', () => {
  expect(EvidenceRefSchema.safeParse({ ...evidence, url: 'file:///etc/passwd' }).success).toBe(
    false,
  );
  expect(EvidenceRefSchema.safeParse({ ...evidence, captureHash: 'not-a-sha256' }).success).toBe(
    false,
  );
});
test('seen timestamps and source evidence must agree', () => {
  expect(
    SourceOccurrenceSchema.safeParse({ ...observation, firstSeenAt: '2026-10-19T00:00:00Z' })
      .success,
  ).toBe(false);
  expect(
    SourceOccurrenceSchema.safeParse({ ...observation, lastConfirmedRunId: null }).success,
  ).toBe(false);
  expect(
    SourceOccurrenceSchema.safeParse({
      ...observation,
      evidence: [{ ...evidence, sourceId: 'source:other' }],
    }).success,
  ).toBe(false);
});

test.each([
  (v: any) => {
    v.locations[0].venueId = 'venue:missing';
  },
  (v: any) => {
    v.locations[0].parentLocationId = 'location:hall';
  },
  (v: any) => {
    v.occurrences[0].facts.locationIds = ['location:missing'];
  },
  (v: any) => {
    v.occurrences[0].sourceOccurrenceIds = ['observation:missing'];
  },
  (v: any) => {
    v.occurrences[0].aliases = ['event:stable-42'];
  },
  (v: any) => {
    v.venues[0].aliases = ['venue:fixture'];
  },
  (v: any) => {
    v.sourceOccurrences.push(structuredClone(v.sourceOccurrences[0]));
  },
  (v: any) => {
    const o = structuredClone(v.sourceOccurrences[0]);
    o.id = 'observation:duplicate';
    v.sourceOccurrences.push(o);
  },
  (v: any) => {
    v.occurrences[0].provenance[0].evidence[0].sourceId = 'source:unlinked';
  },
  (v: any) => {
    const o = structuredClone(v.occurrences[0]);
    o.id = 'event:duplicate';
    v.occurrences.push(o);
  },
  (v: any) => {
    v.occurrences[0].revision = 2;
  },
])(
  'catalog rejects dangling references, conflicting aliases and incomplete revisions %#',
  (mutate) => {
    const data = fresh();
    mutate(data);
    expect(EventCatalogSchema.safeParse(data).success).toBe(false);
  },
);
test('revisions validate changed field values and contiguous history', () => {
  const data = fresh();
  data.occurrences[0].revision = 2;
  const revision = {
    schemaVersion: 1,
    id: 'revision:42-2',
    occurrenceId: base.id,
    runId: 'run:fixture',
    revision: 2,
    recordedAt: '2026-10-18T18:00:00Z',
    changes: [
      { field: 'title', before: 'Old title', after: base.facts.title, evidence: [evidence] },
    ],
  };
  data.revisions.push(revision);
  expect(EventCatalogSchema.safeParse(data).success).toBe(true);
  expect(RevisionSchema.safeParse({ ...revision, schemaVersion: 2 }).success).toBe(false);
  expect(
    RevisionSchema.safeParse({ ...revision, changes: [{ ...revision.changes[0], after: 42 }] })
      .success,
  ).toBe(false);
  expect(
    RevisionSchema.safeParse({
      ...revision,
      changes: [{ ...revision.changes[0], after: 'Old title' }],
    }).success,
  ).toBe(false);
  data.revisions[0].revision = 3;
  expect(EventCatalogSchema.safeParse(data).success).toBe(false);
});

test('freshness cannot claim current without a confirmation or reverse attempt chronology', () => {
  expect(FreshnessSchema.safeParse({ ...base.freshness, state: 'current' }).success).toBe(false);
  expect(
    FreshnessSchema.safeParse({
      ...base.freshness,
      lastConfirmedAt: '2026-10-19T00:00:00Z',
      lastAttemptAt: '2026-10-18T00:00:00Z',
    }).success,
  ).toBe(false);
});
test('URL occurrence keys retain identity-bearing query parameters', () => {
  const url = 'https://example.invalid/programme?eventdate_id=42';
  const source = {
    ...observation,
    identity: {
      ...observation.identity,
      keyStrength: 'occurrence_url',
      occurrenceKey: url,
      nativePerformanceId: null,
    },
  };
  expect(SourceOccurrenceSchema.parse(source).identity.occurrenceKey).toBe(url);
  expect(
    SourceOccurrenceSchema.safeParse({
      ...source,
      identity: { ...source.identity, occurrenceKey: 'just-a-production' },
    }).success,
  ).toBe(false);
});
test('classification does not allow model tags for an abstained head', () => {
  const model = {
    tags: { eventTypes: [{ id: 'concert', evidence: ['Concert'] }], musicGenres: [] },
    abstainedHeads: ['eventTypes'],
    promptVersion: '1',
    modelId: 'exact-model',
    provider: 'openrouter',
    classifiedAt: base.updatedAt,
  };
  expect(ClassificationSchema.safeParse({ ...base.classification, model }).success).toBe(false);
});
test('classification changes are versioned without copying freshness attempts into revisions', () => {
  const revision = {
    schemaVersion: 1,
    id: 'revision:42-2',
    occurrenceId: base.id,
    runId: 'run:fixture',
    revision: 2,
    recordedAt: base.updatedAt,
    changes: [
      { field: 'classification', before: null, after: base.classification, evidence: [evidence] },
    ],
  };
  expect(RevisionSchema.safeParse(revision).success).toBe(true);
  expect(
    RevisionSchema.safeParse({
      ...revision,
      changes: [{ ...revision.changes[0], field: 'freshness' }],
    }).success,
  ).toBe(false);
});
test('room parent cycles, duplicate aliases and unknown revision targets are rejected', () => {
  for (const mutate of [
    (v: any) => {
      v.locations[0].parentLocationId = 'location:studio';
      v.locations[1].parentLocationId = 'location:hall';
    },
    (v: any) => {
      const o = structuredClone(v.occurrences[0]);
      o.id = 'event:another';
      o.sourceOccurrenceIds = ['observation:missing'];
      o.aliases = ['event:stable-42'];
      v.occurrences.push(o);
    },
    (v: any) => {
      v.venues.push({
        ...v.venues[0],
        id: 'venue:another',
        aliases: ['venue:old-name'],
        locationIds: [],
      });
    },
    (v: any) => {
      v.revisions.push({
        schemaVersion: 1,
        id: 'revision:orphan',
        occurrenceId: 'event:missing',
        runId: 'run:fixture',
        revision: 2,
        recordedAt: base.updatedAt,
        changes: [{ field: 'title', before: 'Old', after: 'New', evidence: [evidence] }],
      });
    },
  ]) {
    const data = fresh();
    mutate(data);
    expect(EventCatalogSchema.safeParse(data).success).toBe(false);
  }
});

test('raw source labels retain original spacing and status field names', () => {
  const labels = [{ field: 'original_status', value: '  Ausverkauft  ' }];
  expect(EventFactsSchema.parse({ ...base.facts, sourceLabels: labels }).sourceLabels).toEqual(
    labels,
  );
});
test('notices validate prior locations, replacement references and evidence sources', () => {
  const notice = JSON.parse(
    readFileSync(new URL('./fixtures/undated-notice.json', import.meta.url), 'utf8'),
  );
  const data = fresh();
  data.occurrences[0].facts = notice;
  for (const field of ['lifecycle', 'notices'])
    data.occurrences[0].provenance.push({ field, evidence: [evidence] });
  expect(EventCatalogSchema.safeParse(data).success).toBe(true);
  const missingLocation = structuredClone(data);
  missingLocation.occurrences[0].facts.notices[0].priorLocationIds = ['location:missing'];
  expect(EventCatalogSchema.safeParse(missingLocation).success).toBe(false);
  const missingEvent = structuredClone(data);
  missingEvent.occurrences[0].facts.notices[0].replacementOccurrenceId = 'event:missing';
  expect(EventCatalogSchema.safeParse(missingEvent).success).toBe(false);
  const unlinked = structuredClone(data);
  unlinked.occurrences[0].facts.notices[0].evidence[0].sourceId = 'source:unlinked';
  expect(EventCatalogSchema.safeParse(unlinked).success).toBe(false);
});
test('historical Berlin offsets with seconds roundtrip without a fabricated DST gap', () => {
  const value = timed({
    localDate: '1890-01-01',
    localTime: '20:00',
    instant: '1890-01-01T19:06:32Z',
    offset: '+00:53:28',
  });
  expect(EventTimeSchema.safeParse(value).success).toBe(true);
});

test('replacement links resolve retained canonical aliases without rewriting source notices', () => {
  const catalog = fresh();
  catalog.occurrences[0].aliases = ['event:retired'];
  const notice = {
    kind: 'reschedule',
    text: 'Replacement performance',
    priorSchedule: null,
    priorLocationIds: [],
    replacementOccurrenceId: 'event:retired',
    evidence: catalog.sourceOccurrences[0].evidence,
  };
  catalog.sourceOccurrences[0].facts.notices = [notice];
  catalog.occurrences[0].facts.notices = [notice];
  catalog.occurrences[0].provenance.push({ field: 'notices', evidence: notice.evidence });
  expect(
    EventCatalogSchema.parse(catalog).sourceOccurrences[0]?.facts.notices[0]
      ?.replacementOccurrenceId,
  ).toBe('event:retired');
  const unknown = structuredClone(catalog);
  unknown.sourceOccurrences[0].facts.notices[0].replacementOccurrenceId = 'event:unknown';
  expect(EventCatalogSchema.safeParse(unknown).success).toBe(false);
  const collision = structuredClone(catalog);
  collision.occurrences[0].aliases.push(collision.occurrences[0].id);
  expect(EventCatalogSchema.safeParse(collision).success).toBe(false);
});
