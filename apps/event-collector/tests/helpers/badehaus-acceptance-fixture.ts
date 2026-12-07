import { readFileSync } from 'node:fs';
import { afterEach, vi } from 'vitest';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { fixture as fiveFixture, milestoneOneRegistry } from './five-provider-fixture.js';
import { productionAdapters } from '../../src/venues/registry.js';
import { ProviderRegistrySchema } from '@raus-in-berlin/events';
import { badehausRegistry } from '../../src/venues/badehaus/definition.js';
import { SourceTransport } from '../../src/sources/transport.js';
import { createCollectorTelemetry } from '../../src/observability/telemetry.js';
import { document, find, tag, attr, clean } from '../../src/venues/badehaus/html.js';
import { heading, flags } from '../../src/venues/badehaus/normalize.js';
/** Dated M2 Badehaus proof remains exactly six providers as current production grows. */
export const badehausHistoricalRegistry = ProviderRegistrySchema.parse({
  schemaVersion: 1,
  venues: [...milestoneOneRegistry.venues, ...badehausRegistry.venues],
  locations: [...milestoneOneRegistry.locations, ...badehausRegistry.locations],
  sources: [...milestoneOneRegistry.sources, ...badehausRegistry.sources],
  providers: [...milestoneOneRegistry.providers, ...badehausRegistry.providers],
});
const productionRegistry = badehausHistoricalRegistry;
const manifest = JSON.parse(
  readFileSync(new URL('../fixtures/badehaus/manifest.json', import.meta.url), 'utf8'),
) as { entries: { slug: string; url: string; path: string }[] };
const cards = JSON.parse(
  readFileSync(new URL('../fixtures/badehaus/listing-cards.json', import.meta.url), 'utf8'),
) as { url: string; title: string; dateTimeLabel: string }[];
const escape = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
/** Explicit synthetic subset envelopes around source-derived detail projections; not the complete official graph. */
export function badehausSubset() {
  const rows = manifest.entries.map((e) => {
    const html = readFileSync(new URL('../../../../' + e.path, import.meta.url), 'utf8');
    const doc = document(Buffer.from(html));
    const card = cards.find((c) => c.url === e.url)!;
    const raw = /^(.*?UHR)/.exec(card.dateTimeLabel)![1]!;
    const categories = find(
      doc,
      (n) => tag(n, 'a') && (attr(n, 'rel') ?? '').split(/\s+/).includes('category'),
    ).map((n) => new URL(attr(n, 'href')!).pathname.split('/').at(-2)!);
    return { ...e, html, title: card.title, raw, ...heading(raw), categories, flags: flags(doc) };
  });
  const graph = new Map(rows.map((r) => [r.url, r.html]));
  const home = 'https://badehaus-berlin.com/';
  const nav = ['events', 'concerts', 'parties', 'highlights']
    .map((c) => `<a class="button_slide" href="${home + c}/">${c}</a>`)
    .join('');
  const card = (r: (typeof rows)[number]) =>
    `<div class="${r.flags.join(' ')}"><div class="eventlistimg"></div><div class="nomargin"><p class="eventinfo">${r.raw}</p><h2><a href="${r.url}">${escape(r.title)}</a></h2><p><a href="${r.url}">MORE</a></p></div></div>`;
  for (const name of ['events', 'concerts', 'parties', 'highlights']) {
    const subset =
      name === 'events'
        ? rows
        : name === 'concerts'
          ? rows.filter((r) => r.categories.includes('concert'))
          : name === 'parties'
            ? rows.filter((r) => r.categories.includes('party'))
            : [];
    graph.set(
      home + name + '/',
      `<h1>${name}</h1>${nav}<div class="em-list em-events-list">${subset.length ? subset.map(card).join('') : 'Keine Veranstaltungen'}</div><!-- synthetic subset ${name} -->`,
    );
  }
  for (const name of new Set(rows.flatMap((r) => r.categories))) {
    const subset = rows.filter((r) => r.categories.includes(name));
    graph.set(
      home + 'events/categories/' + name + '/',
      `<div class="em-category-single"><h3>Kommende Veranstaltungen</h3><ul>${subset.map((r) => `<li><a href="${r.url}">${escape(r.title)}</a> - ${r.date.slice(8)}.${r.date.slice(5, 7)}.${r.date.slice(0, 4)} - ${r.time} - 23:59</li>`).join('')}</ul></div>`,
    );
  }
  return { rows, graph };
}
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((f) => f()));
});
export async function badehausFixture() {
  const original = await fiveFixture(true),
    subset = badehausSubset();
  let fail = false;
  const spans = new InMemorySpanExporter(),
    telemetry = createCollectorTelemetry({
      enabled: true,
      providerIds: productionRegistry.providers.map((p) => p.id),
      spanExporter: spans,
    });
  cleanup.push(() => telemetry.shutdown());
  const fetch = vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (new URL(url).hostname !== 'badehaus-berlin.com') return original.fetch(input);
    if (fail && url.endsWith('/events/categories/concert/'))
      return new Response('OFFLINE_BADEHAUS_PRIVATE_FAILURE', { status: 503 });
    const body = subset.graph.get(url);
    if (body === undefined) throw Error('Unlisted Badehaus subset route');
    return new Response(body, { headers: { 'content-type': 'text/html' } });
  });
  const clock = () => '2026-10-30T01:09:12.136Z';
  const services = {
    ...original.services,
    registry: productionRegistry,
    adapters: Object.fromEntries(
      Object.entries(productionAdapters).filter(([id]) =>
        productionRegistry.providers.some((p) => p.id === id),
      ),
    ),
    clock,
    telemetry,
    createRuntime: (c: Parameters<NonNullable<typeof original.services.createRuntime>>[0]) => ({
      clock,
      transport: new SourceTransport({
        runId: c.runId,
        allowedHosts: [...new Set(productionRegistry.sources.flatMap((s) => s.allowedHosts))],
        captureRoot: original.services.paths.captureDirectory,
        fetch,
        now: () => Date.parse(clock()),
        sleep: async () => {},
      }),
    }),
  };
  return {
    ...original,
    services,
    fetch,
    telemetry,
    spans,
    subset,
    failBadehaus: () => {
      fail = true;
    },
    oldRegistry: milestoneOneRegistry,
  };
}
