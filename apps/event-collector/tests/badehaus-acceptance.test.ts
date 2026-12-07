import { readFile, readdir } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { collect } from '../src/collector/collect.js';
import { productionRegistry, productionAdapters } from '../src/venues/registry.js';
import { exportPublicSnapshot } from '../src/snapshot/export.js';
import { writePublicSnapshot } from '../src/snapshot/write.js';
import {
  badehausFixture,
  badehausHistoricalRegistry,
} from './helpers/badehaus-acceptance-fixture.js';
import { milestoneOneRegistry, semantic } from './helpers/five-provider-fixture.js';
it('keeps the six reviewed Badehaus proof providers and historical M1 five as defaults grow', () => {
  const ids = [
    'provider:heimathafen-neukoelln',
    'provider:schokoladen',
    'provider:cassiopeia',
    'provider:pfefferberg-theater',
    'provider:kesselhaus',
    'provider:badehaus',
  ];
  expect(productionRegistry.providers.map((p) => p.id)).toEqual(expect.arrayContaining(ids));
  expect(Object.keys(productionAdapters)).toEqual(expect.arrayContaining(ids));
  expect(badehausHistoricalRegistry.providers.map((p) => p.id)).toEqual(ids);
  expect(milestoneOneRegistry.providers.map((p) => p.id)).toEqual(ids.slice(0, 5));
});
it('accepts Badehaus source projections through real collect/master/rules/report/snapshot and OTel with repeat stability', async () => {
  const f = await badehausFixture(),
    request = { venueIds: ['venue:badehaus'] };
  const first = await collect(request, f.services);
  expect(first.summary.accepted, JSON.stringify(first.collection)).toBe(1);
  expect(first.committed).toBe(true);
  expect(first.exitCode).toBe(2);
  expect(first.master!.sourceOccurrences).toHaveLength(17);
  expect(first.summary.classificationPending).toBeGreaterThan(0);
  expect(first.summary.identityReviews).toBe(0);
  expect(f.model).not.toHaveBeenCalled();
  const repeat = await collect(request, f.services);
  expect(semantic(repeat.master!.sourceOccurrences)).toEqual(
    semantic(first.master!.sourceOccurrences),
  );
  expect(repeat.master!.occurrences.map((o) => o.id).sort()).toEqual(
    first.master!.occurrences.map((o) => o.id).sort(),
  );
  expect(repeat.summary.identityReviews).toBe(0);
  const report = JSON.parse(await readFile(repeat.reportPath!, 'utf8'));
  expect(report.collection.results[0].disposition).toBe('accepted');
  const snapshot = exportPublicSnapshot(repeat.master!, { now: f.services.clock() });
  expect(snapshot.events).toHaveLength(17);
  await writePublicSnapshot({
    masterPath: f.services.paths.masterPath,
    outputPath: f.directory + '/public.json',
    now: f.services.clock(),
  });
  expect(await readFile(f.directory + '/public.json', 'utf8')).toContain('Badehaus');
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
  expect(await readdir(f.directory)).not.toContain('ledgers');
});
it('all six genuine adapters accept their explicit synthetic subset graphs and isolate a late Badehaus category failure', async () => {
  const f = await badehausFixture();
  const initial = await collect({}, f.services);
  expect(
    initial.summary.accepted,
    JSON.stringify(
      initial.collection?.results.map((p) => ({ id: p.providerId, reasons: p.reasons })),
    ),
  ).toBe(6);
  const prior = initial.master!.sourceOccurrences.filter(
    (o) => o.identity.sourceId === 'source:badehaus-programme',
  );
  f.failBadehaus();
  const next = await collect({}, f.services);
  expect(next.summary.accepted).toBe(5);
  expect(next.summary.rejected).toBe(1);
  expect(
    next.master!.sourceOccurrences.filter(
      (o) => o.identity.sourceId === 'source:badehaus-programme',
    ),
  ).toEqual(prior);
  expect(next.exitCode).toBe(2);
  expect(f.model).not.toHaveBeenCalled();
  await f.telemetry.flush();
  expect(JSON.stringify(f.spans.getFinishedSpans().map((s) => s.attributes))).not.toContain(
    'OFFLINE_BADEHAUS_PRIVATE_FAILURE',
  );
}, 40000);
it('dry-run captures Badehaus without master/report/ledger/model writes', async () => {
  const f = await badehausFixture();
  const result = await collect({ venueIds: ['venue:badehaus'], dryRun: true }, f.services);
  expect(result.summary.accepted).toBe(1);
  expect(result.committed).toBe(false);
  expect(result.reportPath).toBeNull();
  expect(result.summary.modelNeeded).toBeGreaterThan(0);
  expect(await readdir(f.directory)).toEqual(['captures']);
  expect(f.model).not.toHaveBeenCalled();
});
it('rejects an old-five registry master before sixth-provider source or model I/O', async () => {
  const f = await badehausFixture();
  const old = { ...f.services, registry: milestoneOneRegistry };
  expect((await collect({ venueIds: ['venue:heimathafen-neukoelln'] }, old)).committed).toBe(true);
  const before = await readFile(f.services.paths.masterPath);
  f.fetch.mockClear();
  const next = await collect({ venueIds: ['venue:badehaus'] }, f.services);
  expect(next.exitCode).toBe(1);
  expect(next.committed).toBe(false);
  expect(f.fetch).not.toHaveBeenCalled();
  expect(f.model).not.toHaveBeenCalled();
  expect(await readFile(f.services.paths.masterPath)).toEqual(before);
});
