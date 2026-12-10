import { readFile, writeFile, mkdir, cp } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { defaultRegistry, defaultServices, orderScheduledRegistry } from '../src/cli/config.js';
import { collect } from '../src/collector/collect.js';
import { generatedProviders } from '../src/generated-venues/index.js';
import { MasterSchema } from '../src/storage/master.js';
import { exportPublicSnapshot } from '../src/snapshot/export.js';
import { productionRegistry } from '../src/venues/registry.js';
import { fifteenProviderFixture } from './helpers/fifteen-provider-fixture.js';
import { tenProviderFixture } from './helpers/ten-provider-fixture.js';
const expected = [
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
  'provider:lido',
  'provider:privatclub',
  'provider:columbia-theater',
  'provider:bi-nuu',
  'provider:gretchen',
];
const expectedSources = [
  'source:heimathafen-programme',
  'source:schokoladen-programme',
  'source:cassiopeia-club',
  'source:cassiopeia-sommergarten',
  'source:pfefferberg-theatersaal',
  'source:pfefferberg-glaspalast',
  'source:pfefferberg-special',
  'source:kesselhaus-programme',
  'source:badehaus-programme',
  'source:astra-kulturhaus-programme',
  'source:tempodrom-programme',
  'source:columbiahalle-programme',
  'source:comedy-cafe-berlin-programme',
  'source:lido-programme',
  'source:privatclub-programme',
  'source:columbia-theater-programme',
  'source:bi-nuu-programme',
  'source:gretchen-programme',
];

it('keeps scheduled registry slots through legacy retirements and generated successors', async () => {
  const before = await defaultRegistry();
  for (const key of ['venues', 'locations', 'sources', 'providers'] as const) {
    const legacyIds = new Set<string>(productionRegistry[key].map((row) => row.id));
    expect(before[key].filter((row) => legacyIds.has(row.id))).toEqual(productionRegistry[key]);
  }
  const moved = structuredClone(before);
  const next = structuredClone(before);
  for (const slug of ['lido', 'tempodrom']) {
    const venueId = `venue:${slug}`;
    const provider = next.providers.find((row) => row.venueId === venueId)!;
    const sourceIds = new Set(provider.sourceIds);
    const locationIds = new Set(
      next.sources.filter((row) => sourceIds.has(row.id)).flatMap((row) => row.servedLocationIds),
    );
    const version = `${slug}-generated-v2`;
    provider.coverageContractVersion = version;
    next.sources.find((row) => sourceIds.has(row.id))!.adapterVersion = version;
    // Simulate the append position from the generated catalog, after unrelated active graphs.
    moved.providers = [...moved.providers.filter((row) => row.venueId !== venueId), provider];
    moved.venues = [
      ...moved.venues.filter((row) => row.id !== venueId),
      ...next.venues.filter((row) => row.id === venueId),
    ];
    moved.sources = [
      ...moved.sources.filter((row) => !sourceIds.has(row.id)),
      ...next.sources.filter((row) => sourceIds.has(row.id)),
    ];
    const ownLocation = (row: (typeof moved.locations)[number]) =>
      row.venueId === venueId || (row.venueId === null && locationIds.has(row.id));
    moved.locations = [
      ...moved.locations.filter((row) => !ownLocation(row)),
      ...next.locations.filter(ownLocation),
    ];
    expect(orderScheduledRegistry(moved)).toEqual(next);
  }
  // Changing the promotion/version again cannot move an already retired venue.
  moved.providers = moved.providers.map((row) =>
    row.id === 'provider:lido' ? { ...row, coverageContractVersion: 'lido-v3' } : row,
  );
  next.providers.find((row) => row.id === 'provider:lido')!.coverageContractVersion = 'lido-v3';
  expect(orderScheduledRegistry(moved)).toEqual(next);
});

