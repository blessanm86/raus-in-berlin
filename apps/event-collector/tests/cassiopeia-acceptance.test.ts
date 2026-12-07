// Historical fixture contract: explicitly replay the full saved programme.
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { ProviderRegistrySchema, type SourceOccurrence } from '@raus-in-berlin/events';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { collect, type CollectServices } from '../src/collector/collect.js';
import { SourceTransport } from '../src/sources/transport.js';
import { productionRegistry, productionAdapters } from '../src/venues/registry.js';
import { heimathafenRegistry } from '../src/venues/heimathafen-neukoelln/definition.js';
import { cassiopeiaRegistry } from '../src/venues/cassiopeia/definition.js';
import { schokoladenRegistry } from '../src/venues/schokoladen/definition.js';
import { createCollectorTelemetry } from '../src/observability/telemetry.js';
import { exportPublicSnapshot } from '../src/snapshot/export.js';
import { SONNET_MODEL } from '../src/events/classification/sonnet.js';
const load = (path: string) => readFileSync(new URL('./fixtures/' + path, import.meta.url), 'utf8');
const heldout = JSON.parse(load('cassiopeia-audit/heldout.json')) as {
  fixtures: {
    expected: {
      url: string;
      title: string;
      date: string;
      show: string;
      doors: string;
      genre: string | null;
    };
    card: string;
    detail: string;
    detailSHA256: string;
  }[];
};
const programme = `<div class="event-list-wrapper w-dyn-list">${heldout.fixtures.map((f) => f.card).join('')}<div class="w-page-count" aria-label="Page 1 of 1">1 / 1</div></div>`;
const garden =
  '<div class="event-list-wrapper w-dyn-list"><div class="empty-state w-dyn-empty">Keine Veranstaltungen</div></div>';
