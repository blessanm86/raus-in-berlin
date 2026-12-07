import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { RunIdSchema, SourceOccurrenceSchema, type EvidenceRef } from '@raus-in-berlin/events';
import { astraRegistry, SOURCE, BUILDING } from '../src/venues/astra-kulturhaus/definition.js';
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
const f = JSON.parse(
  readFileSync(
    new URL('./fixtures/astra-audit/ticket-date-mappings.json', import.meta.url),
    'utf8',
  ),
) as {
  kind: string;
  card: Fragment;
  adjacentCard: Fragment;
  fragments: Fragment[];
  originalDetail: { url: string; sha256: string };
  originalListing: { url: string; sha256: string };
};
const stamp = '2026-11-09T07:10:00.000Z',
  evidence = (url: string): EvidenceRef => ({
    sourceId: SOURCE,
    runId: RunIdSchema.parse('run:astra-ticket-date-test'),
    url,
    captureHash: f.originalDetail.sha256,
    locator: 'exact-original-ticket-mappings-subtree',
    excerpt: null,
  }),
  body = `<main class="page-content">${f.fragments.map((f) => f.html).join('')}</main>`;
const card = (html = f.card.html) =>
  parseCard(
    one(document(Buffer.from(html)), (n) => cls(n, 'event'), 'card'),
    evidence(f.originalListing.url),
    stamp,
  );
function read() {
  return parseDetail(
    document(Buffer.from(body)),
    f.originalDetail.url,
    card(),
    astraRegistry.sources[0]!,
    evidence(f.originalDetail.url),
    stamp,
  );
}
function interpret(value: string, date = '2012-11-30') {
  const c = { ...card(), subtitle: value, date };
  return changes(
    c,
    date,
    {
      show: civilTime(date, c.show, 'original labelled Start20:00'),
      doors: civilTime(date, c.doors, 'original labelled Doors18:30'),
      end: null,
      rawDateText: date,
    },
    evidence(f.originalDetail.url),
  );
}
const text = card().subtitle;
describe('Astra explicit dated-ticket mapping annotations', () => {
  it('binds seven exact original subtrees without claiming Dec1detail capture', () => {
    expect(f.kind).toBe('exact-original-subtrees-dated-ticket-mappings-not-complete-graph');
    for (const x of [f.card, f.adjacentCard, ...f.fragments]) {
      expect(createHash('sha256').update(x.html).digest('hex')).toBe(x.sha256);
      expect(x.html.length).toBe(x.endUTF16 - x.startUTF16);
    }
  });
  it('actual Nov30 detail becomes a dated old-slot notice with original timed prior schedule only', () => {
    const c = read(),
      o = c.observation;
    expect(SourceOccurrenceSchema.safeParse(o).success).toBe(true);
    expect(c.unresolvedLocation).toBe(false);
    expect(o.facts.title).toBe('DER W');
    expect(o.facts.kind).toBe('notice');
    expect(o.facts.lifecycle).toBe('rescheduled');
    expect(o.facts.schedule.show).toMatchObject({
      localDate: '2012-11-30',
      resolution: 'date_only',
      localTime: null,
      instant: null,
      offset: null,
    });
    expect(o.facts.schedule.doors).toBe(null);
    expect(o.facts.locationIds).toEqual([BUILDING]);
    expect(o.facts.notices.find((n) => n.kind === 'reschedule')).toMatchObject({
      text,
      priorSchedule: {
        show: { localDate: '2012-11-30', localTime: '20:00', instant: '2012-11-30T19:00:00.000Z' },
        doors: { localTime: '18:30' },
      },
      replacementOccurrenceId: null,
    });
    expect(o.identity.occurrenceKey).toBe(f.originalDetail.url);
  });
  it('already saved Dec1 listing binds its own From/date and primary20April without pretending to have its detail', () => {
    const c = card(f.adjacentCard.html);
    expect(c.date).toBe('2012-12-01');
    expect(c.show).toBe('20:00');
    expect(c.doors).toBe('18:30');
    const r = interpret(c.subtitle, c.date!);
    expect(r.unresolved).toBe(false);
    expect(r.kind).toBe('notice');
    expect(r.notices.find((n) => n.kind === 'reschedule')?.priorSchedule?.show?.localDate).toBe(
      '2012-12-01',
    );
  });
  it.each([
    text.replace('30.11.2012 gelten', '29.11.2012 gelten'),
    text.replace('19.04.2013', '20.04.2013'),
    text.replace('30.11.2012 gelten', '31.11.2012 gelten'),
    text.replace('19.04.2013', '31.04.2013'),
    text.replace('19.04.2013', '19.04.20133'),
    text + ' Tickets vom 30.11.2012 gelten für den 19.04.2013',
    text + ' Tickets vom 30.11.2012 gelten für den 21.04.2013',
    text + ' Tickets vom 02.12.2012 gelten für den 20.04.2013',
    text + ' Tickets vom UNKNOWN gelten für den 20.04.2013',
    text + ' Unexplained mapping context.',
    text.replace('gelten für den', 'gelten NICHT für den'),
  ])('quarantines invalid/ambiguous/foreign/unconsumed ticket mappings%s', (v) =>
    expect(interpret(v).unresolved).toBe(true),
  );
  it.each([
    'Tickets vom 30.11.2012 gelten für den 19.04.2013',
    'VERLEGT INS LIDO! Tickets vom 30.11.2012 gelten für den 19.04.2013',
    'AUF DEN 19. APRIL! Tickets vom 30.11.2012 gelten für den 19.04.2013',
  ])('quarantines mapping-only context without one explicit primary date-change clause%s', (v) =>
    expect(interpret(v).unresolved).toBe(true),
  );
  it('caps mapping pairs at four', () => {
    const v =
      text +
      ' Tickets vom 02.12.2012 gelten für den 21.04.2013 Tickets vom 03.12.2012 gelten für den 22.04.2013';
    expect(interpret(v).unresolved).toBe(false);
    expect(interpret(v + ' Tickets vom 04.12.2012 gelten für den 23.04.2013').unresolved).toBe(
      true,
    );
  });
  it('preserves unrelated other-slot mapping literally without borrowing its schedule', () => {
    const a = read().observation;
    expect(a.facts.notices[0]!.text).toContain('01.12.2012 gelten für den 20.04.2013');
    expect(a.facts.notices[0]!.priorSchedule?.show?.localDate).toBe('2012-11-30');
    expect(a.facts.notices[0]!.replacementOccurrenceId).toBe(null);
  });
});