const canonical = (m: ReturnType<typeof MasterSchema.parse>) =>
  m.occurrences
    .map((o) => ({
      id: o.id,
      aliases: o.aliases,
      sourceOccurrenceIds: o.sourceOccurrenceIds,
      facts: { ...o.facts, notices: o.facts.notices.map(({ evidence, ...n }) => n) },
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
it('collects the first fifteen scheduled providers through their installed adapters', async () => {
  const f = await fifteenProviderFixture(),
    defaults = await defaultServices(),
    runtime = vi.fn(f.services.createRuntime!);
  // defaultServices points at shared main state. Override every path before invoking collect; preserve its real registry/adapters.
  const services = {
    ...defaults,
    paths: { ...f.services.paths },
    clock: f.services.clock,
    allocateRunId: f.services.allocateRunId,
    createRuntime: runtime,
  };
  const generated = generatedProviders.filter((row) => row.active);
  const generatedIds = new Set(generated.map((row) => row.providerId));
  const laterGenerated = generated.filter((row) => !expected.includes(row.providerId));
  const generatedRegistries = await Promise.all(
    laterGenerated.map(async (row) => (await row.load()).registry),
  );
  expect(defaults.registry.providers.map((p) => p.id)).toEqual([
    ...expected,
    ...laterGenerated.map(({ providerId }) => providerId),
  ]);
  expect(
    Object.keys(defaults.adapters).filter((id) => !generatedIds.has(id)),
    'Legacy production adapters retain their scheduled relative order',
  ).toEqual(expected.filter((id) => !generatedIds.has(id)));
  expect(defaults.registry.sources.map((s) => s.id)).toEqual([
    ...expectedSources,
    ...generatedRegistries.flatMap((registry) => registry.sources.map((s) => s.id)),
  ]);
  // This fixture has the first fifteen scheduled graphs, even when their adapters change.
  const request = {
    venueIds: defaults.registry.providers
      .filter((p) => expected.includes(p.id))
      .map((p) => p.venueId),
  };
  const result = await collect(request, services);
  expect(result.committed).toBe(true);
  expect(result.commitOutcome).toBe('committed');
  expect(result.exitCode).toBe(2);
  expect(result.summary.accepted).toBe(15);
  expect(result.summary.rejected).toBe(0);
  expect(
    result.collection!.results.filter((p) => p.disposition === 'accepted').map((p) => p.providerId),
  ).toEqual(expected);
  expect(result.master!.sourceOccurrences).toHaveLength(110);
  expect(result.master!.occurrences).toHaveLength(110);
  expect(result.summary.classificationPending).toBe(108);
  MasterSchema.parse(result.master);
  const report = JSON.parse(await readFile(result.reportPath!, 'utf8'));
  expect(report.committed).toBe(true);
  expect(report.attempts).toEqual([]);
  expect(report.quarantinedIdentities).toEqual([]);
  expect(
    Object.fromEntries(
      expectedSources.map((id) => [
        id,
        result.master!.sourceOccurrences.filter((o) => o.identity.sourceId === id).length,
      ]),
    ),
  ).toEqual({
    'source:heimathafen-programme': 14,
    'source:schokoladen-programme': 3,
    'source:cassiopeia-club': 4,
    'source:cassiopeia-sommergarten': 0,
    'source:pfefferberg-theatersaal': 4,
    'source:pfefferberg-glaspalast': 2,
    'source:pfefferberg-special': 1,
    'source:kesselhaus-programme': 0,
    'source:badehaus-programme': 11,
    'source:astra-kulturhaus-programme': 1,
    'source:tempodrom-programme': 1,
    'source:columbiahalle-programme': 11,
    'source:comedy-cafe-berlin-programme': 8,
    'source:lido-programme': 14,
    'source:privatclub-programme': 1,
    'source:columbia-theater-programme': 13,
    'source:bi-nuu-programme': 5,
    'source:gretchen-programme': 17,
  });
  const second = await collect(request, services);
  expect(second.summary.accepted).toBe(15);
  expect(canonical(second.master!)).toEqual(canonical(result.master!));
  expect(second.master!.sourceOccurrences.map((o) => [o.id, o.identity, o.payloadHash])).toEqual(
    result.master!.sourceOccurrences.map((o) => [o.id, o.identity, o.payloadHash]),
  );
  const snapshot = exportPublicSnapshot(second.master!, { now: services.clock() });
  expect(snapshot.events).toHaveLength(100);
  expect(
    snapshot.coverage
      .filter((p) => p.selected)
      .map((p) => p.providerId)
      .sort(),
  ).toEqual([...expected, ...laterGenerated.map(({ providerId }) => providerId)].sort());
  expect(
    second
      .master!.sourceOccurrences.filter((o) => o.identity.sourceId === 'source:bi-nuu-programme')
      .map((o) => o.identity.nativePerformanceId)
      .sort(),
  ).toEqual([
    '4o5wvdeqvojixn4',
    'h121snolgv684ji',
    'p858vjvye79vewl',
    'qreb5goudypnj4p',
    'ylby4nhhd4ugknn',
  ]);
  const privat = second.master!.sourceOccurrences.find(
      (o) => o.identity.sourceId === 'source:privatclub-programme',
    )!,
    event = second.master!.occurrences.find((o) => o.sourceOccurrenceIds.includes(privat.id))!,
    publicEvent = snapshot.events.find((o) => o.id === event.id)!;
  expect(publicEvent.locationIds).toEqual(['location:privatclub']);
  expect(
    publicEvent.sourceLinks.some((l) => l.url.startsWith('https://privatclub-berlin.de/')),
  ).toBe(true);
  expect(f.model).not.toHaveBeenCalled();
  const oldPaths = {
    masterPath: join(f.directory, 'historical/master.json'),
    reportDirectory: join(f.directory, 'historical/runs'),
    captureDirectory: join(f.directory, 'historical/captures'),
    ledgerDirectory: join(f.directory, 'historical/ledgers'),
  };
  const ten = await tenProviderFixture(f.services.clock());
  const historical = await collect(
    {},
    { ...f.services, registry: ten.services.registry, paths: oldPaths },
  );
  expect(historical.summary.accepted).toBe(10);
  const before = await readFile(oldPaths.masterPath);
  runtime.mockClear();
  f.fetch.mockClear();
  const refused = await collect(request, { ...services, paths: oldPaths });
  expect(refused.exitCode).toBe(1);
  expect(refused.committed).toBe(false);
  expect(refused.commitOutcome).toBe('not-attempted');
  expect(runtime).not.toHaveBeenCalled();
  expect(f.fetch).not.toHaveBeenCalled();
  expect(await readFile(oldPaths.masterPath)).toEqual(before);
  if (process.env.BLE249_EVIDENCE_ROOT) {
    const out = process.env.BLE249_EVIDENCE_ROOT;
    await mkdir(out, { recursive: false });
    await cp(f.directory, join(out, 'synthetic-state'), { recursive: true });
    await writeFile(
      join(out, 'summary.json'),
      JSON.stringify(
        {
          kind: 'actual-defaultServices-fifteen-real-adapter-synthetic-integration',
          referenceTime: services.clock(),
          accepted: 15,
          providerIds: expected,
          sourceIds: expectedSources,
          adapterIds: expected,
          sourceOccurrences: second.master!.sourceOccurrences.length,
          canonicalOccurrences: 110,
          publicEvents: 100,
          classificationPending: 108,
          sourceCanonicalIdentityFactsStable: true,
          historicalTenRefusedBeforeRuntimeAndHTTP: true,
          historicalMasterBytesPreserved: true,
          modelCalls: 0,
          networkCalls: 0,
          productionStateTouched: false,
          limits:
            'Synthetic source-derived complete envelopes; not current hosted/native/full-programme health, paid quality or production rollout proof.',
        },
        null,
        2,
      ) + '\n',
    );
  }
}, 90000);
