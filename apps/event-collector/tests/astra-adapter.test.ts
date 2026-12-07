import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, describe, it, expect, vi } from 'vitest';
import {
  RunIdSchema,
  SourceOccurrenceSchema,
  type EvidenceRef,
  type CollectionScope,
  type SourceOutcome,
} from '@raus-in-berlin/events';
import { SourceTransport } from '../src/sources/transport.js';
import { promotableObservations } from '../src/sources/coverage.js';
import { legacyDetailReplay } from './legacy-detail-replay.js';
import {
  astraRegistry,
  HOME,
  ARCHIVE,
  SOURCE,
  BUILDING,
  COLUMBIA_THEATER,
} from '../src/venues/astra-kulturhaus/definition.js';
import { document, civilTime, one, cls } from '../src/venues/astra-kulturhaus/html.js';
import { parseCard, parseDetail } from '../src/venues/astra-kulturhaus/normalize.js';
import { collectAstraSource, astraAdapter } from '../src/venues/astra-kulturhaus/adapter.js';
interface Fragment {
  role: string;
  html: string;
  sha256: string;
  startUTF16: number;
  endUTF16: number;
}
interface Example {
  captureId: string;
  url: string;
  bodySha256: string;
  card: Fragment & { captureId: string; bodySha256: string };
  fragments: Fragment[];
}
const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/astra-audit/examples.json', import.meta.url), 'utf8'),
) as { kind: string; cases: Example[] };
const examples = fixture.cases,
  source = astraRegistry.sources[0]!;
const runId = RunIdSchema.parse('run:astra-offline'),
  stamp = '2026-10-30T01:08:28.000Z';
const ev = (url = HOME): EvidenceRef => ({
  sourceId: SOURCE,
  runId,
  url,
  captureHash: 'a'.repeat(64),
  locator: 'exact-source-fixture',
  excerpt: null,
});
const byId = (id: string) => examples.find((e) => e.captureId === id)!;
const cardNode = (html: string) =>
  one(document(Buffer.from(html)), (n) => cls(n, 'event'), 'fixture-event-node');
const detail = (e: Example, syntheticNav = false) =>
  `<html><main class="page-content">${e.fragments
    .filter((f) => !syntheticNav || f.role !== 'show-navigation')
    .map((f) => f.html)
    .join(
      '',
    )}${syntheticNav ? '<div class="show-navigation"><a href="/">OFFLINE SYNTHETIC OVERVIEW</a></div>' : ''}</main></html>`;
