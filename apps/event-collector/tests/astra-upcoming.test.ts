import { milestoneTwoCandidateRegistry } from '../src/venues/milestone-two-candidate.js';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it, expect, vi } from 'vitest';
import {
  RunIdSchema,
  SourceOccurrenceSchema,
  type CollectionScope,
  type SourceOutcome,
} from '@raus-in-berlin/events';
import { productionRegistry, productionAdapters } from '../src/venues/registry.js';
import { SourceTransport } from '../src/sources/transport.js';
import { collectAstraSource } from '../src/venues/astra-kulturhaus/adapter.js';
import {
  astraRegistry,
  HOME,
  ARCHIVE,
  SOURCE,
  COLUMBIA_THEATER,
} from '../src/venues/astra-kulturhaus/definition.js';
import {
  berlinDay,
  upcomingScope,
  listingObservation,
} from '../src/venues/astra-kulturhaus/upcoming.js';
import { parseCard, readRequiredDetail } from '../src/venues/astra-kulturhaus/normalize.js';
import { document, one, cls } from '../src/venues/astra-kulturhaus/html.js';
interface Example {
  captureId: string;
  url: string;
  card: { html: string };
  fragments: { role: string; html: string }[];
}
const examples = (
    JSON.parse(
      readFileSync(new URL('./fixtures/astra-audit/examples.json', import.meta.url), 'utf8'),
    ) as { cases: Example[] }
  ).cases,
  by = (id: string) => examples.find((e) => e.captureId === id)!,
  stamp = '2026-11-09T18:00:00.000Z',
  scope: CollectionScope = { kind: 'date-bounded', from: '2026-11-09', to: null },
  runId = RunIdSchema.parse('run:astra-upcoming-offline'),
  month = HOME + '?month=11&year=2026',
  tail = HOME + '?coming=2026-12-01';
