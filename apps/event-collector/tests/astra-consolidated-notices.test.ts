import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { RunIdSchema, type EvidenceRef } from '@raus-in-berlin/events';
import { changes, type OwnAnnouncement } from '../src/venues/astra-kulturhaus/changes.js';
import { dateParts, sameDate, dateChange } from '../src/venues/astra-kulturhaus/change-dates.js';
import {
  astraRegistry,
  BUILDING,
  OFFSITE,
  SOURCE,
} from '../src/venues/astra-kulturhaus/definition.js';
import { civilTime } from '../src/venues/astra-kulturhaus/html.js';
import type { Card } from '../src/venues/astra-kulturhaus/normalize.js';
interface Row {
  card: Card;
  independentDate: string;
  announcement: OwnAnnouncement | null;
  expected: {
    kind: string;
    lifecycle: string;
    availability: string;
    currentLocationLabel: string | null;
    unknownLocation: boolean;
    noPriorAstra: boolean;
  };
}
const fixture = JSON.parse(
  readFileSync(
    new URL('./fixtures/astra-audit/consolidated-notices.json', import.meta.url),
    'utf8',
  ),
) as { rows: Row[] };
const evidence: EvidenceRef = {
  sourceId: SOURCE,
  runId: RunIdSchema.parse('run:astra-consolidated-test'),
  url: 'https://www.astra-berlin.de/events/2012-11-20-control',
  captureHash: 'a'.repeat(64),
  locator: 'explicit-controlled-synthetic-case',
  excerpt: null,
};
function interpret(
  subtitle: string,
  date = '2012-11-20',
  overrides: Partial<Card> = {},
  announcement?: OwnAnnouncement,
) {
  const c: Card = {
    url: evidence.url,
    title: 'CONTROL',
    subtitle,
    date,
    show: '20:00',
    doors: '19:00',
    status: null,
    statusText: null,
    labels: [],
    evidence: [evidence],
    sortingConflict: null,
    ...overrides,
  };
  return changes(
    c,
    date,
    {
      show: civilTime(date, c.show, 'original labelled Start'),
      doors: c.doors ? civilTime(date, c.doors, 'original labelled Doors') : null,
      end: null,
      rawDateText: date,
    },
    evidence,
    announcement,
  );
}
describe('Astra actual55 consolidated source development adjudication', () => {
  it.each(fixture.rows)('$card.title', (r) => {
    const c = r.card,
      date = r.independentDate,
      e = r.expected,
      x = changes(
        c,
        date,
        {
          show: civilTime(date, c.show, 'original labelled Start'),
          doors: c.doors ? civilTime(date, c.doors, 'original labelled Doors') : null,
          end: null,
          rawDateText: date,
        },
        c.evidence[0]!,
        r.announcement ?? undefined,
      );
    expect(x.unresolved).toBe(false);
    expect(x.kind).toBe(e.kind);
    expect(x.lifecycle).toBe(e.lifecycle);
    expect(x.availability).toBe(e.availability);
    if (e.unknownLocation) expect(x.locationIds).toEqual([]);
    else if (e.currentLocationLabel) {
      const location = astraRegistry.locations.find(
        (l) => l.name.toUpperCase() === e.currentLocationLabel!.toUpperCase(),
      );
      expect(location).toBeDefined();
      expect(x.locationIds).toEqual([location!.id]);
    }
    if (e.noPriorAstra)
      expect(x.notices.every((n) => !n.priorLocationIds.includes(BUILDING))).toBe(true);
    if (e.kind === 'notice')
      expect(
        x.notices.some(
          (n) =>
            n.priorSchedule?.show?.localDate === date && n.priorSchedule.show?.localTime === c.show,
        ),
      ).toBe(true);
    expect(x.notices.every((n) => n.replacementOccurrenceId === null)).toBe(true);
  });
});
describe('component dates and source uncertainty boundaries', () => {
  it.each(['29.02.21', '31.02.24', '32.01.2024', '1.13.2024', '20.11.20121', '29.02.1900'])(
    'rejects impossible or malformed supplied date %s',
    (s) => expect(dateParts(s)).toBeNull(),
  );
  it.each(['29.02.24', '29.02.00', '29.02.', '29. Februar', '20.11', '20.11.12'])(
    'permits source components without writing a century %s',
    (s) => expect(dateParts(s)).not.toBeNull(),
  );
  it('compares supplied YY suffix to independent full header year', () => {
    expect(sameDate('20.11.12', '1912-11-20')).toBe(true);
    expect(sameDate('20.11.12', '2012-11-20')).toBe(true);
    expect(sameDate('20.11.12', '2013-11-20')).toBe(false);
  });
  it.each([
    'NACHHOLTERMIN VOM 29.02.21!',
    'VERSCHOBEN AUF 20255',
    'VERSCHOBEN AUF UNKNOWN',
    'TOUR AUF FOOBAR 2014 VERSCHOBEN',
    'VERSCHOBEN AUF DEN 29.02.21',
    'VERSCHOBEN AUF DEN 20.11.20121',
  ])('quarantines unsupported target rather than calling it unknown-day %s', (s) =>
    expect(interpret(s).unresolved).toBe(true),
  );
  it.each(['VERSCHOBEN AUF DEN 21. - 23.05.21.', 'VERSCHOBEN AUF DEN 29. UND 30.07.22.'])(
    'retains literal multiday target without assigning slots %s',
    (s) => {
      const x = interpret(s);
      expect(x.unresolved).toBe(false);
      expect(x.kind).toBe('notice');
      expect(x.lifecycle).toBe('rescheduled');
      expect(x.notices[0]!.replacementOccurrenceId).toBeNull();
    },
  );
  it('does not guess current membership in a target interval', () =>
    expect(interpret('VERSCHOBEN AUF DEN 21. - 23.05.21.', '2021-05-22').unresolved).toBe(true));
  it.each(['VERSCHOBEN', 'VERSCHOBEN AUF 2022.', 'VERSCHOBEN (FRÜHLING 2027).'])(
    'keeps no exact announced day postponed %s',
    (s) => {
      const x = interpret(s);
      expect(x.unresolved).toBe(false);
      expect(x.kind).toBe('notice');
      expect(x.lifecycle).toBe('postponed');
    },
  );
  it('rejects calendar-equivalent duplicate mappings', () =>
    expect(
      dateChange(
        'Tickets vom 1.12.2012 gelten für den 19.04.2013 Tickets vom 01.12.2012 gelten für den 20.04.2013',
        '2013-04-19',
        false,
      ).invalid,
    ).toBe(true));
  it('rejects unparsed mixed retention/mapping families', () =>
    expect(
      dateChange(
        'Tickets vom 2.11.2012 behalten ihre Gültigkeit Tickets vom UNKNOWN gelten für den 19.04.2013',
        '2013-04-19',
        false,
      ).invalid,
    ).toBe(true));
  it('permits only current unique TO for mapping-only history', () => {
    expect(interpret('Tickets vom 30.11.2012 gelten für den 19.04.2013', '2013-04-19').kind).toBe(
      'performance',
    );
    expect(
      interpret('Tickets vom 30.11.2012 gelten für den 19.04.2013', '2012-11-30').unresolved,
    ).toBe(true);
  });
});
describe('selected own context and destinations', () => {
  it.each([
    'Support: Band NICHT! VERLEGT INS LIDO!',
    'VERLEGT VOM LIDO! ZUSATZSHOW INS ASTRA!',
    'VERLEGT VOM LIDO INS UNKNOWN',
    'VERLEGT VOM LIDO INS UNKNOWN HALL',
    'VERLEGT VOM UNKNOWN',
    'VERLEGT VOM LIDO! Unexplained venue context.',
    'HOCHVERLEGT INS UNKNOWN',
    '"NICHT VERLEGT"',
    'NICHT! HOCHVERLEGT INS LIDO!',
    'HOCHVERLEGT INS LIDO! NICHT!',
    'FALLS HOCHVERLEGT INS LIDO!',
  ])('quarantines unhandled or uncertain context %s', (s) =>
    expect(interpret(s).unresolved).toBe(true),
  );
  it.each([
    ['HUXLEYS', 'HUXLEYS'],
    ['FESTSAAL KREUZBERG', 'FESTSAAL KREUZBERG'],
    ['LIDO', 'LIDO'],
  ])('retains explicit date-shift destination %s', (literal, key) => {
    const x = interpret('VERSCHOBEN AUF DEN 21.09.21 INS ' + literal + '.');
    expect(x.unresolved).toBe(false);
    expect(x.locationIds).toEqual([OFFSITE[key]]);
  });
  it('a dated FROM history is not a FROM-only venue claim', () => {
    const x = interpret('VERLEGT VOM 13.12.2015! AUSVERKAUFT! SOLD OUT!', '2016-05-03');
    expect(x.unresolved).toBe(false);
    expect(x.kind).toBe('performance');
    expect(x.locationIds).toEqual([BUILDING]);
    expect(x.notices.some((n) => n.kind === 'reschedule' && n.priorSchedule === null)).toBe(true);
  });
  it('does not turn an origin-only label into Astra', () => {
    const x = interpret('HOCHVERLEGT AUS DEM LIDO. TICKETS BEHALTEN IHRE GÜLTIGKEIT.');
    expect(x.unresolved).toBe(false);
    expect(x.locationIds).toEqual([]);
    expect(x.notices[0]!.priorLocationIds).toEqual([]);
  });
  it.each(['COLOMBIAHALLE', 'CASSOIOPEIA'])('preserves literal typo destination %s', (s) => {
    const x = interpret('VERLEGT IN DIE ' + s + '.');
    expect(x.locationIds).toEqual([OFFSITE[s]]);
    expect(astraRegistry.locations.find((l) => l.id === OFFSITE[s])!.venueId).toBeNull();
  });
  it('keeps party/extra show venue separate from own inbound concert', () => {
    const x = interpret(
      'AUS DEM BI NUU INS ASTRA VERLEGT! +++ OFFICIAL AFTERSHOW PARTY @ BI NUU (KREUZBERG) +++',
    );
    expect(x.unresolved).toBe(false);
    expect(x.locationIds).toEqual([BUILDING]);
  });
  it('does not promote sold-out of a foreign concert with overlapping artist name', () => {
    const x = interpret('DAS KONZERT VON WHITE LIES AM 20.11. IST AUSVERKAUFT!', '2012-11-20', {
      title: 'White Lies Aftershow Party',
    });
    expect(x.availability).toBe('unknown');
  });
  it('retains selected sold out despite available text in a bounded move announcement', () => {
    const x = interpret(
      'VERLEGT VOM LIDO! AUSVERKAUFT!',
      '2012-11-20',
      { status: 'sold_out', statusText: 'SOLD OUT' },
      {
        kind: 'leading',
        text: 'Das Konzert wird vom Lido ins Astra verlegt. Tickets für das Konzert sind weiterhin erhältlich.',
      },
    );
    expect(x.availability).toBe('sold_out');
    expect(x.locationIds).toEqual([BUILDING]);
  });
  it.each([
    '„Tour nicht so 2022" AUSVERKAUFT!',
    '„STELL DIR VOR DU WARST NICHT DA“ Tour 2025 AUSVERKAUFT!',
  ])('accepts reviewed quoted billing context %s', (s) =>
    expect(interpret(s).availability).toBe('sold_out'),
  );
  it.each(['"NICHT AUSVERKAUFT"', 'Support: Band NICHT AUSVERKAUFT', 'AUSVERKAUFT! NICHT!'])(
    'never masks factual or support negation as billing %s',
    (s) => {
      const x = interpret(s);
      expect(x.unresolved).toBe(true);
      expect(x.availability).toBe('unknown');
    },
  );
  it('does not discard literal title-marker negation', () =>
    expect(interpret('', '2012-11-20', { title: 'CONTROL NICHT AUSVERKAUFT' }).unresolved).toBe(
      true,
    ));
  it('records mixed-channel availability as source uncertainty', () => {
    const x = interpret(
      'AUSVERKAUFT! ES GIBT NUR NOCH WENIGE RESTKARTEN N DER ABENDKASSE!',
      '2012-11-20',
      { status: 'sold_out', statusText: 'Ausverkauft' },
    );
    expect(x.unresolved).toBe(false);
    expect(x.availability).toBe('unknown');
    expect(x.notices.some((n) => n.kind === 'other')).toBe(true);
  });
});
