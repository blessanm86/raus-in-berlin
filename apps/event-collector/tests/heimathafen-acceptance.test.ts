// Historical fixture contract: explicitly replay the full saved programme.
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { collect, type CollectServices } from '../src/collector/collect.js';
import { SourceTransport } from '../src/sources/transport.js';
import { heimathafenRegistry } from '../src/venues/heimathafen-neukoelln/definition.js';
import { productionRegistry, productionAdapters } from '../src/venues/registry.js';
import { exportPublicSnapshot } from '../src/snapshot/export.js';
import {
  createCollectorTelemetry,
  type CollectorTelemetry,
} from '../src/observability/telemetry.js';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { type SourceOccurrence } from '@raus-in-berlin/events';
const load = (file: string): unknown =>
  JSON.parse(
    readFileSync(new URL(`./fixtures/heimathafen-audit/${file}`, import.meta.url), 'utf8'),
  );
const original = load('official-records.json') as {
  id: number;
  acf: { event_performances: false | { performance_date_time: string }[] };
}[];
const taxonomy = load('official-terms.json') as { taxonomy: string; id: number }[];
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((f) => f()));
});
async function fixture(
  options: { records?: typeof original; terms?: typeof taxonomy; fail?: () => boolean } = {},
) {
  const directory = await mkdtemp(join(tmpdir(), 'heimathafen-accept-'));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const spans = new InMemorySpanExporter();
  const telemetry = createCollectorTelemetry({
    enabled: true,
    providerIds: productionRegistry.providers.map((p) => p.id),
    spanExporter: spans,
  });
  cleanup.push(() => telemetry.shutdown());
  let run = 0;
  const fetch = vi.fn(async (input: string | URL | Request) => {
    if (options.fail?.()) return new Response('private source outage', { status: 503 });
    const url = new URL(String(input));
    const kind = url.pathname.split('/').at(-1)!;
    const number = Number(url.searchParams.get('page'));
    const values =
      kind === 'events'
        ? (options.records ?? original)
        : (options.terms ?? taxonomy).filter((t) => t.taxonomy === kind);
    const pages = Math.ceil(values.length / 100);
    const link = [
      number > 1
        ? `<${url.origin}${url.pathname}?page=${number - 1}&per_page=100>; rel="prev"`
        : '',
      number < pages
        ? `<${url.origin}${url.pathname}?page=${number + 1}&per_page=100>; rel="next"`
        : '',
    ]
      .filter(Boolean)
      .join(', ');
    return Response.json(values.slice((number - 1) * 100, number * 100), {
      headers: { 'x-wp-total': String(values.length), 'x-wp-totalpages': String(pages), link },
    });
  });
  const services: CollectServices = {
    registry: structuredClone(heimathafenRegistry),
    adapters: productionAdapters,
    clock: () => '2026-10-24T20:00:00.000Z',
    allocateRunId: () => `run:heimathafen-accept-${++run}`,
    telemetry,
    paths: {
      masterPath: join(directory, 'master.json'),
      reportDirectory: join(directory, 'runs'),
      captureDirectory: join(directory, 'captures'),
      ledgerDirectory: join(directory, 'ledgers'),
    },
    createRuntime: (context) => ({
      clock: () => '2026-10-24T20:00:00.000Z',
      transport: new SourceTransport({
        runId: context.runId,
        allowedHosts: ['heimathafen-neukoelln.de'],
        captureRoot: join(directory, 'captures'),
        fetch,
        now: () => Date.parse('2026-10-24T20:00:00.000Z'),
        maxRequests: 80,
        sleep: async () => {},
      }),
    }),
  };
  return { directory, services, fetch, spans, telemetry };
}
it('preserves the reviewed Heimathafen provider and replays real collect/master/classification/snapshot/telemetry end to end', async () => {
  expect(productionRegistry.providers.map((p) => p.id)).toEqual(
    expect.arrayContaining([
      'provider:heimathafen-neukoelln',
      'provider:schokoladen',
      'provider:cassiopeia',
      'provider:pfefferberg-theater',
      'provider:kesselhaus',
      'provider:badehaus',
    ]),
  );
  const f = await fixture();
  const result = await collect({ allPublished: true }, f.services);
  expect(result.committed).toBe(true);
  expect(
    result.summary.accepted,
    JSON.stringify(
      result.collection?.results.map((p) => ({
        reasons: p.reasons.map((d) => d.code),
        sources: p.sources.map((s) => s.diagnostics.map((d) => d.code)),
      })),
    ),
  ).toBe(1);
  expect(result.exitCode).toBe(2);
  expect(result.summary.classificationPending).toBeGreaterThan(0);
  expect(f.fetch).toHaveBeenCalledTimes(3);
  expect(result.master?.sourceOccurrences).toHaveLength(27);
  expect(result.master?.occurrences).toHaveLength(27);
  const full = JSON.parse(await readFile(result.reportPath!, 'utf8'));
  expect(full.collection.results[0].sources[0].observations).toHaveLength(27);
  expect(full.retainedCandidates).toEqual([]);
  expect(full.attempts).toEqual([]);
  expect(await readdir(f.directory)).not.toContain('ledgers');
  const snapshot = exportPublicSnapshot(result.master!, { now: f.services.clock() });
  expect(snapshot.events.some((e) => e.title.toLowerCase().includes('liberty'))).toBe(true);
  expect(
    snapshot.events.some((e) => e.locationIds.includes('location:heimathafen-rbb' as never)),
  ).toBe(false);
  expect(
    result.master?.sourceOccurrences.some((o) =>
      o.facts.locationIds.includes('location:heimathafen-rbb' as never),
    ),
  ).toBe(true);
  const ids = result.master!.occurrences.map((e) => e.id).sort();
  const repeat = await collect({ allPublished: true }, f.services);
  expect(repeat.master!.occurrences.map((e) => e.id).sort()).toEqual(ids);
  expect(repeat.master?.revision).toBe(2);
  expect(f.fetch).toHaveBeenCalledTimes(6);
  await f.telemetry.flush();
  const spans = f.spans.getFinishedSpans();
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
    expect(spans.some((s) => s.name === `collector.${stage}`)).toBe(true);
  expect(JSON.stringify(spans.map((s) => ({ a: s.attributes, e: s.events })))).not.toContain(
    'private source outage',
  );
});
it('dry-run leaves master/runs/cache/ledger untouched while ignored capture evidence remains retained', async () => {
  const f = await fixture();
  const result = await collect({ allPublished: true, dryRun: true }, f.services);
  expect(result.committed).toBe(false);
  expect(
    result.summary.accepted,
    JSON.stringify(
      result.collection?.results.map((p) => ({
        reasons: p.reasons.map((d) => d.code),
        sources: p.sources.map((s) => s.diagnostics.map((d) => d.code)),
      })),
    ),
  ).toBe(1);
  expect(result.reportPath).toBeNull();
  expect(await readdir(f.directory)).toEqual(['captures']);
  expect(result.summary.modelNeeded).toBeGreaterThan(0);
});
it('source failure preserves accepted facts/identities and cannot become silent empty coverage', async () => {
  let fail = false;
  const f = await fixture({ fail: () => fail });
  const accepted = await collect({ allPublished: true }, f.services);
  fail = true;
  const result = await collect({ allPublished: true }, f.services);
  expect(result.exitCode).toBe(2);
  expect(result.summary.rejected).toBe(1);
  expect(result.master!.sourceOccurrences).toEqual(accepted.master!.sourceOccurrences);
  expect(result.master!.occurrences.map((o) => o.id).sort()).toEqual(
    accepted.master!.occurrences.map((o) => o.id).sort(),
  );
  expect(result.master!.occurrences.every((o) => o.freshness.state === 'stale')).toBe(true);
});
it('quarantines changed pagination/layout without promoting any unrelated malformed candidate', async () => {
  const records = structuredClone(original);
  delete (records[0] as unknown as { acf?: unknown }).acf;
  const f = await fixture({ records });
  const result = await collect({ allPublished: true }, f.services);
  expect(result.exitCode).toBe(2);
  expect(result.summary.rejected).toBe(1);
  expect(result.master!.sourceOccurrences).toEqual([]);
  expect(result.master!.occurrences).toEqual([]);
});