const cleanup: string[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((p) => rm(p, { recursive: true, force: true })));
});
/** Controlled listing envelopes around original exact field subtrees, never a full programme claim. */
export function subset() {
  const chosen = examples.filter((e) =>
    ['0016', '0017', '0018', '0019', '0020', '0021', '0022', '0023', '0028', '0029'].includes(
      e.captureId,
    ),
  );
  const filters = `<nav class="month-filter__list"><a href="/">All</a><a href="/?month=11&amp;year=2026">November</a><a href="/?coming=2026-12-01">All later</a></nav>`,
    listing = (rows: Example[]) =>
      '<main class="page-content"><p>EXPLICIT SYNTHETIC FINITE SUBSET</p>' +
      filters +
      rows.map((e) => e.card.html).join('') +
      '</main>';
  const graph = new Map([
    [HOME, listing(chosen)],
    [month, listing(chosen.filter((e) => e.captureId === '0028'))],
    [tail, listing(chosen.filter((e) => e.captureId !== '0016' && e.captureId !== '0028'))],
  ]);
  graph.set(
    by('0016').url,
    '<main class="page-content">' +
      by('0016')
        .fragments.map((f) => f.html)
        .join('') +
      '</main>',
  );
  return graph;
}
async function collect(
  options: { map?: Map<string, string>; scope?: CollectionScope; previous?: SourceOutcome } = {},
) {
  const dir = await mkdtemp(join(tmpdir(), 'astra-upcoming-'));
  cleanup.push(dir);
  const map = options.map ?? subset(),
    calls: string[] = [],
    fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      expect(new Headers(init?.headers).get('accept')).toBe('text/html');
      const u = String(input);
      calls.push(u);
      const body = map.get(u);
      if (body === undefined) return new Response('OFFLINE ABSENT REQUIRED ROUTE', { status: 503 });
      return new Response(body, { headers: { 'content-type': 'text/html' } });
    });
  const transport = new SourceTransport({
      runId,
      allowedHosts: ['www.astra-berlin.de'],
      captureRoot: dir,
      fetch,
      now: () => Date.parse(stamp),
      sleep: async () => {},
    }),
    result = await collectAstraSource(
      { runId, scope: options.scope ?? scope },
      astraRegistry.sources[0]!,
      {
        transport,
        clock: () => stamp,
        ...(options.previous ? { previousSources: new Map([[SOURCE, options.previous]]) } : {}),
      },
    );
  return { result, calls };
}
describe('Astra upcoming listing-first discovery', () => {
  it('resolves only the required unknown featured date after every listing, never archive or optional biographies', async () => {
    const { result, calls } = await collect();
    expect(result.status).toBe('success');
    expect(result.scopeComplete).toBe(true);
    expect(result.observations).toHaveLength(9);
    expect(calls).toEqual([HOME, month, tail, by('0016').url]);
    expect(calls).not.toContain(ARCHIVE);
    expect(result.observations.every((o) => o.ticketUrls.length === 0)).toBe(true);
    expect(result.observations.some((o) => o.eventUrl === by('0016').url)).toBe(false);
  });
  it('preserves date-only start and explicit offsite move from listings', async () => {
    const { result } = await collect();
    expect(
      result.observations.find((o) => o.eventUrl === by('0029').url)!.facts.schedule.show,
    ).toMatchObject({ localDate: '2027-07-03', localTime: null, resolution: 'date_only' });
    expect(
      result.observations.find((o) => o.eventUrl === by('0028').url)!.facts.locationIds,
    ).toEqual([COLUMBIA_THEATER]);
  });
  it('covers arbitrary future dates and all listed categories without guessed slug dates', async () => {
    const map = subset(),
      base = by('0017'),
      card = base.card.html
        .replace('2026-12-11', '2028-12-11')
        .replace('11.12.26', '11.12.28')
        .replace('class="event__kind">', 'class="event__kind">Quiz');
    for (const [u, html] of map)
      if (!new URL(u).pathname.startsWith('/events/'))
        map.set(u, html.replace(base.card.html, card));
    const { result, calls } = await collect({ map });
    expect(result.status).toBe('success');
    const o = result.observations.find((o) => o.eventUrl === base.url)!;
    expect(o.facts.schedule.show?.localDate).toBe('2028-12-11');
    expect(o.facts.sourceLabels).toContainEqual({ field: 'category', value: 'Quiz' });
    expect(calls).not.toContain(base.url);
  });
  it('does not mistake optional detail layout/metadata/ticket failure for an upcoming data gap', async () => {
    const map = subset();
    for (const e of examples.filter((e) => e.captureId !== '0016'))
      map.set(e.url, 'MALFORMED OPTIONAL BIO/TICKET/JSON');
    const { result, calls } = await collect({ map });
    expect(result.status).toBe('success');
    expect(calls.filter((u) => new URL(u).pathname.startsWith('/events/'))).toEqual([
      by('0016').url,
    ]);
  });
  it('keeps stable native identity on listing and required-detail paths', () => {
    const e = by('0017'),
      ev = {
        sourceId: SOURCE,
        runId,
        url: HOME,
        captureHash: 'a'.repeat(64),
        locator: 'original-fields-controlled-envelope',
        excerpt: null,
      },
      card = parseCard(
        one(document(Buffer.from(e.card.html)), (n) => cls(n, 'event'), 'card'),
        ev,
        stamp,
      ),
      direct = listingObservation(card, astraRegistry.sources[0]!, ev, stamp),
      d = readRequiredDetail(
        document(Buffer.from('<main>' + e.fragments.map((f) => f.html).join('') + '</main>')),
        e.url,
        card,
        { ...ev, url: e.url },
        stamp,
      ),
      resolved = listingObservation(
        d.card,
        astraRegistry.sources[0]!,
        { ...ev, url: e.url },
        stamp,
        d.announcement,
      );
    expect(resolved.observation.id).toBe(direct.observation.id);
    expect(resolved.observation.identity).toEqual(direct.observation.identity);
    expect(resolved.observation.facts.schedule).toEqual(direct.observation.facts.schedule);
  });
  it('withholds coverage after a late required date failure while retaining listing candidates', async () => {
    const map = subset();
    map.delete(by('0016').url);
    const { result } = await collect({ map });
    expect(result.status).toBe('partial');
    expect(result.scopeComplete).toBe(false);
    expect(result.observations).toHaveLength(9);
    expect(result.diagnostics.some((d) => d.code === 'programme-detail-closure-incomplete')).toBe(
      true,
    );
    expect(result.diagnostics.some((d) => d.code.startsWith('row-dropped-'))).toBe(false);
  });
  it('withholds coverage for a missing relevant selector', async () => {
    const map = subset();
    map.delete(tail);
    const { result, calls } = await collect({ map });
    expect(result.scopeComplete).toBe(false);
    expect(calls).not.toContain(by('0016').url);
  });
  it('retains literal change notice protection without blocking optional prose and ticket loss', async () => {
    const before = (await collect()).result,
      rich = structuredClone(before);
    rich.observations[0]!.facts.description = 'older optional prose';
    rich.observations[0]!.ticketUrls = ['https://tickets.example.test/old'];
    expect((await collect({ previous: rich })).result.status).toBe('success');
    const old = structuredClone(before),
      known = old.observations[0]!;
    known.facts.lifecycle = 'cancelled';
    known.facts.notices.push({
      kind: 'cancellation',
      text: 'Abgesagt',
      priorSchedule: null,
      priorLocationIds: [],
      replacementOccurrenceId: null,
      evidence: known.evidence,
    });
    expect(
      (await collect({ previous: old })).result.diagnostics.some(
        (d) => d.code === 'upcoming-required-fact-loss-review',
      ),
    ).toBe(true);
  });
  it('rejects a sudden same-scope count drop without optional enrichment requests', async () => {
    const previous = (await collect()).result;
    for (let i = 0; i < 4; i++) {
      const base = previous.observations[0]!,
        url = 'https://www.astra-berlin.de/events/2027-01-01-controlled-prior-' + i;
      previous.observations.push(
        SourceOccurrenceSchema.parse({
          ...base,
          id: 'observation:controlled-prior-' + i,
          eventUrl: url,
          detailUrl: url,
          identity: { ...base.identity, occurrenceKey: url },
        }),
      );
    }
    const { result, calls } = await collect({ previous });
    expect(result.scopeComplete).toBe(false);
    expect(result.diagnostics.some((d) => d.code === 'upcoming-count-drop-review')).toBe(true);
    expect(calls).toEqual([HOME, month, tail, by('0016').url]);
  });
  it('repeats the same listing payloads and IDs in the same scope', async () => {
    const first = (await collect()).result,
      second = (await collect({ previous: first })).result;
    expect(second.status).toBe('success');
    expect(second.observations.map((o) => [o.id, o.identity, o.payloadHash])).toEqual(
      first.observations.map((o) => [o.id, o.identity, o.payloadHash]),
    );
  });
  it('does not claim empty coverage when listing representation is missing', async () => {
    const map = subset();
    map.set(HOME, '<main class="page-content">NO VERIFIED PROGRAMME</main>');
    expect((await collect({ map })).result.scopeComplete).toBe(false);
  });
  it('resolves Berlin calendar day once and keeps explicit historical opt-in separate', () => {
    expect(berlinDay('2026-11-09T23:30:00.000Z')).toBe('2026-11-10');
    expect(upcomingScope(scope, stamp)).toBe(true);
    expect(upcomingScope({ kind: 'all-published' }, stamp)).toBe(false);
    expect(upcomingScope({ kind: 'date-bounded', from: '2026-01-01', to: null }, stamp)).toBe(
      false,
    );
  });
});

