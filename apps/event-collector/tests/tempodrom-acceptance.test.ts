import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { ProviderRegistrySchema } from '@raus-in-berlin/events';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { collect, type CollectServices } from '../src/collector/collect.js';
import { SourceTransport } from '../src/sources/transport.js';
import { milestoneTwoBaseRegistry } from '../src/venues/milestone-two-candidate.js';
import { milestoneTwoCandidateRegistry } from '../src/venues/milestone-two-candidate.js';
import { productionRegistry, productionAdapters } from '../src/venues/registry.js';
import { tempodromAdapter } from '../src/venues/tempodrom/adapter.js';
import { tempodromRegistry, PROGRAMME } from '../src/venues/tempodrom/definition.js';
import { schokoladenRegistry } from '../src/venues/schokoladen/definition.js';
import { createCollectorTelemetry } from '../src/observability/telemetry.js';
import { exportPublicSnapshot } from '../src/snapshot/export.js';
import './real-collect-acceptance-setup.js';
const load = (p: string) => readFileSync(new URL('./fixtures/' + p, import.meta.url), 'utf8');
const fixture = JSON.parse(load('tempodrom-audit/unknown-times.json')) as {
  url: string;
  programme: string;
  detail: string;
};
const rooms = JSON.parse(load('tempodrom/room-fallback-reland.json')) as Record<
  'capturedRoomMarkup' | 'missing' | 'blank' | 'unrecognized' | 'smallArena',
  string
>;
const feed = load('schokoladen-audit/heldout-feed.json'),
  html = load('schokoladen-audit/heldout-programme.html');