it('accepts held-out official observations and uses the main location for rows without a room', async () => {
  const records = load('heldout-records.json') as typeof original;
  const terms = load('heldout-terms.json') as typeof taxonomy;
  const f = await fixture({ records, terms });
  const result = await collect({ allPublished: true }, f.services);
  expect(
    result.summary.accepted,
    JSON.stringify(
      result.collection?.results.map((p) => ({
        reasons: p.reasons.map((d) => d.code),
        sources: p.sources.map((s) => s.diagnostics.map((d) => d.code)),
      })),
    ),
  ).toBe(1);
  expect(result.master!.sourceOccurrences).toHaveLength(4);
  expect(
    result
      .master!.sourceOccurrences.filter((o) => o.identity.productionId === '30997')
      .map((o) => o.facts.locationIds),
  ).toEqual([['location:heimathafen-building'], ['location:heimathafen-building']]);
  expect(result.master!.sourceOccurrences.some((o) => o.facts.lifecycle === 'cancelled')).toBe(
    true,
  );
  expect(
    result.master!.sourceOccurrences.some(
      (o) => (o.facts.schedule.show?.localDate ?? '') >= '2026-10-25',
    ),
  ).toBe(true);
  const full = JSON.parse(await readFile(result.reportPath!, 'utf8'));
  expect(full.retainedCandidates).toEqual([]);
});

it('does not infer absence for an omitted offsite location outside positive partitions', async () => {
  const records = structuredClone(original);
  const f = await fixture({ records });
  const first = await collect({ allPublished: true }, f.services);
  const candidate = first.master!.sourceOccurrences.find((o) =>
    o.facts.locationIds.some((id) => id === 'location:heimathafen-rbb'),
  )!;
  expect(candidate).toBeDefined();
  const index = records.findIndex((p) => String(p.id) === candidate.identity.productionId);
  expect(index).toBeGreaterThanOrEqual(0);
  records.splice(index, 1);
  const next = await collect({ allPublished: true }, f.services);
  expect(next.summary.accepted).toBe(1);
  expect(next.master!.sourceOccurrences.find((o) => o.id === candidate.id)).toBeDefined();
  expect(
    next.master!.occurrences.find((o) => o.sourceOccurrenceIds.includes(candidate.id))!.freshness
      .state,
  ).not.toBe('missing');
});