function parse(id: string, change = (s: string) => s) {
  const e = byId(id);
  return parseDetail(
    document(Buffer.from(change(detail(e)))),
    e.url,
    parseCard(cardNode(e.card.html), ev()),
    source,
    ev(e.url),
    stamp,
  ).observation;
}
describe('Astra source-derived field boundaries', () => {
  it('binds exact original subtree hashes and explicitly labels limited fixture scope', () => {
    expect(fixture.kind).toBe('exact-original-subtree-projections-not-complete-graph');
    for (const e of examples)
      for (const f of [e.card, ...e.fragments]) {
        expect(createHash('sha256').update(f.html).digest('hex')).toBe(f.sha256);
        expect(f.endUTF16 - f.startUTF16).toBe(f.html.length);
      }
  });
  it.each(examples.map((e) => e.captureId))('schema-validates selected original case%s', (id) => {
    expect(SourceOccurrenceSchema.safeParse(parse(id)).success).toBe(true);
  });
  it('uses Berlin walltime rather than wrong UTC metadata in winter/summer', () => {
    expect(parse('0014').facts.schedule.show).toMatchObject({
      localDate: '2026-10-30',
      localTime: '19:30',
      instant: '2026-10-30T18:30:00.000Z',
    });
    expect(parse('0018').facts.schedule.show).toMatchObject({
      localDate: '2027-04-17',
      localTime: '20:00',
      instant: '2027-04-17T18:00:00.000Z',
    });
  });
  it('ignores obsolete slug dates and resolves featured date from selected metadata', () => {
    expect(
      ['0017', '0018', '0020', '0016'].map((id) => parse(id).facts.schedule.show?.localDate),
    ).toEqual(['2026-12-11', '2027-04-17', '2026-12-10', '2026-10-29']);
  });
  it('retains literal0021 with unresolved labelled times and no guessed year', () => {
    const o = parse('0024');
    expect(o.facts.schedule.show).toMatchObject({
      localDate: '0021-04-23',
      localTime: '20:00',
      resolution: 'unresolved',
      instant: null,
      offset: null,
    });
    expect(o.facts.schedule.doors).toMatchObject({
      localTime: '19:00',
      resolution: 'unresolved',
      instant: null,
    });
    expect(o.facts.notices.some((n) => n.text.includes('0021'))).toBe(true);
  });
  it('keeps movie doors18 separate from unknown show and festival sorting06:01 absent', () => {
    expect(parse('0027').facts.schedule).toMatchObject({
      show: { localTime: null, resolution: 'date_only' },
      doors: { localTime: '18:00' },
    });
    expect(parse('0029').facts.schedule).toMatchObject({
      show: { localDate: '2027-07-03', localTime: null, resolution: 'date_only' },
      doors: null,
    });
  });
  it('keeps cancellation independent of availability and unlabelled show', () => {
    expect(parse('0015').facts).toMatchObject({
      lifecycle: 'cancelled',
      availability: 'unknown',
      schedule: { show: { localTime: null }, doors: null },
    });
    expect(parse('0016').facts.availability).toBe('sold_out');
  });
  it('keeps festival days distinct despite shared title/weekend tickets', () => {
    const rows = ['0021', '0022', '0023'].map((id) => parse(id));
    expect(new Set(rows.map((o) => o.id)).size).toBe(3);
    expect(rows.map((o) => o.facts.schedule.show?.localDate)).toEqual([
      '2027-05-06',
      '2027-05-07',
      '2027-05-08',
    ]);
    expect(rows[0]!.ticketUrls).toEqual(rows[1]!.ticketUrls);
    expect(rows[2]!.facts.sourceLabels).toContainEqual({ field: 'category', value: 'Concert' });
  });
  it('reads actual bilingual labels and moves only to explicit offsite Columbia Theater', () => {
    const o = parse('0028');
    expect(o.facts).toMatchObject({
      locationIds: [COLUMBIA_THEATER],
      schedule: { show: { localTime: '20:00' }, doors: { localTime: '19:00' } },
    });
    expect(o.facts.notices).toMatchObject([
      {
        kind: 'relocation',
        priorLocationIds: [BUILDING],
        replacementOccurrenceId: null,
        text: expect.stringContaining('COLUMBIA THEATER'),
      },
    ]);
    expect(o.facts.schedule.doors?.rawText).toBe('Einlass 19:00');
    expect(o.facts.sourceLabels).toEqual([
      { field: 'category', value: 'Concert' },
      { field: 'category', value: 'Konzert' },
    ]);
    expect(astraRegistry.locations.find((l) => l.id === COLUMBIA_THEATER)?.venueId).toBeNull();
  });
  it('keeps selected URL identity when positively labelled schedule changes', () => {
    const before = parse('0014');
    const e = byId('0014');
    const revised = parseDetail(
      document(Buffer.from(detail(e).replaceAll('19:30', '20:30'))),
      e.url,
      parseCard(cardNode(e.card.html.replaceAll('19:30', '20:30')), ev()),
      source,
      ev(e.url),
      stamp,
    ).observation;
    expect(revised.id).toBe(before.id);
    expect(revised.identity.occurrenceKey).toBe(before.eventUrl);
    expect(revised.payloadHash).not.toBe(before.payloadHash);
  });
  it.each(['hidden', 'aria-hidden="true"', 'style="display:none"'])(
    'ignores status hidden by ancestor%s',
    (attribute) => {
      expect(
        parse('0014', (s) =>
          s.replace(
            '<div class="event__middle-col">',
            `<section ${attribute}><div class="event__status">cancelled</div></section><div class="event__middle-col">`,
          ),
        ).facts.lifecycle,
      ).toBe('unknown');
    },
  );
  it.each([
    ['wrong selected date', (s: string) => s.replace('2026-10-30T19:30', '2026-10-31T19:30')],
    ['changed UTC contract', (s: string) => s.replace('19:30:00+00:00', '19:30:00+01:00')],
    ['structured show mismatch', (s: string) => s.replace('19:30:00+00:00', '20:30:00+00:00')],
    ['invalid JSON', (s: string) => s.replace('"@context"', 'invalid "@context"')],
    ['unknown time label', (s: string) => s.replace('>Doors<', '>Lunch<')],
    [
      'description layout missing',
      (s: string) => s.replaceAll('gig__description', 'removed-description'),
    ],
  ])('fails closed on%s', (_name, change) => expect(() => parse('0014', change)).toThrow());
  it('preserves Berlin DST uncertainty', () => {
    expect(civilTime('2026-10-25', '02:30', 'literal').resolution).toBe('ambiguous');
    expect(civilTime('2026-03-29', '02:30', 'literal').resolution).toBe('nonexistent');
  });
});
const homeExamples = examples.filter((e) => !['0024', '0025'].includes(e.captureId)),
  oldExamples = examples.filter((e) => ['0024', '0025'].includes(e.captureId));
