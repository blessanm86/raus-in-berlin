import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { snapshotToCatalogue, berlinDate, STALE_AFTER_MS } from '../src/lib/public-events.ts';
import { emptyFilters, matchesFilters } from '../src/lib/filter-state.ts';
import { filterRow, programmeRecords } from '../src/lib/programme-delivery.ts';
const retained = JSON.parse(
  await readFile(
    new URL('../tests/fixtures/astra-public-2026-11-09.json', import.meta.url),
    'utf8',
  ),
);
const now = '2026-11-11T12:00:00.000Z';
const clone = () => structuredClone(retained);
const event = (id, patch = {}) => ({
  ...structuredClone(retained.events[0]),
  id: `event:${id}`,
  ...patch,
});
const dateOnly = (date) => ({
  localDate: date,
  localTime: null,
  timezone: 'Europe/Berlin',
  resolution: 'date_only',
  instant: null,
  offset: null,
  rawText: date,
});
const resolved = (date, time, instant, offset = '+01:00') => ({
  localDate: date,
  localTime: time,
  timezone: 'Europe/Berlin',
  resolution: 'resolved',
  instant,
  offset,
  rawText: time,
});
const withEvents = (events) => ({ ...clone(), events, notices: [] });

test('retained official snapshot keeps identities, published facts, all types and incomplete coverage', () => {
  const model = snapshotToCatalogue(retained, now);
  assert.equal(model.events.length, 49);
  assert.equal(model.publication.covered, 1);
  assert.equal(model.publication.total, 7);
  assert(model.filterOptions.some((f) => f.value === 'type:club_night'));
  assert(model.filterOptions.some((f) => f.value === 'unclassified'));
  assert(!model.filterOptions.some((f) => f.value.startsWith('genre:')), 'Never invent genres');
  for (const e of model.events) {
    const original = retained.events.find((o) => o.id === e.id);
    assert.equal(e.name, original.title);
    assert.equal(e.day, original.schedule.show.localDate);
    assert.equal(e.sourceLinks[0].url, original.sourceLinks[0].url);
  }
  assert(model.events.every((e) => !e.statusLabels.includes('Status N/A')));
  assert(model.events.filter((e) => e.tags.includes('unclassified')).every((e) => e.genre === ''));
});

test('date-only and uncertain DST clocks never become midnight or fabricated instants', () => {
  const ambiguous = { ...dateOnly('2027-10-31'), localTime: '02:30', resolution: 'ambiguous' };
  const gap = { ...dateOnly('2027-03-28'), localTime: '02:30', resolution: 'nonexistent' };
  const d = withEvents([
    event('date', {
      schedule: { show: dateOnly('2026-11-12'), doors: null, end: null, rawDateText: null },
    }),
    event('overlap', { schedule: { show: ambiguous, doors: null, end: null, rawDateText: null } }),
    event('gap', { schedule: { show: gap, doors: null, end: null, rawDateText: null } }),
  ]);
  const m = snapshotToCatalogue(d, now);
  assert.equal(m.events[0].timeLabel, 'N/A');
  assert.equal(m.events[0].timeDateTime, null);
  assert.equal(m.events[0].startsAt, '2026-11-12');
  assert(m.events.find((e) => e.id === 'event:overlap').timeLabel.includes('DST ambiguous'));
  assert(m.events.find((e) => e.id === 'event:gap').timeLabel.includes('clock change'));
  assert(m.events.every((e) => e.timeDateTime === null));
});

test('Berlin grouping crosses UTC midnight without moving published local dates', () => {
  assert.equal(berlinDate('2026-12-31T23:30:00.000Z'), '2027-01-01');
  const e = event('midnight', {
    schedule: {
      show: resolved('2026-11-12', '00:30', '2026-11-11T23:30:00.000Z'),
      doors: null,
      end: null,
      rawDateText: null,
    },
  });
  assert.equal(snapshotToCatalogue(withEvents([e]), now).events[0].day, '2026-11-12');
});

