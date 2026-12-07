import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { ProviderRegistrySchema, type SourceOccurrence } from '@raus-in-berlin/events';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { collect, type CollectServices } from '../../src/collector/collect.js';
import { SourceTransport } from '../../src/sources/transport.js';
import { productionAdapters } from '../../src/venues/registry.js';
import { kesselhausRegistry } from '../../src/venues/kesselhaus/definition.js';
import { heimathafenRegistry } from '../../src/venues/heimathafen-neukoelln/definition.js';
import { schokoladenRegistry } from '../../src/venues/schokoladen/definition.js';
import { cassiopeiaRegistry } from '../../src/venues/cassiopeia/definition.js';
import { pfefferbergRegistry } from '../../src/venues/pfefferberg-theater/definition.js';
import { pfefferbergAdapter } from '../../src/venues/pfefferberg-theater/adapter.js';
import { createCollectorTelemetry } from '../../src/observability/telemetry.js';
import { exportPublicSnapshot } from '../../src/snapshot/export.js';
import { SONNET_MODEL } from '../../src/events/classification/sonnet.js';
const load = (path: string) =>
  JSON.parse(readFileSync(new URL('../fixtures/' + path, import.meta.url), 'utf8'));
interface Row {
  id: string;
  occurrenceId: string;
  productionId: string;
  url: string;
  localDate: string;
  localTime: string;
  title: string;
  literalClassLabels: { slug: string; display: string }[];
  html?: string;
}
interface Detail {
  url: string;
  fragments: { html: string; sha256?: string }[];
}
const inventory = load('pfefferberg-audit/inventory.json') as {
  calendars: { url: string; heading: string; cards: Row[] }[];
};
const audited = load('pfefferberg-audit/examples.json') as { details: Detail[] };
export const heldout = load('pfefferberg-acceptance/heldout.json') as {
  cases: {
    sourceURL: string;
    card: Row;
    heldOutFromBLE65: boolean;
    fragments: { html: string; sha256: string; startUTF16: number; endUTF16: number }[];
  }[];
};
const details = [
  ...audited.details,
  ...heldout.cases.map((c) => ({ url: c.sourceURL, fragments: c.fragments })),
];
const rows = inventory.calendars
  .flatMap((c) => c.cards)
  .filter((c) => details.some((d) => d.url === c.url));
const nav = (
  load('pfefferberg-audit/context.json') as { contexts: { kind: string; html: string }[] }
).contexts.find((c) => c.kind === 'navigation')!.html;
const escape = (s: string) =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
const cardHTML = (r: Row) =>
  heldout.cases.find((c) => c.card.url === r.url)?.card.html ??
  `<div class="event eventyear-${r.localDate.slice(0, 4)} eventmonth-${Number(r.localDate.slice(5, 7))} eventday-${Number(r.localDate.slice(8))} eventid-${r.productionId} ${r.literalClassLabels.map((l) => l.slug).join(' ')}" id="${r.id}" data-searchid="${r.productionId}"><a href="${escape(r.url)}"><h3>${escape(r.title)}</h3><p class="big time">${r.localTime}</p></a></div>`;
