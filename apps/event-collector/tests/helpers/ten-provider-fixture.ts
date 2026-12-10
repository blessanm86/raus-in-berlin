import { readFileSync } from 'node:fs';
import { afterEach, vi } from 'vitest';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { badehausFixture } from './badehaus-acceptance-fixture.js';
import { SourceTransport } from '../../src/sources/transport.js';
import { createCollectorTelemetry } from '../../src/observability/telemetry.js';
import { defaultServices } from '../../src/cli/config.js';
import { DE, EN } from '../../src/venues/columbiahalle/definition.js';
import { columbiahalleAdapter } from '../../src/venues/columbiahalle/adapter.js';
import { PROGRAMME as COMEDY, API } from '../../src/venues/comedy-cafe-berlin/definition.js';
import { comedyCafeAdapter, apiURL } from '../../src/venues/comedy-cafe-berlin/adapter.js';
import { HOME as ASTRA } from '../../src/venues/astra-kulturhaus/definition.js';
const load = (name: string) =>
  JSON.parse(readFileSync(new URL('../fixtures/' + name, import.meta.url), 'utf8'));
const columbia = load('columbiahalle-audit/source-projections.json') as {
    programme: { de: string; en: string };
  },
  comedy = load('comedy-cafe-berlin-audit/source-projections.json') as {
    apiRows: unknown[];
    programme: string;
  },
  tempo = load('tempodrom-audit/unknown-times.json') as {
    url: string;
    programme: string;
    detail: string;
  },
  astra = load('astra-audit/examples.json') as {
    cases: {
      captureId: string;
      url: string;
      card: { html: string };
      fragments: { role: string; html: string }[];
    }[];
  };
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((f) => f()));
});
/** Genuine ten adapters/controller; all fixtures are explicitly bounded synthetic subset envelopes around original fields. Not live/full-graph quality proof. */
export async function tenProviderFixture(
  referenceTime = '2026-11-16T08:05:09.807Z',
  slots: 10 | 15 = 10,
) {
  const defaults = await defaultServices();
  const providers = defaults.registry.providers.slice(0, slots);
  const venueIds = new Set(providers.map(({ venueId }) => venueId));
  const sourceIds = new Set(providers.flatMap((provider) => provider.sourceIds));
  const sources = defaults.registry.sources.filter(({ id }) => sourceIds.has(id));
  const locationIds = new Set(sources.flatMap((source) => source.servedLocationIds));
  const registry = {
    ...defaults.registry,
    providers,
    sources,
    venues: defaults.registry.venues.filter(({ id }) => venueIds.has(id)),
    locations: defaults.registry.locations.filter(({ id }) => locationIds.has(id)),
  };
  const previous = await badehausFixture(),
    spans = new InMemorySpanExporter(),
    telemetry = createCollectorTelemetry({
      enabled: true,
      providerIds: registry.providers.map((p) => p.id),
      spanExporter: spans,
    });
  cleanup.push(() => telemetry.shutdown());
  const clock = () => referenceTime,
    day = referenceTime.slice(0, 10),
    graph = new Map<string, string>([
      [DE, columbia.programme.de],
      [EN, columbia.programme.en],
      [
        sources.find((row) => row.id === 'source:tempodrom-programme')!.entryUrls[0]!,
        tempo.programme,
      ],
      [tempo.url, tempo.detail],
      [COMEDY, comedy.programme],
      [
        apiURL(day),
        JSON.stringify({
          events: comedy.apiRows,
          total: comedy.apiRows.length,
          total_pages: 1,
          rest_url:
            API +
            '/?page=1&per_page=25&status=publish&starts_after=' +
            new URL(apiURL(day)).searchParams
              .get('starts_after')!
              .replace('00:00:00', '01:00:00')
              .replace(' ', '+')
              .replaceAll(':', '%3A'),
        }),
      ],
    ]);
  const e = astra.cases.find((e) => e.captureId === '0018')!,
    coming = ASTRA + '?coming=' + day,
    filters =
      '<nav class="month-filter__list"><a href="/">All</a><a href="/?coming=' +
      day +
      '">Upcoming</a></nav>';
  for (const [url, label] of [
    [ASTRA, 'all'],
    [coming, 'coming'],
  ])
    graph.set(
      url!,
      `<main class="page-content">${filters}${e.card.html}<!-- explicit synthetic ${label} subset --></main>`,
    );
  graph.set(
    e.url,
    '<main class="page-content">' +
      e.fragments
        .filter((f) => f.role !== 'show-navigation')
        .map((f) => f.html)
        .join('') +
      '<div class="show-navigation"><a href="/">SYNTHETIC OVERVIEW</a></div></main>',
  );
  let failNew = false,
    runs = 0;
  const fetch = vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (failNew && url === COMEDY)
      return new Response('OFFLINE M2 PRIVATE FAILURE', {
        status: 503,
        headers: { 'content-type': 'text/html' },
      });
    const body = graph.get(url);
    if (body !== undefined)
      return new Response(body, {
        headers: { 'content-type': url.includes('/wp-json/') ? 'application/json' : 'text/html' },
      });
    if (
      [
        'www.columbiahalle.berlin',
        'www.comedycafeberlin.com',
        'www.tempodrom.de',
        'www.astra-berlin.de',
      ].includes(new URL(url).hostname)
    )
      throw Error('Unlisted controlled M2 source route');
    return previous.fetch(input);
  });
  const services = {
    ...previous.services,
    registry,
    adapters: {
      ...Object.fromEntries(
        Object.entries(defaults.adapters).filter(([id]) =>
          registry.providers.some((p) => p.id === id),
        ),
      ),
      [columbiahalleAdapter.definition.id]: columbiahalleAdapter,
      [comedyCafeAdapter.definition.id]: comedyCafeAdapter,
    },
    clock,
    telemetry,
    allocateRunId: () => `run:m2-ten-${++runs}`,
    onEvent: async () => {
      await telemetry.flush();
    },
    createRuntime: (c: Parameters<NonNullable<typeof previous.services.createRuntime>>[0]) => ({
      clock,
      transport: new SourceTransport({
        runId: c.runId,
        allowedHosts: [...new Set(c.registry.sources.flatMap((s) => s.allowedHosts))],
        captureRoot: previous.services.paths.captureDirectory,
        ...c.sourceRuntime,
        fetch,
        now: () => Date.parse(clock()),
        sleep: async () => {},
      }),
    }),
  };
  return {
    directory: previous.directory,
    services,
    fetch,
    model: previous.model,
    telemetry,
    spans,
    failOld: previous.fail,
    failNew: () => {
      failNew = true;
    },
    scope:
      'Synthetic finite subset envelopes around original required fields; latest individual native acceptance remains authoritative for source completeness',
  };
}