const month = HOME + '?month=10&year=2026',
  coming = HOME + '?coming=2026-11-01';
const filters =
  '<nav class="month-filter__list"><a href="/">All</a><a href="/?month=10&amp;year=2026">Oct</a><a href="/?coming=2026-11-01">Upcoming</a></nav>';
/** Original field subtrees; explicit synthetic finite programme/pagination/detail-navigation envelopes. */
function graph() {
  const map = new Map<string, string>();
  const home = (members: Example[], name: string) =>
    `<main class="page-content"><p>OFFLINE SYNTHETIC COMPLETE SUBSET ${name}</p>${filters}${members.map((e) => e.card.html).join('')}</main>`;
  map.set(HOME, home(homeExamples, 'all'));
  map.set(
    month,
    home(
      homeExamples.filter((e) => ['0014', '0015', '0016'].includes(e.captureId)),
      'October',
    ),
  );
  map.set(
    coming,
    home(
      homeExamples.filter((e) => !['0014', '0015', '0016'].includes(e.captureId)),
      'coming',
    ),
  );
  for (let i = 1; i <= 2; i++)
    map.set(
      i === 1 ? ARCHIVE : ARCHIVE + '?page=2',
      `<main class="page-content"><h1>OFFLINE SYNTHETIC ARCHIVE</h1>${oldExamples[i - 1]!.card.html}<ul class="pagination"><li class="page active"><a href="javascript:void(0)">${i}</a></li>${i === 1 ? '<li class="last"><a href="/events?page=2">Last</a></li><a rel="next" href="/events?page=2">Next</a>' : '<a rel="prev" href="/events">Previous</a>'}</ul></main>`,
    );
  for (const e of examples) map.set(e.url, detail(e, true));
  return map;
}

