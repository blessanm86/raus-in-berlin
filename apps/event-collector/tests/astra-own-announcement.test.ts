import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { RunIdSchema, type EvidenceRef } from '@raus-in-berlin/events';
import { parseDetail, type Card } from '../src/venues/astra-kulturhaus/normalize.js';
import { document } from '../src/venues/astra-kulturhaus/html.js';
import {
  astraRegistry,
  SOURCE,
  BUILDING,
  COLUMBIA_THEATER,
} from '../src/venues/astra-kulturhaus/definition.js';
interface Fragment {
  role: string;
  html: string;
}
interface Case {
  name: string;
  card: Card;
  source: { url: string; sha256: string };
  fragments: Fragment[];
}
const f = JSON.parse(
    readFileSync(
      new URL('./fixtures/astra-audit/own-announcement-context.json', import.meta.url),
      'utf8',
    ),
  ) as { cases: Case[] },
  stamp = '2026-11-09T16:10:00.000Z';
function read(key: string, mutate = (html: string) => html) {
  const c = f.cases.find((c) => c.name === key)!,
    ev: EvidenceRef = {
      sourceId: SOURCE,
      runId: RunIdSchema.parse('run:astra-own-announcement-test'),
      url: c.source.url,
      captureHash: c.source.sha256,
      locator: 'source-bound-fragments-in-controlled-envelope',
      excerpt: null,
    };
  const html =
    '<main class="page-content">' +
    c.fragments
      .map((x) => (x.role === 'dedicated' ? '<div class="detail">' + x.html + '</div>' : x.html))
      .join('') +
    '</main>';
  return parseDetail(
    document(Buffer.from(mutate(html))),
    c.source.url,
    c.card,
    astraRegistry.sources[0]!,
    ev,
    stamp,
  );
}
describe('bounded own-announcement context', () => {
  it.each(['2016-03-08-namika', '2016-03-24-matt-corby'])(
    'corroborates source leading inbound %s',
    (s) => {
      const c = read(s);
      expect(c.unresolvedLocation).toBe(false);
      expect(c.observation.facts.locationIds).toEqual([BUILDING]);
      expect(
        c.observation.facts.notices
          .filter((n) => n.kind === 'relocation')
          .every((n) => n.priorLocationIds.length === 0),
      ).toBe(true);
    },
  );
  it('selected Matt sold-out wins over available tickets in the leading move notice', () =>
    expect(read('2016-03-24-matt-corby').observation.facts.availability).toBe('sold_out'));
  it('dedicated Flatbush notice resolves explicit Columbia Theater without treating static LD Astra as location truth', () =>
    expect(read('2016-09-28-flatbush-zombies').observation.facts.locationIds).toEqual([
      COLUMBIA_THEATER,
    ]));
  it('Austra remains old dated notice, with original clock in prior schedule only', () => {
    const x = read('2017-03-08-austra').observation.facts;
    expect(x.kind).toBe('notice');
    expect(x.lifecycle).toBe('rescheduled');
    expect(x.schedule.show?.localTime).toBeNull();
    expect(x.notices.some((n) => n.priorSchedule?.show?.localTime === '20:00')).toBe(true);
  });
  it('foreign overlapping Austra name cannot explain own opaque badge', () => {
    const x = read('2017-03-08-austra', (s) =>
      s.replace('Show von Austra heute', 'Show von Austra Afterparty heute'),
    );
    expect(x.observation.facts.locationIds).toEqual([]);
    expect(x.observation.facts.notices.some((n) => n.kind === 'reschedule')).toBe(false);
  });
  it('never searches a later biography paragraph for a venue', () => {
    const x = read('2016-03-08-namika', (s) =>
      s.replace('ACHTUNG: Das Konzert wird', 'NAMIKA biography.<br><br>ACHTUNG: Das Konzert wird'),
    );
    expect(x.observation.facts.locationIds).toEqual([]);
  });
  it('never skips direct biography text to find a later own-looking paragraph', () => {
    const x = read('2016-03-08-namika', (s) =>
      s
        .replace('ACHTUNG: Das Konzert wird', 'Earlier biography.<p>ACHTUNG: Das Konzert wird')
        .replace(
          'Alle bereits gekauften Karten behalten ihre Gültigkeit.',
          'Alle bereits gekauften Karten behalten ihre Gültigkeit.</p>',
        ),
    );
    expect(x.observation.facts.locationIds).toEqual([]);
  });
  it('named own lead date must corroborate selected source day/month', () => {
    const x = read('2016-03-24-matt-corby', (s) =>
      s.replace('Matt Corby am 24.03.', 'Matt Corby am 25.03.'),
    );
    expect(x.observation.facts.locationIds).toEqual([]);
  });
  it('foreign overlapping Matt name cannot supply current destination', () =>
    expect(
      read('2016-03-24-matt-corby', (s) => s.replace('Matt Corby am', 'Matt Corby Aftershow am'))
        .observation.facts.locationIds,
    ).toEqual([]));
  it('conflicting visible dedicated own announcements quarantine before facts', () =>
    expect(() =>
      read('2017-03-08-austra', (s) =>
        s.replace(
          '</main>',
          '<div class="detail"><div class="detail__description">Leider muss die Show von Austra heute in Berlin verschoben werden. Wir werden das Konzert am Montag, 14. März nachholen.</div></div></main>',
        ),
      ),
    ).toThrow('conflicting-own-announcements'));
  it('negated leading TO cannot be promoted', () => {
    const x = read('2016-03-08-namika', (s) =>
      s.replace('ins Astra Kulturhaus verlegt', 'NICHT ins Astra Kulturhaus verlegt'),
    );
    expect(x.unresolvedLocation).toBe(true);
    expect(x.observation.facts.locationIds).toEqual([]);
  });
});
