import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
const directory = new URL('./fixtures/kesselhaus-audit/', import.meta.url);
const load = (name: string) => JSON.parse(readFileSync(new URL(name, directory), 'utf8'));
const manifest = load('manifest.json');
const expected = load('expected-coverage.json');
interface RecordFixture {
  id: string;
  response: string;
  prefix: string;
  pointers: { meta: { base: string; de: string } };
  base: { start: string; venue?: string; notes?: string[] };
  de: { title: string; subtitle?: string };
  visibleStatusExcerpts?: string[];
  noticeParagraphs?: string[];
}
const records = load('official-records.json') as RecordFixture[];
const record = (id: string) => records.find((row) => row.id === id)!;
describe('Kesselhaus official audit evidence (offline)', () => {
  it('binds bounded projections to frozen provenance without requiring local full captures', () => {
    for (const fixture of manifest.fixtures) {
      const bytes = readFileSync(new URL(fixture.file, directory));
      expect(bytes.byteLength).toBe(fixture.bytes);
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(fixture.sha256);
      expect(fixture.derivation).toBeTruthy();
    }
    expect(Object.keys(manifest.responses)).toHaveLength(19);
    expect(manifest.retrievalPolicy.modelCalls).toBe(0);
    expect(manifest.retrievalPolicy.browserCalls).toBe(0);
    expect(records).toHaveLength(expected.representativeCount);
    for (const row of records) {
      expect(manifest.responses[row.response].status).toBe(200);
      expect(row.prefix.endsWith('/events//' + row.id)).toBe(true);
      expect(row.pointers.meta.base).toBeTruthy();
      expect(row.pointers.meta.de).toBeTruthy();
    }
  });
  it('preserves finite historical navigation and honest unenumerated archive scope', () => {
    const nav = load('navigation.json');
    const parts = nav.anchors.map((a: { href: string }) =>
      new URL(a.href, 'https://www.kesselhaus.net').searchParams.get('part'),
    );
    expect(parts).toContain('2002-10');
    expect(parts).toContain('2027-10');
    expect(expected.publishedNavigation).toMatchObject({
      first: '2002-10',
      last: '2027-12',
      monthCount: 303,
    });
    expect(expected.fullArchiveEnumerated).toBe(false);
    expect(nav.scriptExcerpts.some((x: { text: string }) => x.text.includes('n>=2002;n--'))).toBe(
      true,
    );
    expect(
      nav.scriptExcerpts.some((x: { text: string }) => x.text.includes('2002-10-01T22:22:22.222Z')),
    ).toBe(true);
    expect(record('-DvMCH7-MPiogTN4tdJk').base.start).toBe('2002-10-02T20:00:00.000Z');
  });
  it('does not confuse preload references, nonempty cursors or empty months with complete programme coverage', () => {
    expect(expected.defaultResponse.queryReferenceCount).toBe(220);
    expect(expected.defaultResponse.fullyHydratedCount).toBe(193);
    expect(expected.defaultResponse.preloadOnlyIds).toHaveLength(27);
    const windows = load('query-windows.json') as {
      response: string;
      queryWindows: { key: string; count: number; nextCursor: string[] }[];
    }[];
    const future = windows.find((x) => x.response === 'linked-2027')!.queryWindows;
    expect(
      future.some(
        (x) => x.key.includes('"from":"2027-10"') && x.count === 0 && x.nextCursor.length === 0,
      ),
    ).toBe(true);
    expect(
      future.some((x) => x.count > 0 && x.count < expected.sourceCap && x.nextCursor.length > 0),
    ).toBe(true);
    const old = windows.find((x) => x.response === 'archive-2002')!.queryWindows;
    expect(old.find((x) => x.key.includes('"from":"2002-10"'))!.count).toBe(7);
  });
  it('keeps repeated native occurrences, joint rooms, excluded rooms and explicit historical unknowns', () => {
    const move = records.filter((x) => x.de.title.includes('Move iT!'));
    expect(move).toHaveLength(3);
    expect(new Set(move.map((x) => x.id)).size).toBe(3);
    expect(move.every((x) => x.base.venue === '/venues//kesselhaus-maschinenhaus')).toBe(true);
    expect(records.some((x) => x.base.venue === '/venues//-NYrK265a-JZpiQIPNiP')).toBe(true);
    expect(record('-P2vwZKKXRC1khyyNe5w').base.venue).toBe('/venues//maschinenhaus');
    expect(record('-DyFNmD-nzETRFzIviRD').base.venue).toBeUndefined();
  });
  it('retains sold-out/cancellation and distinct venue/date movement evidence', () => {
    for (const id of [
      '-OtmWYPKHQMvGKaNU91a',
      '-OqAiMZ-_uoRuoI0OUKN',
      '-P2vwZKKXRC1khyyNe5w',
      '-OgHag3p1piAQTrWvoN_',
    ]) {
      expect(record(id).base.notes).toContain('/categories//event-notes//subs//sold-out');
      expect(record(id).visibleStatusExcerpts?.join(' ')).toContain('Ausverkauft');
    }
    expect(record('-OxB3oh44_8hcE4RxpTC').base.notes).toContain(
      '/categories//event-notes//subs//cancelled',
    );
    expect(record('-Ot8eAezRGAibrJvevaC').de.subtitle).toContain('Hole 44');
    expect(record('-OfdKrL7T0EkgDeoSd6-').de.subtitle).toContain('Huxleys');
    const original = record('-OyIYw1adArOdmuBAYkK'),
      replacement = record('-P2s0tlWUUYMdjRcgZoo');
    expect(original.de.subtitle).toBe('verlegt auf 17.08.27');
    expect(original.base.start).toBe('2026-11-09T20:00:00.000Z');
    expect(replacement.base.start).toBe('2027-08-17T19:00:00.000Z');
    expect(original.id).not.toBe(replacement.id);
    expect(original.noticeParagraphs?.join(' ')).toContain('17.08.2027');
  });
  it('crosschecks native UTC show times against summer/winter visible local times without inventing doors', () => {
    const summer = record('-OxB3oh44_8hcE4RxpTC'),
      winter = record('-OtmWYPKHQMvGKaNU91a');
    const local = (value: string) =>
      new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Europe/Berlin',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).format(new Date(value));
    expect(summer.base.start).toBe('2026-08-08T18:00:00.000Z');
    expect(winter.base.start).toBe('2026-11-05T19:00:00.000Z');
    for (const row of [summer, winter]) {
      expect(local(row.base.start)).toBe('20:00');
      expect(row.visibleStatusExcerpts?.join(' ')).toContain('20:00');
      expect(row.base).not.toHaveProperty('doors');
      expect(row.base).not.toHaveProperty('end');
    }
  });
});