function programme(url: string) {
  const c = inventory.calendars.find((c) => c.url === url)!;
  const members = rows.filter((r) => new URL(r.url).pathname.startsWith(new URL(url).pathname));
  const labels = new Map(
    members.flatMap((r) =>
      r.literalClassLabels.map((l) => [l.slug.slice('eventcat-'.length), l.display] as const),
    ),
  );
  return `<html><body><nav>${nav}</nav><main><h4>${c.heading}</h4><div class="content-calendar"><div class="month-switch" id="month-switch-2027-5"><a class="month-trigger" data-year="2027" data-month="5">Mai 2027</a></div></div><select>${[...labels].map(([v, l]) => `<option value="${escape(v)}">${escape(l)}</option>`).join('')}</select>${members.map(cardHTML).join('')}</main></body></html>`;
}
/** Synthetic subset envelopes. Held-out detail subtrees are exact originals; audited field excerpts use labelled synthetic descriptions. */
function detail(url: string) {
  const parts = details.find((d) => d.url === url)!.fragments.map((f) => f.html);
  const head = parts.filter((f) => f.startsWith('<link') || f.startsWith('<script')).join('');
  let body = parts.filter((f) => f.startsWith('<div')).join('');
  if (!body) {
    const copy = `<div class="event-detail">${parts.filter((f) => !f.startsWith('<link') && !f.startsWith('<script')).join('')}<p>Synthetic acceptance fixture description.</p></div>`;
    body = copy + copy;
  }
  return `<html><head>${head}</head><body><main>${body}</main></body></html>`;
}
const fragments = [
  heimathafenRegistry,
  schokoladenRegistry,
  cassiopeiaRegistry,
  pfefferbergRegistry,
];
export const registry = ProviderRegistrySchema.parse({
  schemaVersion: 1,
  venues: fragments.flatMap((r) => r.venues),
  locations: fragments.flatMap((r) => r.locations),
  sources: fragments.flatMap((r) => r.sources),
  providers: fragments.flatMap((r) => r.providers),
});
/** Dated M1 proof remains scoped to the original five fragments as production grows. */
export const milestoneOneRegistry = ProviderRegistrySchema.parse({
  schemaVersion: 1,
  venues: [...registry.venues, ...kesselhausRegistry.venues],
  locations: [...registry.locations, ...kesselhausRegistry.locations],
  sources: [...registry.sources, ...kesselhausRegistry.sources],
  providers: [...registry.providers, ...kesselhausRegistry.providers],
});
const heim = load('heimathafen-audit/official-records.json') as { id: number }[];
const terms = load('heimathafen-audit/official-terms.json') as { taxonomy: string }[];
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((f) => f()));
});
export async function fixture(five = false) {
  const directory = await mkdtemp(join(tmpdir(), 'pfefferberg-accept-'));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  let failure = false,
    layout = false,
    runs = 0;
  const spans = new InMemorySpanExporter();
  const telemetry = createCollectorTelemetry({
    enabled: true,
    providerIds: (five ? milestoneOneRegistry : registry).providers.map((p) => p.id),
    spanExporter: spans,
  });
  cleanup.push(() => telemetry.shutdown());
  const fetch = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.hostname === 'www.kesselhaus.net')
      return new Response(kesselHTML(url), { headers: { 'content-type': 'text/html' } });
    if (url.hostname.includes('cassiopeia')) {
      const c = load('cassiopeia-audit/heldout.json');
      const body =
        url.pathname === '/club'
          ? `<div class="event-list-wrapper w-dyn-list">${c.fixtures.map((f: any) => f.card).join('')}<div class="w-page-count" aria-label="Page 1 of 1">1 / 1</div></div>`
          : url.pathname === '/sommergarten'
            ? '<div class="event-list-wrapper w-dyn-list"><div class="empty-state w-dyn-empty">Keine Veranstaltungen</div></div>'
            : c.fixtures.find((f: any) => f.expected.url === url.href)?.detail;
      if (!body) throw Error('Unlisted Cassiopeia fixture');
      return new Response(body, { headers: { 'content-type': 'text/html' } });
    }
    if (layout && url.hostname.includes('schokoladen'))
      return new Response('<html>OFFLINE changed layout</html>', {
        headers: { 'content-type': 'text/html' },
      });
    if (url.hostname.includes('schokoladen'))
      return new Response(
        readFileSync(
          new URL(
            '../fixtures/schokoladen-audit/' +
              (url.pathname === '/calendar' ? 'heldout-feed.json' : 'heldout-programme.html'),
            import.meta.url,
          ),
          'utf8',
        ),
        {
          headers: {
            'content-type': url.pathname === '/calendar' ? 'application/json' : 'text/html',
          },
        },
      );
    if (url.hostname === 'pfefferberg-theater.de') {
      if (failure && url.pathname === '/spielplan/sonderveranstaltungen/')
        return new Response('sensitive source failure', { status: 503 });
      return new Response(url.search ? detail(url.href) : programme(url.href), {
        headers: { 'content-type': 'text/html' },
      });
    }
    const kind = url.pathname.split('/').at(-1)!;
    const values = kind === 'events' ? heim : terms.filter((t) => t.taxonomy === kind);
    return Response.json(values, {
      headers: {
        'x-wp-total': String(values.length),
        'x-wp-totalpages': String(Math.ceil(values.length / 100)),
      },
    });
  });
  const model = vi.fn(async () => {
    throw Error('Paid models must remain unused');
  });
  const clock = () => '2026-10-28T12:23:42.439Z';
  const services: CollectServices = {
    registry: five ? milestoneOneRegistry : registry,
    adapters: { ...productionAdapters, [pfefferbergAdapter.definition.id]: pfefferbergAdapter },
    clock,
    allocateRunId: () => `run:pfefferberg-accept-${++runs}`,
    telemetry,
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
    paths: {
      masterPath: join(directory, 'master.json'),
      reportDirectory: join(directory, 'runs'),
      captureDirectory: join(directory, 'captures'),
      ledgerDirectory: join(directory, 'ledgers'),
    },
    createRuntime: (c) => ({
      clock,
      transport: new SourceTransport({
        runId: c.runId,
        allowedHosts: [
          'pfefferberg-theater.de',
          'heimathafen-neukoelln.de',
          'www.schokoladen-mitte.de',
          'www.cassiopeia-berlin.de',
          'cassiopeia-berlin.de',
          'www.kesselhaus.net',
        ],
        captureRoot: join(directory, 'captures'),
        fetch,
        now: () => Date.parse(clock()),
        sleep: async () => {},
      }),
    }),
  };
  return {
    directory,
    services,
    fetch,
    model,
    telemetry,
    spans,
    fail: () => {
      failure = true;
    },
    malformSchokoladen: () => {
      layout = true;
    },
  };
}
export const semantic = (rows: SourceOccurrence[]) =>
  rows.map((o) => [
    o.id,
    o.identity,
    o.payloadHash,
    { ...o.facts, notices: o.facts.notices.map(({ evidence, ...n }) => n) },
  ]);