test('overnight ends and explicit final civil days retain ongoing events; show-only events expire', () => {
  const show = resolved('2026-11-10', '23:00', '2026-11-10T22:00:00.000Z');
  const end = resolved('2026-11-11', '03:00', '2026-11-11T02:00:00.000Z');
  const d = withEvents([
    event('overnight', { schedule: { show, doors: null, end, rawDateText: null } }),
    event('range', {
      schedule: {
        show: dateOnly('2026-11-01'),
        doors: null,
        end: dateOnly('2026-11-11'),
        rawDateText: null,
      },
    }),
    event('expired', { schedule: { show, doors: null, end: null, rawDateText: null } }),
  ]);
  assert.deepEqual(
    snapshotToCatalogue(d, '2026-11-11T01:00:00.000Z')
      .events.map((e) => e.id)
      .sort(),
    ['event:overnight', 'event:range'],
  );
  assert.deepEqual(
    snapshotToCatalogue(d, '2026-11-11T22:59:59.000Z')
      .events.map((e) => e.id)
      .sort(),
    ['event:overnight', 'event:range'],
  );
  assert.equal(snapshotToCatalogue(d, '2026-11-11T23:00:00.000Z').events.length, 0);
});

test('a continuous run shows its final day and matches every Berlin date in its range', () => {
  const input = withEvents([
    event('exhibition', {
      schedule: {
        show: dateOnly('2026-11-12'),
        doors: null,
        end: dateOnly('2026-11-14'),
        rawDateText: null,
      },
    }),
  ]);
  const { events } = snapshotToCatalogue(input, now);
  assert.equal(events.length, 1);
  assert.equal(events[0].timeLabel, 'Until 14 Nov 2026');
  assert.equal(events[0].timeDateTime, '2026-11-14');
  assert.equal(events[0].scheduleNote, '');
  const [{ record }] = programmeRecords({
    initial: events,
    index: [[null, events.map(filterRow)]],
  });
  for (const [date, expected] of [
    ['2026-11-11', false],
    ['2026-11-12', true],
    ['2026-11-13', true],
    ['2026-11-14', true],
    ['2026-11-15', false],
  ]) {
    assert.equal(
      matchesFilters(record, { ...emptyFilters(), when: 'today' }, date),
      expected,
      date,
    );
  }
  assert.equal(snapshotToCatalogue(input, '2026-11-14T22:59:59Z').events.length, 1);
  assert.equal(snapshotToCatalogue(input, '2026-11-14T23:00:00Z').events.length, 0);
});

test('changed lifecycle and availability stay explicit without routine or collection status rows', () => {
  const events = ['cancelled', 'postponed', 'rescheduled'].map((lifecycle, i) =>
    event(`status${i}`, {
      lifecycle,
      availability: 'sold_out',
      freshness: {
        ...retained.events[0].freshness,
        state: i === 0 ? 'missing' : i === 1 ? 'stale' : 'unknown',
        warnings: ['source-degraded', 'unverified'],
      },
    }),
  );
  const result = snapshotToCatalogue(withEvents(events), now);
  for (const e of result.events) {
    assert(e.statusLabels.includes('Sold out'));
    assert(!e.statusLabels.includes('Source check incomplete'));
    assert(!e.statusLabels.includes('Not verified'));
  }
  assert(result.events.some((e) => e.statusLabels.includes('Cancelled')));
  assert(result.events.some((e) => e.statusLabels.includes('Postponed')));
  assert(result.events.some((e) => e.statusLabels.includes('Rescheduled')));
});

test('supported public rule tags survive pending classification, multiple tags match independently, invalid tags do not publish', () => {
  const classified = {
    state: 'pending',
    eventTypes: ['concert', 'club_night'],
    musicGenres: ['rock', 'indie_alternative'],
    unresolvedHeads: ['musicGenres'],
  };
  const d = withEvents([
    event('tags', { classification: classified }),
    event('invalid', { classification: { ...classified, state: 'invalid' } }),
  ]);
  const m = snapshotToCatalogue(d, now);
  assert.deepEqual(m.events.find((e) => e.id === 'event:tags').tags, [
    'type:concert',
    'type:club_night',
    'genre:rock',
    'genre:indie_alternative',
  ]);
  assert.deepEqual(m.events.find((e) => e.id === 'event:invalid').tags, ['unclassified']);
});

test('undated notices remain separate from dated events and retain literal source text', () => {
  const d = withEvents([]);
  d.notices = [
    event('notice', {
      kind: 'notice',
      schedule: { show: null, doors: null, end: null, rawDateText: null },
      notices: [
        {
          kind: 'postponement',
          text: 'New date to be announced <script>test</script>',
          priorSchedule: null,
          priorLocationIds: [],
          replacementOccurrenceId: null,
          sources: retained.events[0].sourceLinks,
        },
      ],
    }),
  ];
  const m = snapshotToCatalogue(d, now);
  assert.equal(m.events.length, 0);
  assert.equal(m.notices.length, 1);
  assert(m.notices[0].text[0].includes('<script>test</script>'));
});

