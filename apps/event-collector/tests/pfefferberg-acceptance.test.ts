// Historical fixture contract: explicitly replay the full saved programme.
import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { ProviderRegistrySchema } from '@raus-in-berlin/events';
import { collect } from '../src/collector/collect.js';
import { productionRegistry } from '../src/venues/registry.js';
import { exportPublicSnapshot } from '../src/snapshot/export.js';
import {
  fixture,
  semantic,
  heldout,
  registry,
  milestoneOneRegistry,
} from './helpers/five-provider-fixture.js';
it('accepts exact held-out source rows through collect/master/rules/snapshot and genuine in-memory telemetry, with stable repeated identities', async () => {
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
  const result = await collect(
    { allPublished: true, venueIds: ['venue:pfefferberg-theater'] },
    f.services,
  );
  expect(result.summary.accepted, JSON.stringify(result.collection)).toBe(1);
  expect(result.committed).toBe(true);
  expect(result.exitCode).toBe(2);
  expect(result.master!.sourceOccurrences).toHaveLength(14);
  expect(result.summary.identityReviews).toBe(0);
  for (const c of heldout.cases) {
    const row = result.master!.sourceOccurrences.find((r) => r.detailUrl === c.sourceURL)!;
    expect(row.identity.nativePerformanceId).toBe(`eventdate:${c.card.occurrenceId}`);
    expect(row.facts.schedule.show).toMatchObject({
      localDate: c.card.localDate,
      localTime: c.card.localTime,
    });
    expect(row.facts.schedule.doors).toBeNull();
    expect(row.facts.sourceLabels.map((l) => l.value)).toEqual(
      c.card.literalClassLabels.map((l) => l.display),
    );
  }
  expect(result.summary.classificationPending).toBeGreaterThan(0);
  expect(f.model).not.toHaveBeenCalled();
  expect(
    exportPublicSnapshot(result.master!, { now: f.services.clock() }).events.length,
  ).toBeGreaterThan(0);
  expect(await readdir(f.directory)).not.toContain('ledgers');
  const repeat = await collect(
    { allPublished: true, venueIds: ['venue:pfefferberg-theater'] },
    f.services,
  );
  expect(semantic(repeat.master!.sourceOccurrences)).toEqual(
    semantic(result.master!.sourceOccurrences),
  );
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
});
it('preserves prior provider rows on a late required-calendar failure while unrelated Heimathafen succeeds', async () => {
  const f = await fixture();
  const request = { venueIds: ['venue:pfefferberg-theater', 'venue:heimathafen-neukoelln'] };
  const first = await collect(request, f.services);
  expect(first.summary.accepted).toBe(2);
  const before = first.master!.sourceOccurrences.filter((o) =>
    o.identity.sourceId.startsWith('source:pfefferberg'),
  );
  f.fail();
  const next = await collect(request, f.services);
  expect(next.summary.accepted).toBe(1);
  expect(next.summary.rejected).toBe(1);
  expect(next.exitCode).toBe(2);
  expect(
    next.master!.sourceOccurrences.filter((o) =>
      o.identity.sourceId.startsWith('source:pfefferberg'),
    ),
  ).toEqual(before);
  const report = JSON.parse(await readFile(next.reportPath!, 'utf8'));
  expect(
    report.collection.results
      .find((p: { providerId: string }) => p.providerId === 'provider:pfefferberg-theater')
      .sources.reduce((n: number, s: { observations: unknown[] }) => n + s.observations.length, 0),
  ).toBeGreaterThan(0);
  await f.telemetry.flush();
  expect(JSON.stringify(f.spans.getFinishedSpans().map((s) => s.attributes))).not.toContain(
    'sensitive source failure',
  );
});
it('dry-run fetches captures without master/report/ledger/model work', async () => {
  const f = await fixture();
  const r = await collect(
    { allPublished: true, venueIds: ['venue:pfefferberg-theater'], dryRun: true },
    f.services,
  );
  expect(r.summary.accepted).toBe(1);
  expect(r.committed).toBe(false);
  expect(r.summary.modelNeeded).toBeGreaterThan(0);
  expect(r.reportPath).toBeNull();
  expect(await readdir(f.directory)).toEqual(['captures']);
  expect(f.model).not.toHaveBeenCalled();
});
it('fails closed before source IO when a prior registry master omits Pfefferberg', async () => {
  const f = await fixture();
  const old = ProviderRegistrySchema.parse({
    schemaVersion: 1,
    venues: registry.venues.filter((v) => v.id !== 'venue:pfefferberg-theater'),
    locations: registry.locations.filter((v) => v.venueId !== 'venue:pfefferberg-theater'),
    sources: registry.sources.filter((v) => !v.id.startsWith('source:pfefferberg')),
    providers: registry.providers.filter((v) => v.id !== 'provider:pfefferberg-theater'),
  });
  expect(
    (
      await collect(
        { allPublished: true, venueIds: ['venue:heimathafen-neukoelln'] },
        { ...f.services, registry: old },
      )
    ).committed,
  ).toBe(true);
  const bytes = await readFile(f.services.paths.masterPath);
  f.fetch.mockClear();
  const r = await collect(
    { allPublished: true, venueIds: ['venue:pfefferberg-theater'] },
    f.services,
  );
  expect(r.exitCode).toBe(1);
  expect(f.fetch).not.toHaveBeenCalled();
  expect(f.model).not.toHaveBeenCalled();
  expect(await readFile(f.services.paths.masterPath)).toEqual(bytes);
}, 30_000);
it('binds held-out original detail/card fragments to SHA256 and UTF16 lengths', () => {
  expect(heldout.cases.filter((c) => c.heldOutFromBLE65)).toHaveLength(2);
  for (const c of heldout.cases)
    for (const f of c.fragments) {
      expect(createHash('sha256').update(f.html).digest('hex')).toBe(f.sha256);
      expect(f.html.length).toBe(f.endUTF16 - f.startUTF16);
    }
});