it('preserves the historical ten-provider wiring including upcoming Astra as current defaults expand', () => {
  const ids = [
    'provider:heimathafen-neukoelln',
    'provider:schokoladen',
    'provider:cassiopeia',
    'provider:pfefferberg-theater',
    'provider:kesselhaus',
    'provider:badehaus',
    'provider:astra-kulturhaus',
    'provider:tempodrom',
    'provider:columbiahalle',
    'provider:comedy-cafe-berlin',
  ];
  expect(milestoneTwoCandidateRegistry.providers.map((p) => p.id)).toEqual(ids);
  expect(productionRegistry.providers.slice(0, 10).map((p) => p.id)).toEqual(ids);
  expect(Object.keys(productionAdapters).slice(0, 10)).toEqual(ids);
  expect(productionRegistry.sources.find((s) => s.id === SOURCE)!.entryUrls).toEqual([HOME]);
});

it('rejects JSON-negotiated HTML fragments instead of treating them as complete programme pages', async () => {
  const source = astraRegistry.sources[0]!,
    parser = (await import('../src/venues/astra-kulturhaus/upcoming.js')).createUpcomingAstraParser(
      source,
      runId,
      stamp,
      scope,
    );
  const html = subset().get(HOME)!;
  const page = {
    url: HOME,
    status: 200,
    contentType: 'application/json; charset=utf-8',
    body: Buffer.from(html),
    attempts: 1,
    capture: { sha256: 'a'.repeat(64), bodyPath: 'unused', provenancePath: 'unused' },
  };
  expect(() => parser.parse(page)).toThrow('non-html-source-response');
  expect(() =>
    parser.parse({
      ...page,
      contentType: 'text/html',
      body: Buffer.from('<article class="event event--teaser">Incomplete fragment</article>'),
    }),
  ).toThrow('missing-programme-main');
});