test('genuine empty, degraded, stale and future-dated snapshots are distinct from parse failure', () => {
  const d = withEvents([]);
  const m = snapshotToCatalogue(d, now);
  assert.equal(m.events.length, 0);
  assert.equal(m.publication.covered, 1);
  d.coverage[0].health = 'degraded';
  d.coverage[0].sources[0].scopeComplete = false;
  assert.equal(snapshotToCatalogue(d, now).publication.covered, 0);
  const later = new Date(Date.parse(d.generatedAt) + STALE_AFTER_MS + 1).toISOString();
  assert(snapshotToCatalogue(d, later).publication.stale);
  assert(snapshotToCatalogue(d, '2026-11-08T12:00:00.000Z').publication.futureDated);
  assert.throws(() => snapshotToCatalogue({}, now), /Invalid public event snapshot/);
});

test('invalid URLs, dangling locations and unknown private fields fail at the public boundary', () => {
  for (const change of [
    (d) => (d.events[0].sourceLinks[0].url = 'javascript:alert(1)'),
    (d) => (d.events[0].sourceLinks[0].url = 'https://example.org/?api_key=secret'),
    (d) => (d.events[0].locationIds = ['location:missing']),
    (d) => (d.master = { private: true }),
  ]) {
    const d = clone();
    change(d);
    assert.throws(() => snapshotToCatalogue(d, now), /Invalid public event snapshot/);
  }
});

test('new venues appear from data alone and equal-time rows sort by stable identity', () => {
  const d = withEvents([
    event('b'),
    event('a'),
    event('last', {
      schedule: { show: dateOnly('2026-11-11'), doors: null, end: null, rawDateText: null },
    }),
  ]);
  d.venues.push({ id: 'venue:additional', name: 'Additional venue' });
  d.locations.push({
    id: 'location:additional-room',
    venueId: 'venue:additional',
    name: 'Studio',
    address: null,
  });
  d.scope.locationIds.push('location:additional-room');
  d.events[0].locationIds = ['location:additional-room'];
  const provider = structuredClone(d.coverage[0]);
  provider.providerId = 'provider:additional';
  provider.venueId = 'venue:additional';
  provider.sources[0].partitions[0].locationIds = ['location:additional-room'];
  d.coverage.push(provider);
  const m = snapshotToCatalogue(d, now);
  assert.deepEqual(
    m.events.map((e) => e.id),
    ['event:a', 'event:b', 'event:last'],
  );
  assert.equal(m.events[1].venue, 'Additional venue — Studio');
  assert.equal(m.publication.total, 8);
  assert.equal(m.publication.covered, 2);
});

test('room labels retain venue context without duplicating an existing venue prefix', () => {
  for (const [room, expected] of [
    ['Heimathafen Neukölln — Saal', 'Heimathafen Neukölln — Saal'],
    ['heimathafen neukölln — Studio', 'heimathafen neukölln — Studio'],
    ['Saal', 'Heimathafen Neukölln — Saal'],
    ['Heimathafen Neuköllner Studio', 'Heimathafen Neukölln — Heimathafen Neuköllner Studio'],
  ]) {
    const d = withEvents([event('room')]);
    const location = d.locations.find((l) => l.id === d.events[0].locationIds[0]);
    d.venues.find((v) => v.id === location.venueId).name = 'Heimathafen Neukölln';
    location.name = room;
    assert.equal(snapshotToCatalogue(d, now).events[0].venue, expected);
  }
});

test('weekly publication stays current through one day of schedule grace', () => {
  const d = clone();
  const start = Date.parse(d.generatedAt);
  assert.equal(
    snapshotToCatalogue(d, new Date(start + 7 * 86400000).toISOString()).publication.stale,
    false,
  );
  assert.equal(
    snapshotToCatalogue(d, new Date(start + 8 * 86400000).toISOString()).publication.stale,
    false,
  );
  assert.equal(
    snapshotToCatalogue(d, new Date(start + 8 * 86400000 + 1).toISOString()).publication.stale,
    true,
  );
});

test('today keeps listings after their start; calendar midnight expires them', () => {
  const show = resolved('2026-11-11', '09:00', '2026-11-11T08:00:00.000Z');
  const d = withEvents([
    event('morning', { schedule: { show, doors: null, end: null, rawDateText: null } }),
  ]);
  assert.equal(snapshotToCatalogue(d, '2026-11-11T22:59:59Z').events.length, 1);
  assert.equal(snapshotToCatalogue(d, '2026-11-11T23:00:00Z').events.length, 0);
});