it('mixes all five genuine adapters with independent fixture scopes and preserves other providers when Kesselhaus fails', async () => {
  const f = await fixture(true);
  const first = await collect({ allPublished: true }, f.services);
  expect(
    first.summary.accepted,
    JSON.stringify(
      first.collection?.results.map((p) => ({
        id: p.providerId,
        reasons: p.reasons,
        sources: p.sources.map((s) => ({
          id: s.sourceId,
          diagnostics: s.diagnostics.map((d) => d.code),
        })),
      })),
    ),
  ).toBe(5);
  expect(
    first.master!.sourceOccurrences.some(
      (o) => o.identity.sourceId === 'source:kesselhaus-programme',
    ),
  ).toBe(true);
  const previous = first.master!.sourceOccurrences.filter(
    (o) => o.identity.sourceId === 'source:kesselhaus-programme',
  );
  const original = f.services.createRuntime!;
  f.services.createRuntime = async (c) => {
    const r = await original(c);
    const get = r.transport!.get.bind(r.transport);
    return {
      ...r,
      transport: {
        get: (url, ...args) =>
          String(url).includes('kesselhaus.net')
            ? Promise.reject(Error('synthetic Kesselhaus failure'))
            : get(url, ...args),
      },
    };
  };
  const failed = await collect({ allPublished: true }, f.services);
  expect(failed.summary.accepted).toBe(4);
  expect(failed.summary.rejected).toBe(1);
  expect(
    failed.master!.sourceOccurrences.filter(
      (o) => o.identity.sourceId === 'source:kesselhaus-programme',
    ),
  ).toEqual(previous);
  expect(f.model).not.toHaveBeenCalled();
}, 30000);
it('rejects an existing four-provider master before fifth-provider source/model IO', async () => {
  const f = await fixture();
  expect(
    (await collect({ allPublished: true, venueIds: ['venue:heimathafen-neukoelln'] }, f.services))
      .committed,
  ).toBe(true);
  const before = await readFile(f.services.paths.masterPath);
  f.fetch.mockClear();
  const result = await collect(
    { allPublished: true, venueIds: ['venue:kesselhaus'] },
    { ...f.services, registry: milestoneOneRegistry },
  );
  expect(result.exitCode).toBe(1);
  expect(result.committed).toBe(false);
  expect(f.fetch).not.toHaveBeenCalled();
  expect(f.model).not.toHaveBeenCalled();
  expect(await readFile(f.services.paths.masterPath)).toEqual(before);
}, 30_000);