const detailCrawlFixture = new URL(
  './fixtures/astra-audit/detail-crawl-replay.json',
  import.meta.url,
);
const { captureId, archiveCaptureId } = JSON.parse(readFileSync(detailCrawlFixture, 'utf8')) as {
  captureId: string;
  archiveCaptureId: string;
};
legacyDetailReplay(
  detailCrawlFixture,
  astraAdapter,
  () => {
    const pages = graph(),
      chosen = byId(captureId);
    for (const url of [HOME, coming]) {
      const body = pages.get(url)!;
      pages.set(
        url,
        body.replace(chosen.card.html, chosen.card.html.replace(/ data-realdate="[^"]+"/, '')),
      );
    }
    return pages;
  },
  (body) => body.replace(/("startDate"\s*:\s*)"[^"]+"/, '$1"unusable-date"'),
);

it('BLE-451 archive replay drops an empty selected title after verifying navigation and identity', async () => {
  const chosen = byId(archiveCaptureId),
    pages = graph();
  const original = pages.get(chosen.url)!;
  const changed = original.replace(/(class="event__title-link"[^>]*>)[^<]+/, '$1');
  expect(changed).not.toBe(original);
  pages.set(chosen.url, changed);
  const { result } = await collectGraph({ map: pages });
  expect(result.scopeComplete, JSON.stringify(result.diagnostics)).toBe(true);
  expect(result.observations.some((o) => o.eventUrl === chosen.url)).toBe(false);
  expect(result.diagnostics).toContainEqual(
    expect.objectContaining({
      code: 'row-dropped-missing-title',
      evidence: [expect.objectContaining({ url: chosen.url })],
    }),
  );
});

const cleanup: string[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((p) => rm(p, { recursive: true, force: true })));
});
async function collectGraph(
  options: {
    map?: Map<string, string>;
    scope?: CollectionScope;
    maxRequests?: number;
    previous?: SourceOutcome;
  } = {},
) {
  const directory = await mkdtemp(join(tmpdir(), 'astra-offline-'));
  cleanup.push(directory);
  const map = options.map ?? graph(),
    requests: string[] = [];
  const fetch = vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    requests.push(url);
    const body = map.get(url);
    if (body === undefined) throw new Error('OFFLINE absent fixture route');
    return new Response(body, { headers: { 'content-type': 'text/html' } });
  });
  const transport = new SourceTransport({
    runId,
    allowedHosts: ['www.astra-berlin.de'],
    captureRoot: directory,
    fetch,
    now: () => Date.parse(stamp),
    sleep: async () => {},
  });
  const result = await collectAstraSource(
    { runId, scope: options.scope ?? { kind: 'all-published' } },
    source,
    {
      transport,
      clock: () => stamp,
      ...(options.previous ? { previousSources: new Map([[SOURCE, options.previous]]) } : {}),
    },
    options.maxRequests ? { maxRequests: options.maxRequests } : {},
  );
  return { result, requests, transport };
}
describe('Astra graph closure over explicit synthetic finite subset', () => {
  it.each([false, true])(
    'uses selected detail before dropping an undated upcoming row: %s',
    async (gap) => {
      const input = JSON.parse(
        readFileSync(
          new URL('./fixtures/astra-audit/missing-row-title.json', import.meta.url),
          'utf8',
        ),
      ) as { captureId: string; publishedDate: string; noticeText: string };
      const selected = byId(input.captureId),
        map = graph();
      const undated = (html: string) => html.replace(/ data-realdate="[^"]+"/g, '');
      for (const [url, html] of map)
        if (new URL(url).pathname === '/')
          map.set(url, html.replace(selected.card.html, undated(selected.card.html)));
      if (gap)
        map.set(
          selected.url,
          undated(map.get(selected.url)!).replace(/("startDate"\s*:\s*)"[^"]*"/, '$1""'),
        );
      const scope = { kind: 'date-bounded', from: '2026-11-09', to: null } as const;
      const { transport, requests } = await collectGraph({ map, scope });
      requests.length = 0;
      const result = await astraAdapter.collect(
        { runId, scope },
        { transport, clock: () => stamp },
      );
      const outcome = result.sources[0]!;
      expect(result.disposition, JSON.stringify(outcome.diagnostics)).toBe('accepted');
      expect(requests.filter((url) => url === selected.url)).toHaveLength(1);
      const row = outcome.observations.find((o) => o.eventUrl === selected.url);
      const drops = outcome.diagnostics.filter((d) => d.code === 'row-dropped-missing-date');
      if (gap) {
        expect(row).toBeUndefined();
        expect(drops).toHaveLength(1);
        expect(outcome.diagnostics).toContainEqual(
          expect.objectContaining({
            code: 'dropped-row-status-notice',
            message: expect.stringContaining(input.noticeText),
            evidence: drops[0]!.evidence,
          }),
        );
      } else {
        expect(row?.facts.schedule.show?.localDate).toBe(input.publishedDate);
        expect(drops).toEqual([]);
      }
    },
  );
  it('drops an untitled upcoming row after closure and keeps its literal move notice', async () => {
    const input = JSON.parse(
      readFileSync(
        new URL('./fixtures/astra-audit/missing-row-title.json', import.meta.url),
        'utf8',
      ),
    );
    const selected = byId(input.captureId),
      map = graph();
    const blank = selected.card.html.replace(`>${input.title}</a>`, '></a>');
    expect(blank).not.toBe(selected.card.html);
    for (const [url, html] of map)
      if (new URL(url).pathname === '/') map.set(url, html.replace(selected.card.html, blank));
    const scope = { kind: 'date-bounded', from: '2026-11-09', to: null } as const;
    const before = await collectGraph({ scope });
    const { transport, requests } = await collectGraph({ map, scope });
    requests.length = 0;
    const result = await astraAdapter.collect({ runId, scope }, { transport, clock: () => stamp });
    expect(
      result.disposition,
      JSON.stringify(result.sources[0]?.diagnostics.map((d) => d.code)),
    ).toBe('accepted');
    const outcome = result.sources[0]!;
    expect(requests).toEqual(before.requests);
    expect(before.result.observations.some((o) => o.eventUrl === selected.url)).toBe(true);
    expect(outcome.observations.map((o) => o.eventUrl).sort()).toEqual(
      before.result.observations
        .filter((o) => o.eventUrl !== selected.url)
        .map((o) => o.eventUrl)
        .sort(),
    );
    expect(outcome.observations.some((o) => o.eventUrl === byId(input.controlCaptureId).url)).toBe(
      true,
    );
    const drops = outcome.diagnostics.filter((d) => d.code === 'row-dropped-missing-title');
    expect(drops).toHaveLength(1);
    expect(drops[0]!.evidence[0]).toMatchObject({
      url: HOME,
      captureHash: createHash('sha256').update(map.get(HOME)!).digest('hex'),
      locator: expect.stringMatching(/^row:[1-9]\d*$/),
    });
    expect(outcome.diagnostics).toContainEqual({
      code: 'dropped-row-status-notice',
      message: expect.stringContaining(input.noticeText),
      evidence: drops[0]!.evidence,
    });
  });

  it('accepts home/selectors/two archive pages and16 field cases with21 physical GETs', async () => {
    const { result, requests } = await collectGraph();
    expect(result.status).toBe('success');
    expect(result.observations).toHaveLength(16);
    expect(result.scopeComplete).toBe(true);
    expect(requests).toHaveLength(21);
    expect(result.requestCount).toBe(21);
    expect(result.partitions[0]!.duplicateCount).toBeGreaterThan(0);
  });
  it('repeats stable identities/payloads with previous baseline', async () => {
    const a = (await collectGraph()).result,
      b = (await collectGraph({ previous: a })).result;
    expect(b.status).toBe('success');
    expect(b.observations.map((o) => [o.id, o.identity, o.payloadHash])).toEqual(
      a.observations.map((o) => [o.id, o.identity, o.payloadHash]),
    );
  });
  it('proves empty future range from listings and only the still-undated featured detail', async () => {
    const { result, requests } = await collectGraph({
      scope: { kind: 'date-bounded', from: '2028-01-01', to: null },
    });
    expect(result.status).toBe('success');
    expect(result.observations).toEqual([]);
    expect(result.partitions[0]!.emptyEvidence.length).toBeGreaterThan(0);
    expect(requests).toHaveLength(3);
    expect(requests).not.toContain(ARCHIVE);
  });
  it('warns about bounded loss of prior prose on a recognized explicit empty detail layout', async () => {
    const scope: CollectionScope = { kind: 'date-bounded', from: '2026-01-01', to: '2027-12-31' },
      before = (await collectGraph({ scope })).result,
      e = byId('0018');
    expect(before.status).toBe('success');
    expect(before.observations.find((o) => o.eventUrl === e.url)!.facts.description).not.toBeNull();
    const map = graph();
    let empty = map.get(e.url)!;
    for (const f of e.fragments.filter((f) => f.role.endsWith('__description')))
      empty = empty.replace(f.html, '');
    empty = empty.replace(
      '</main>',
      '<div class="detail"><div class="detail__links"></div></div><!-- synthetic supported empty-layout mutation --></main>',
    );
    map.set(e.url, empty);
    const after = (await collectGraph({ scope, map, previous: before })).result;
    expect(after.observations.find((o) => o.eventUrl === e.url)!.facts.description).toBeNull();
    expect(after.status).toBe('success');
    expect(after.scopeComplete).toBe(true);
    expect(after.diagnostics.some((d) => d.code === 'optional-field-loss')).toBe(true);
  });
  it('retains valid candidates after a late required detail failure', async () => {
    const map = graph();
    map.delete(byId('0025').url);
    const { result } = await collectGraph({ map });
    expect(result.scopeComplete).toBe(false);
    expect(result.observations.length).toBeGreaterThan(0);
    expect(result.diagnostics.some((d) => d.code === 'programme-detail-closure-incomplete')).toBe(
      true,
    );
  });
  it('quarantines partial source candidates instead of promoting them', async () => {
    const map = graph();
    map.delete(byId('0025').url);
    const { transport } = await collectGraph({ map });
    const result = await astraAdapter.collect(
      { runId, scope: { kind: 'all-published' } },
      { transport, clock: () => stamp },
    );
    expect(result.disposition).toBe('quarantined');
    expect(promotableObservations(result, [BUILDING])).toEqual([]);
  });
  it('never treats a wire ceiling as source-end', async () => {
    const { result, requests } = await collectGraph({ maxRequests: 3 });
    expect(result.scopeComplete).toBe(false);
    expect(requests.length).toBeLessThanOrEqual(3);
    expect(result.diagnostics.some((d) => /cap/.test(d.code))).toBe(true);
  });
  it.each([
    [
      'empty home',
      (m: Map<string, string>) => m.set(HOME, `<main class="page-content">${filters}</main>`),
    ],
    ['missing archive2', (m: Map<string, string>) => m.delete(ARCHIVE + '?page=2')],
    [
      'next skips page',
      (m: Map<string, string>) =>
        m.set(ARCHIVE, m.get(ARCHIVE)!.replaceAll('/events?page=2', '/events?page=3')),
    ],
    ['repeated archive', (m: Map<string, string>) => m.set(ARCHIVE + '?page=2', m.get(ARCHIVE)!)],
    ['missing selector', (m: Map<string, string>) => m.delete(coming)],
    [
      'selector omits identity',
      (m: Map<string, string>) => m.set(coming, m.get(coming)!.replace(byId('0029').card.html, '')),
    ],
    [
      'selector introduces identity',
      (m: Map<string, string>) =>
        m.set(coming, m.get(coming)!.replace('</main>', oldExamples[0]!.card.html + '</main>')),
    ],
    [
      'detail nav outside inventory',
      (m: Map<string, string>) =>
        m.set(
          byId('0014').url,
          detail(byId('0014'), true).replace(
            'OFFLINE SYNTHETIC OVERVIEW',
            'OFFLINE SYNTHETIC OVERVIEW</a><a href="/events/absent"',
          ),
        ),
    ],
    [
      'conflicting duplicate',
      (m: Map<string, string>) =>
        m.set(month, m.get(month)!.replace('DIE STERNE', 'UNRELATED TITLE')),
    ],
    [
      'unknown relocation',
      (m: Map<string, string>) => {
        for (const url of [byId('0028').url, HOME, coming])
          m.set(url, m.get(url)!.replaceAll('COLUMBIA THEATER', 'UNKNOWN ROOM'));
      },
    ],
  ])('quarantines%s', async (_name, mutate) => {
    const map = graph();
    mutate(map);
    const { result } = await collectGraph({ map });
    expect(result.scopeComplete).toBe(false);
    expect(result.status).not.toBe('success');
  });
});

