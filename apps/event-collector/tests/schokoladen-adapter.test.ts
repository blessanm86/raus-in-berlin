import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { RunIdSchema, type SourceOutcome, type CollectionScope } from '@raus-in-berlin/events';
import { SourceTransport, type SourceResult } from '../src/sources/transport.js';
import {
  createSchokoladenParser,
  collectSchokoladenSource,
  schokoladenAdapter,
} from '../src/venues/schokoladen/adapter.js';
import { HOME, CALENDAR, SOURCE } from '../src/venues/schokoladen/definition.js';
import {
  hash,
  plain,
  time,
  normalize,
  type FeedRow,
  type HTMLRow,
} from '../src/venues/schokoladen/normalize.js';
const fixtures = JSON.parse(
  readFileSync(new URL('./fixtures/schokoladen-audit/examples.json', import.meta.url), 'utf8'),
) as {
  examples: {
    id: number;
    feed: FeedRow;
    detail: { description: string };
    html: { fragments: string[] };
  }[];
};
const runId = RunIdSchema.parse('run:schokoladen-fixture');
const timestamp = '2026-10-24T20:49:32.128Z';
const scope: CollectionScope = { kind: 'all-published' };
const rows = () => structuredClone(fixtures.examples);
const escape = (s: string) =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
function block(row: ReturnType<typeof rows>[number], wrap = false) {
  const anchor = 'e' + row.feed.date.replaceAll('-', '');
  return `<div class="event"><a href="#${anchor}"></a><h6 class="category">Musik</h6>${row.html.fragments[0]}<div id="${anchor}" data-event-date="${row.feed.date}"><div class="event-facts"><p>${wrap ? row.html.fragments[1]!.replace('<span>', '<div class="new-wrapper"><span>').replace('</span>', '</span></div>') : row.html.fragments[1]}</p></div><div class="event-description">${row.detail.description}</div></div></div>`;
}
function response(
  url: string,
  raw: string,
  type = url === CALENDAR ? 'application/json' : 'text/html',
): SourceResult {
  return {
    url,
    status: 200,
    contentType: type,
    body: Buffer.from(raw),
    attempts: 1,
    capture: {
      sha256: hash(raw),
      bodyPath: '/ignored/body',
      provenancePath: '/ignored/provenance',
    },
  };
}
function parsed(input = rows(), wrap = false) {
  const parser = createSchokoladenParser({ runId, timestamp });
  parser.parse(response(CALENDAR, JSON.stringify(input.map((r) => r.feed))));
  return {
    parser,
    result: parser.parse(response(HOME, input.map((r) => block(r, wrap)).join(''))),
  };
}
function graph(input = rows(), pages = 2) {
  const map = new Map<string, string>([[CALENDAR, JSON.stringify(input.map((r) => r.feed))]]);
  const size = Math.ceil(input.length / pages);
  for (let i = 1; i <= pages; i++)
    map.set(
      i === 1 ? HOME : `${HOME}?page=${i}`,
      input
        .slice((i - 1) * size, i * size)
        .map((r) => block(r))
        .join('') +
        Array.from({ length: pages - 1 }, (_, j) => `<a href="?page=${j + 2}">${j + 2}</a>`).join(
          '',
        ) +
        (i < pages ? `<a href="?page=${i + 1}" rel="next">Next</a>` : ''),
    );
  return map;
}
async function collect(
  map: Map<string, string>,
  options: { previous?: SourceOutcome; limit?: number; status?: number } = {},
) {
  const calls: string[] = [];
  const transport = new SourceTransport({
    runId,
    allowedHosts: ['www.schokoladen-mitte.de'],
    now: () => Date.parse(timestamp),
    maxRequests: 100,
    fetch: async (u) => {
      const url = String(u);
      calls.push(url);
      const body = map.get(url);
      return new Response(body ?? 'missing', {
        status: body ? 200 : (options.status ?? 404),
        headers: { 'content-type': url === CALENDAR ? 'application/json' : 'text/html' },
      });
    },
  });
  const result = await collectSchokoladenSource(
    { runId, scope },
    {
      transport,
      clock: () => timestamp,
      ...(options.previous ? { previous: options.previous } : {}),
    },
    options.limit ? { maxRequests: options.limit } : {},
  );
  return { result, calls };
}
describe('Schokoladen deterministic adapter', () => {
  it('does not confuse a matched untitled row with an incomplete two-page programme', async () => {
    const { feedId, remaining } = JSON.parse(
      readFileSync(
        new URL('./fixtures/schokoladen-audit/missing-title.json', import.meta.url),
        'utf8',
      ),
    ) as { feedId: number; remaining: number };
    const records = rows();
    const untitled = records.find((r) => r.id === feedId)!;
    untitled.feed.title = '';
    untitled.html.fragments[0] = '<h2 class="fw-bold mb-0"></h2>';
    const saved = graph(records);
    const result = await schokoladenAdapter.collect(
      { runId, scope },
      {
        clock: () => timestamp,
        transport: { get: async (url) => response(url, saved.get(url)!) },
      },
    );
    expect(result.disposition).toBe('accepted');
    expect(result.sources[0]!.observations).toHaveLength(remaining);
    expect(
      result.sources[0]!.observations.some((o) => o.identity.productionId === String(feedId)),
    ).toBe(false);
    expect(result.sources[0]!.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'row-dropped-missing-title',
        evidence: [
          expect.objectContaining({
            captureHash: hash(saved.get(`${HOME}?page=2`)!),
            locator: 'row:2',
          }),
        ],
      }),
    );
  });
  it('uses explicit labelled show/doors, keeps DJ evidence and original source labels', () => {
    const { result } = parsed();
    const row = result.observations.find((r) => r.identity.productionId === '8019')!;
    expect(row.facts.schedule).toMatchObject({
      show: { localTime: '20:00' },
      doors: { localTime: '19:00' },
      end: null,
    });
    expect(row.facts.notices.some((n) => n.text.includes('DJs after 22:00'))).toBe(true);
    expect(row.facts.sourceLabels).toContainEqual({
      field: 'source-heading-label',
      value: 'punk rock trio, bra/bln',
    });
    expect(row.identity).toMatchObject({ keyStrength: 'fallback', nativePerformanceId: null });
  });
  it('scopes nested Time descendant text and ignores hidden/injected neighbouring status', () => {
    const records = rows();
    records[0]!.detail.description += '<template>cancelled</template><p hidden>Ausverkauft</p>';
    const { result } = parsed(records, true);
    const first = result.observations.find((r) => r.identity.productionId === '8019')!;
    expect(first.facts.lifecycle).toBe('scheduled');
    expect(first.facts.availability).toBe('unknown');
    expect(first.facts.schedule.show?.localTime).toBe('20:00');
    expect(
      plain('<p>post-<b>punk</b></p><script>cancelled</script><p style="display:none">secret</p>'),
    ).toBe('post-punk');
  });
  it('retains cancellation and pub context, moves, unknown postponement and true versus biographical sold-out evidence', () => {
    const observations = parsed().result.observations;
    const get = (id: string) => observations.find((r) => r.identity.productionId === id)!;
    expect(get('7942').facts).toMatchObject({
      lifecycle: 'cancelled',
      schedule: { show: { localTime: '20:00' } },
    });
    expect(get('7942').facts.notices.some((n) => n.text.includes('Kneipe'))).toBe(true);
    expect(get('7882').facts).toMatchObject({
      lifecycle: 'rescheduled',
      schedule: { show: { localDate: '2026-11-12' } },
    });
    expect(get('7882').facts.notices[0]?.text).toContain('Tickets behalten');
    expect(get('7622').facts).toMatchObject({
      kind: 'notice',
      lifecycle: 'postponed',
      schedule: { show: null, doors: null },
    });
    expect(get('7622').facts.notices[0]?.priorSchedule?.show?.localDate).toBe('2027-01-16');
    expect(get('8046').facts.availability).toBe('sold_out');
    expect(get('8036').facts.availability).toBe('unknown');
  });
  it('preserves recurring production IDs on distinct dates and identities stay deterministic', () => {
    const repeated = rows().filter((r) => r.id === 10);
    const another = structuredClone(repeated[0]!);
    another.feed.date = '2026-12-06';
    const result = parsed([...repeated, another]).result.observations;
    expect(result).toHaveLength(2);
    expect(new Set(result.map((r) => r.identity.occurrenceKey)).size).toBe(2);
    expect(result.map((r) => r.identity.productionId)).toEqual(['10', '10']);
    expect(parsed([...repeated, another]).result.observations.map((r) => r.id)).toEqual(
      result.map((r) => r.id),
    );
  });
  it('deduplicates exact calendar rows but rejects contradictory duplicates or ambiguous HTML match', () => {
    const input = rows();
    const parser = createSchokoladenParser({ runId, timestamp });
    parser.parse(response(CALENDAR, JSON.stringify([input[0]!.feed, input[0]!.feed])));
    expect(parser.parse(response(HOME, block(input[0]!))).observations).toHaveLength(1);
    expect(parser.duplicateCount).toBe(1);
    const bad = { ...input[0]!.feed, title: 'changed' };
    expect(() =>
      createSchokoladenParser({ runId, timestamp }).parse(
        response(CALENDAR, JSON.stringify([input[0]!.feed, bad])),
      ),
    ).toThrow();
  });
  it('follows actual next links with complete evidence and fresh independent invocations', async () => {
    const map = graph();
    const first = await collect(map);
    const second = await collect(map);
    expect(first.result.status).toBe('success');
    expect(first.result.observations).toHaveLength(7);
    expect(first.calls).toEqual([CALENDAR, HOME, HOME + '?page=2']);
    expect(second.calls).toEqual(first.calls);
    expect(first.result.observations.map((o) => o.id)).toEqual(
      second.result.observations.map((o) => o.id),
    );
    expect(first.result.observations.every((o) => o.evidence.length === 3)).toBe(true);
  });
  it('accepts a corroborated date without a show clock or an invented notice', async () => {
    const fixture = JSON.parse(
      readFileSync(
        new URL('./fixtures/schokoladen-audit/missing-clock.json', import.meta.url),
        'utf8',
      ),
    );
    const records = rows();
    records.find((r) => String(r.id) === fixture.productionId)!.html.fragments[1] =
      fixture.factsMarkup;
    const { result } = await collect(graph(records));
    expect(result.status).toBe('success');
    expect(result.scopeComplete).toBe(true);
    expect(result.observations).toHaveLength(fixture.remainingPerformances);
    const kept = result.observations.find((o) => o.identity.productionId === fixture.productionId)!;
    expect(kept.facts).toMatchObject({
      schedule: { show: { localDate: fixture.localDate, localTime: null }, doors: null },
    });
    expect(kept.facts.notices.every((notice) => notice.text.trim())).toBe(true);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'missing-show-time',
        evidence: [expect.objectContaining({ locator: 'programme-page-1/#e20261024' })],
      }),
    );
  });
  it('drops an undated row only after matching both inventories, and degrades booking fields', async () => {
    const { fieldGaps } = JSON.parse(
      readFileSync(
        new URL('./fixtures/schokoladen-audit/missing-clock.json', import.meta.url),
        'utf8',
      ),
    );
    const records = rows();
    records.find((r) => r.id === 8019)!.html.fragments[1] = fieldGaps.badClockAndTicket;
    const map = graph(records);
    map.set(
      CALENDAR,
      JSON.stringify(
        records.map((r) => (r.id === fieldGaps.undated ? { ...r.feed, date: null } : r.feed)),
      ),
    );
    const missingDateAnchor = fieldGaps.undatedHtml.replaceAll('-', '');
    map.set(
      HOME,
      map
        .get(HOME)!
        .replace(` id="e${fieldGaps.noOwnAnchor}"`, '')
        .replace(` href="#e${fieldGaps.noOwnAnchor}"`, '')
        .replace(` id="e${missingDateAnchor}"`, '')
        .replace(` href="#e${missingDateAnchor}"`, '')
        .replace(` data-event-date="${fieldGaps.undatedHtml}"`, ''),
    );
    const venue = await schokoladenAdapter.collect(
      { runId, scope },
      {
        clock: () => timestamp,
        transport: {
          async get(url) {
            return response(url, map.get(url)!);
          },
        },
      },
    );
    expect(venue.disposition).toBe('accepted');
    const [source] = venue.sources;
    expect(source?.observations).toHaveLength(6);
    expect(source?.observations.find((o) => o.identity.productionId === '8019')).toMatchObject({
      eventUrl: HOME,
      detailUrl: null,
      ticketUrls: [],
      facts: { schedule: { show: { localDate: '2026-10-24', localTime: null } } },
    });
    expect(source?.observations.find((o) => o.identity.productionId === '7882')?.eventUrl).toBe(
      `${HOME}#e20261112`,
    );
    expect(source?.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'row-dropped-missing-date',
          evidence: [
            expect.objectContaining({ locator: 'row:2', captureHash: hash(map.get(HOME)!) }),
          ],
        }),
        expect.objectContaining({
          code: 'dropped-row-status-notice',
          message: expect.stringContaining('CANCELLED (Melanie Baker)'),
        }),
        expect.objectContaining({ code: 'programme-url-fallback' }),
        expect.objectContaining({ code: 'unparseable-show' }),
        expect.objectContaining({ code: 'unparseable-ticket' }),
      ]),
    );
  });
  it.each(['missing-next', 'mismatched-title', 'changed-date', 'extra-html'] as const)(
    'withholds acceptance on %s',
    async (mode) => {
      const map = graph();
      const target = mode === 'missing-next' ? HOME : HOME + '?page=2';
      let body = map.get(target)!;
      if (mode === 'missing-next') body = body.replace('rel="next"', 'rel="other"');
      if (mode === 'mismatched-title') body = body.replace('<h2', '<h3').replace('</h2>', '</h3>');
      if (mode === 'changed-date')
        body = body.replace('data-event-date="2027-01-16"', 'data-event-date="2027-01-17"');
      if (mode === 'extra-html') body += block(rows()[0]!);
      map.set(target, body);
      const { result } = await collect(map);
      expect(result.status).not.toBe('success');
      expect(result.scopeComplete).toBe(false);
      expect(result.diagnostics.some((d) => d.evidence.length)).toBe(true);
    },
  );
  it('rejects repeated pages, request caps, offsite next links and failed-page source replacement', async () => {
    const map = graph();
    map.set(HOME + '?page=2', map.get(HOME)!);
    expect((await collect(map)).result.partitions[0]?.termination).toBe('loop');
    expect((await collect(graph(), { limit: 2 })).result.partitions[0]?.termination).toBe(
      'request-cap',
    );
    const bad = graph();
    bad.set(
      HOME,
      bad
        .get(HOME)!
        .replace('href="?page=2" rel="next"', 'href="https://evil.invalid/?page=2" rel="next"'),
    );
    expect((await collect(bad)).calls).toEqual([CALENDAR, HOME]);
    const missing = graph();
    missing.delete(HOME + '?page=2');
    expect((await collect(missing)).result.scopeComplete).toBe(false);
  });
  it('requires explicit empty proof and rejects implicit empty or missing calendar shape', () => {
    const parser = createSchokoladenParser({ runId, timestamp });
    parser.parse(response(CALENDAR, '[]'));
    expect(parser.parse(response(HOME, '<p>Keine Veranstaltungen</p>'))).toMatchObject({
      termination: 'explicit-empty',
      emptyEvidence: true,
    });
    const implicit = createSchokoladenParser({ runId, timestamp });
    implicit.parse(response(CALENDAR, '[]'));
    expect(() => implicit.parse(response(HOME, '<p>Welcome</p>'))).toThrow();
    expect(() =>
      createSchokoladenParser({ runId, timestamp }).parse(response(CALENDAR, '{}')),
    ).toThrow();
  });
  it('handles source before/after-label time syntax and food/DJ context without invented doors', () => {
    const html: HTMLRow = {
      date: '2026-12-13',
      title: 'Food and stage',
      category: null,
      subtitle: null,
      description: '',
      paragraphs: [],
      time: '19-20 KüfA gegen Spende, 20 Any Artist auf der Bühne',
      ticketUrls: [],
      listingIndex: 1,
      evidence: {
        sourceId: SOURCE,
        runId,
        url: HOME,
        captureHash: hash('fixture'),
        locator: 'fixture',
        excerpt: null,
      },
    };
    const feed = { ...rows()[0]!.feed, date: html.date, title: html.title };
    const schedule = () => {
      const result = normalize(feed, html, [html.evidence], timestamp);
      return Array.isArray(result) ? null : result.facts.schedule;
    };
    expect(schedule()).toMatchObject({
      show: { localTime: '20:00' },
      doors: null,
    });
    html.time = '19:00 Einlass 20:00 Konzert 22:00 Dj-Set';
    expect(schedule()).toMatchObject({
      show: { localTime: '20:00' },
      doors: { localTime: '19:00' },
    });
    html.time = '19:00 Einlass / Show20:00';
    expect(schedule()).toMatchObject({
      show: { localTime: '20:00' },
      doors: { localTime: '19:00' },
    });
    html.time = 'Doors19:00 / Show20:00 / Show21:00';
    expect(schedule()).toMatchObject({ show: { localTime: null }, doors: { localTime: '19:00' } });
    expect(time('2026-10-25', '02:30', 'literal').resolution).toBe('ambiguous');
    expect(() => time('2026-02-31', null, 'bad')).toThrow();
  });
  it('warns on optional doors loss and explicit relocation cannot borrow original location', async () => {
    const { priorTimedFacts, currentTimedFacts } = JSON.parse(
      readFileSync(
        new URL('./fixtures/schokoladen-audit/missing-clock.json', import.meta.url),
        'utf8',
      ),
    );
    const before = await collect(graph());
    const lost = graph();
    lost.set(HOME, lost.get(HOME)!.replace(priorTimedFacts, currentTimedFacts));
    const after = await collect(lost, { previous: before.result });
    expect(after.result.status).toBe('success');
    expect(after.result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'optional-field-loss',
        message: 'Previously known fields: doors',
      }),
    );
    const moved = rows();
    moved[0]!.detail.description = '<p>Verlegt ins Lido</p>';
    const { result } = await collect(graph(moved));
    expect(result.status).toBe('partial');
    expect(result.observations[0]?.facts.locationIds).toEqual([]);
    expect(result.observations[0]?.facts.notices.some((n) => n.kind === 'relocation')).toBe(true);
  });
  it('rejects contradictory explicit reschedule destination without inventing prior-year facts', () => {
    const input = rows();
    const moved = input.find((r) => r.id === 7882)!;
    moved.feed.date = '2026-11-13';
    expect(() => parsed(input)).toThrow('reschedule-destination-mismatch');
    const valid = parsed().result.observations.find((r) => r.identity.productionId === '7882')!;
    expect(valid.facts.notices[0]?.priorSchedule).toBeNull();
  });
  it.each(['?page=2', '/?page=2', HOME + '?page=2'])(
    'rejects truncated inventory with advertised continuation %s but no next',
    (href) => {
      const input = rows().slice(0, 1);
      const parser = createSchokoladenParser({ runId, timestamp });
      parser.parse(response(CALENDAR, JSON.stringify(input.map((r) => r.feed))));
      expect(() =>
        parser.parse(response(HOME, block(input[0]!) + `<a href="${href}">2</a>`)),
      ).toThrow('missing-advertised-page');
    },
  );
  it.each([
    '?page=2&page=3',
    '/?page=2&page=2',
    HOME + '?page=invalid',
    '?page=',
    '?Page=2',
    '?page=2&other=1',
  ])('rejects malformed or ambiguous advertised programme query %s', (href) => {
    const input = rows().slice(0, 1);
    const parser = createSchokoladenParser({ runId, timestamp });
    parser.parse(response(CALENDAR, JSON.stringify(input.map((r) => r.feed))));
    expect(() =>
      parser.parse(response(HOME, block(input[0]!) + `<a href="${href}">2</a>`)),
    ).toThrow('unexpected-programme-link');
  });
  it('provider gates quarantine structured source failure', async () => {
    const map = graph();
    map.delete(HOME + '?page=2');
    const transport = {
      get: async (url: string) => {
        const raw = map.get(url);
        if (!raw) throw new Error('fixture failure');
        return response(url, raw);
      },
    };
    const result = await schokoladenAdapter.collect(
      { runId, scope },
      { transport, clock: () => timestamp },
    );
    expect(result.disposition).toBe('quarantined');
    expect(result.acceptedPartitions).toEqual([]);
  });
});