const registry = ProviderRegistrySchema.parse({
  schemaVersion: 1,
  venues: [...tempodromRegistry.venues, ...schokoladenRegistry.venues],
  locations: [...tempodromRegistry.locations, ...schokoladenRegistry.locations],
  sources: [...tempodromRegistry.sources, ...schokoladenRegistry.sources],
  providers: [...tempodromRegistry.providers, ...schokoladenRegistry.providers],
});
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((f) => f()));
});
async function setup(detail = fixture.detail) {
  const directory = await mkdtemp(join(tmpdir(), 'tempodrom-accept-'));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  let failed = false,
    runs = 0;
  const spans = new InMemorySpanExporter(),
    telemetry = createCollectorTelemetry({
      enabled: true,
      providerIds: registry.providers.map((p) => p.id),
      spanExporter: spans,
    });
  cleanup.push(() => telemetry.shutdown());
  const fetch = vi.fn(async (input: string | URL | Request) => {
    const u = String(input);
    if (u === PROGRAMME)
      return new Response(fixture.programme, { headers: { 'content-type': 'text/html' } });
    if (u === fixture.url)
      return new Response(failed ? 'sensitive failure' : detail, {
        status: failed ? 503 : 200,
        headers: { 'content-type': 'text/html' },
      });
    if (u === 'https://www.schokoladen-mitte.de/calendar')
      return new Response(feed, { headers: { 'content-type': 'application/json' } });
    if (u.startsWith('https://www.schokoladen-mitte.de/'))
      return new Response(html, { headers: { 'content-type': 'text/html' } });
    throw Error('Unlisted fixture URL ' + u);
  });
  const clock = () => '2026-11-16T04:25:27.044Z';
  const services: CollectServices = {
    registry,
    adapters: { ...productionAdapters, [tempodromAdapter.definition.id]: tempodromAdapter },
    clock,
    allocateRunId: () => `run:tempodrom-accept-${++runs}`,
    telemetry,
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
        allowedHosts: registry.sources.flatMap((s) => s.allowedHosts),
        captureRoot: join(directory, 'captures'),
        fetch,
        now: () => Date.parse(clock()),
        sleep: async () => {},
      }),
    }),
  };
  return {
    services,
    directory,
    fetch,
    telemetry,
    spans,
    fail: () => {
      failed = true;
    },
  };
}
it('retains accepted Tempodrom in the reviewed historical ten and current defaults', () => {
  expect(milestoneTwoCandidateRegistry.providers).toHaveLength(10);
  expect(milestoneTwoCandidateRegistry.providers.map((p) => p.id)).toContain('provider:tempodrom');
  expect(productionRegistry.providers.map((p) => p.id)).toContain('provider:tempodrom');
  expect(tempodromRegistry.providers[0]!.state).toBe('enabled');
});
it('runs upcoming source through real collect, pending classification, durable report, snapshot and in-memory telemetry', async () => {
  const f = await setup(),
    a = await collect({ venueIds: ['venue:tempodrom'] }, f.services);
  expect(a.summary.accepted, JSON.stringify(a.collection)).toBe(1);
  expect(a.committed).toBe(true);
  expect(a.exitCode).toBe(2);
  expect(a.summary.classificationPending).toBe(1);
  expect(a.master!.sourceOccurrences).toHaveLength(1);
  expect(a.master!.sourceOccurrences[0]!.facts.schedule.show?.localTime).toBeNull();
  const b = await collect({ venueIds: ['venue:tempodrom'] }, f.services);
  expect(b.summary.accepted).toBe(1);
  expect(b.master!.sourceOccurrences.map((o) => [o.id, o.identity, o.payloadHash])).toEqual(
    a.master!.sourceOccurrences.map((o) => [o.id, o.identity, o.payloadHash]),
  );
  expect(exportPublicSnapshot(b.master!, { now: f.services.clock() }).events).toHaveLength(1);
  const report = JSON.parse(await readFile(a.reportPath!, 'utf8'));
  expect(report.attempts).toEqual([]);
  expect(await readdir(f.directory)).not.toContain('ledgers');
  await f.telemetry.flush();
  for (const stage of [
    'run',
    'provider',
    'fetch',
    'discovery',
    'extraction',
    'validation',
    'reconciliation',
    'classification',
    'master',
    'report',
  ])
    expect(
      f.spans.getFinishedSpans().some((s) => s.name === `collector.${stage}`),
      stage,
    ).toBe(true);
});
it.each([
  ['missing', 'location:tempodrom-building', null, true],
  ['blank', 'location:tempodrom-building', null, true],
  ['unrecognized', 'location:tempodrom-building', 'Foyer', true],
  ['capturedRoomMarkup', 'location:tempodrom-grosse-arena', 'Große Arena', false],
  ['smallArena', 'location:tempodrom-kleine-arena', 'Kleine Arena', false],
] as const)('keeps a show with a %s room through collect', async (key, id, label, fallback) => {
  expect(fixture.detail.split(rooms.capturedRoomMarkup)).toHaveLength(2);
  const { services } = await setup(fixture.detail.replace(rooms.capturedRoomMarkup, rooms[key]));
  const result = await collect({ venueIds: ['venue:tempodrom'] }, services);
  expect(result.summary.accepted, JSON.stringify(result.collection)).toBe(1);
  expect(
    result.master!.sourceOccurrences.map((row) => [row.facts.title, row.facts.locationIds]),
  ).toEqual([['PIERCE THE VEIL', [id]]]);
  expect(
    result.master!.sourceOccurrences[0]!.facts.sourceLabels.filter((item) => item.field === 'room'),
  ).toEqual(label ? [{ field: 'room', value: label }] : []);
  const warnings = result.collection!.results[0]!.sources[0]!.diagnostics.filter(
    (d) => d.code === 'room-fallback',
  );
  expect(warnings).toHaveLength(fallback ? 1 : 0);
  if (fallback) expect(warnings[0]!.evidence[0]!.url).toBe(fixture.url);
});
it('preserves accepted Tempodrom facts on late detail failure and independently accepts Schokoladen', async () => {
  const f = await setup(),
    a = await collect({ allPublished: true }, f.services);
  expect(a.summary.accepted, JSON.stringify(a.collection)).toBe(2);
  const rows = a.master!.sourceOccurrences.filter(
    (o) => o.identity.sourceId === 'source:tempodrom-programme',
  );
  f.fail();
  const b = await collect({ allPublished: true }, f.services);
  expect(b.summary.accepted).toBe(1);
  expect(b.summary.rejected).toBe(1);
  expect(b.summary.missing).toBe(0);
  expect(
    b.master!.sourceOccurrences.filter((o) => o.identity.sourceId === 'source:tempodrom-programme'),
  ).toEqual(rows);
});
it('dry-run writes only captures with no report/master/ledger', async () => {
  const f = await setup(),
    r = await collect({ venueIds: ['venue:tempodrom'], dryRun: true }, f.services);
  expect(r.summary.accepted).toBe(1);
  expect(r.committed).toBe(false);
  expect(r.reportPath).toBeNull();
  expect(await readdir(f.directory)).toEqual(['captures']);
});
it('requires a reviewed registry migration before any source IO against an existing seven-provider master', async () => {
  const f = await setup();
  const old = ProviderRegistrySchema.parse({
    schemaVersion: 1,
    ...Object.fromEntries(
      ['venues', 'locations', 'sources', 'providers'].map((k) => [
        k,
        milestoneTwoBaseRegistry[k as 'venues'].filter(
          (x) => !new Set(tempodromRegistry[k as 'venues'].map((t) => t.id)).has(x.id),
        ),
      ]),
    ),
  });
  expect(
    (
      await collect(
        { venueIds: ['venue:schokoladen'], allPublished: true },
        { ...f.services, registry: old },
      )
    ).committed,
  ).toBe(true);
  const before = await readFile(f.services.paths.masterPath);
  f.fetch.mockClear();
  const target = milestoneTwoBaseRegistry;
  const r = await collect({}, { ...f.services, registry: target });
  expect(r.exitCode).toBe(1);
  expect(r.committed).toBe(false);
  expect(f.fetch).not.toHaveBeenCalled();
  expect(await readFile(f.services.paths.masterPath)).toEqual(before);
});