import { readFile, readdir } from 'node:fs/promises';
import { collect, type CollectServices } from '../src/collector/collect.js';
import { exportPublicSnapshot } from '../src/snapshot/export.js';
import { SONNET_MODEL } from '../src/events/classification/sonnet.js';
it('uses real collect/master/rules/snapshot, stable repeats and rejected-source preservation without models', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'astra-collect-offline-'));
  cleanup.push(directory);
  let broken = false,
    runs = 0;
  const model = vi.fn(async () => {
    throw Error('No paid calls');
  });
  const map = graph();
  const services: CollectServices = {
    registry: astraRegistry,
    adapters: { [astraAdapter.definition.id]: astraAdapter },
    paths: {
      masterPath: join(directory, 'master.json'),
      reportDirectory: join(directory, 'runs'),
      captureDirectory: join(directory, 'captures'),
      ledgerDirectory: join(directory, 'ledgers'),
    },
    clock: () => stamp,
    allocateRunId: () => `run:astra-collect-${++runs}`,
    classification: {
      settings: {
        model: SONNET_MODEL,
        allowedProviders: ['Anthropic'],
        reasoningEffort: 'medium',
        temperature: 0,
        maxOutputTokens: 3500,
        maxPromptBytes: 100000,
        maxResponseBytes: 100000,
        timeoutMs: 60000,
      },
      language: null,
      fetcher: model,
    },
    createRuntime: (c) => ({
      clock: () => stamp,
      transport: new SourceTransport({
        runId: c.runId,
        allowedHosts: ['www.astra-berlin.de'],
        captureRoot: join(directory, 'captures'),
        ...c.sourceRuntime,
        now: () => Date.parse(stamp),
        sleep: async () => {},
        fetch: async (input) => {
          const u = String(input),
            body = map.get(u);
          if (body === undefined || (broken && u === byId('0025').url))
            throw Error('OFFLINE missing required detail');
          return new Response(body, { headers: { 'content-type': 'text/html' } });
        },
      }),
    }),
  };
  const request = { allPublished: true, sourceMaxRequests: 6000, sourceRunTimeoutMs: 7200000 };
  const first = await collect(request, services);
  expect(
    first.summary.accepted,
    JSON.stringify(first.collection?.results.map((p) => p.sources.map((s) => s.diagnostics))),
  ).toBe(1);
  expect(first.committed).toBe(true);
  expect(first.exitCode).toBe(2);
  expect(first.master!.sourceOccurrences).toHaveLength(16);
  expect(first.summary.identityReviews).toBe(0);
  expect(
    first.master!.sourceOccurrences.some((o) => o.facts.locationIds.includes(COLUMBIA_THEATER)),
  ).toBe(true);
  const snapshot = exportPublicSnapshot(first.master!, { now: stamp });
  expect(snapshot.events.length).toBeGreaterThan(0);
  expect(snapshot.events.some((o) => o.locationIds.includes(COLUMBIA_THEATER))).toBe(false);
  const repeated = await collect(request, services);
  expect(repeated.master!.sourceOccurrences.map((o) => [o.id, o.identity, o.payloadHash])).toEqual(
    first.master!.sourceOccurrences.map((o) => [o.id, o.identity, o.payloadHash]),
  );
  expect(repeated.summary.identityReviews).toBe(0);
  broken = true;
  const failed = await collect(request, services);
  expect(failed.summary.rejected).toBe(1);
  expect(failed.master!.sourceOccurrences).toEqual(repeated.master!.sourceOccurrences);
  expect(model).not.toHaveBeenCalled();
  expect(await readdir(directory)).not.toContain('ledgers');
  const before = await readFile(services.paths.masterPath);
  broken = false;
  const dry = await collect({ ...request, dryRun: true }, services);
  expect(dry.summary.accepted).toBe(1);
  expect(dry.committed).toBe(false);
  expect(dry.reportPath).toBeNull();
  expect(await readFile(services.paths.masterPath)).toEqual(before);
  expect(model).not.toHaveBeenCalled();
}, 30_000);
