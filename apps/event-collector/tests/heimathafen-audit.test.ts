import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
const directory = new URL('./fixtures/heimathafen-audit/', import.meta.url);
const load = (name: string) => JSON.parse(readFileSync(new URL(name, directory), 'utf8'));
const manifest = load('manifest.json');
const records = load('official-records.json') as {
  id: number;
  date: string;
  title: { rendered: string };
  events_cat: number[];
  events_tag: number[];
  acf: {
    event_performances:
      | {
          performance_date_time: string;
          performance_ticket: string;
          performance_status: string;
          performance_description: string;
        }[]
      | false;
  };
}[];
const expected = load('expected-coverage.json');
describe('Heimathafen official audit fixture contract (offline)', () => {
  it('verifies committed bytes against the provenance manifest without requiring ignored raw captures', () => {
    for (const fixture of manifest.fixtures) {
      const bytes = readFileSync(new URL(fixture.file, directory));
      expect(bytes.byteLength).toBe(fixture.bytes);
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(fixture.sha256);
      expect(fixture.derivation).toBeDefined();
    }
    expect(Object.keys(manifest.responses)).toHaveLength(28);
    expect(manifest.retrievalPolicy.modelCalls).toBe(0);
  });
  it('records complete all-published pagination rather than the historical six-week benchmark', () => {
    expect(expected.eventsPageLengths).toEqual([100, 100, 100, 100, 33]);
    expect(expected.publishedPostCount).toBe(433);
    expect(new Set(expected.publishedPostIds).size).toBe(433);
    expect(expected.performanceRowCount).toBe(865);
    expect(manifest.responses['events-5'].headers['X-WP-TotalPages']).toBe('5');
    expect(manifest.responses['events-5'].headers.Link).not.toContain('rel="next"');
    expect(load('wp-terminal-error.json').code).toBe('rest_post_invalid_page_number');
    expect(expected.postsWithoutPerformanceRows).toEqual([29475]);
    expect(expected.duplicateExactRows).toBe(0);
  });
  it('retains distinct repeated performances, original US dates, rooms and non-performance publication metadata', () => {
    const florence = records.find((record) => record.id === 31375)!;
    const rows = florence.acf.event_performances;
    expect(rows && rows[0]?.performance_date_time).toBe('05/04/2027 8:00 p.m.');
    expect(readFileSync(new URL('florence-detail-excerpt.html', directory), 'utf8')).toContain(
      '4.5.2027',
    );
    expect(florence.date).toBe('2026-10-13T11:44:35');
    const liberty = records.find((record) => record.id === 31264)!.acf.event_performances;
    expect(liberty && liberty.length).toBe(10);
    if (!liberty) throw new Error('Missing official rows');
    expect(new Set(liberty.map((row) => row.performance_ticket)).size).toBe(10);
    expect(liberty.every((row) => row.performance_description.includes('Studio'))).toBe(true);
    expect(records.flatMap((record) => record.acf.event_performances || [])).toHaveLength(
      expected.expectedRepresentativePerformanceRows,
    );
    expect(expected.identityFacts.nativeAcfPerformanceIdPresent).toBe(false);
  });
  it('keeps literal whole-house/offsite/status/umbrella evidence without inventing a Saal-only scope', () => {
    const all = records.flatMap((record) => record.acf.event_performances || []);
    for (const room of ['Saal', 'Studio', 'gesamtes Haus', 'Hinterhof', 'RIX', 'Hof'])
      expect(all.some((row) => row.performance_description.includes(room))).toBe(true);
    expect(all.some((row) => row.performance_status === 'ausverkauft')).toBe(true);
    expect(all.some((row) => row.performance_status === 'entfallt')).toBe(true);
    expect(all.some((row) => row.performance_description === 'in den rbb Sendesaal')).toBe(true);
    const links = load('umbrella-child-links.json');
    expect(links).toHaveLength(8);
    expect(
      links.reduce((n: number, link: { performanceCount: number }) => n + link.performanceCount, 0),
    ).toBe(10);
  });
  it('resolves selected explicit labels and records the actual widget route/index identity boundary', () => {
    const terms = load('official-terms.json') as { taxonomy: string; id: number }[];
    for (const record of records) {
      for (const id of record.events_cat)
        expect(terms.some((term) => term.taxonomy === 'events_cat' && term.id === id)).toBe(true);
      for (const id of record.events_tag)
        expect(terms.some((term) => term.taxonomy === 'events_tag' && term.id === id)).toBe(true);
    }
    expect(manifest.responses['widget-months'].requestedUrl).toContain('/wp-json/wp/v2/heimat/');
    expect(load('widget-october.json')).toHaveLength(5);
    expect(load('widget-months.json')['2027']['9']).toBe(true);
    expect(expected.identityFacts.widgetBdPidIsPostIdAndOneBasedRepeaterIndex).toBe(true);
  });
});
