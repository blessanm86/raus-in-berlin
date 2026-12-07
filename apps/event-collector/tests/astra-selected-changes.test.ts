import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { RunIdSchema, type EvidenceRef } from '@raus-in-berlin/events';
import { changes } from '../src/venues/astra-kulturhaus/changes.js';
import { BUILDING, OFFSITE, SOURCE } from '../src/venues/astra-kulturhaus/definition.js';
import { civilTime } from '../src/venues/astra-kulturhaus/html.js';
import type { Card } from '../src/venues/astra-kulturhaus/normalize.js';
interface Expected {
  role: string;
  currentLocationLabel?: string;
  mustNotClaimPriorAstraLocation?: boolean;
  lifecycle?: string;
  availability?: string;
  dateRole?: string;
}
interface Row {
  title: string;
  url: string;
  sourceDate: string;
  subtitle: string;
  show: string | null;
  doors: string | null;
  status: Card['status'];
  statusText: string | null;
  expected: Expected;
}
const f = JSON.parse(
  readFileSync(
    new URL('./fixtures/astra-audit/selected-header-adjudication.json', import.meta.url),
    'utf8',
  ),
) as { rows: Row[] };
const evidence: EvidenceRef = {
  sourceId: SOURCE,
  runId: RunIdSchema.parse('run:astra-batch-test'),
  url: 'https://www.astra-berlin.de/events',
  captureHash: 'a'.repeat(64),
  locator: 'explicit-development-case',
  excerpt: null,
};
function interpret(
  subtitle: string,
  date = '2012-11-20',
  show: string | null = '20:00',
  doors: string | null = '19:00',
  title = 'CONTROL',
  status: Card['status'] = null,
  statusText: string | null = null,
) {
  const card: Card = {
      url: evidence.url,
      title,
      subtitle,
      date,
      show,
      doors,
      status,
      statusText,
      labels: [],
      evidence: [evidence],
      sortingConflict: null,
    },
    schedule = {
      show: civilTime(date, show, 'literal show'),
      doors: doors ? civilTime(date, doors, 'literal doors') : null,
      end: null,
      rawDateText: date,
    };
  return changes(card, date, schedule, evidence);
}
describe('Astra reviewed selected-header development adjudication', () => {
  it('has all102 source-backed adjudications and distinct published destination labels', () => {
    expect(f.rows).toHaveLength(102);
    expect(OFFSITE['C-HALLE']).not.toBe(OFFSITE.COLUMBIAHALLE);
  });
  it.each(f.rows)('$expected.role: $title $url', (r) => {
    const date = r.sourceDate,
      c = interpret(r.subtitle, date, r.show, r.doors, r.title, r.status, r.statusText),
      e = r.expected;
    expect(c.unresolved).toBe(false);
    if (e.currentLocationLabel) {
      expect(c.locationIds).toEqual([
        e.currentLocationLabel === 'Astra Kulturhaus'
          ? BUILDING
          : OFFSITE[e.currentLocationLabel.toUpperCase()],
      ]);
      const n = c.notices.find((n) => n.kind === 'relocation')!;
      expect(n.priorLocationIds).toEqual(e.mustNotClaimPriorAstraLocation ? [] : [BUILDING]);
    }
    if (e.lifecycle) expect(c.lifecycle).toBe(e.lifecycle);
    if (e.availability) expect(c.availability).toBe(e.availability);
    if (e.role === 'old_date_reschedule_notice' || e.dateRole === 'old_date_reschedule_notice') {
      expect(c.kind).toBe('notice');
      expect(c.lifecycle).toBe('rescheduled');
      expect(c.notices.find((n) => n.kind === 'reschedule')?.priorSchedule?.show?.localDate).toBe(
        date,
      );
      expect(c.notices.every((n) => n.replacementOccurrenceId === null)).toBe(true);
    }
    if (e.role === 'current_replacement_history') {
      expect(c.kind).toBe('performance');
      expect(c.notices.find((n) => n.kind === 'reschedule')?.priorSchedule).toBe(null);
    }
  });
  it.each([
    'NICHT! VERLEGT INS LIDO!',
    'VERLEGT INS LIDO! NICHT!',
    'FALLS VERLEGT INS LIDO!',
    'VERLEGT INS UNKNOWN!',
    'VERLEGT INS LIDO! VERLEGT INS SO36!',
    'VERLEGT INS LIDO! Unexplained trailing venue context.',
    'VERLEGT INS LIDO! Einlass 18:00',
    'VERLEGT AUF DEN UNBEKANNTEN TERMIN',
  ])('quarantines unsupported/negated/conflicting change%s', (s) =>
    expect(interpret(s).unresolved).toBe(true),
  );
  it('does not use an origin as the destination', () => {
    const c = interpret('Vom Lido ins Astra Kulturhaus verlegt!');
    expect(c.locationIds).toEqual([BUILDING]);
    expect(c.notices[0]!.priorLocationIds).toEqual([]);
  });
  it('does not transfer additional-show venue/date/time', () => {
    const c = interpret('AUSVERKAUFT!! SOLD OUT!! ZUSATZSHOW AM 28.12. IM LIDO!!');
    expect(c.locationIds).toEqual([BUILDING]);
    expect(c.notices).toEqual([]);
    expect(c.availability).toBe('sold_out');
  });
  it.each(['NICHT ABGESAGT!', 'FALLS AUSVERKAUFT!'])(
    'quarantines conditional or negated status%s',
    (s) => {
      const c = interpret(s);
      expect(c.unresolved).toBe(true);
      expect(c.lifecycle).toBe('unknown');
      expect(c.availability).toBe('unknown');
    },
  );
  it('does not infer a move from an unrelated venue mention', () =>
    expect(interpret('Support: LIDO. Tickets im Astra.').notices).toEqual([]));
  it('keeps cancellation and sold-out independent', () => {
    const c = interpret('ABGESAGT! AUSVERKAUFT!');
    expect(c.lifecycle).toBe('cancelled');
    expect(c.availability).toBe('sold_out');
  });
  it.each(['32.13.2012', '31.02.2012', '29.02.2011', '30.02.', '20.11.20121'])(
    'quarantines invalid target date%s',
    (value) =>
      expect(
        interpret('VERLEGT AUF DEN ' + value + ' KARTEN BEHALTEN IHRE GÜLTIGKEIT').unresolved,
      ).toBe(true),
  );
  it('allows a literal Feb29 with unknown year without choosing a target year', () => {
    const c = interpret('VERLEGT AUF DEN 29.02. KARTEN BEHALTEN IHRE GÜLTIGKEIT');
    expect(c.unresolved).toBe(false);
    expect(c.kind).toBe('notice');
    expect(c.notices[0]!.replacementOccurrenceId).toBe(null);
  });
  it('keeps own cancellation alongside a soldout badge', () => {
    const c = interpret(
      'ABGESAGT!',
      undefined,
      undefined,
      undefined,
      undefined,
      'sold_out',
      'Ausverkauft',
    );
    expect(c.lifecycle).toBe('cancelled');
    expect(c.availability).toBe('sold_out');
  });
  it('keeps own soldout alongside a cancelled badge', () => {
    const c = interpret(
      'AUSVERKAUFT!',
      undefined,
      undefined,
      undefined,
      undefined,
      'cancelled',
      'Cancelled',
    );
    expect(c.lifecycle).toBe('cancelled');
    expect(c.availability).toBe('sold_out');
  });

  it('does not transfer a named concert status to an artist-name-overlapping aftershow', () => {
    const c = interpret(
      'Das Konzert der White Lies am 7.11. im Astra Kulturhaus ist AUSVERKAUFT! THE OFFICIAL WHITE LIES AFTERSHOW PARTY!',
      undefined,
      undefined,
      undefined,
      'White Lies Aftershow Party',
    );
    expect(c.availability).toBe('unknown');
    expect(c.unresolved).toBe(false);
    expect(c.notices[0]!.kind).toBe('other');
  });
  it.each(['NICHT! AUSVERKAUFT!', 'AUSVERKAUFT! NICHT!', 'ABGESAGT! IF CONFIRMED'])(
    'quarantines selected status uncertainty across punctuation%s',
    (s) => expect(interpret(s).unresolved).toBe(true),
  );

  it.each([
    'VERLEGT AUF DEN 20.11.2012 VERLEGT INS UNKNOWN!',
    'VERLEGT AUF DEN 20.11.2012 Unexplained date context.',
  ])('quarantines unconsumed change clause%s', (s) => expect(interpret(s).unresolved).toBe(true));

  it.each([
    'NACHHOLTERMIN VOM 31.02.2010!',
    'NICHT NACHHOLTERMIN VOM 15.12.2010!',
    'NACHHOLTERMIN VOM UNKNOWN!',
  ])('quarantines unsupported explicit replacement history%s', (s) =>
    expect(interpret(s).unresolved).toBe(true),
  );

  it('does not interpret NEVER inside an explicitly labelled support act as a status negation', () => {
    const c = interpret(
      'AUSVERKAUFT!! SOLD OUT!! Special Guests: EMERALDS + ONEOHTRIX POINT NEVER',
    );
    expect(c.unresolved).toBe(false);
    expect(c.availability).toBe('sold_out');
  });

  it('does not transfer a support act negated status into own sold_out', () => {
    const c = interpret('Support: Band NICHT AUSVERKAUFT');
    expect(c.availability).toBe('unknown');
    expect(c.unresolved).toBe(true);
  });
});
