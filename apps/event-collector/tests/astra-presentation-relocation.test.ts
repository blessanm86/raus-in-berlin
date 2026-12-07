import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { RunIdSchema, SourceOccurrenceSchema, type EvidenceRef } from '@raus-in-berlin/events';
import {
  astraRegistry,
  SOURCE,
  HOME,
  ARCHIVE,
  BUILDING,
  COLUMBIA_THEATER,
  LIDO,
} from '../src/venues/astra-kulturhaus/definition.js';
import { document, one, cls } from '../src/venues/astra-kulturhaus/html.js';
import { parseCard, parseDetail } from '../src/venues/astra-kulturhaus/normalize.js';
import { astraAdapter } from '../src/venues/astra-kulturhaus/adapter.js';
import { SourceTransport } from '../src/sources/transport.js';
import { collect, type CollectServices } from '../src/collector/collect.js';
import { exportPublicSnapshot } from '../src/snapshot/export.js';
import { SONNET_MODEL } from '../src/events/classification/sonnet.js';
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
  card: Fragment;
  fragments: Fragment[];
}
const f = JSON.parse(
  readFileSync(
    new URL('./fixtures/astra-audit/presentation-relocation.json', import.meta.url),
    'utf8',
  ),
) as {
  kind: string;
  card: Fragment;
  fragments: Fragment[];
  originalDetail: { url: string; sha256: string };
  captureStartedAt: string;
};
const old = JSON.parse(
  readFileSync(new URL('./fixtures/astra-audit/examples.json', import.meta.url), 'utf8'),
) as { cases: Example[] };
const stamp = '2026-11-07T18:12:00.000Z',
  runId = RunIdSchema.parse('run:astra-presentation-regression'),
  plain = 'LIVE CAFE TOUR 2012 NYAPPY GO AROUND THE WORLD Ⅲ',
  lidoMove = 'DIE SHOW WIRD INS LIDO VERLEGT! KARTEN BEHALTEN IHRE GÜLTIGKEIT!',
  columbiaMove =
    'RUNTERVERLEGT INS COLUMBIA THEATER. BEREITS GEKAUFTE TICKETS BEHALTEN IHRE GÜLTIGKEIT!';
const evidence = (url: string): EvidenceRef => ({
  sourceId: SOURCE,
  runId,
  url,
  captureHash: f.originalDetail.sha256,
  locator: 'exact-original-small-no-badge-move-subtree',
  excerpt: null,
});
const html = `<main class="page-content">${f.fragments.map((x) => x.html).join('')}</main>`;
function read(body = html, cardHTML = f.card.html) {
  const card = parseCard(
    one(document(Buffer.from(cardHTML)), (n) => cls(n, 'event'), 'fixture-card'),
    evidence(ARCHIVE),
    stamp,
  );
  return parseDetail(
    document(Buffer.from(body)),
    f.originalDetail.url,
    card,
    astraRegistry.sources[0]!,
    evidence(f.originalDetail.url),
    stamp,
  );
}
const rename = (name: string, body = html) =>
  body.replace(/"name"\s*:\s*"[^"]*"/, '"name": ' + JSON.stringify(name));
const visible = (s: string, value: string) =>
  s.replace(
    /(<a class="event__title-link"[^>]*>)[\s\S]*?(<\/a>)/,
    (_m, p: string, t: string) => p + value + t,
  );
const subtitle = (s: string, value: string) =>
  s.replace(
    /(<div class="event__subtitle">)[\s\S]*?(<\/div>)/,
    (_m, p: string, t: string) => p + value + t,
  );
const synthetic = (name: string) =>
  read(rename(name, visible(html, 'ABC')), visible(f.card.html, 'ABC'));