const kh = load('kesselhaus-acceptance/heldout.json');
/** Synthetic complete selector closure, with one exact historical held-out occurrence; not a full official archive fixture. */
function kesselHTML(url: URL) {
  let state: Record<string, unknown> = {};
  const part = url.searchParams.get('part');
  if (part === '2002-10') {
    state = structuredClone(kh.monthState);
    const key = Object.keys(state).find((k) => k.includes('content$query'))!;
    const q = state[key] as { results: { id: string }[] };
    q.results = q.results.filter((r) => r.id === kh.id);
  } else if (part) {
    const date = new Date(part + '-01T00:00:00Z');
    date.setUTCMonth(date.getUTCMonth() + 1);
    const next = date.toISOString().slice(0, 7);
    state[
      'store.a209581147520s.doc:/events/content$query/partly|asc|' +
        JSON.stringify({ filter: { start: { from: part, to: next } }, limit: 500 })
    ] = {
      results: [],
      nextCursor: [],
      _saved_: '2026-10-28T05:30:47.865Z',
      stamp: '-',
      sortings: {},
    };
  } else if (url.pathname.endsWith('/' + kh.id)) state = kh.detailState;
  return (
    kh.navigationParts.map((p: string) => `<a href="?part=${p}">${p}</a>`).join('') +
    '<script id="serverApp-state">' +
    JSON.stringify(state)
      .replaceAll('&', '&a;')
      .replaceAll('"', '&q;')
      .replaceAll("'", '&s;')
      .replaceAll('<', '&l;')
      .replaceAll('>', '&g;') +
    '</script>'
  );
}
