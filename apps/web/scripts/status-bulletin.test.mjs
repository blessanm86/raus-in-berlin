import assert from 'node:assert/strict';
import test from 'node:test';
import { WeeklyStatusHistorySchema } from '../../../packages/events/weekly-status.ts';
import {
  fixtureBuildTime,
  fixtureHistory,
  fixtureVenues,
} from '../src/components/experiments/status-page/fixtures.ts';
import { statusBulletin } from '../src/lib/status-bulletin.ts';

test('a missed new-schedule slot keeps the previous Sunday result, with no invented slots at the switch', () => {
  const history = WeeklyStatusHistorySchema.parse(fixtureHistory('missed'));
  const venues = fixtureVenues.slice(0, 1);
  const before = statusBulletin(history, venues, '2026-12-09T06:59:59Z');
  assert.equal(before.startedAt, '2026-12-06T07:14:00.000Z');
  const after = statusBulletin(history, venues, '2026-12-09T07:00:00Z');
  assert.equal(after.outcome, 'no-run');
  assert.equal(after.startedAt, null);
  assert.deepEqual(after.venues[0].weeks.slice(0, 3), [
    { day: '2026-12-09', health: 'no-run', accepted: null },
    { day: '2026-12-06', health: 'healthy', accepted: 22 },
    { day: '2026-11-29', health: 'healthy', accepted: 29 },
  ]);
});

test('the newest result is in the strip, with no failed cells before a venue first appears', () => {
  const history = WeeklyStatusHistorySchema.parse(fixtureHistory('new-venue'));
  const bulletin = statusBulletin(history, fixtureVenues.slice(0, 2), fixtureBuildTime);
  assert.equal(bulletin.startedAt, '2026-12-09T07:14:00.000Z');
  assert.deepEqual(bulletin.venues[1].weeks, [
    { day: '2026-12-09', health: 'healthy', accepted: 34 },
    { day: '2026-12-06', health: 'healthy', accepted: 41 },
    { day: '2026-11-29', health: 'healthy', accepted: 48 },
  ]);
});

test('a single recovered run never invents gaps before the start of history', () => {
  const history = WeeklyStatusHistorySchema.parse(fixtureHistory('first-run'));
  const bulletin = statusBulletin(history, fixtureVenues, fixtureBuildTime);
  assert.equal(bulletin.outcome, 'published');
  assert.equal(bulletin.venues.length, 62);
  assert(bulletin.venues.every(({ weeks }) => weeks.length === 1 && weeks[0].day === '2026-12-09'));
});