const moved = (value: string) => read(subtitle(html, value), subtitle(f.card.html, value));
describe('Astra bounded encoded presentation and no-badge selected moves', () => {
  it('binds eight original subtrees with no status badge in card/header', () => {
    expect(f.kind).toBe('exact-original-subtrees-presentation-relocation-not-complete-graph');
    for (const x of [f.card, ...f.fragments]) {
      expect(createHash('sha256').update(x.html).digest('hex')).toBe(x.sha256);
      expect(x.html.length).toBe(x.endUTF16 - x.startUTF16);
    }
    expect(f.card.html).not.toContain('event__status');
    expect(f.fragments.find((x) => x.role === 'header')!.html).not.toContain('event__status');
  });
  it('preserves actual text/date/times and authoritative Lido subtitle', () => {
    const c = read(),
      o = c.observation;
    expect(SourceOccurrenceSchema.safeParse(o).success).toBe(true);
    expect(o.facts.title).toBe(plain);
    expect(o.identity.occurrenceKey).toBe(f.originalDetail.url);
    expect(o.facts.schedule.show).toMatchObject({
      localDate: '2012-11-20',
      localTime: '20:00',
      instant: '2012-11-20T19:00:00.000Z',
    });
    expect(o.facts.schedule.doors?.localTime).toBe('19:00');
    expect(o.facts.locationIds).toEqual([LIDO]);
    expect(c.unresolvedLocation).toBe(false);
    expect(o.facts.notices.find((n) => n.kind === 'relocation')).toMatchObject({
      text: lidoMove,
      priorLocationIds: [BUILDING],
    });
  });
  it.each(['small', 'b', 'strong', 'i', 'em', 'u', 's', 'sub', 'sup', 'SMALL', 'StRoNg'])(
    'controlled encoded %s wrapper removes zero text characters',
    (tag) =>
      expect(synthetic('A&lt;' + tag + '&gt;B&lt;/' + tag + '&gt;C').observation.facts.title).toBe(
        'ABC',
      ),
  );
  it('supports depth4', () =>
    expect(
      synthetic(
        '&lt;b&gt;&lt;small&gt;&lt;em&gt;&lt;u&gt;ABC&lt;/u&gt;&lt;/em&gt;&lt;/small&gt;&lt;/b&gt;',
      ).observation.facts.title,
    ).toBe('ABC'));
  it('supports exactly16 pairs', () => {
    const v = '&lt;b&gt;X&lt;/b&gt;'.repeat(16);
    expect(
      read(rename(v, visible(html, 'X'.repeat(16))), visible(f.card.html, 'X'.repeat(16)))
        .observation.facts.title,
    ).toBe('X'.repeat(16));
  });
  it.each([
    '&lt;b&gt;&lt;small&gt;&lt;em&gt;&lt;u&gt;&lt;s&gt;ABC&lt;/s&gt;&lt;/u&gt;&lt;/em&gt;&lt;/small&gt;&lt;/b&gt;',
    'A&lt;b&gt;B&lt;small&gt;C&lt;/b&gt;&lt;/small&gt;',
    'A&lt;small&gt;BC',
    'A&lt;/small&gt;BC',
    'A&lt;small class=x&gt;B&lt;/small&gt;C',
    'A&lt;small class=&quot;x&quot;&gt;B&lt;/small&gt;C',
    'A&lt;small/&gt;BC',
    'A&lt;small &gt;B&lt;/small&gt;C',
    'A&lt;small&gt;B&lt;/small &gt;C',
    'A&lt;small\n&gt;B&lt;/small&gt;C',
    'A<small>B</small>C',
    'A&amp;lt;small&amp;gt;B&amp;lt;/small&amp;gt;C',
    'A&lt;span&gt;B&lt;/span&gt;C',
    'A&lt;script&gt;B&lt;/script&gt;C',
  ])('rejects malformed/unsupported/raw/double presentation%s', (name) =>
    expect(() => synthetic(name)).toThrow('structured-identity-mismatch'),
  );
  it('rejects17pairs', () => {
    const v = '&lt;b&gt;X&lt;/b&gt;'.repeat(17);
    expect(() =>
      read(rename(v, visible(html, 'X'.repeat(17))), visible(f.card.html, 'X'.repeat(17))),
    ).toThrow('structured-identity-mismatch');
  });
  it('retains already matching metadata semantics', () => {
    const a = read().observation,
      b = read(rename(plain)).observation;
    expect(a.facts).toEqual(b.facts);
    expect(a.payloadHash).toBe(b.payloadHash);
  });
  it('accepts controlled no-badge Columbia exact phrase', () => {
    const c = moved(columbiaMove);
    expect(c.observation.facts.locationIds).toEqual([COLUMBIA_THEATER]);
    expect(c.unresolvedLocation).toBe(false);
  });
  it('quarantines unknown no-badge destination', () => {
    const c = moved(lidoMove.replace('LIDO', 'UNKNOWN ROOM'));
    expect(c.unresolvedLocation).toBe(true);
    expect(c.observation.facts.locationIds).toEqual([]);
  });
  it.each([
    'DIE SHOW WIRD NICHT INS LIDO VERLEGT!',
    'NICHT! ' + lidoMove,
    lidoMove + ' NICHT!',
    'FALLS ' + lidoMove,
    lidoMove + ' IF CONFIRMED',
    'NOT! ' + lidoMove,
    lidoMove + ' Unexplained trailing venue context.',
  ])('never maps negated/conditional/unexplained context%s', (value) => {
    const c = moved(value);
    expect(c.observation.facts.locationIds).toEqual([]);
    expect(c.unresolvedLocation).toBe(true);
  });
  it('quarantines contradictory destinations', () => {
    const c = moved(lidoMove + ' ' + columbiaMove);
    expect(c.observation.facts.locationIds).toEqual([]);
    expect(c.unresolvedLocation).toBe(true);
  });
  it('does not infer moves from biography', () => {
    const body = subtitle(html, '').replace(
        '</main>',
        '<div class="gig__description">Biography: ' + lidoMove + '</div></main>',
      ),
      c = read(body, subtitle(f.card.html, ''));
    expect(c.observation.facts.locationIds).toEqual([BUILDING]);
    expect(c.observation.facts.notices.some((n) => n.kind === 'relocation')).toBe(false);
  });
  it('adds a nullable offsite location, no Lido provider/venue/address', () => {
    expect(astraRegistry.locations.find((l) => l.id === LIDO)).toMatchObject({
      venueId: null,
      address: null,
      parentLocationId: null,
      name: 'Lido',
    });
    expect(astraRegistry.providers).toHaveLength(1);
    expect(astraRegistry.venues).toHaveLength(1);
  });
});
const cleanup: string[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((p) => rm(p, { recursive: true, force: true })));
});
async function fixture(unknown = false) {
  const directory = await mkdtemp(join(tmpdir(), 'astra-offsite-'));
  cleanup.push(directory);
  const extras = [
      old.cases.find((e) => e.captureId === '0018')!,
      old.cases.find((e) => e.captureId === '0028')!,
    ],
    month = HOME + '?month=11&year=2026',
    filters = `<div class="month-filter__list"><a href="/">All</a><a href="${month}">Synthetic subset</a></div>`,
    cards = [
      unknown ? subtitle(f.card.html, lidoMove.replace('LIDO', 'UNKNOWN ROOM')) : f.card.html,
      ...extras.map((e) => e.card.html),
    ].join(''),
    main = `<main class="page-content">${filters}${cards}</main>`,
    map = new Map([
      [HOME, main],
      [month, main.replace('</main>', '<!-- distinct synthetic selector envelope --></main>')],
      [
        ARCHIVE,
        `<main class="page-content">${cards}<ul class="pagination"><li class="active">1</li></ul></main>`,
      ],
    ]),
    overview = '<div class="show-navigation"><a href="/">Synthetic subset overview</a></div>';
  map.set(
    f.originalDetail.url,
    `<main class="page-content">${f.fragments
      .filter((x) => x.role !== 'navigation')
      .map((x) => x.html)
      .join('')}${overview}</main>`,
  );
  if (unknown)
    map.set(
      f.originalDetail.url,
      subtitle(map.get(f.originalDetail.url)!, lidoMove.replace('LIDO', 'UNKNOWN ROOM')),
    );
  for (const e of extras)
    map.set(
      e.url,
      `<main class="page-content">${e.fragments
        .filter((x) => x.role !== 'show-navigation')
        .map((x) => x.html)
        .join('')}${overview}</main>`,
    );
  const model = vi.fn(async () => {
      throw Error('Models forbidden');
    }),
    services: CollectServices = {
      registry: astraRegistry,
      adapters: { [astraAdapter.definition.id]: astraAdapter },
      clock: () => stamp,
      allocateRunId: () => `run:astra-offsite-${unknown ? 'unknown' : 'known'}`,
      paths: {
        masterPath: join(directory, 'master.json'),
        reportDirectory: join(directory, 'runs'),
        captureDirectory: join(directory, 'captures'),
        ledgerDirectory: join(directory, 'ledgers'),
      },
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
        referenceTime: stamp,
        transport: new SourceTransport({
          runId: c.runId,
          allowedHosts: ['www.astra-berlin.de'],
          captureRoot: join(directory, 'captures'),
          ...c.sourceRuntime,
          now: () => Date.parse(stamp),
          sleep: async () => {},
          fetch: async (input) => {
            const body = map.get(String(input));
            if (body === undefined) throw Error('Unlisted synthetic subset route');
            return new Response(body, { headers: { 'content-type': 'text/html' } });
          },
        }),
      }),
    };
  return { services, model };
}
it('real collect retains Lido/Columbia raw+canonical locations and excludes them non-vacuously from Astra defaults', async () => {
  const ctx = await fixture(),
    r = await collect({ allPublished: true }, ctx.services);
  expect(r.summary.accepted, JSON.stringify(r.collection)).toBe(1);
  expect(r.committed).toBe(true);
  const source = r.master!.sourceOccurrences.find((o) => o.eventUrl === f.originalDetail.url)!;
  expect(source.facts.locationIds).toEqual([LIDO]);
  const canonical = r.master!.occurrences.find((o) => o.sourceOccurrenceIds.includes(source.id))!;
  expect(canonical.facts.locationIds).toEqual([LIDO]);
  expect(canonical.facts.locationIds).not.toContain(BUILDING);
  const historicalClock = '2012-11-19T12:00:00.000Z',
    historical = exportPublicSnapshot(r.master!, { now: historicalClock }),
    explicitLido = exportPublicSnapshot(r.master!, { now: historicalClock, locationIds: [LIDO] });
  expect(explicitLido.events.some((e) => e.id === canonical.id)).toBe(true);
  expect(historical.events.some((e) => e.id === canonical.id)).toBe(false);
  const cs = r.master!.sourceOccurrences.find((o) =>
      o.facts.locationIds.includes(COLUMBIA_THEATER),
    )!,
    cc = r.master!.occurrences.find((o) => o.sourceOccurrenceIds.includes(cs.id))!,
    current = exportPublicSnapshot(r.master!, { now: stamp });
  expect(cc.facts.locationIds).toEqual([COLUMBIA_THEATER]);
  expect(
    exportPublicSnapshot(r.master!, { now: stamp, locationIds: [COLUMBIA_THEATER] }).events.some(
      (e) => e.id === cc.id,
    ),
  ).toBe(true);
  expect(current.events.some((e) => e.id === cc.id)).toBe(false);
  expect(ctx.model).not.toHaveBeenCalled();
});
it('quarantines actual no-badge unknown destination through the real adapter gate', async () => {
  const ctx = await fixture(true),
    r = await collect({ allPublished: true }, ctx.services);
  expect(r.summary.rejected).toBe(1);
  expect(r.collection!.results[0]!.disposition).toBe('quarantined');
  expect(
    r.collection!.results[0]!.sources[0]!.diagnostics.some(
      (d) => d.code === 'unresolved-relocation-destination',
    ),
  ).toBe(true);
  expect(
    r.collection!.results[0]!.sources[0]!.observations.some(
      (o) =>
        o.facts.locationIds.length === 0 && o.facts.notices.some((n) => n.kind === 'relocation'),
    ),
  ).toBe(true);
  expect(ctx.model).not.toHaveBeenCalled();
});
