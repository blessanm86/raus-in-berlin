import assert from 'node:assert/strict';
import { test } from 'node:test';
import { berlinToday, rangeBounds, rangeError, inRange, validDay } from '../src/lib/date-range.ts';

test('six calendar months are inclusive and clamp end-of-month, including leap years', () => {
  for (const [today, max] of [
    ['2026-11-08', '2027-05-08'],
    ['2026-08-31', '2027-02-28'],
    ['2027-08-31', '2028-02-29'],
    ['2028-02-29', '2028-08-29'],
    ['2026-10-31', '2027-04-30'],
  ]) {
    assert.deepEqual(rangeBounds(today), { min: today, max });
    assert.equal(rangeError({ from: today, to: max }, today), '');
    assert.equal(rangeError({ from: max, to: max }, today), '');
  }
});
test('range validation rejects missing, impossible, past, reversed and over-limit dates', () => {
  for (const [from, to] of [
    ['', '2026-11-08'],
    ['2026-11-08', ''],
    ['2026-02-30', '2026-11-09'],
    ['2026-11-07', '2026-11-09'],
    ['2026-11-10', '2026-11-09'],
    ['2026-11-08', '2027-05-09'],
  ])
    assert(rangeError({ from, to }, '2026-11-08'));
  assert.equal(validDay('2026-02-29'), false);
  assert.equal(validDay('2028-02-29'), true);
});
test('both range endpoints and a single-day range match inclusively', () => {
  const range = { from: '2026-10-30', to: '2026-11-01' };
  for (const day of ['2026-10-30', '2026-10-31', '2026-11-01']) assert(inRange(day, range));
  for (const day of ['2026-10-29', '2026-11-02']) assert(!inRange(day, range));
  assert(inRange('2026-11-08', { from: '2026-11-08', to: '2026-11-08' }));
});
test('today is the actual Berlin calendar day across UTC midnight and DST', () => {
  assert.equal(berlinToday(new Date('2026-11-07T23:30:00Z')), '2026-11-08');
  assert.equal(berlinToday(new Date('2026-07-01T22:30:00Z')), '2026-07-02');
  assert.equal(berlinToday(new Date('2026-10-25T00:30:00Z')), '2026-10-25');
  assert.equal(berlinToday(new Date('2026-10-25T01:30:00Z')), '2026-10-25');
});
test('a stale draft is rejected after the current day advances', () => {
  const range = { from: '2026-11-08', to: '2026-11-09' };
  assert.equal(rangeError(range, '2026-11-08'), '');
  assert(rangeError(range, '2026-11-09'));
});

test('quick dates never include the past and retain inclusive 7/30-day periods', async () => {
  const { shortcutRange } = await import('../src/lib/date-range.ts');
  assert.deepEqual(shortcutRange('today', '2026-11-08'), { from: '2026-11-08', to: '2026-11-08' });
  assert.deepEqual(shortcutRange('weekend', '2026-11-08'), {
    from: '2026-11-08',
    to: '2026-11-08',
  });
  assert.deepEqual(shortcutRange('weekend', '2026-11-09'), {
    from: '2026-11-13',
    to: '2026-11-15',
  });
  assert.deepEqual(shortcutRange('week', '2026-12-29'), { from: '2026-12-29', to: '2027-01-04' });
  assert.deepEqual(shortcutRange('month', '2026-10-18'), { from: '2026-10-18', to: '2026-11-16' });
});

test('an explicit published horizon replaces the prototype default without changing it', () => {
  assert.deepEqual(rangeBounds('2026-11-17', '2030-12-28'), {
    min: '2026-11-17',
    max: '2030-12-28',
  });
  assert.equal(
    rangeError({ from: '2030-12-28', to: '2030-12-28' }, '2026-11-17', '2030-12-28'),
    '',
  );
  assert(rangeError({ from: '2030-12-29', to: '2030-12-29' }, '2026-11-17', '2030-12-28'));
  assert.throws(() => rangeBounds('2026-11-17', '2026-11-16'));
  assert.equal(rangeBounds('2026-11-17').max, '2027-05-17');
});

test('tomorrow is a Berlin calendar-day shortcut across year and leap boundaries', async () => {
  const { shortcutRange } = await import('../src/lib/date-range.ts');
  assert.deepEqual(shortcutRange('tomorrow', '2026-12-31'), {
    from: '2027-01-01',
    to: '2027-01-01',
  });
  assert.deepEqual(shortcutRange('tomorrow', '2028-02-28'), {
    from: '2028-02-29',
    to: '2028-02-29',
  });
});

test('selected ranges keep years explicit beyond the reference year', async () => {
  const { compactRange } = await import('../src/lib/date-range.ts');
  assert.equal(compactRange({ from: '2030-12-28', to: '2030-12-28' }, '2026-11-17'), '28 Dec 2030');
  assert.equal(
    compactRange({ from: '2026-12-31', to: '2027-01-01' }, '2026-11-17'),
    '31 Dec 2026 – 1 Jan 2027',
  );
  assert.equal(compactRange({ from: '2026-11-17', to: '2026-11-17' }, '2026-11-17'), '17 Nov');
});
