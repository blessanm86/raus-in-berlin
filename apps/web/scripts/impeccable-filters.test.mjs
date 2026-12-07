import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchesPeriod } from '../src/lib/programme-filters.ts';

test('rolling periods include today and stop at the named day count', () => {
  assert(matchesPeriod('2026-10-30', 'today', '2026-10-30'));
  assert(!matchesPeriod('2026-10-31', 'today', '2026-10-30'));
  assert(!matchesPeriod('2026-10-29', 'week', '2026-10-30'));
  assert(matchesPeriod('2026-11-05', 'week', '2026-10-30'));
  assert(!matchesPeriod('2026-11-06', 'week', '2026-10-30'));
  assert(matchesPeriod('2026-11-28', 'month', '2026-10-30'));
  assert(!matchesPeriod('2026-11-29', 'month', '2026-10-30'));
});

test('weekend means Friday through Sunday, including when browsing on Sunday', () => {
  for (const reference of ['2026-10-26', '2026-10-30', '2026-10-31', '2026-11-01']) {
    for (const day of ['2026-10-30', '2026-10-31', '2026-11-01'])
      assert(matchesPeriod(day, 'weekend', reference));
    assert(!matchesPeriod('2026-10-29', 'weekend', reference));
    assert(!matchesPeriod('2026-11-02', 'weekend', reference));
  }
});

test('calendar periods cross daylight saving and year boundaries without hour drift', () => {
  assert(matchesPeriod('2026-10-25', 'week', '2026-10-19'));
  assert(!matchesPeriod('2026-10-26', 'week', '2026-10-19'));
  assert(matchesPeriod('2027-01-01', 'week', '2026-12-31'));
  assert(matchesPeriod('2027-01-02', 'all', '2026-10-30'));
});
