// Historical fixture contract: explicitly replay the full saved programme.
import { ProviderRegistrySchema } from '@raus-in-berlin/events';
import { schokoladenRegistry } from '../src/venues/schokoladen/definition.js';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { collect, type CollectServices } from '../src/collector/collect.js';
import { SourceTransport } from '../src/sources/transport.js';
import { productionRegistry } from '../src/venues/registry.js';
import { productionAdapters } from '../src/venues/adapters.js';
import { heimathafenRegistry } from '../src/venues/heimathafen-neukoelln/definition.js';
import { createCollectorTelemetry } from '../src/observability/telemetry.js';
import { exportPublicSnapshot } from '../src/snapshot/export.js';
import { SONNET_MODEL } from '../src/events/classification/sonnet.js';
import * as schokoladenRows from '../src/venues/schokoladen/normalize.js';
import './real-collect-acceptance-setup.js';
const load = (path: string) => readFileSync(new URL('./fixtures/' + path, import.meta.url), 'utf8');
const feed = JSON.parse(load('schokoladen-audit/heldout-feed.json')) as {
  id: number;
  date: string;
  title: string;
}[];
const html = load('schokoladen-audit/heldout-programme.html');
const heim = JSON.parse(load('heimathafen-audit/official-records.json')) as { id: number }[];
const terms = JSON.parse(load('heimathafen-audit/official-terms.json')) as { taxonomy: string }[];
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((f) => f()));
});
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'schokoladen-accept-'));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  let failSchoko = false;
  let malformed = false;
  let runs = 0;
  const spans = new InMemorySpanExporter();
  const telemetry = createCollectorTelemetry({
    enabled: true,
    providerIds: productionRegistry.providers.map((p) => p.id),
    spanExporter: spans,
  });
  cleanup.push(() => telemetry.shutdown());
  const fetch = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.host.includes('schokoladen')) {
      if (failSchoko) return new Response('sensitive upstream source content', { status: 503 });
      return new Response(
        url.pathname === '/calendar'
          ? JSON.stringify(feed)
          : malformed
            ? html.replace(/data-event-date="\d{4}-\d{2}-\d{2}"/, 'data-event-date="2099-01-01"')
            : html,
        {
          headers: {
            'content-type': url.pathname === '/calendar' ? 'application/json' : 'text/html',
          },
        },
      );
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
  const modelFetch = vi.fn(async () => {
    throw new Error('Paid model transport must stay unused');
  });
  const services: CollectServices = {
    registry: ProviderRegistrySchema.parse({
      schemaVersion: 1,
      venues: [...heimathafenRegistry.venues, ...schokoladenRegistry.venues],
      locations: [...heimathafenRegistry.locations, ...schokoladenRegistry.locations],
      sources: [...heimathafenRegistry.sources, ...schokoladenRegistry.sources],
      providers: [...heimathafenRegistry.providers, ...schokoladenRegistry.providers],
    }),
    adapters: productionAdapters,
    clock: () => '2026-10-25T05:15:00.000Z',
    allocateRunId: () => `run:schokoladen-accept-${++runs}`,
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
      clock: () => '2026-10-25T05:15:00.000Z',
      transport: new SourceTransport({
        runId: context.runId,
        allowedHosts: ['heimathafen-neukoelln.de', 'www.schokoladen-mitte.de'],
        captureRoot: join(directory, 'captures'),
        fetch,
        now: () => Date.parse('2026-10-25T05:15:00.000Z'),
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
    fail: () => {
      failSchoko = true;
    },
    malform: () => {
      malformed = true;
    },
  };
}
it('enables both reviewed providers and integrates held-out recurrences through real master/classification/snapshot/telemetry', async () => {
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
  expect(result.summary.accepted).toBe(2);
  expect(result.committed).toBe(true);
  expect(result.exitCode).toBe(2);
  expect(result.summary.identityReviews).toBe(0);
  expect(result.master!.sourceOccurrences).toHaveLength(31);
  const schoko = result.master!.sourceOccurrences.filter(
    (o) => o.identity.sourceId === 'source:schokoladen-programme',
  );
  expect(schoko).toHaveLength(4);
  expect(
    schoko
      .filter((o) => o.identity.productionId === '12')
      .map((o) => o.facts.schedule.show?.localDate),
  ).toEqual(['2026-11-03', '2026-12-01', '2027-01-05']);
  expect(schoko.every((o) => o.facts.schedule.show?.localTime === '20:00')).toBe(true);
  expect(schoko.find((o) => o.identity.productionId === '8017')!.facts.schedule.doors).toBeNull();
  expect(schoko.every((o) => o.identity.keyStrength === 'fallback')).toBe(true);
  expect(result.summary.classificationPending).toBeGreaterThan(0);
  expect(f.modelFetch).not.toHaveBeenCalled();
  const snapshot = exportPublicSnapshot(result.master!, { now: f.services.clock() });
  expect(
    snapshot.events.filter((e) => e.locationIds.includes('location:schokoladen' as never)),
  ).toHaveLength(4);
  expect(snapshot.events.some((e) => e.classification.musicGenres.length > 0)).toBe(true);
  expect(
    snapshot.events.filter(
      (e) =>
        e.locationIds.includes('location:schokoladen' as never) &&
        e.classification.eventTypes.includes('talk_reading'),
    ).length,
  ).toBe(3);
  const full = JSON.parse(await readFile(result.reportPath!, 'utf8'));
  expect(full.attempts).toEqual([]);
  expect(full.retainedCandidates).toEqual([]);
  expect(await readdir(f.directory)).not.toContain('ledgers');
  const ids = result.master!.occurrences.map((o) => o.id).sort();
  const hashes = result
    .master!.sourceOccurrences.filter((o) => o.identity.sourceId === 'source:schokoladen-programme')
    .map((o) => o.payloadHash);
  const repeat = await collect({ allPublished: true }, f.services);
  expect(repeat.master!.occurrences.map((o) => o.id).sort()).toEqual(ids);
  expect(
    repeat
      .master!.sourceOccurrences.filter(
        (o) => o.identity.sourceId === 'source:schokoladen-programme',
      )
      .map((o) => o.payloadHash),
  ).toEqual(hashes);
  expect(repeat.summary.identityReviews).toBe(0);
  expect(f.fetch).toHaveBeenCalledTimes(10);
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
  expect(spans.filter((s) => s.name === 'collector.provider').length).toBe(4);
});
it('isolates Schokoladen failure while preserving Heimathafen accepted facts in the same master', async () => {
  const f = await fixture();
  const before = await collect({ allPublished: true }, f.services);
  const heimBefore = before.master!.sourceOccurrences.filter(
    (o) => o.identity.sourceId === 'source:heimathafen-programme',
  );
  const schokoBefore = before.master!.sourceOccurrences.filter(
    (o) => o.identity.sourceId === 'source:schokoladen-programme',
  );
  f.fail();
  const result = await collect({ allPublished: true }, f.services);
  expect(result.exitCode).toBe(2);
  expect(result.summary.accepted).toBe(1);
  expect(result.summary.rejected).toBe(1);
  expect(
    result
      .master!.sourceOccurrences.filter(
        (o) => o.identity.sourceId === 'source:heimathafen-programme',
      )
      .map((o) => [
        o.id,
        { ...o.facts, notices: o.facts.notices.map(({ evidence, ...note }) => note) },
      ]),
  ).toEqual(
    heimBefore.map((o) => [
      o.id,
      { ...o.facts, notices: o.facts.notices.map(({ evidence, ...note }) => note) },
    ]),
  );
  expect(
    result.master!.sourceOccurrences.filter(
      (o) => o.identity.sourceId === 'source:schokoladen-programme',
    ),
  ).toEqual(schokoBefore);
  expect(
    result
      .master!.occurrences.filter((o) =>
        o.sourceOccurrenceIds.some((id) => schokoBefore.some((s) => s.id === id)),
      )
      .every((o) => o.freshness.state === 'stale'),
  ).toBe(true);
  await f.telemetry.flush();
  expect(
    JSON.stringify(
      f.spans.getFinishedSpans().map((s) => ({ attributes: s.attributes, events: s.events })),
    ),
  ).not.toContain('sensitive upstream source content');
});
it('quarantines a silent post-match omission without marking prior performances missing', async () => {
  const omitted = JSON.parse(load('schokoladen-audit/silent-omission.json')) as {
    productionId: number;
    date: string;
  };
  const f = await fixture();
  const request = { allPublished: true, venueIds: ['venue:schokoladen'] };
  const before = await collect(request, f.services);
  const prior = before.master!.sourceOccurrences;
  expect(before.summary.accepted).toBe(1);
  expect(prior).toHaveLength(4); // The held-out manifest has four distinct performances.
  expect(
    prior.some(
      (row) =>
        row.identity.productionId === String(omitted.productionId) &&
        row.facts.schedule.show?.localDate === omitted.date,
    ),
  ).toBe(true);

  // Leave both saved responses intact. Simulate normalization emitting neither a row nor a drop.
  const normalize = schokoladenRows.normalize;
  const fault = vi
    .spyOn(schokoladenRows, 'normalize')
    .mockImplementation((row, ...args) =>
      row.id === omitted.productionId && row.date === omitted.date ? [] : normalize(row, ...args),
    );
  try {
    const after = await collect(request, f.services);
    expect(after.collection?.results[0]?.disposition).toBe('quarantined');
    expect(after.collection?.results[0]?.sources[0]?.diagnostics.map(({ code }) => code)).toContain(
      'unaccounted-programme-performance',
    );
    expect(after.summary).toMatchObject({ missing: 0, stale: 4 });
    expect(after.master?.sourceOccurrences).toEqual(prior);
  } finally {
    fault.mockRestore();
  }
});
it('dry-run retains capture evidence but writes no master/report/cache/ledger and never dispatches models', async () => {
  const f = await fixture();
  const result = await collect(
    { allPublished: true, venueIds: ['venue:schokoladen'], dryRun: true },
    f.services,
  );
  expect(result.summary.accepted).toBe(1);
  expect(result.committed).toBe(false);
  expect(result.summary.modelNeeded).toBeGreaterThan(0);
  expect(result.reportPath).toBeNull();
  expect(await readdir(f.directory)).toEqual(['captures']);
  expect(f.modelFetch).not.toHaveBeenCalled();
});
it('withholds malformed Schokoladen layout and preserves other-provider promotion', async () => {
  const f = await fixture();
  f.malform();
  const result = await collect({ allPublished: true }, f.services);
  expect(result.summary.accepted).toBe(1);
  expect(result.summary.rejected).toBe(1);
  expect(
    result.master!.sourceOccurrences.every(
      (o) => o.identity.sourceId === 'source:heimathafen-programme',
    ),
  ).toBe(true);
  expect(
    result
      .collection!.results.find((p) => p.providerId === 'provider:schokoladen')!
      .sources[0]!.diagnostics.some((d) => d.code === 'invalid-date-anchor'),
  ).toBe(true);
});
it('refuses silent registry migration before any source/model IO and preserves old master bytes', async () => {
  const f = await fixture();
  const first = await collect(
    { allPublished: true },
    { ...f.services, registry: structuredClone(heimathafenRegistry) },
  );
  expect(first.committed).toBe(true);
  const before = await readFile(f.services.paths.masterPath);
  f.fetch.mockClear();
  const result = await collect({ allPublished: true }, f.services);
  expect(result.exitCode).toBe(1);
  expect(result.committed).toBe(false);
  expect(f.fetch).not.toHaveBeenCalled();
  expect(await readFile(f.services.paths.masterPath)).toEqual(before);
  expect(f.modelFetch).not.toHaveBeenCalled();
}, 30_000);
it('keeps held-out official projection hashes intact', () => {
  const manifest = JSON.parse(load('schokoladen-audit/heldout-manifest.json')) as {
    fixtureSHA256: Record<string, string>;
  };
  for (const [path, hash] of Object.entries(manifest.fixtureSHA256))
    expect(
      createHash('sha256')
        .update(load('schokoladen-audit/' + path))
        .digest('hex'),
    ).toBe(hash);
});
