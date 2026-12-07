import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyFilters,
  filterUrl,
  readFilters,
  filterRange,
  matchesFilters,
} from '../src/lib/filter-state.ts';
const options = {
  venues: [
    { id: 'venue:astra', name: 'Astra' },
    { id: 'venue:badehaus', name: 'Badehaus' },
  ],
  types: [{ id: 'concert' }, { id: 'comedy' }],
  genres: [{ id: 'rock' }, { id: 'jazz' }],
};
const record = {
  id: 'event:1',
  startDate: '2026-11-17',
  endDate: '2026-11-20',
  venues: ['venue:astra'],
  types: ['concert'],
  genres: ['rock'],
  text: 'Über Café — Astra',
};
const decode = (state) =>
  readFilters(
    new URL(
      filterUrl('https://example.test/?utm_source=test#programme', state),
      'https://example.test',
    ).search,
    options,
  );
test('RSQL round trip canonicalises choices and preserves text and unrelated URL state', () => {
  const state = {
    ...emptyFilters(),
    venues: ['venue:badehaus', 'venue:astra', 'venue:astra'],
    types: ['concert'],
    genres: ['rock'],
    query: 'A+B & "Über"',
    range: { from: '2026-11-18', to: '2026-11-20' },
  };
  const url = filterUrl('https://example.test/?utm_source=test#programme', state);
  assert(url.includes('utm_source=test'));
  assert(url.endsWith('#programme'));
  assert(!decode(state).error);
  assert.deepEqual(decode(state).state, { ...state, venues: ['venue:astra', 'venue:badehaus'] });
  assert.equal(filterUrl('https://example.test/?filter=bad&q=x&when=today', emptyFilters()), '/');
});
test('relative shortcuts remain relative across reloads, DST, Sunday and midnight', () => {
  const state = { ...emptyFilters(), when: 'weekend' };
  assert.deepEqual(decode(state).state, state);
  assert.deepEqual(filterRange(state, '2026-11-22'), { from: '2026-11-22', to: '2026-11-22' });
  assert.deepEqual(filterRange(state, '2026-11-23'), { from: '2026-11-27', to: '2026-11-29' });
  assert.deepEqual(filterRange({ ...emptyFilters(), when: 'week' }, '2027-03-27'), {
    from: '2027-03-27',
    to: '2027-04-02',
  });
});
test('past and beyond-inventory custom ranges stay fixed and truthfully return no matching events', () => {
  const state = { ...emptyFilters(), range: { from: '2031-01-01', to: '2031-01-02' } };
  assert.deepEqual(decode(state).state, state);
  assert(!matchesFilters(record, state, '2026-11-17'));
  const past = { ...emptyFilters(), range: { from: '2020-01-01', to: '2020-01-02' } };
  assert.deepEqual(decode(past).state, past);
  assert(!matchesFilters(record, past, '2026-11-17'));
});
test('reject unsupported or unknown constraints without silently treating a bad link as unfiltered', () => {
  for (const query of [
    'filter=',
    'filter=venueId==unknown',
    'filter=eventType!=concert',
    'filter=unknown==yes',
    'filter=eventType==concert,eventType==comedy',
    'filter=eventType==concert;eventType==comedy',
    'filter=startDate=le=2026-11-20',
    'filter=endDate=ge=2026-02-30;startDate=le=2026-11-20',
    'filter=endDate=ge=2026-12-01;startDate=le=2026-11-20',
    'when=weekend&filter=endDate=ge=2026-11-01;startDate=le=2026-11-20',
    'when=unknown',
    'filter=eventType==concert&filter=musicGenre==rock',
    'q=x&q=y',
    'q=' + 'x'.repeat(201),
    'filter=' + '('.repeat(4100),
  ])
    assert(readFilters(query, options).error, query);
});
test('standard equality, AND aliases and comparisons map to the same facet state', () => {
  const result = readFilters(
    'filter=' +
      encodeURIComponent(
        'venueId=="venue:astra" and musicGenre=in=(rock,jazz);endDate>=2026-11-18;startDate<=2026-11-20',
      ),
    options,
  );
  assert(!result.error);
  assert.deepEqual(result.state.genres, ['jazz', 'rock']);
  assert.equal(result.state.range.from, '2026-11-18');
});
test('OR within facets, AND between facets, independent genres, normalized search and overlap', () => {
  assert(
    matchesFilters(
      record,
      {
        ...emptyFilters(),
        venues: ['other', 'venue:astra'],
        genres: ['jazz', 'rock'],
        query: 'uber cafe',
        range: { from: '2026-11-19', to: '2026-11-19' },
      },
      '2026-11-17',
    ),
  );
  assert(
    !matchesFilters(
      record,
      { ...emptyFilters(), types: ['comedy'], genres: ['rock'] },
      '2026-11-17',
    ),
  );
  assert(
    matchesFilters({ ...record, types: [] }, { ...emptyFilters(), genres: ['rock'] }, '2026-11-17'),
  );
  assert(!matchesFilters(record, emptyFilters(), '2026-11-21'));
  assert(
    matchesFilters(
      { ...record, startDate: '2026-11-17', endDate: '2026-11-17' },
      emptyFilters(),
      '2026-11-17',
    ),
  );
});

test('RSQL quotation round-trips delimiter, quote and backslash characters in canonical IDs', () => {
  const id = 'venue:"A\\B";x';
  const opts = { ...options, venues: [{ id, name: 'Unusual venue' }] };
  const url = filterUrl('https://example.test/', { ...emptyFilters(), venues: [id] });
  const decoded = readFilters(new URL(url, 'https://example.test').search, opts);
  assert(!decoded.error);
  assert.deepEqual(decoded.state.venues, [id]);
});
