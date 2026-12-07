import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { RunIdSchema, type EvidenceRef } from '@raus-in-berlin/events';
import {
  astraRegistry,
  SOURCE,
  BUILDING,
  OFFSITE,
} from '../src/venues/astra-kulturhaus/definition.js';
import { document, one, cls, civilTime } from '../src/venues/astra-kulturhaus/html.js';
import { parseCard, parseDetail } from '../src/venues/astra-kulturhaus/normalize.js';
import { changes } from '../src/venues/astra-kulturhaus/changes.js';
interface Fragment {
  role: string;
  html: string;
  sha256: string;
  startUTF16: number;
  endUTF16: number;
}
interface Case {
  role: string;
  card: Fragment;
  fragments: Fragment[];
  originalDetail: { url: string; sha256: string };
  originalListing: { url: string };
}
const f = JSON.parse(
    readFileSync(new URL('./fixtures/astra-audit/huxleys-alias.json', import.meta.url), 'utf8'),
  ) as { kind: string; cases: Case[] },
  current = f.cases[0]!,
  stamp = '2026-11-09T10:10:00.000Z',
  ev = (c: Case, url = c.originalDetail.url): EvidenceRef => ({
    sourceId: SOURCE,
    runId: RunIdSchema.parse('run:astra-huxleys-alias'),
    url,
    captureHash: c.originalDetail.sha256,
    locator: 'source-bound-exact-published-destination-spelling',
    excerpt: null,
  }),
  card = (c: Case) =>
    parseCard(
      one(document(Buffer.from(c.card.html)), (n) => cls(n, 'event'), 'card'),
      ev(c, c.originalListing.url),
      stamp,
    ),
  interpret = (c: Case, value = card(c).subtitle) => {
    const p = { ...card(c), subtitle: value };
    return changes(
      p,
      p.date!,
      {
        show: civilTime(p.date!, p.show, 'original labelled show'),
        doors: p.doors ? civilTime(p.date!, p.doors, 'original labelled doors') : null,
        end: null,
        rawDateText: p.date,
      },
      ev(c),
    );
  };
describe('Astra finite source-proven Huxleys apostrophe alias', () => {
  it('binds ten exact original subtrees across current, prior and newly captured Dec1 cases', () => {
    expect(f.kind).toBe(
      'exact-original-subtrees-finite-huxleys-alias-and-new-dec1-detail-not-complete-graph',
    );
    let count = 0;
    for (const c of f.cases)
      for (const x of [c.card, ...c.fragments]) {
        count++;
        expect(createHash('sha256').update(x.html).digest('hex')).toBe(x.sha256);
        expect(x.html.length).toBe(x.endUTF16 - x.startUTF16);
      }
    expect(count).toBe(10);
  });
  it('preserves actual EMP18:30/doors18 and literal move notice while using existing nullable Huxleys location', () => {
    const p = card(current),
      body = `<main class="page-content">${current.fragments.map((x) => x.html).join('')}</main>`,
      c = parseDetail(
        document(Buffer.from(body)),
        current.originalDetail.url,
        p,
        astraRegistry.sources[0]!,
        ev(current),
        stamp,
      );
    expect(c.unresolvedLocation).toBe(false);
    expect(c.observation.facts.locationIds).toEqual([OFFSITE.HUXLEYS]);
    expect(c.observation.facts.schedule.show).toMatchObject({
      localDate: '2013-01-10',
      localTime: '18:30',
      instant: '2013-01-10T17:30:00.000Z',
    });
    expect(c.observation.facts.schedule.doors?.localTime).toBe('18:00');
    expect(c.observation.facts.notices[0]).toMatchObject({
      kind: 'relocation',
      text: "VERLEGT INS HUXLEY'S!",
      priorLocationIds: [BUILDING],
    });
    expect(astraRegistry.locations.find((l) => l.id === OFFSITE.HUXLEYS)).toMatchObject({
      name: 'Huxleys',
      venueId: null,
      address: null,
    });
  });
  it('retains prior source unpunctuated Huxleys semantics and full literal caption', () => {
    const old = f.cases[1]!,
      c = interpret(old);
    expect(c.unresolved).toBe(false);
    expect(c.locationIds).toEqual([OFFSITE.HUXLEYS]);
    expect(c.notices.find((n) => n.kind === 'relocation')?.text).toBe(card(old).subtitle);
  });
  it('newly captured actual Dec1 header maps only its20April target and original Dec1clock', () => {
    const c = f.cases[2]!,
      p = card(c),
      s = parseCard(
        one(document(Buffer.from(c.fragments[0]!.html)), (n) => cls(n, 'event--header'), 'header'),
        ev(c),
        stamp,
      );
    expect(s.subtitle).toBe(p.subtitle);
    expect(p.date).toBe('2012-12-01');
    expect(s.show).toBe('20:00');
    expect(s.doors).toBe('18:30');
    const r = interpret(c);
    expect(r.unresolved).toBe(false);
    expect(r.kind).toBe('notice');
    expect(r.notices.find((n) => n.kind === 'reschedule')).toMatchObject({
      text: p.subtitle,
      priorSchedule: { show: { localDate: '2012-12-01', localTime: '20:00' } },
      replacementOccurrenceId: null,
    });
  });
  it.each([
    "HUXLEY'S'",
    "HUXLEYS'",
    "HUXLEY''S",
    'HUXLEY’S',
    'HUXLEY',
    "'HUXLEYS'",
    "HUXLEY'S UNKNOWN ROOM",
  ])('quarantines unsupported or unbalanced destination%s', (value) => {
    const c = interpret(current, 'VERLEGT INS ' + value + '!');
    expect(c.unresolved).toBe(true);
    expect(c.locationIds).toEqual([]);
  });
  it('case folds only the explicit spelling', () =>
    expect(interpret(current, "Verlegt ins Huxley's!").locationIds).toEqual([OFFSITE.HUXLEYS]));
  it('does not relocate for an unrelated mention of the same venue', () =>
    expect(interpret(current, "Support: Huxley's house band").locationIds).toEqual([BUILDING]));
});
