import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EventTimeSchema } from '@raus-in-berlin/events';
import { exportPublicSnapshot } from '../src/snapshot/export.js';
import { MasterSchema, stableJson, summarizeRun } from '../src/storage/master.js';
import { emptyIdentityState } from '../src/events/identity.js';
import { emptyLifecycleState } from '../src/events/lifecycle-state.js';
import { domain, report } from './fixtures/storage-domain.js';
const source = JSON.parse(
  readFileSync(
    new URL('./fixtures/tempodrom-audit/date-only-ranges.json', import.meta.url),
    'utf8',
  ),
) as {
  records: {
    name: string;
    url: string;
    startDate: string;
    endDate: string;
    doorTime: null;
    visibleRange: string;
  }[];
};
// Project actual published range facts into the existing valid storage fixture.
// This exercises snapshot selection only; it does not claim a Tempodrom adapter or collector run.
const day = (date: string, rawText: string) =>
  EventTimeSchema.parse({
    localDate: date,
    localTime: null,
    timezone: 'Europe/Berlin',
    resolution: 'date_only',
    instant: null,
    offset: null,
    rawText,
    interpretation: 'Literal source date with unknown clock',
  });
function input(row = source.records[0]!) {
  const value = MasterSchema.parse({
    ...structuredClone(domain),
    identity: emptyIdentityState(),
    lifecycle: emptyLifecycleState(),
    revision: 1,
    registry: report.registry,
    runs: [summarizeRun(report)],
  });
  const facts = value.occurrences[0]!.facts;
  facts.title = row.name;
  facts.schedule = {
    show: day(row.startDate, row.visibleRange),
    doors: null,
    end: day(row.endDate, row.visibleRange),
    rawDateText: row.visibleRange,
  };
  // Keep source and canonical facts consistent without changing registry/provider identity.
  value.sourceOccurrences[0]!.facts = structuredClone(facts);
  return MasterSchema.parse(value);
}
const selected = (value: ReturnType<typeof input>, now: string) =>
  exportPublicSnapshot(value, { now }).events;
describe('explicit date-only final day in public snapshot selection', () => {
  for (const row of source.records) {
    it(`retains source-backed ${row.name} before start, during its range and through the final Berlin day`, () => {
      expect(row.startDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(row.endDate > row.startDate).toBe(true);
      expect(row.doorTime).toBeNull();
      const value = input(row);
      const before = stableJson(value);
      const middle = row.name === 'Snooker' ? '2027-01-28T12:00:00Z' : '2027-08-28T12:00:00Z';
      const start = Date.parse(row.startDate + 'T00:00:00Z');
      for (const now of [
        new Date(start - 86400000).toISOString(),
        row.startDate + 'T12:00:00Z',
        middle,
        row.endDate + 'T20:00:00Z',
      ]) {
        const output = selected(value, now);
        expect(output).toHaveLength(1);
        expect(output[0]!.schedule.end).toEqual({
          localDate: row.endDate,
          localTime: null,
          timezone: 'Europe/Berlin',
          resolution: 'date_only',
          instant: null,
          offset: null,
          rawText: row.visibleRange,
        });
        expect(output[0]!.schedule.show?.instant).toBeNull();
        expect(output[0]!.schedule.doors).toBeNull();
      }
      const after = new Date(Date.parse(row.endDate + 'T00:00:00Z') + 86400000).toISOString();
      expect(selected(value, after)).toEqual([]);
      expect(stableJson(value)).toBe(before);
    });
  }
  it('uses the Berlin final day rather than the UTC date in winter and summer', () => {
    const winter = input(source.records[0]!);
    expect(selected(winter, '2027-01-31T22:59:59.999Z')).toHaveLength(1);
    expect(selected(winter, '2027-01-31T23:00:00Z')).toEqual([]);
    const summer = input(source.records[1]!);
    expect(selected(summer, '2027-08-29T21:59:59.999Z')).toHaveLength(1);
    expect(selected(summer, '2027-08-29T22:00:00Z')).toEqual([]);
  });
  it('still honors a precise end instant on its final civil day', () => {
    const value = input();
    value.occurrences[0]!.facts.schedule.end = EventTimeSchema.parse({
      localDate: '2027-01-31',
      localTime: '20:00',
      timezone: 'Europe/Berlin',
      resolution: 'resolved',
      instant: '2027-01-31T19:00:00Z',
      offset: '+01:00',
      rawText: 'Explicit 20:00 end',
      interpretation: 'Controlled precise-end case',
    });
    expect(selected(value, '2027-01-31T18:59:59Z')).toHaveLength(1);
    expect(selected(value, '2027-01-31T19:00:00Z')).toHaveLength(1);
    expect(selected(value, '2027-01-31T19:00:00.001Z')).toEqual([]);
  });
  it('does not infer an end for ordinary date-only or timed events without one', () => {
    const value = input();
    value.occurrences[0]!.facts.schedule.end = null;
    expect(selected(value, '2027-01-25T22:59:59Z')).toHaveLength(1);
    expect(selected(value, '2027-01-25T23:00:00Z')).toEqual([]);
    value.occurrences[0]!.facts.schedule.show = EventTimeSchema.parse({
      localDate: '2027-01-25',
      localTime: '20:00',
      timezone: 'Europe/Berlin',
      resolution: 'resolved',
      instant: '2027-01-25T19:00:00Z',
      offset: '+01:00',
      rawText: 'Controlled show20:00',
      interpretation: 'Controlled no-end timed case',
    });
    expect(selected(value, '2027-01-25T19:00:00Z')).toHaveLength(1);
    expect(selected(value, '2027-01-25T19:00:00.001Z')).toEqual([]);
  });
  it('does not extend selection from an end date earlier than the show date', () => {
    const value = input();
    value.occurrences[0]!.facts.schedule.end = day(
      '2027-01-24',
      'Controlled invalid backwards end',
    );
    expect(selected(value, '2027-01-25T12:00:00Z')).toHaveLength(1);
    expect(selected(value, '2027-01-26T12:00:00Z')).toEqual([]);
  });
  it('does not treat an unresolved timed end as a date-only final-day assertion', () => {
    const value = input();
    value.occurrences[0]!.facts.schedule.end = EventTimeSchema.parse({
      localDate: '2027-01-31',
      localTime: '20:00',
      timezone: 'Europe/Berlin',
      resolution: 'unresolved',
      instant: null,
      offset: null,
      rawText: 'Controlled unresolved20:00',
      interpretation: 'Unresolved end is not date-only',
    });
    expect(selected(value, '2027-01-28T12:00:00Z')).toEqual([]);
  });
});