const heim = JSON.parse(load('heimathafen-audit/official-records.json')) as { id: number }[];
const terms = JSON.parse(load('heimathafen-audit/official-terms.json')) as { taxonomy: string }[];
const schokoFeed = load('schokoladen-audit/heldout-feed.json'),
  schokoHTML = load('schokoladen-audit/heldout-programme.html');
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((f) => f()));
});
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'cassiopeia-accept-'));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  let failedGarden = false,
    malformed = false,
    failedDetail = false,
    runs = 0;
  const spans = new InMemorySpanExporter();
  const telemetry = createCollectorTelemetry({
    enabled: true,
    providerIds: productionRegistry.providers.map((p) => p.id),
    spanExporter: spans,
  });
  cleanup.push(() => telemetry.shutdown());
  const fetch = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.hostname.includes('cassiopeia')) {
      if (
        (failedGarden && url.pathname === '/sommergarten') ||
        (failedDetail && url.href === heldout.fixtures.at(-1)!.expected.url)
      )
        return new Response('sensitive source failure', { status: 503 });
      const body =
        url.pathname === '/club'
          ? malformed
            ? programme.replace('Page 1 of 1', 'Page 2 of 2')
            : programme
          : url.pathname === '/sommergarten'
            ? garden
            : heldout.fixtures.find((f) => f.expected.url === url.href)?.detail;
      if (!body) throw new Error('Unlisted fixture request');
      return new Response(body, { headers: { 'content-type': 'text/html' } });
    }
    if (url.hostname.includes('schokoladen'))
      return new Response(url.pathname === '/calendar' ? schokoFeed : schokoHTML, {
        headers: {
          'content-type': url.pathname === '/calendar' ? 'application/json' : 'text/html',
        },
      });
    const kind = url.pathname.split('/').at(-1)!;
    const values = kind === 'events' ? heim : terms.filter((t) => t.taxonomy === kind);
    return Response.json(values, {
      headers: {
        'x-wp-total': String(values.length),
        'x-wp-totalpages': String(Math.ceil(values.length / 100)),
      },
    });
  });
  const modelFetch = vi.fn(async () => {
    throw new Error('Paid model transport must remain unused');
  });
  const clock = () => '2026-10-27T07:20:00.000Z';
  const services: CollectServices = {
    registry: ProviderRegistrySchema.parse({
      schemaVersion: 1,
      venues: [
        ...heimathafenRegistry.venues,
        ...schokoladenRegistry.venues,
        ...cassiopeiaRegistry.venues,
      ],
      locations: [
        ...heimathafenRegistry.locations,
        ...schokoladenRegistry.locations,
        ...cassiopeiaRegistry.locations,
      ],
      sources: [
        ...heimathafenRegistry.sources,
        ...schokoladenRegistry.sources,
        ...cassiopeiaRegistry.sources,
      ],
      providers: [
        ...heimathafenRegistry.providers,
        ...schokoladenRegistry.providers,
        ...cassiopeiaRegistry.providers,
      ],
    }),
    adapters: productionAdapters,
    clock,
    allocateRunId: () => `run:cassiopeia-accept-${++runs}`,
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
      fetcher: modelFetch,
    },
    paths: {
      masterPath: join(directory, 'master.json'),
      reportDirectory: join(directory, 'runs'),
      captureDirectory: join(directory, 'captures'),
      ledgerDirectory: join(directory, 'ledgers'),
    },
    createRuntime: (context) => ({
      clock,
      transport: new SourceTransport({
        runId: context.runId,
        allowedHosts: [
          'heimathafen-neukoelln.de',
          'www.schokoladen-mitte.de',
          'www.cassiopeia-berlin.de',
          'cassiopeia-berlin.de',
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
    modelFetch,
    telemetry,
    spans,
    failGarden: () => {
      failedGarden = true;
    },
    malform: () => {
      malformed = true;
    },
    failDetail: () => {
      failedDetail = true;
    },
  };
}
const semantic = (rows: SourceOccurrence[]) =>
  rows.map((o) => [
    o.id,
    o.identity,
    o.payloadHash,
    { ...o.facts, notices: o.facts.notices.map(({ evidence, ...note }) => note) },
  ]);
it('enables three reviewed providers and accepts held-out official rows through collect/master/classification/snapshot/telemetry', async () => {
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
  expect(result.summary.accepted, JSON.stringify(result.collection?.results)).toBe(3);
  expect(result.committed).toBe(true);
  expect(result.exitCode).toBe(2);
  expect(result.summary.identityReviews).toBe(0);
  const rows = result.master!.sourceOccurrences.filter(
    (o) => o.identity.sourceId === 'source:cassiopeia-club',
  );
  expect(rows).toHaveLength(4);
  expect(
    rows.every((o) => o.facts.lifecycle === 'unknown' && o.facts.availability === 'unknown'),
  ).toBe(true);
  expect(rows.find((o) => o.facts.title === 'C.O.F.F.I.N.')!.facts.description).toContain(
    'Support: TBA',
  );
  expect(rows.find((o) => o.facts.title === 'C.O.F.F.I.N.')!.facts.description).toContain(
    'Support: Klavo',
  );
  expect(
    rows
      .find((o) => o.facts.title === 'Matze Rossi & Band')!
      .facts.sourceLabels.some((l) => l.field === 'genre'),
  ).toBe(false);
  expect(result.summary.classificationPending).toBeGreaterThan(0);
  expect(f.modelFetch).not.toHaveBeenCalled();
  for (const row of rows) {
    const expected = heldout.fixtures.find((f) => f.expected.title === row.facts.title)!.expected;
    expect(row.facts.schedule.show).toMatchObject({
      localDate: expected.date,
      localTime: expected.show,
    });
    expect(row.facts.schedule.doors?.localTime).toBe(expected.doors);
  }
  const snapshot = exportPublicSnapshot(result.master!, { now: f.services.clock() });
  const publicRows = snapshot.events.filter((e) =>
    e.locationIds.includes('location:cassiopeia' as never),
  );
  expect(publicRows).toHaveLength(4);
  expect(publicRows.every((e) => e.lifecycle === 'unknown' && e.availability === 'unknown')).toBe(
    true,
  );
  expect(publicRows.some((e) => e.classification.musicGenres.length > 0)).toBe(true);
  const full = JSON.parse(await readFile(result.reportPath!, 'utf8'));
  expect(full.attempts).toEqual([]);
  expect(full.retainedCandidates).toEqual([]);
  expect(await readdir(f.directory)).not.toContain('ledgers');
  const repeat = await collect({ allPublished: true }, f.services);
  expect(
    semantic(
      repeat.master!.sourceOccurrences.filter(
        (o) => o.identity.sourceId === 'source:cassiopeia-club',
      ),
    ),
  ).toEqual(semantic(rows));
  expect(repeat.summary.identityReviews).toBe(0);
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
    expect(f.spans.getFinishedSpans().some((s) => s.name === `collector.${stage}`)).toBe(true);
  expect(f.spans.getFinishedSpans().filter((s) => s.name === 'collector.provider')).toHaveLength(6);
});
it('quarantines a garden failure as whole-provider failure while preserving all prior Cassiopeia rows and accepting the other providers', async () => {
  const f = await fixture();
  const before = await collect({ allPublished: true }, f.services);
  const rows = before.master!.sourceOccurrences.filter((o) =>
    o.identity.sourceId.startsWith('source:cassiopeia'),
  );
  const other = semantic(
    before.master!.sourceOccurrences.filter(
      (o) => !o.identity.sourceId.startsWith('source:cassiopeia'),
    ),
  ).map(([id, identity, _hash, facts]) => [id, identity, facts]);
  f.failGarden();
  const result = await collect({ allPublished: true }, f.services);
  expect(result.summary.accepted).toBe(2);
  expect(result.summary.rejected).toBe(1);
  expect(result.exitCode).toBe(2);
  expect(
    result.master!.sourceOccurrences.filter((o) =>
      o.identity.sourceId.startsWith('source:cassiopeia'),
    ),
  ).toEqual(rows);
  expect(
    semantic(
      result.master!.sourceOccurrences.filter(
        (o) => !o.identity.sourceId.startsWith('source:cassiopeia'),
      ),
    ).map(([id, identity, _hash, facts]) => [id, identity, facts]),
  ).toEqual(other);
  expect(
    result.collection!.results.find((p) => p.providerId === 'provider:cassiopeia')!
      .acceptedPartitions,
  ).toEqual([]);
  await f.telemetry.flush();
  expect(
    JSON.stringify(f.spans.getFinishedSpans().map((s) => ({ a: s.attributes, e: s.events }))),
  ).not.toContain('sensitive source failure');
});
it('retains late-detail success evidence and candidates without promoting an incomplete provider', async () => {
  const f = await fixture();
  f.failDetail();
  const result = await collect({ allPublished: true, venueIds: ['venue:cassiopeia'] }, f.services);
  expect(result.summary.rejected).toBe(1);
  expect(result.master!.sourceOccurrences).toEqual([]);
  const full = JSON.parse(await readFile(result.reportPath!, 'utf8'));
  expect(full.collection.results[0].sources[0].observations.length).toBeGreaterThan(0);
  expect(result.collection!.results[0]!.sources[0]!.scopeComplete).toBe(false);
});
it('withholds changed pagination layout without preventing other providers', async () => {
  const f = await fixture();
  f.malform();
  const result = await collect({ allPublished: true }, f.services);
  expect(result.summary.accepted).toBe(2);
  expect(result.summary.rejected).toBe(1);
  expect(
    result.master!.sourceOccurrences.some((o) =>
      o.identity.sourceId.startsWith('source:cassiopeia'),
    ),
  ).toBe(false);
});
it('dry-run writes captures only and never dispatches model or durable accounting work', async () => {
  const f = await fixture();
  const result = await collect(
    { allPublished: true, venueIds: ['venue:cassiopeia'], dryRun: true },
    f.services,
  );
  expect(result.summary.accepted).toBe(1);
  expect(result.committed).toBe(false);
  expect(result.summary.modelNeeded).toBeGreaterThan(0);
  expect(result.reportPath).toBeNull();
  expect(await readdir(f.directory)).toEqual(['captures']);
  expect(f.modelFetch).not.toHaveBeenCalled();
});
it('fails closed before source/model IO for an existing two-provider registry master', async () => {
  const f = await fixture();
  const old = ProviderRegistrySchema.parse({
    schemaVersion: 1,
    venues: [...heimathafenRegistry.venues, ...schokoladenRegistry.venues],
    locations: [...heimathafenRegistry.locations, ...schokoladenRegistry.locations],
    sources: [...heimathafenRegistry.sources, ...schokoladenRegistry.sources],
    providers: [...heimathafenRegistry.providers, ...schokoladenRegistry.providers],
  });
  expect((await collect({ allPublished: true }, { ...f.services, registry: old })).committed).toBe(
    true,
  );
  const bytes = await readFile(f.services.paths.masterPath);
  f.fetch.mockClear();
  const result = await collect({ allPublished: true }, f.services);
  expect(result.exitCode).toBe(1);
  expect(result.committed).toBe(false);
  expect(f.fetch).not.toHaveBeenCalled();
  expect(f.modelFetch).not.toHaveBeenCalled();
  expect(await readFile(f.services.paths.masterPath)).toEqual(bytes);
}, 30_000);
it('keeps held-out exact official subtree hashes stable', () => {
  for (const f of heldout.fixtures)
    expect(createHash('sha256').update(f.detail).digest('hex')).toBe(f.detailSHA256);
});
