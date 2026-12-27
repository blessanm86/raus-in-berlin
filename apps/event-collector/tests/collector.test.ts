import { mkdtemp, readFile, readdir, rm, mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import {
  CollectionReportSchema,
  ProviderRegistrySchema,
  SourceOccurrenceIdSchema,
} from '@raus-in-berlin/events';
import { collect, type CollectServices, type ProviderRuntime } from '../src/collector/collect.js';
import {
  advanceUpcomingCountReference,
  recoverUpcomingCountReference,
  reviewBaseline,
} from '../src/collector/baseline-review.js';
import { readMaster, restoreMaster } from '../src/storage/recovery.js';
import { pruneMaster } from '../src/storage/retention.js';
import * as masterStorage from '../src/storage/master.js';
import { withMasterWriter } from '../src/storage/master.js';
import { DetailedReportSchema, writeDetailedReport } from '../src/collector/report.js';
import {
  SONNET_MODEL,
  SONNET_PROVIDER,
  SONNET_CONTRACT_DIGEST,
  SONNET_CLASSIFICATION_VERSION,
  classificationAcceptanceSettingsHash,
} from '../src/events/classification/sonnet.js';
import type { ModelSettings } from '../src/models/openrouter.js';
import { runCollectorCli } from '../src/cli/app.js';
import { LegacyBrokerError } from '../src/maintenance/legacy-provider-wire.js';
import { report as fixtureReport } from './fixtures/storage-domain.js';
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'collect-core-'));
  directories.push(directory);
  const registry = ProviderRegistrySchema.parse(fixtureReport.registry);
  let run = 0;
  let runtimeCount = 0;
  const clock = () => '2026-10-24T12:00:00Z';
  const services: CollectServices = {
    registry,
    clock,
    allocateRunId: () => `run:collect-${++run}`,
    paths: {
      masterPath: join(directory, 'master.json'),
      reportDirectory: join(directory, 'reports'),
      captureDirectory: join(directory, 'captures'),
      ledgerDirectory: join(directory, 'ledgers'),
    },
    createRuntime: () => {
      runtimeCount++;
      return { transport: { get: vi.fn() }, clock };
    },
    adapters: {},
  };
  const adapter = {
    definition: registry.providers[0]!,
    collect: vi.fn(
      async (
        { runId, scope }: Parameters<CollectServices['adapters'][string]['collect']>[0],
        runtime: ProviderRuntime,
      ) => {
        const report = CollectionReportSchema.parse(
          JSON.parse(JSON.stringify(fixtureReport).replaceAll('run:fixture', runId)),
        );
        report.startedAt = clock();
        report.finishedAt = clock();
        const provider = report.results[0]!;
        provider.startedAt = clock();
        provider.finishedAt = clock();
        provider.requestedScope = scope;
        for (const source of provider.sources) {
          source.startedAt = clock();
          source.finishedAt = clock();
          source.requestedScope = scope;
          for (const partition of source.partitions) partition.scope = scope;
          for (const observation of source.observations) {
            observation.facts.sourceLabels = [
              { field: 'category', value: 'Concert' },
              { field: 'genre', value: 'Rock' },
            ];
            observation.lastSeenAt = runtime.clock();
            observation.lastConfirmedAt = observation.lastSeenAt;
          }
        }
        return provider;
      },
    ),
  };
  services.adapters = { [adapter.definition.id]: adapter };
  return { directory, services, adapter, runtimeCount: () => runtimeCount };
}
it('commits initial complete master at storage revision 1 with grounded classification history, and retained full report', async () => {
  const f = await fixture();
  const result = await collect({}, f.services);
  expect(result.diagnostics).toEqual([]);
  expect(result.exitCode).toBe(0);
  expect(result.committed).toBe(true);
  expect(result.master?.revision).toBe(1);
  expect(result.master?.occurrences[0]?.classification?.ruleTags.musicGenres[0]?.id).toBe('rock');
  expect(
    result.master?.revisions.some((r) => r.changes.some((c) => c.field === 'classification')),
  ).toBe(true);
  const detailed = JSON.parse(await readFile(result.reportPath!, 'utf8'));
  expect(detailed.collection.results[0].sources[0].observations).toHaveLength(1);
  const again = await collect({}, f.services);
  expect(again.exitCode).toBe(0);
  expect(again.master?.revision).toBe(2);
  expect(again.master?.revisions).toEqual(result.master?.revisions);
  expect(
    f.adapter.collect.mock.calls[1]?.[1].previousSources?.get('source:programme')?.observations,
  ).toHaveLength(1);
  expect(f.runtimeCount()).toBe(2);
});
it.each([false, true])(
  'accepts a fallback-to-native alias upgrade only with the same show time (changed=%s)',
  async (changed) => {
    const f = await fixture();
    const original = f.adapter.collect.getMockImplementation()!;
    f.adapter.collect.mockImplementation(async (request, runtime) => {
      const result = await original(request, runtime);
      const observation = result.sources[0]!.observations[0]!;
      const priorKey = 'fallback:programme-listing';
      const aliases = ['fallback:canonical-detail'];
      observation.identity = {
        ...observation.identity,
        occurrenceKey: priorKey,
        keyStrength: 'fallback',
        nativePerformanceId: null,
        aliases,
      };
      const upgrade = request.runId === 'run:collect-2';
      observation.facts.schedule.show = {
        ...observation.facts.schedule.show!,
        localTime: upgrade && changed ? '21:30' : '19:30',
        resolution: 'unresolved',
      };
      if (upgrade) {
        observation.id = SourceOccurrenceIdSchema.parse('observation:native-listing');
        observation.identity = {
          ...observation.identity,
          occurrenceKey: 'native:live-42',
          keyStrength: 'native_performance_id',
          nativePerformanceId: 'live-42',
          aliases: [...aliases, priorKey],
        };
      }
      return result;
    });

    const first = await collect({}, f.services);
    expect(first.exitCode).toBe(0);
    const prior = first.master!.sourceOccurrences[0]!;
    const next = await collect({}, f.services);
    const detailed = DetailedReportSchema.parse(
      JSON.parse(await readFile(next.reportPath!, 'utf8')),
    );
    expect(next.master?.occurrences.map((o) => o.id)).toEqual([first.master!.occurrences[0]!.id]);
    if (changed) {
      expect(next.exitCode).toBe(2);
      expect(detailed.rejectedCandidates).toMatchObject([
        { observation: { identity: { occurrenceKey: 'native:live-42' } } },
      ]);
      expect(next.master?.sourceOccurrences).toEqual([prior]);
    } else {
      expect(next.exitCode).toBe(0);
      expect(detailed.rejectedCandidates).toEqual([]);
      expect(next.master?.sourceOccurrences).toMatchObject([
        {
          id: prior.id,
          firstSeenAt: prior.firstSeenAt,
          lastConfirmedRunId: next.runId,
          identity: {
            occurrenceKey: 'native:live-42',
            aliases: ['fallback:canonical-detail', 'fallback:programme-listing'],
          },
        },
      ]);
    }
  },
);
it('quarantines only the venue that reuses another venue’s observation ID', async () => {
  const f = await fixture();
  const otherRegistry = ProviderRegistrySchema.parse(
    JSON.parse(
      JSON.stringify(f.services.registry).replace(
        /((?:venue|location|source|provider):[\w-]+)/g,
        '$1-other',
      ),
    ),
  );
  const registry = f.services.registry;
  registry.venues.push(...otherRegistry.venues);
  registry.locations.push(...otherRegistry.locations);
  registry.sources.push(...otherRegistry.sources);
  registry.providers.push(...otherRegistry.providers);
  const definition = otherRegistry.providers[0]!;
  const original = f.adapter.collect.getMockImplementation()!;
  f.services.adapters = {
    ...f.services.adapters,
    [definition.id]: {
      definition,
      async collect(request, runtime) {
        const result = await original(request, runtime);
        // Change the source namespace and the title; leave the raw observation ID colliding.
        return JSON.parse(
          JSON.stringify(result)
            .replace(/((?:location|source|provider):[\w-]+)/g, '$1-other')
            .replace('Mixed programme', 'Other programme'),
        );
      },
    },
  };
  const result = await collect({}, f.services);
  expect(result.commitOutcome).toBe('committed');
  expect(result.collection?.results).toMatchObject([
    { providerId: 'provider:fixture', disposition: 'accepted' },
    {
      providerId: 'provider:fixture-other',
      disposition: 'quarantined',
      reasons: [{ code: 'provider-reconciliation-rejected' }],
    },
  ]);
  expect(result.master?.occurrences.map((event) => event.facts.title)).toEqual(['Mixed programme']);
  expect(JSON.parse(await readFile(result.reportPath!, 'utf8')).rejectedCandidates).toMatchObject([
    { providerId: 'provider:fixture-other', observation: { facts: { title: 'Other programme' } } },
  ]);
});
it('holds writer ownership throughout provider fetching', async () => {
  const f = await fixture();
  const original = f.adapter.collect.getMockImplementation()!;
  f.adapter.collect.mockImplementation(async (request, runtime) => {
    await expect(withMasterWriter(f.services.paths.masterPath, async () => {})).rejects.toThrow();
    return original(request, runtime);
  });
  expect((await collect({}, f.services)).exitCode).toBe(0);
});
it('dry-run fetches without master/report/cache/ledger/lock writes or a model call, on nonexistent or existing state', async () => {
  const f = await fixture();
  const first = await collect({ dryRun: true }, f.services);
  expect(first.committed).toBe(false);
  expect(first.reportPath).toBeNull();
  expect(await readdir(f.directory)).toEqual([]);
  await collect({}, f.services);
  const before = await readFile(f.services.paths.masterPath);
  const files = await readdir(f.directory);
  expect((await collect({ dryRun: true }, f.services)).exitCode).toBe(0);
  expect(await readFile(f.services.paths.masterPath)).toEqual(before);
  expect(await readdir(f.directory)).toEqual(files);
});
it('fails input before runtime, and returns empty-registry partial without creating artifacts', async () => {
  const f = await fixture();
  expect((await collect({ from: 'bad' }, f.services)).exitCode).toBe(1);
  expect(f.runtimeCount()).toBe(0);
  expect(await readdir(f.directory)).toEqual([]);
  f.services.registry = ProviderRegistrySchema.parse({
    schemaVersion: 1,
    venues: [],
    locations: [],
    sources: [],
    providers: [],
  });
  expect((await collect({}, f.services)).exitCode).toBe(2);
  expect(await readdir(f.directory)).toEqual([]);
});
it('reports only readable additive master metadata as a typed writer refusal before source I/O', async () => {
  const f = await fixture();
  const { master } = await collect({}, f.services);
  expect(master).not.toBeNull();
  for (const [patch, code] of [
    [{}, 'master-unknown-metadata'],
    [{ schemaVersion: 2 }, 'input-configuration-or-storage-failure'],
    [{ revision: 'invalid' }, 'input-configuration-or-storage-failure'],
    [
      {
        upcomingCountReferences: [
          {
            providerId: 'provider:missing',
            sourceId: 'source:missing',
            runId: 'run:missing',
            counts: 1,
          },
        ],
      },
      'input-configuration-or-storage-failure',
    ],
  ] as const) {
    const bytes = JSON.stringify({ ...master, ...patch, privateKey: 'privateValue' });
    await writeFile(f.services.paths.masterPath, bytes);
    const result = await collect({}, f.services);
    expect(result).toMatchObject({
      exitCode: 1,
      committed: false,
      reportPath: null,
      diagnostics: [{ code }],
    });
    expect(JSON.stringify(result)).not.toMatch(/privateKey|privateValue/);
    expect(await readFile(f.services.paths.masterPath, 'utf8')).toBe(bytes);
  }
  expect(f.runtimeCount()).toBe(1); // Only the initial control run fetched.
});
it('rejects overlapping state destinations including a symlink alias before runtime/fetch', async () => {
  const f = await fixture();
  f.services.paths.reportDirectory = f.directory;
  expect((await collect({}, f.services)).exitCode).toBe(1);
  expect(f.runtimeCount()).toBe(0);
  await mkdir(join(f.directory, 'real'));
  await symlink(join(f.directory, 'real'), join(f.directory, 'alias'));
  f.services.paths.masterPath = join(f.directory, 'real', 'master.json');
  f.services.paths.reportDirectory = join(f.directory, 'alias');
  expect((await collect({}, f.services)).exitCode).toBe(1);
  expect(f.runtimeCount()).toBe(0);
});
it('reports supplementary failure as exit 1 while preserving the committed authoritative master', async () => {
  const f = await fixture();
  f.services.writeReport = async () => {
    throw new Error('disk unavailable');
  };
  const result = await collect({}, f.services);
  expect(result.exitCode).toBe(1);
  expect(result.committed).toBe(true);
  expect((await readMaster(f.services.paths.masterPath)).master?.runs[0]?.runId).toBe(result.runId);
  expect(result.diagnostics).toContainEqual({
    code: 'supplementary-report-failed-master-committed',
  });
  const next = await collect({}, f.services);
  expect(next.exitCode).toBe(1);
  expect(next.summary.rejected).toBe(1);
  expect(next.diagnostics).toContainEqual({
    code: 'source-baseline-unavailable',
    providerId: 'provider:fixture',
  });
});
it('retains accepted previous facts when provider output is malformed and keeps valid rejected candidates separately', async () => {
  const f = await fixture();
  const initial = await collect({}, f.services);
  const original = f.adapter.collect.getMockImplementation()!;
  f.adapter.collect.mockImplementation(async (r, s) => {
    const p = await original(r, s);
    return { ...p, extra: 'invalid' };
  });
  const result = await collect({}, f.services);
  expect(result.exitCode).toBe(2);
  expect(result.summary.rejected).toBe(1);
  expect(result.master?.occurrences[0]?.facts).toEqual(initial.master?.occurrences[0]?.facts);
  expect(JSON.parse(await readFile(result.reportPath!, 'utf8')).rejectedCandidates).toHaveLength(1);
});
it('bounds observer failures and never emits exception text', async () => {
  const f = await fixture();
  f.services.onEvent = async () => {
    throw new Error('private credential');
  };
  const result = await collect({}, f.services);
  expect(result.exitCode).toBe(0);
  expect(result.diagnostics.some((d) => d.code === 'observer-failed')).toBe(true);
  expect(JSON.stringify(result)).not.toContain('private credential');
});
it('commits a full report exactly once under concurrent no-clobber writers', async () => {
  const f = await fixture();
  const result = await collect({}, f.services);
  const full = JSON.parse(await readFile(result.reportPath!, 'utf8'));
  const collection = full.collection;
  const target = join(f.directory, 'concurrent');
  const values = await Promise.allSettled([
    writeDetailedReport(target, collection.runId, full),
    writeDetailedReport(target, collection.runId, full),
  ]);
  expect(values.filter((v) => v.status === 'fulfilled')).toHaveLength(1);
  expect((await readdir(target)).filter((n) => n.endsWith('.tmp'))).toEqual([]);
});
it('official Stricli handles help/options and validates dates before creating services, without leaking parse arguments', async () => {
  const f = await fixture();
  const out: string[] = [];
  const err: string[] = [];
  const factory = vi.fn(async () => f.services);
  const dependencies = {
    createServices: factory,
    io: {
      stdout: (s: string) => {
        out.push(s);
      },
      stderr: (s: string) => {
        err.push(s);
      },
    },
  };
  expect(await runCollectorCli(['--help'], dependencies)).toBe(0);
  expect(out.join('')).toContain('collect');
  expect(factory).not.toHaveBeenCalled();
  expect(await runCollectorCli(['collect', '--from', 'invalid-secret'], dependencies)).toBe(1);
  expect(factory).not.toHaveBeenCalled();
  expect(err.join('')).not.toContain('invalid-secret');
  expect(
    await runCollectorCli(
      [
        'collect',
        '--venue',
        'fixture',
        '--venue',
        'fixture',
        '--from',
        '2026-10-25',
        '--to',
        '2026-10-25',
        '--dry-run',
      ],
      dependencies,
    ),
  ).toBe(0);
  expect(f.adapter.collect.mock.calls[0]?.[0].scope.kind).toBe('date-bounded');
  expect(await readdir(f.directory)).toEqual([]);
});

it('accepts availability loss immediately without freezing the upcoming count baseline', async () => {
  const f = await fixture();
  let now = '2026-10-23T21:59:00Z';
  f.services.clock = () => now;
  let availability: 'sold_out' | 'unknown' = 'sold_out';
  const original = f.adapter.collect.getMockImplementation()!;
  f.adapter.collect.mockImplementation(async (request, runtime) => {
    const p = await original(request, runtime);
    const s = p.sources[0]!;
    const soon = s.observations[0]!;
    soon.facts.schedule.show!.localDate = '2026-10-27';
    const later = structuredClone(soon);
    later.id = 'observation:performance-43' as typeof later.id;
    later.identity.occurrenceKey = 'performance-43';
    later.identity.nativePerformanceId = '43';
    later.identity.aliases = [];
    later.eventUrl = 'https://example.invalid/events/43';
    later.ticketUrls = [];
    later.facts.title = 'Later concert';
    later.facts.schedule.show!.localDate = '2026-11-05';
    const scope = request.scope;
    s.observations = [soon, later].filter(
      (o) => scope.kind !== 'date-bounded' || o.facts.schedule.show!.localDate >= scope.from!,
    );
    for (const o of s.observations) o.facts.availability = availability;
    s.partitions[0]!.recordCount = s.observations.length;
    s.partitions[0]!.publishedDateExtrema = {
      from: s.observations[0]!.facts.schedule.show!.localDate,
      to: '2026-11-05',
    };
    return p;
  });
  const first = await collect({}, f.services);
  expect(first.summary.accepted).toBe(1);
  const scalar = { ...first.master!.upcomingCountReferences![0]!, counts: 1 };
  await withMasterWriter(f.services.paths.masterPath, async (writer) => {
    const loaded = await writer.load();
    await writer.replace(loaded, {
      ...loaded.master!,
      revision: loaded.master!.revision + 1,
      upcomingCountReferences: [scalar],
    });
  });
  now = '2026-10-23T22:01:00Z';
  availability = 'unknown';
  const next = await collect({}, f.services);
  const current = next.collection!.results[0]!;
  expect(next.summary.accepted).toBe(1);
  expect(current.reasons).toEqual([]);
  expect(current.requestedScope).toEqual({ kind: 'date-bounded', from: '2026-10-24', to: null });
  expect(current.sources[0]!.observations.map((o) => o.facts.schedule.show!.localDate)).toEqual([
    '2026-10-27',
    '2026-11-05',
  ]);
  expect(current.sources[0]!.diagnostics).toContainEqual({
    code: 'baseline-review-optional-field-loss',
    message: 'Optional field losses: availability',
    evidence: [],
  });
  expect(next.master?.sourceOccurrences.map((o) => o.facts.availability)).toEqual([
    'unknown',
    'unknown',
  ]);
  expect(next.master!.upcomingCountReferences).toEqual([
    {
      ...scalar,
      runId: next.runId,
      counts: [
        ['2026-10-27', 1],
        ['2026-11-05', 1],
      ],
    },
  ]);
  now = '2026-10-30T23:01:00Z';
  const clean = await collect({}, f.services);
  expect(clean.collection?.results[0]?.sources[0]?.diagnostics).toEqual([]);
  expect(clean.master!.upcomingCountReferences).toEqual([
    { ...scalar, runId: clean.runId, counts: [['2026-11-05', 1]] },
  ]);
});

it('counts a continuous occurrence once through its final Berlin day', async () => {
  const f = await fixture();
  let now = '2026-10-25T22:59:00Z';
  f.services.clock = () => now;
  const original = f.adapter.collect.getMockImplementation()!;
  f.adapter.collect.mockImplementation(async (request, runtime) => {
    const result = await original(request, runtime);
    const source = result.sources[0]!;
    const { schedule } = source.observations[0]!.facts;
    schedule.show!.localDate = '2026-10-24';
    schedule.end = { ...schedule.show!, localDate: '2026-10-26' };
    source.partitions[0]!.publishedDateExtrema = { from: '2026-10-24', to: '2026-10-24' };
    return result;
  });
  const first = await collect({}, f.services);
  expect(first.master!.upcomingCountReferences![0]?.counts).toEqual([['2026-10-26', 1]]);
  now = '2026-10-25T23:01:00Z';
  const lastDay = await collect({}, f.services);
  expect(lastDay.summary.accepted).toBe(1);
  expect(lastDay.master!.upcomingCountReferences![0]?.counts).toEqual([['2026-10-26', 1]]);
});

it('does not let an adapter attest to an approval instead of matching the exact fingerprint', async () => {
  const f = await fixture();
  expect((await collect({}, f.services)).committed).toBe(true);
  const approval = {
    providerId: 'provider:fixture',
    fingerprint: 'a'.repeat(64),
    note: 'Synthetic review note',
  };
  const original = f.adapter.collect.getMockImplementation()!;
  f.adapter.collect.mockImplementation(async (request, runtime) => {
    const result = await original(request, runtime);
    result.sources[0]!.diagnostics.push({
      code: 'baseline-review-manually-accepted',
      message: approval.note,
      evidence: [],
    });
    return result;
  });
  const before = await readFile(f.services.paths.masterPath);
  const result = await collect(
    { venueIds: ['venue:fixture'], baselineApproval: approval },
    f.services,
  );
  expect(result.diagnostics).toContainEqual({
    code: 'baseline-approval-not-applied',
    providerId: 'provider:fixture',
  });
  expect(result.committed).toBe(false);
  expect(await readFile(f.services.paths.masterPath)).toEqual(before);
});

it.each([
  { retained: 2, mixed: false, autoAccept: false },
  { retained: 3, mixed: false, autoAccept: true },
  { retained: 6, mixed: true, autoAccept: true },
])(
  'reviews count drift retaining $retained of 10 upcoming rows (description loss: $mixed)',
  async ({ retained, mixed, autoAccept }) => {
    const f = await fixture();
    const original = f.adapter.collect.getMockImplementation()!;
    let now = '2026-10-24T12:00:00Z';
    f.services.clock = () => now;
    let drop = false;
    f.adapter.collect.mockImplementation(async (request, runtime) => {
      const p = await original(request, runtime);
      const s = p.sources[0]!;
      const seed = s.observations[0]!;
      const rows = Array.from({ length: 11 }, (_, i) => {
        const row = structuredClone(seed);
        row.id = `observation:row-${i}` as typeof row.id;
        row.identity.occurrenceKey = `row-${i}`;
        row.identity.nativePerformanceId = `row-${i}`;
        row.identity.aliases = [];
        row.eventUrl = `https://example.invalid/events/${i}`;
        row.ticketUrls = [];
        row.facts.title = `Event ${i}`;
        row.facts.description = mixed && drop ? null : `Description ${i}`;
        row.facts.schedule.show!.localDate = i === 0 ? '2026-10-24' : '2026-10-25';
        return row;
      });
      s.observations = drop ? rows.slice(1, retained + 1) : rows;
      const partition = s.partitions[0]!;
      partition.recordCount = s.observations.length;
      partition.publishedDateExtrema = {
        from: drop ? '2026-10-25' : '2026-10-24',
        to: '2026-10-25',
      };
      return p;
    });
    const initial = await collect({}, f.services);
    expect(initial.summary.accepted).toBe(1);
    expect(initial.collection!.results[0]!.sources[0]!.observations).toHaveLength(11);
    now = '2026-10-25T12:00:00Z';
    drop = true;
    const first = (await collect({}, f.services)).collection!.results[0]!;
    expect(first.requestedScope).toEqual({ kind: 'date-bounded', from: '2026-10-25', to: null });
    expect(first.reasons.map((d) => d.code)).toEqual(['baseline-review', 'count-drop-review']);
    const repeated = await collect({}, f.services);
    expect(repeated.summary.accepted).toBe(autoAccept ? 1 : 0);
    const result = repeated.collection!.results[0]!;
    if (autoAccept) {
      expect(result.sources[0]!.diagnostics.map((d) => d.code)).toContain(
        'baseline-review-auto-accepted',
      );
    } else {
      expect(result.reasons).toEqual(first.reasons);
      if (!mixed) {
        const missing = 'observation:row-10';
        expect(repeated.master?.sourceOccurrences.find((o) => o.id === missing)?.facts.title).toBe(
          'Event 10',
        );
        const manual = await collect(
          {
            venueIds: ['venue:fixture'],
            baselineApproval: {
              providerId: 'provider:fixture',
              fingerprint: first.reasons[0]!.message,
              note: 'Verified the source',
            },
          },
          f.services,
        );
        expect(manual.summary.accepted).toBe(1);
        expect(manual.collection!.results[0]!.sources[0]!.diagnostics.map((d) => d.code)).toContain(
          'baseline-review-manually-accepted',
        );
      }
    }
  },
);

async function countFixture(elapsed = 0, later = '2026-11-05', date = (_index: number) => later) {
  const f = await fixture();
  const original = f.adapter.collect.getMockImplementation()!;
  let now = '2026-10-25T22:59:00Z';
  f.services.clock = () => now;
  let count = 60;
  f.adapter.collect.mockImplementation(async (request, runtime) => {
    const p = await original(request, runtime);
    const s = p.sources[0]!;
    s.adapterVersion = f.services.registry.sources[0]!.adapterVersion;
    const seed = s.observations[0]!;
    s.observations = Array.from({ length: count }, (_, i) => {
      const row = structuredClone(seed);
      row.id = `observation:row-${i}` as typeof row.id;
      row.identity.occurrenceKey = `row-${i}`;
      row.identity.nativePerformanceId = `row-${i}`;
      row.identity.aliases = [];
      row.eventUrl = `https://example.invalid/events/${i}`;
      row.ticketUrls = [];
      row.facts.title = `Event ${i}`;
      row.facts.schedule.show!.localDate = i >= 40 - elapsed && i < 40 ? '2026-10-25' : date(i);
      return row;
    });
    s.partitions[0]!.recordCount = count;
    s.partitions[0]!.publishedDateExtrema = {
      from: count >= 40 && elapsed ? '2026-10-25' : date(0),
      to: date(count - 1),
    };
    return p;
  });
  return {
    ...f,
    count: (n: number) => {
      count = n;
    },
    at: (instant: string) => {
      now = instant;
    },
  };
}

it.each([
  { comparator: 'stable', raw: 60, upcoming: 30, held: false },
  { comparator: 'rising', raw: 75, upcoming: 45, held: false },
  { comparator: 'material drop', raw: 50, upcoming: 20, held: true },
  { comparator: 'different window', raw: 75, upcoming: 45, held: true },
  { comparator: 'missing report', raw: 75, upcoming: 45, held: true },
  { comparator: 'mismatched report', raw: 75, upcoming: 45, held: true },
  { comparator: 'auto-accepted drop', raw: 60, upcoming: 30, held: true },
])(
  'reviews an undated scalar against the last accepted programme: $comparator',
  async ({ comparator, raw, upcoming, held }) => {
    // Like Heimathafen, this source includes past observations even in upcoming runs.
    // Thirty of the prior 60 rows elapsed at midnight. The real comparison is 30→upcoming,
    // not the unwindowed prior 60 or the older scalar's 160→upcoming.
    const f = await countFixture(30);
    if (comparator === 'auto-accepted drop') {
      f.count(110);
      expect((await collect({}, f.services)).summary.accepted).toBe(1);
      f.count(60);
      expect((await collect({}, f.services)).summary.rejected).toBe(1);
    }
    const first = await collect({}, f.services);
    expect(first.summary.accepted).toBe(1);
    if (comparator === 'auto-accepted drop')
      expect(first.collection!.results[0]!.sources[0]!.diagnostics.map((d) => d.code)).toContain(
        'baseline-review-auto-accepted',
      );
    if (comparator === 'different window') {
      const bounded = await collect({ from: '2026-10-25', to: '2026-11-05' }, f.services);
      expect(bounded.summary.accepted).toBe(1);
    }

    const unverifiable = comparator === 'missing report' || comparator === 'mismatched report';
    if (unverifiable) {
      // A version change lets the normal adapter run without an old same-version field
      // baseline, so these cases exercise the shared count gate, not that earlier guard.
      f.services.registry = ProviderRegistrySchema.parse({
        ...f.services.registry,
        sources: f.services.registry.sources.map((s) => ({ ...s, adapterVersion: '2' })),
      });
      if (comparator === 'missing report') await rm(first.reportPath!);
      else {
        const report = JSON.parse(await readFile(first.reportPath!, 'utf8'));
        report.collection.finishedAt = '2026-10-25T22:59:30Z';
        await writeFile(first.reportPath!, JSON.stringify(report));
      }
    }
    await withMasterWriter(f.services.paths.masterPath, async (writer) => {
      const loaded = await writer.load();
      await writer.replace(loaded, {
        ...loaded.master!,
        revision: loaded.master!.revision + 1,
        registry: f.services.registry,
        upcomingCountReferences: [
          {
            ...loaded.master!.upcomingCountReferences![0]!,
            runId: 'run:legacy-count',
            counts: 160,
          },
        ],
      });
    });

    f.at('2026-10-25T23:01:00Z');
    f.count(raw);
    const after = await collect({}, f.services);
    const result = after.collection!.results[0]!;
    expect(result.requestedScope).toEqual({ kind: 'date-bounded', from: '2026-10-26', to: null });
    expect(result.sources[0]!.status).toBe('success');
    expect(
      result.sources[0]!.observations.filter(
        (o) => o.facts.schedule.show!.localDate >= '2026-10-26',
      ),
    ).toHaveLength(upcoming);
    expect(result.reasons.map((d) => d.code)).toEqual(
      held ? ['baseline-review', 'count-drop-review'] : [],
    );
    expect(after.summary.accepted).toBe(held ? 0 : 1);
  },
);

it.each([
  { before: 9, after: 3, pending: true },
  { before: 4, after: 3, pending: false },
  { before: 3, after: 1, pending: false },
  { before: 11, after: 8, pending: false },
  { before: 10, after: 7, pending: true },
])(
  'checks the material loss boundary ($before→$after, review: $pending)',
  async ({ before, after, pending }) => {
    const f = await countFixture();
    f.count(before);
    expect((await collect({}, f.services)).summary.accepted).toBe(1);
    f.count(after);
    const first = await collect({}, f.services);
    expect(first.collection!.results[0]!.reasons.map((d) => d.code)).toEqual(
      pending ? ['baseline-review', 'count-drop-review'] : [],
    );
    expect(first.summary.accepted).toBe(pending ? 0 : 1);
    if (pending) {
      const repeat = await collect({}, f.services);
      expect(repeat.collection!.results[0]!.sources[0]!.diagnostics.map((d) => d.code)).toContain(
        'baseline-review-auto-accepted',
      );
    }
  },
);

it('compares small counts only within a compatible explicit date scope', async () => {
  const f = await countFixture();
  const bounds = { from: '2026-11-01', to: '2026-11-05' };
  f.count(9);
  expect((await collect({}, f.services)).summary.accepted).toBe(1);
  f.count(3);
  expect((await collect(bounds, f.services)).summary.accepted).toBe(1);
  f.count(9);
  expect((await collect(bounds, f.services)).summary.accepted).toBe(1);
  f.count(2);
  const pending = await collect(bounds, f.services);
  expect(pending.collection!.results[0]!.reasons.map((d) => d.code)).toEqual([
    'baseline-review',
    'count-drop-review',
  ]);
  expect((await collect(bounds, f.services)).summary.accepted).toBe(0);
});

it('does not auto-accept a material drop against a numeric reference even with full prior detail', async () => {
  const f = await countFixture();
  f.count(9);
  const initial = await collect({}, f.services);
  expect(initial.summary.accepted).toBe(1);
  await withMasterWriter(f.services.paths.masterPath, async (writer) => {
    const loaded = await writer.load();
    await writer.replace(loaded, {
      ...loaded.master!,
      revision: loaded.master!.revision + 1,
      upcomingCountReferences: [{ ...loaded.master!.upcomingCountReferences![0]!, counts: 9 }],
    });
  });
  // Above the 30%-retained floor: only the scalar's unknown distribution blocks the repeat.
  f.count(3);
  for (let i = 0; i < 2; i++) {
    const result = await collect({}, f.services);
    const provider = result.collection!.results[0]!;
    expect(provider.reasons.map((d) => d.code)).toEqual(['baseline-review', 'count-drop-review']);
    expect(provider.sources[0]!.diagnostics.map((d) => d.code)).not.toContain(
      'baseline-review-repeat-match',
    );
    expect(result.master!.upcomingCountReferences![0]).toMatchObject({
      runId: initial.runId,
      counts: 9,
    });
  }
});

it.each([9, 10])(
  'upgrades a scalar 9 only on complete upcoming evidence of $0, then ages by Berlin date',
  async (total) => {
    const f = await countFixture(0, '2026-11-05', (i) =>
      i < total - 2 ? '2026-10-25' : '2026-11-05',
    );
    const { masterPath } = f.services.paths;
    const run = (request = {}) => collect(request, f.services);
    f.count(total);
    const initial = await run();
    expect(initial.summary.accepted).toBe(1);
    const scalar = { ...initial.master!.upcomingCountReferences![0]!, counts: 9 };
    await withMasterWriter(masterPath, async (writer) => {
      const loaded = await writer.load();
      await writer.replace(loaded, {
        ...loaded.master!,
        revision: loaded.master!.revision + 1,
        upcomingCountReferences: [scalar],
      });
    });

    f.count(8);
    const lower = await run();
    expect(lower.summary.accepted).toBe(1);
    expect(lower.master!.upcomingCountReferences).toEqual([scalar]);
    f.count(total);
    const otherScope = await run({ allPublished: true });
    expect(otherScope.summary.accepted).toBe(1);
    expect(otherScope.master!.upcomingCountReferences).toEqual([scalar]);

    const complete = f.adapter.collect.getMockImplementation()!;
    f.adapter.collect.mockImplementationOnce(async (request, runtime) => {
      const provider = await complete(request, runtime);
      const source = provider.sources[0]!;
      source.status = 'partial';
      source.scopeComplete = false;
      source.partitions[0]!.complete = false;
      source.diagnostics = [{ code: 'request-cap', message: 'request-cap', evidence: [] }];
      return {
        ...provider,
        disposition: 'quarantined',
        health: 'degraded',
        acceptedPartitions: [],
        reasons: source.diagnostics,
      };
    });
    const incomplete = await run();
    expect(incomplete.collection!.results[0]!.reasons.map((d) => d.code)).toEqual(['request-cap']);
    expect(incomplete.master!.upcomingCountReferences).toEqual([scalar]);

    const upgraded = await run();
    expect(upgraded.commitOutcome).toBe('committed');
    const dated = {
      ...scalar,
      runId: upgraded.runId,
      counts: [
        ['2026-10-25', total - 2],
        ['2026-11-05', 2],
      ],
    };
    expect((await readMaster(masterPath)).master!.upcomingCountReferences).toEqual([dated]);

    f.count(total - 1);
    const smaller = await run();
    expect(smaller.summary.accepted).toBe(1);
    expect(smaller.master!.upcomingCountReferences).toEqual([dated]);

    // Two rows would be below the original scalar's 30% floor. The earlier
    // dated rows are no longer in scope after midnight in Berlin.
    f.at('2026-10-25T23:01:00Z');
    f.count(total);
    f.adapter.collect.mockImplementationOnce(async (request, runtime) => {
      const provider = await complete(request, runtime);
      const source = provider.sources[0]!;
      source.observations = source.observations.filter(
        (o) => o.facts.schedule.show!.localDate === '2026-11-05',
      );
      source.partitions[0]!.recordCount = 2;
      source.partitions[0]!.publishedDateExtrema.from = '2026-11-05';
      return provider;
    });
    const aged = await run();
    expect(aged.summary.accepted).toBe(1);
    expect(aged.master!.upcomingCountReferences).toEqual([
      { ...scalar, runId: aged.runId, counts: [['2026-11-05', 2]] },
    ]);
  },
);

it('commits a numeric reference for 4097 dates without changing the other source reference', async () => {
  const day = (index: number) =>
    new Date(Date.UTC(2026, 10, 5 + Math.min(index, 4096))).toISOString().slice(0, 10);
  const f = await countFixture(0, day(0), day);
  const registry = f.services.registry;
  const second = { ...registry.sources[0]!, id: 'source:second-programme' };
  const definition = {
    ...f.adapter.definition,
    sourceIds: [...f.adapter.definition.sourceIds, second.id],
  };
  f.services.registry = ProviderRegistrySchema.parse({
    ...registry,
    sources: [...registry.sources, second],
    providers: [definition],
  });
  f.adapter.definition = f.services.registry.providers[0]!;
  const original = f.adapter.collect.getMockImplementation()!;
  f.adapter.collect.mockImplementation(async (request, runtime) => {
    const provider = await original(request, runtime);
    const main = provider.sources[0]!;
    const normal = structuredClone({ ...main, observations: main.observations.slice(0, 1) });
    const sibling: typeof normal = JSON.parse(
      JSON.stringify(normal)
        .replaceAll('source:programme', second.id)
        .replaceAll('row-0', 'sibling-0'),
    );
    sibling.observations[0]!.facts.title = 'Unrelated concert';
    sibling.observations[0]!.eventUrl = 'https://example.invalid/unrelated';
    sibling.partitions[0]!.recordCount = 1;
    sibling.partitions[0]!.publishedDateExtrema = { from: day(0), to: day(0) };
    provider.sources.push(sibling);
    provider.acceptedPartitions.push({
      sourceId: sibling.sourceId,
      partitionId: sibling.partitions[0]!.id,
    });
    return provider;
  });
  // One duplicate date after the overflow ensures a prefix count is not enough.
  f.count(4098);
  const result = await collect({}, f.services);
  expect(result.commitOutcome).toBe('committed');
  expect(result.summary.accepted).toBe(1);
  const checkpoint = (await readMaster(f.services.paths.masterPath)).master!;
  const references = checkpoint.upcomingCountReferences!;
  expect(references).toEqual([
    {
      providerId: 'provider:fixture',
      sourceId: 'source:programme',
      runId: result.runId,
      counts: 4098,
    },
    {
      providerId: 'provider:fixture',
      sourceId: 'source:second-programme',
      runId: result.runId,
      counts: [['2026-11-05', 1]],
    },
  ]);
  expect(checkpoint.sourceOccurrences).toHaveLength(4099);
  expect(
    checkpoint.sourceOccurrences.find((row) => row.id === 'observation:sibling-0')?.facts.title,
  ).toBe('Unrelated concert');
  const detailed = JSON.parse(await readFile(result.reportPath!, 'utf8'));
  expect(
    detailed.diagnostics.filter((d: { code: string }) => d.code === 'count-reference-date-limit'),
  ).toEqual([{ code: 'count-reference-date-limit', providerId: 'provider:fixture' }]);

  const provider = result.collection!.results[0]!;
  const source = provider.sources[0]!;
  const warn = vi.fn();
  const atCap = advanceUpcomingCountReference(
    provider.providerId,
    { ...source, observations: source.observations.slice(0, 4096) },
    '2026-10-25',
    undefined,
    false,
    warn,
  );
  const capDays = Array.from({ length: 4096 }, (_, i) => [day(i), 1]);
  expect(atCap.counts).toEqual(capDays);
  expect(warn).not.toHaveBeenCalled();
  expect(
    masterStorage.MasterSchema.safeParse({
      ...checkpoint,
      upcomingCountReferences: [atCap, references[1]],
    }).success,
  ).toBe(true);
  expect(
    masterStorage.MasterSchema.safeParse({
      ...checkpoint,
      upcomingCountReferences: [{ ...atCap, counts: [...capDays, [day(4096), 1]] }, references[1]],
    }).success,
  ).toBe(false);

  // The same upper bound must survive recovery from a legacy checkpoint's detailed report.
  const recovered = await recoverUpcomingCountReference(
    {
      runs: checkpoint.runs,
      readReport: async () => DetailedReportSchema.parse(detailed).collection,
    },
    provider.providerId,
    source.sourceId,
    '2026-10-25',
    warn,
  );
  expect(recovered).toEqual(references[0]);
  expect(warn).toHaveBeenCalledExactlyOnceWith('provider:fixture');
  const scalar = { ...references[0]!, counts: 4097 };
  expect(
    advanceUpcomingCountReference(provider.providerId, source, '2026-10-25', scalar, false, warn),
  ).toEqual(scalar);
}, 30_000);

it.each([
  { retained: 10, elapsed: 0, missingHistory: false, autoAccept: false },
  { retained: 12, elapsed: 0, missingHistory: false, autoAccept: true },
  { retained: 10, elapsed: 10, missingHistory: false, autoAccept: true },
  { retained: 10, elapsed: 10, missingHistory: true, autoAccept: false },
])(
  'reviews cumulative 40→20→$retained loss with $elapsed elapsed rows (missing legacy history: $missingHistory)',
  async ({ retained, elapsed, missingHistory, autoAccept }) => {
    const f = await countFixture(elapsed);
    // A larger accepted run in a different scope must not set the floor.
    expect((await collect({ allPublished: true }, f.services)).summary.accepted).toBe(1);
    f.count(40);
    const historical = await collect({}, f.services);
    expect(historical.summary.accepted).toBe(1);
    f.count(20);
    const pendingFirst = await collect({}, f.services);
    expect(pendingFirst.collection!.results[0]!.reasons.map((d) => d.code)).toEqual([
      'baseline-review',
      'count-drop-review',
    ]);
    const lastGood = await collect({}, f.services);
    expect(lastGood.summary.accepted, 'first 50% drop auto-accepts').toBe(1);
    expect(lastGood.collection!.results[0]!.sources[0]!.diagnostics.map((d) => d.code)).toContain(
      'baseline-review-auto-accepted',
    );

    f.at('2026-10-25T23:01:00Z');
    f.count(retained);
    const pending = (await collect({}, f.services)).collection!.results[0]!;
    expect(pending.requestedScope).toEqual({ kind: 'date-bounded', from: '2026-10-26', to: null });
    expect(pending.reasons.map((d) => d.code)).toEqual(['baseline-review', 'count-drop-review']);
    const hasRepeatKey = (p: typeof pending) =>
      p.sources[0]!.diagnostics.some((d) => d.code === 'baseline-review-repeat-match');
    expect(hasRepeatKey(pending)).toBe(autoAccept || missingHistory);
    if (missingHistory) {
      // Simulate an older checkpoint with the run summary but without the detailed evidence.
      const { masterPath } = f.services.paths;
      const master = (await readMaster(masterPath)).master!;
      delete master.upcomingCountReferences;
      await writeFile(masterPath, masterStorage.stableJson(master));
      await rm(historical.reportPath!);
    }
    const repeated = await collect({}, f.services);
    expect(repeated.summary.accepted, 'second drop must clear the historical upcoming floor').toBe(
      autoAccept ? 1 : 0,
    );
    if (!autoAccept) {
      expect(repeated.collection!.results[0]!.reasons).toEqual(pending.reasons);
      expect(hasRepeatKey(repeated.collection!.results[0]!)).toBe(false);
      const lastRow = (r: typeof repeated) =>
        r.master?.sourceOccurrences.find((o) => o.id === 'observation:row-19');
      expect(lastRow(repeated)).toMatchObject({
        facts: { title: 'Event 19' },
        lastConfirmedRunId: lastGood.runId,
      });
      const approval = {
        providerId: 'provider:fixture',
        fingerprint: pending.reasons[0]!.message,
        note: 'Verified the smaller programme',
      };
      const manual = await collect(
        { venueIds: ['venue:fixture'], baselineApproval: approval },
        f.services,
      );
      expect(manual.summary.accepted).toBe(1);
      expect(manual.collection!.results[0]!.sources[0]!.diagnostics).toContainEqual({
        code: 'baseline-review-manually-accepted',
        message: approval.note,
        evidence: [],
      });
    }
  },
);

it('keeps the weekly 40→20→10 floor after retention and checkpoint rollback', async () => {
  const f = await countFixture(0, '2026-12-05');
  const { masterPath } = f.services.paths;
  const run = () => collect({}, f.services);
  f.count(40);
  const week0 = await run();
  expect(week0.summary.accepted).toBe(1);
  f.at('2026-11-01T22:59:00Z');
  f.count(20);
  expect((await run()).summary.rejected).toBe(1);
  f.at('2026-11-08T22:59:00Z');
  const week2 = await run();
  expect(week2.collection!.results[0]!.sources[0]!.diagnostics.map((d) => d.code)).toContain(
    'baseline-review-auto-accepted',
  );

  f.at('2026-11-15T22:59:00Z');
  f.count(10);
  const week3 = await run();
  expect(week3.collection!.results[0]!.reasons.map((d) => d.code)).toEqual([
    'baseline-review',
    'count-drop-review',
  ]);
  // Use the real retention plan without preserving or reading the week-0 detail.
  const compact = pruneMaster(week3.master!, '2026-11-21T22:59:00Z');
  expect(compact.dependencies.requiredReportRunIds).not.toContain(week0.runId);
  await rm(week0.reportPath!);
  await writeFile(masterPath, masterStorage.stableJson(compact.master));
  const backup = await readMaster(masterPath);

  f.at('2026-11-22T22:59:00Z');
  const week4 = await run();
  expect(week4.collection!.results[0]!.reasons.map((d) => d.code)).toEqual([
    'baseline-review',
    'count-drop-review',
  ]);
  expect(week4.collection!.results[0]!.sources[0]!.diagnostics.map((d) => d.code)).not.toContain(
    'baseline-review-repeat-match',
  );
  expect(
    week4.master!.sourceOccurrences.find((o) => o.id === 'observation:row-19')?.lastConfirmedRunId,
  ).toBe(week2.runId);
  const approval = {
    providerId: 'provider:fixture',
    fingerprint: week4.collection!.results[0]!.reasons[0]!.message,
    note: 'Verified the smaller programme',
  };
  const manual = await collect(
    { venueIds: ['venue:fixture'], baselineApproval: approval },
    f.services,
  );
  expect(manual.summary.accepted).toBe(1);
  expect(manual.master!.upcomingCountReferences).toEqual([
    {
      providerId: 'provider:fixture',
      sourceId: 'source:programme',
      runId: manual.runId,
      counts: [['2026-12-05', 10]],
    },
  ]);
  await restoreMaster(masterPath, `${masterPath}.backup-${backup.hash}.json`, {
    expectedCurrentHash: (await readMaster(masterPath)).hash,
    expectedBackupHash: backup.hash!,
    nextRevision: manual.master!.revision + 1,
    reason: 'Offline recovery fixture',
  });
  expect((await run()).collection!.results[0]!.reasons.map((d) => d.code)).toEqual([
    'baseline-review',
    'count-drop-review',
  ]);
});

it.each([
  { before: 40, count: 20, restoreDetail: true },
  { before: 40, count: 40, restoreDetail: true },
  { before: 40, count: 20, restoreDetail: false },
  { before: 40, count: 40, restoreDetail: false },
  { before: 9, count: 3, restoreDetail: true },
  { before: 9, count: 3, restoreDetail: false },
  { before: 9, count: 2, restoreDetail: false },
  { before: 9, count: 9, restoreDetail: false },
])(
  'checks a version bump against the accepted upcoming programme ($before→$count, old detail available: $restoreDetail)',
  async ({ before, count, restoreDetail }) => {
    const f = await countFixture(0, '2026-12-05');
    f.count(before);
    const prior = await collect({}, f.services);
    expect(prior.summary.accepted).toBe(1);
    f.at('2026-11-01T22:59:00Z');
    f.count(count);
    const { masterPath } = f.services.paths;
    const target = ProviderRegistrySchema.parse({
      ...f.services.registry,
      sources: f.services.registry.sources.map((s) => ({ ...s, adapterVersion: '2' })),
    });
    await withMasterWriter(masterPath, async (writer) => {
      const loaded = await writer.load();
      const checkpoint = {
        ...loaded.master!,
        revision: loaded.master!.revision + 1,
        registry: target,
      };
      if (!restoreDetail && before === 9) delete checkpoint.upcomingCountReferences;
      await writer.replace(loaded, checkpoint);
    });
    f.services.registry = target;
    if (!restoreDetail) await rm(prior.reportPath!);
    const next = await collect({}, f.services);
    const result = next.collection!.results[0]!;
    expect(result.sources[0]!.adapterVersion).toBe('2');
    expect(result.reasons.map((d) => d.code)).toEqual(
      count < before ? ['baseline-review', 'count-drop-review'] : [],
    );
    expect(next.summary.accepted).toBe(count === before ? 1 : 0);
    if (before === 9 && !restoreDetail) {
      expect(next.master!.upcomingCountReferences).toEqual([
        {
          providerId: 'provider:fixture',
          sourceId: 'source:programme',
          ...(count === before
            ? { runId: next.runId, counts: [['2026-12-05', 9]] }
            : { runId: prior.runId, counts: 9 }),
        },
      ]);
    }
    if (count < before) {
      expect(
        next.master!.sourceOccurrences.find((o) => o.id === `observation:row-${before - 1}`)
          ?.lastConfirmedRunId,
      ).toBe(prior.runId);
      expect((await collect({}, f.services)).summary.accepted).toBe(restoreDetail ? 1 : 0);
      if (before === 9 && count === 3 && !restoreDetail) {
        const approval = {
          providerId: 'provider:fixture',
          fingerprint: result.reasons[0]!.message,
          note: 'Verified the smaller programme',
        };
        const approve = (fingerprint: string) =>
          collect(
            { venueIds: ['venue:fixture'], baselineApproval: { ...approval, fingerprint } },
            f.services,
          );
        expect((await approve('f'.repeat(64))).committed).toBe(false);
        const manual = await approve(approval.fingerprint);
        expect(manual.commitOutcome).toBe('committed');
        expect(manual.master!.upcomingCountReferences).toEqual([
          {
            providerId: 'provider:fixture',
            sourceId: 'source:programme',
            runId: manual.runId,
            counts: [['2026-12-05', 3]],
          },
        ]);
      }
    }
  },
);

it.each(['title', 'localDate', 'eventUrl'] as const)(
  'does not admit a performance with a missing required %s',
  async (field) => {
    const f = await fixture();
    const original = f.adapter.collect.getMockImplementation()!;
    const good = await collect({}, f.services);
    expect(good.summary.accepted).toBe(1);
    f.adapter.collect.mockImplementation(async (request, runtime) => {
      const p = await original(request, runtime);
      const row = p.sources[0]!.observations[0]!;
      Reflect.deleteProperty(
        field === 'title' ? row.facts : field === 'localDate' ? row.facts.schedule.show! : row,
        field,
      );
      return p;
    });
    const invalid = await collect({}, f.services);
    expect(invalid.collection!.results[0]).toMatchObject({
      disposition: 'quarantined',
      reasons: [{ code: 'provider-output-rejected' }],
    });
    expect(invalid.master?.sourceOccurrences).toEqual(good.master?.sourceOccurrences);
    expect(JSON.parse(await readFile(invalid.reportPath!, 'utf8')).rejectedCandidates).toHaveLength(
      0,
    );
  },
);

it.each([
  [new LegacyBrokerError('isolation-unavailable'), 'legacy-provider-isolation-unavailable'],
  [new LegacyBrokerError('cleanup-unconfirmed'), 'legacy-provider-cleanup-unconfirmed'],
  [new LegacyBrokerError('worker-exit'), 'provider-output-rejected'],
  [
    Object.assign(new Error('legacy-provider-cleanup-unconfirmed'), {
      name: 'LegacyBrokerError',
      code: 'cleanup-unconfirmed',
    }),
    'provider-output-rejected',
  ],
] as const)('persists only allowlisted host isolation failures (%s)', async (error, code) => {
  const f = await fixture();
  const prior = await collect({}, f.services);
  expect(prior.summary.accepted).toBe(1);
  f.adapter.collect.mockRejectedValueOnce(error);

  const failed = await collect({}, f.services);
  expect(failed.committed).toBe(true);
  const report = DetailedReportSchema.parse(JSON.parse(await readFile(failed.reportPath!, 'utf8')));
  expect(report.collection.results[0]).toMatchObject({
    disposition: 'quarantined',
    sources: [],
    acceptedPartitions: [],
    reasons: [{ code, message: code, evidence: [] }],
  });
  expect(failed.summary).toMatchObject({
    accepted: 0,
    additions: 0,
    updates: 0,
    missing: 0,
    stale: 1,
  });
  expect(failed.master?.sourceOccurrences).toEqual(prior.master?.sourceOccurrences);
});

it.each([
  { change: 'description', warning: 'description' },
  { change: 'tickets', warning: 'ticket-urls' },
  { change: 'date', review: true },
  { change: 'healthy' },
  { change: 'sparse' },
  { change: 'offsetting gains' },
  { change: 'below threshold' },
])(
  'reviews first-run cross-version evidence without a count drop: $change',
  async ({ change, review, warning }) => {
    const size = change === 'sparse' ? 2 : 7;
    const f = await countFixture(0, '2026-12-05');
    f.count(size);
    const original = f.adapter.collect.getMockImplementation()!;
    f.adapter.collect.mockImplementation(async (request, runtime) => {
      const p = await original(request, runtime);
      const s = p.sources[0]!;
      for (const [i, row] of s.observations.entries()) {
        if (change !== 'sparse' || i === 0) {
          row.facts.description = 'Published description';
          row.ticketUrls = [`https://example.invalid/book/${i}`];
        }
        if (change === 'offsetting gains' && i > 2 && s.adapterVersion === '1')
          row.facts.description = null;
        if (s.adapterVersion === '1') continue;
        if (change === 'healthy') {
          row.facts.title += ' (updated)';
          row.facts.schedule.show!.localDate = '2026-12-06';
          row.eventUrl = `https://example.invalid/updated/${i}`;
          s.partitions[0]!.publishedDateExtrema = { from: '2026-12-06', to: '2026-12-06' };
        } else if (change === 'date' && i === 0) {
          row.facts.kind = 'notice';
          row.facts.schedule.show = null;
          row.facts.notices = [
            {
              kind: 'postponement',
              text: 'New date not yet known',
              priorSchedule: null,
              priorLocationIds: [],
              replacementOccurrenceId: null,
              evidence: row.evidence,
            },
          ];
        } else {
          if (change === 'tickets' && i < 3) row.ticketUrls = [];
          if (i < 3 && ['description', 'sparse', 'offsetting gains'].includes(change))
            row.facts.description = null;
          if (change === 'below threshold' && i < 2) row.facts.description = null;
        }
      }
      return p;
    });
    const previous = await collect({}, f.services);
    expect(previous.summary.accepted).toBe(1);
    f.at('2026-11-01T22:59:00Z');
    const target = ProviderRegistrySchema.parse({
      ...f.services.registry,
      sources: f.services.registry.sources.map((s) => ({ ...s, adapterVersion: 'helper-change' })),
    });
    await withMasterWriter(f.services.paths.masterPath, async (writer) => {
      const loaded = await writer.load();
      await writer.replace(loaded, {
        ...loaded.master!,
        revision: loaded.master!.revision + 1,
        registry: target,
      });
    });
    f.services.registry = target;
    const next = await collect({}, f.services);
    const result = next.collection!.results[0]!;
    expect(result.sources[0]).toMatchObject({ adapterVersion: 'helper-change', status: 'success' });
    expect(result.sources[0]!.observations).toHaveLength(size);
    expect(result.reasons.map((d) => d.code)).toEqual(
      review ? ['baseline-review', 'cross-version-field-loss-review'] : [],
    );
    expect(next.summary.accepted).toBe(review ? 0 : 1);
    expect(
      result.sources[0]!.diagnostics.find((d) => d.code === 'baseline-review-optional-field-loss')
        ?.message,
    ).toBe(warning ? `Optional field losses: ${warning}` : undefined);
    if (review) {
      expect(
        next.master!.sourceOccurrences.find((row) => row.identity.occurrenceKey === 'row-0')
          ?.lastConfirmedRunId,
      ).toBe(previous.runId);
      f.at('2026-11-08T23:00:00Z'); // Repeat after two weeks, with the original detail still retained.
      const repeated = await collect({}, f.services);
      expect(repeated.collection!.results[0]!.reasons).toEqual(result.reasons);
      const approval = {
        providerId: 'provider:fixture',
        fingerprint: result.reasons[0]!.message,
        note: 'Verified intentional field loss',
      };
      const approve = (fingerprint: string) =>
        collect(
          { venueIds: ['venue:fixture'], baselineApproval: { ...approval, fingerprint } },
          f.services,
        );
      expect((await approve('f'.repeat(64))).committed).toBe(false);
      expect((await approve(approval.fingerprint)).summary.accepted).toBe(1);
      expect((await collect({}, f.services)).summary.accepted).toBe(1);
    }
  },
);

it.each([
  {
    change: 'same-count rewrite',
    before: 5,
    after: 5,
    matched: 0,
    expected: 'cross-version-identity-unmatched',
  },
  {
    change: 'one below half',
    before: 10,
    after: 10,
    matched: 4,
    expected: 'cross-version-identity-unmatched',
  },
  { change: 'exactly half of the previous count', before: 10, after: 12, matched: 5 },
  {
    change: 'comparable growth',
    before: 8,
    after: 11,
    matched: 3,
    expected: 'cross-version-identity-unmatched',
  },
  { change: 'sparse turnover', before: 4, after: 4, matched: 0 },
  { change: 'material growth', before: 7, after: 10, matched: 0 },
  { change: 'material drop', before: 10, after: 7, matched: 0, expected: 'count-drop-review' },
  { change: 'elapsed turnover', before: 10, after: 8, matched: 4, elapsed: 2 },
  { change: 'scope mismatch', before: 5, after: 5, matched: 0 },
  { change: 'missing latest report', before: 5, after: 5, matched: 0 },
])(
  'reviews first-run cross-version key overlap: $change',
  async ({ change, before, after, matched, expected, elapsed = 0 }) => {
    const f = await countFixture(0, '2026-12-05', (i) =>
      i >= before - elapsed && i < before ? '2026-10-30' : '2026-12-05',
    );
    f.count(before);
    let prefix = 'new';
    const original = f.adapter.collect.getMockImplementation()!;
    f.adapter.collect.mockImplementation(async (request, runtime) => {
      const p = await original(request, runtime);
      const s = p.sources[0]!;
      if (s.adapterVersion === '1' && elapsed)
        s.partitions[0]!.publishedDateExtrema = { from: '2026-10-30', to: '2026-12-05' };
      if (s.adapterVersion !== '1')
        for (const [i, row] of s.observations.entries()) {
          if (i < matched) continue;
          const key = `${prefix}-${i}`;
          row.id = `observation:${key}` as typeof row.id;
          row.identity.occurrenceKey = key;
          row.identity.nativePerformanceId = key;
          row.eventUrl = `https://example.invalid/events/${key}`;
        }
      return p;
    });
    if (change === 'missing latest report')
      expect((await collect({}, f.services)).summary.accepted).toBe(1);
    const previous = await collect(
      change === 'scope mismatch' ? { allPublished: true } : {},
      f.services,
    );
    expect(previous.summary.accepted).toBe(1);
    f.at('2026-11-01T22:59:00Z');
    f.count(after);
    const target = ProviderRegistrySchema.parse({
      ...f.services.registry,
      sources: f.services.registry.sources.map((s) => ({ ...s, adapterVersion: '2' })),
    });
    await withMasterWriter(f.services.paths.masterPath, async (writer) => {
      const loaded = await writer.load();
      await writer.replace(loaded, {
        ...loaded.master!,
        revision: loaded.master!.revision + 1,
        registry: target,
      });
    });
    f.services.registry = target;
    if (change === 'missing latest report') await rm(previous.reportPath!);
    const next = await collect({}, f.services);
    const result = next.collection!.results[0]!;
    expect(result.sources[0]).toMatchObject({ adapterVersion: '2', status: 'success' });
    expect(result.reasons.map((d) => d.code)).toEqual(
      expected ? ['baseline-review', expected] : [],
    );
    expect(next.summary.accepted).toBe(expected ? 0 : 1);
    if (change === 'same-count rewrite') {
      expect(
        next.master!.sourceOccurrences.map((row) => row.identity.occurrenceKey).sort(),
      ).toEqual(['row-0', 'row-1', 'row-2', 'row-3', 'row-4']);
      f.at('2026-11-08T22:59:00Z');
      expect((await collect({}, f.services)).collection!.results[0]!.reasons).toEqual(
        result.reasons,
      );
      const approval = {
        providerId: 'provider:fixture',
        fingerprint: result.reasons[0]!.message,
        note: 'Verified intentional key rewrite',
      };
      const approve = () =>
        collect({ venueIds: ['venue:fixture'], baselineApproval: approval }, f.services);
      prefix = 'changed'; // Same counts and overlap, but the approved key evidence is stale.
      const stale = await approve();
      expect(stale.committed).toBe(false);
      expect(stale.diagnostics).toContainEqual({
        code: 'baseline-approval-not-applied',
        providerId: 'provider:fixture',
      });
      prefix = 'new';
      expect((await approve()).collection!.results[0]).toMatchObject({
        disposition: 'accepted',
        sources: [
          {
            diagnostics: expect.arrayContaining([
              { code: 'baseline-review-manually-accepted', message: approval.note, evidence: [] },
            ]),
          },
        ],
      });
      expect((await collect({}, f.services)).summary.accepted).toBe(1);
    }
  },
);

it.each(['provider:fixture', 'source:programme'])(
  'ignores retained outcomes for a different %s despite identical occurrence keys',
  async (id) => {
    const incumbent = CollectionReportSchema.parse(
      JSON.parse(JSON.stringify(fixtureReport).replaceAll(id, `${id}-other`)),
    );
    const current = CollectionReportSchema.parse(fixtureReport);
    const candidate = current.results[0]!;
    const source = candidate.sources[0]!;
    source.adapterVersion = '2';
    const row = source.observations[0]!;
    row.facts.kind = 'notice';
    row.facts.schedule.show = null;
    row.facts.notices = [
      {
        kind: 'postponement',
        text: 'New date not yet known',
        priorSchedule: null,
        priorLocationIds: [],
        replacementOccurrenceId: null,
        evidence: row.evidence,
      },
    ];
    const result = await reviewBaseline({
      provider: current.registry.providers[0]!,
      candidate,
      baselines: new Map(),
      history: { runs: [masterStorage.summarizeRun(incumbent)], readReport: async () => incumbent },
      startedAt: '2026-10-25T12:00:00Z',
      countReferences: new Map(),
      onManualCountAcceptance: () => {},
      validate: () => {},
    });
    expect(result).toMatchObject({ disposition: 'accepted', reasons: [] });
  },
);

it.each(['lifecycle', 'notice', 'show', 'showTime', 'location', 'doors', 'end'] as const)(
  'distinguishes optional %s loss from required data loss',
  async (field) => {
    const f = await fixture();
    const original = f.adapter.collect.getMockImplementation()!;
    let loss = false;
    f.adapter.collect.mockImplementation(async (request, runtime) => {
      const p = await original(request, runtime);
      const row = p.sources[0]!.observations[0]!;
      const facts = row.facts;
      const show = facts.schedule.show!;
      // Include an otherwise eligible availability loss, so the high-risk cases
      // exercise the whole-provider veto even with fewer than ten occurrences.
      facts.availability = loss ? 'unknown' : 'sold_out';
      if (field === 'lifecycle') facts.lifecycle = loss ? 'unknown' : 'scheduled';
      if ((field === 'notice' && !loss) || field === 'show')
        facts.notices = [
          {
            kind: 'other',
            text: 'Programme notice',
            priorSchedule: null,
            priorLocationIds: [],
            replacementOccurrenceId: null,
            evidence: row.evidence,
          },
        ];
      if (field === 'show' && loss) {
        facts.kind = 'notice';
        facts.schedule.show = null;
      }
      if (field === 'showTime' && !loss)
        Object.assign(show, { localTime: '20:00', resolution: 'unresolved' });
      if (field === 'location' && loss) facts.locationIds = [];
      if ((field === 'doors' || field === 'end') && !loss)
        facts.schedule[field] = { ...show, localTime: '21:00', resolution: 'unresolved' };
      return p;
    });
    expect((await collect({}, f.services)).summary.accepted).toBe(1);
    loss = true;
    const first = await collect({}, f.services);
    const outcome = first.collection!.results[0]!;
    if (field !== 'show' && field !== 'location') {
      expect(first.summary.accepted).toBe(1);
      expect(outcome.reasons).toEqual([]);
      expect(outcome.sources[0]!.diagnostics).toContainEqual({
        code: 'baseline-review-optional-field-loss',
        message: `Optional field losses: availability, ${field === 'showTime' ? 'show-clock' : field === 'notice' ? 'notice:other' : field}`,
        evidence: [],
      });
      if (field === 'notice') {
        expect(outcome.sources[0]!.observations[0]!.facts.notices).toEqual([]);
        loss = false;
        const added = await collect({}, f.services);
        expect(added.summary.accepted).toBe(1);
        expect(
          added.collection!.results[0]!.sources[0]!.observations[0]!.facts.notices[0]?.text,
        ).toBe('Programme notice');
      }
      return;
    }
    const review = outcome.reasons[0]!;
    expect(review.code).toBe('baseline-review');
    const repeated = await collect({}, f.services);
    expect(repeated.collection!.results[0]!.reasons[0]).toEqual(review);
    expect(repeated.master?.sourceOccurrences[0]?.facts).toEqual(
      first.master?.sourceOccurrences[0]?.facts,
    );
  },
);

it.each([
  ['another row has an ambiguous status', 'accepted', undefined],
  ['a status warning is not backed by the current rows', 'quarantined', 'source-not-accepted'],
  ['a required detail still failed', 'quarantined', 'source-not-accepted'],
])('reviews a vanished sold-out badge when %s', async (scenario, disposition, reason) => {
  const report = CollectionReportSchema.parse(fixtureReport);
  const candidate = report.results[0]!;
  const source = candidate.sources[0]!;
  const row = source.observations[0]!;
  row.ticketUrls = [];
  const badge = {
    kind: 'other' as const,
    text: 'Ausverkauft',
    priorSchedule: null,
    priorLocationIds: [],
    replacementOccurrenceId: null,
    evidence: row.evidence,
  };
  row.facts.notices = [badge];
  const other = structuredClone(row);
  other.id = SourceOccurrenceIdSchema.parse('observation:another-show');
  other.identity = {
    ...other.identity,
    occurrenceKey: 'another-show',
    nativePerformanceId: 'another-show',
  };
  other.evidence[0]!.locator = '#another-show';
  source.observations.push(other);
  const partition = source.partitions[0]!;
  partition.recordCount = 2;
  const baseline = structuredClone(source);

  row.facts.notices = [];
  if (scenario === 'another row has an ambiguous status')
    other.facts.notices[0]!.text = 'Tickets demnächst verfügbar';
  if (scenario === 'a required detail still failed') partition.detailFailureCount = 1;
  const advisory = {
    code: 'unrecognized-status-notice',
    message: 'Unrecognized status text retained as a literal notice',
    evidence:
      scenario === 'a status warning is not backed by the current rows' ? [] : other.evidence,
  };
  source.diagnostics = [
    { code: 'critical-field-loss-review', message: 'Notice disappeared', evidence: row.evidence },
    advisory,
  ];
  source.status = 'partial';
  source.scopeComplete = false;
  source.scopeEvidence = [];
  partition.complete = false;
  partition.warnings = source.diagnostics;
  candidate.disposition = 'quarantined';
  candidate.health = 'degraded';
  candidate.acceptedPartitions = [];
  candidate.reasons = [
    { code: 'source-not-accepted', message: 'Source not accepted', evidence: [] },
  ];

  const result = await reviewBaseline({
    provider: report.registry.providers[0]!,
    candidate,
    baselines: new Map([[source.sourceId, baseline]]),
    history: { runs: [], readReport: async () => report },
    startedAt: report.startedAt,
    countReferences: new Map(),
    onManualCountAcceptance: () => {},
    validate: () => {},
  });
  expect(result.disposition).toBe(disposition);
  expect(result.reasons[0]?.code).toBe(reason);
  if (disposition === 'accepted') {
    expect(result.sources[0]!.observations[0]!.facts.notices).toEqual([]);
    expect(result.sources[0]!.observations[1]!.facts.notices[0]?.text).toBe(
      'Tickets demnächst verfügbar',
    );
    expect(result.sources[0]!.diagnostics).toContainEqual(advisory);
    expect(result.sources[0]!.diagnostics).toContainEqual({
      code: 'baseline-review-optional-field-loss',
      message: 'Optional field losses: notice:other',
      evidence: [],
    });
  }
});

it('does not let optional drift override incomplete detail proof', async () => {
  const f = await fixture();
  const original = f.adapter.collect.getMockImplementation()!;
  let mode = 'baseline';
  f.adapter.collect.mockImplementation(async (request, runtime) => {
    const p = await original(request, runtime);
    const s = p.sources[0]!;
    s.observations[0]!.facts.availability = mode === 'baseline' ? 'sold_out' : 'unknown';
    s.observations[0]!.facts.description = mode === 'mixed' ? null : 'Programme description';
    if (mode !== 'baseline') {
      s.status = 'partial';
      s.scopeComplete = false;
      s.scopeEvidence = [];
      s.partitions[0]!.complete = false;
      s.diagnostics = [
        { code: 'critical-field-loss-review', message: 'Availability disappeared', evidence: [] },
      ];
      p.disposition = 'quarantined';
      p.health = 'degraded';
      p.acceptedPartitions = [];
      p.reasons = [
        { code: 'source-not-accepted', message: 'Source not accepted', evidence: [] },
        {
          code: 'required-room-missing',
          message: 'No accepted partition covers the room',
          evidence: [],
        },
      ];
      if (mode === 'incomplete') {
        s.partitions[0]!.detailFailureCount = 1; // Even a drift-only code cannot override contradictory proof.
      }
    }
    return p;
  });
  expect((await collect({}, f.services)).summary.accepted).toBe(1);
  mode = 'incomplete';
  for (let i = 0; i < 2; i++) {
    const result = await collect({}, f.services);
    expect(result.collection?.results[0]?.reasons[0]?.code).toBe('source-not-accepted');
    expect(result.master?.sourceOccurrences[0]?.facts.availability).toBe('sold_out');
  }
  mode = 'mixed';
  const recovered = await collect({}, f.services);
  expect(recovered.summary.accepted).toBe(1);
  expect(recovered.collection?.results[0]?.sources[0]?.diagnostics).toContainEqual({
    code: 'baseline-review-optional-field-loss',
    message: 'Optional field losses: availability, description',
    evidence: [],
  });
});

it('accepts a verified first candidate through the CLI only when its fingerprint and evidence match', async () => {
  const f = await fixture();
  const original = f.adapter.collect.getMockImplementation()!;
  let withLocation = true;
  f.adapter.collect.mockImplementation(async (request, runtime) => {
    const p = await original(request, runtime);
    const row = p.sources[0]!.observations[0]!;
    if (!withLocation) row.facts.locationIds = [];
    return p;
  });
  await collect({}, f.services);
  withLocation = false;
  const output: string[] = [];
  const cli = (...args: string[]) =>
    runCollectorCli(['collect', '--venue', 'fixture', ...args], {
      createServices: async () => f.services,
      io: { stdout: (s) => output.push(s), stderr: (s) => output.push(s) },
    });
  expect(await cli('--dry-run')).toBe(2);
  const fingerprint = JSON.parse(output.at(-1)!).baselineReviews[0].fingerprint;
  expect(fingerprint).toMatch(/^[a-f0-9]{64}$/);
  const note = 'Official programme confirms the previous room assignment was removed';
  const accept = (hash: string, evidence: string) =>
    cli(
      '--baseline-provider',
      'provider:fixture',
      '--baseline-fingerprint',
      hash,
      '--baseline-evidence',
      evidence,
    );
  expect(await accept(fingerprint, '  ')).toBe(1);
  expect(await accept('0'.repeat(64), note)).toBe(1);
  expect((await readMaster(f.services.paths.masterPath)).master?.runs).toHaveLength(1);
  expect(await accept(fingerprint, note)).toBe(0);
  const master = (await readMaster(f.services.paths.masterPath)).master!;
  expect(master.runs).toHaveLength(2); // The dry-run didn't seed the auto-accept streak.
  expect(master.sourceOccurrences[0]?.facts.locationIds).toEqual([]);
  expect(master.runs.at(-1)?.results[0]?.sources[0]?.diagnostics).toContainEqual({
    code: 'baseline-review-manually-accepted',
    message: note,
    evidence: [],
  });
  expect(output.join('')).not.toContain(note);
});

const settings: ModelSettings = {
  model: SONNET_MODEL,
  allowedProviders: [SONNET_PROVIDER],
  reasoningEffort: 'medium',
  temperature: 0,
  maxOutputTokens: 512,
  timeoutMs: 1000,
  maxPromptBytes: 40000,
  maxResponseBytes: 10000,
};
function enableOfflineModel(
  services: CollectServices,
  abstain = false,
  cost: number | null = 0.02,
) {
  // Explicit synthetic offline acceptance + pricing only. No real human review, canary or market tariff.
  const fetcher = vi.fn(async () =>
    Response.json({
      id: 'gen:offline',
      model: SONNET_MODEL,
      provider: SONNET_PROVIDER,
      object: 'chat.completion',
      created: 1,
      system_fingerprint: null,
      choices: [
        {
          index: 0,
          finish_reason: 'stop',
          message: {
            role: 'assistant',
            content: JSON.stringify({
              schemaVersion: 1,
              eventTypes: [],
              musicGenres: abstain ? [] : [{ id: 'jazz_blues', evidence: ['jazz concert'] }],
              abstainedHeads: abstain ? ['musicGenres'] : [],
            }),
          },
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost },
    }),
  );
  services.classification = {
    settings,
    language: 'en',
    apiKey: 'dummy-offline-key',
    fetcher,
    contractAcceptance: {
      schemaVersion: 1,
      contractDigest: SONNET_CONTRACT_DIGEST,
      promptVersion: SONNET_CLASSIFICATION_VERSION,
      model: SONNET_MODEL,
      provider: SONNET_PROVIDER,
      reasoningEffort: 'medium',
      semanticSettingsHash: classificationAcceptanceSettingsHash(settings),
      humanReview: {
        reviewer: 'OFFLINE FIXTURE ONLY',
        reviewedAt: '2026-10-18T00:00:00Z',
        evidenceRef: 'offline:not-approved',
      },
      paidCanary: {
        reviewer: 'OFFLINE FIXTURE ONLY',
        reviewedAt: '2026-10-18T00:00:00Z',
        evidenceRef: 'offline:no-paid-calls',
      },
    },
    pricing: [
      {
        id: 'offline-fixed-price',
        model: SONNET_MODEL,
        providers: [SONNET_PROVIDER],
        inputNanoUsdPerToken: '0',
        outputNanoUsdPerToken: '0',
        fixedNanoUsd: '100000000',
        maxInputTokens: 1000000,
        maxOutputTokens: 1000,
        inputTokensPerWireByte: 1,
        inputProtocolOverheadTokens: 100,
        tokenBoundEvidence: 'Synthetic fixture only',
        pricingEvidence: 'Synthetic fixed price, not a market tariff',
        reviewedBy: 'OFFLINE TEST ONLY',
        reviewedAt: '2026-01-01T00:00:00Z',
        validUntil: '2030-01-01T00:00:00Z',
        allChargesIncluded: true,
        outputCapIncludesReasoning: true,
      },
    ],
  };
  return fetcher;
}
function modelInputs(f: Awaited<ReturnType<typeof fixture>>, duplicate = false) {
  const original = f.adapter.collect.getMockImplementation()!;
  f.adapter.collect.mockImplementation(async (request, runtime) => {
    const provider = await original(request, runtime);
    const source = provider.sources[0]!;
    source.observations[0]!.facts.sourceLabels = [{ field: 'category', value: 'Concert' }];
    source.observations[0]!.facts.description = 'A jazz concert with improvisation.';
    if (duplicate) {
      const second = structuredClone(source.observations[0]!);
      second.id = 'observation:performance-43' as typeof second.id;
      second.identity.occurrenceKey = 'performance-43';
      second.identity.nativePerformanceId = '43';
      second.identity.aliases = [];
      second.facts.schedule.show!.localDate = '2026-10-26';
      source.observations.push(second);
      source.partitions[0]!.recordCount = 2;
      source.partitions[0]!.publishedDateExtrema.to = '2026-10-26';
    }
    return provider;
  });
}
it('pools identical semantic inputs across performances and prior master, records one billed receipt with references', async () => {
  const f = await fixture();
  modelInputs(f, true);
  const fetcher = enableOfflineModel(f.services);
  const result = await collect({}, f.services);
  expect(result.diagnostics).toEqual([]);
  expect(result.exitCode).toBe(0);
  expect(result.master?.occurrences).toHaveLength(2);
  expect(fetcher).toHaveBeenCalledTimes(1);
  const detailed = JSON.parse(await readFile(result.reportPath!, 'utf8'));
  expect(detailed.attempts).toHaveLength(1);
  expect(detailed.classifications.map((c: { attemptIds: string[] }) => c.attemptIds)).toEqual([
    [detailed.attempts[0].identity.attemptId],
    [detailed.attempts[0].identity.attemptId],
  ]);
  delete f.services.classification!.apiKey;
  const second = await collect({}, f.services);
  expect(second.exitCode).toBe(0);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(JSON.parse(await readFile(second.reportPath!, 'utf8')).attempts).toEqual([]);
});
it('retains pending events without approval/credentials and reports dry-run model need without durable writes', async () => {
  const f = await fixture();
  modelInputs(f);
  const dry = await collect({ dryRun: true }, f.services);
  expect(dry.exitCode).toBe(2);
  expect(dry.summary.modelNeeded).toBe(1);
  expect(dry.summary.classificationPending).toBe(1);
  expect(await readdir(f.directory)).toEqual([]);
  const result = await collect({}, f.services);
  expect(result.exitCode).toBe(2);
  expect(result.master?.occurrences).toHaveLength(1);
  expect(result.diagnostics.some((d) => d.code === 'contract-unapproved')).toBe(true);
  expect(await readdir(f.directory)).not.toContain('ledgers');
});
it('reuses validated model abstention without repeat billing but still returns partial for unknown heads', async () => {
  const f = await fixture();
  modelInputs(f);
  const fetcher = enableOfflineModel(f.services, true);
  const result = await collect({}, f.services);
  expect(result.exitCode).toBe(2);
  expect(result.summary.classificationUnknown).toBe(1);
  expect(result.summary.classificationPending).toBe(0);
  const repeat = await collect({}, f.services);
  expect(repeat.exitCode).toBe(2);
  expect(repeat.summary.modelNeeded).toBe(0);
  expect(fetcher).toHaveBeenCalledTimes(1);
});
it('surfaces unresolved financial holds on otherwise validated output', async () => {
  const f = await fixture();
  modelInputs(f);
  enableOfflineModel(f.services, false, null);
  const result = await collect({}, f.services);
  expect(result.exitCode).toBe(2);
  expect(result.summary.accountingPending).toBe(1);
  expect(result.diagnostics.some((d) => d.code === 'charge-unknown')).toBe(true);
  expect(result.master?.occurrences[0]?.classification?.validationState).toBe('validated');
});
it('bounds a hung observer without preventing local collection', async () => {
  const f = await fixture();
  f.services.onEvent = () => new Promise(() => {});
  const started = Date.now();
  const result = await collect({}, f.services);
  expect(result.exitCode).toBe(0);
  expect(Date.now() - started).toBeLessThan(2000);
});

it('isolates a malformed provider from an unrelated healthy provider', async () => {
  const f = await fixture();
  const extra = JSON.parse(
    JSON.stringify(f.services.registry)
      .replaceAll('venue:old-name', 'venue:second-old')
      .replaceAll('venue:fixture', 'venue:second')
      .replaceAll('location:hall', 'location:second-hall')
      .replaceAll('location:studio', 'location:second-studio')
      .replaceAll('source:programme', 'source:second')
      .replaceAll('provider:fixture', 'provider:second'),
  );
  f.services.registry = ProviderRegistrySchema.parse({
    schemaVersion: 1,
    venues: [...f.services.registry.venues, ...extra.venues],
    locations: [...f.services.registry.locations, ...extra.locations],
    sources: [...f.services.registry.sources, ...extra.sources],
    providers: [...f.services.registry.providers, ...extra.providers],
  });
  f.services.adapters = {
    ...f.services.adapters,
    'provider:second': {
      definition: f.services.registry.providers[1]!,
      collect: async () => {
        throw new Error('hidden invalid provider');
      },
    },
  };
  const result = await collect({}, f.services);
  expect(result.exitCode).toBe(2);
  expect(result.summary.accepted).toBe(1);
  expect(result.summary.rejected).toBe(1);
  expect(result.master?.occurrences).toHaveLength(1);
  expect(result.collection?.results).toHaveLength(2);
});
it('halts further model work after a durable settlement overrun while preserving both events', async () => {
  const f = await fixture();
  modelInputs(f, true);
  const original = f.adapter.collect.getMockImplementation()!;
  f.adapter.collect.mockImplementation(async (r, s) => {
    const provider = await original(r, s);
    provider.sources[0]!.observations[1]!.facts.title = 'Different semantic input';
    return provider;
  });
  const fetcher = enableOfflineModel(f.services, false, 1);
  const result = await collect({}, f.services);
  expect(result.exitCode).toBe(2);
  expect(result.master?.occurrences).toHaveLength(2);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(result.diagnostics.some((d) => d.code === 'classification-accounting-stop')).toBe(true);
  expect(result.summary.classificationPending).toBe(2);
});
it('does not let a hook mutate validated output paths midway through the invocation', async () => {
  const f = await fixture();
  const originalPath = f.services.paths.masterPath;
  f.services.onEvent = () => {
    f.services.paths.masterPath = join(f.directory, 'other.json');
    f.services.paths.reportDirectory = f.directory;
  };
  const result = await collect({}, f.services);
  expect(result.exitCode).toBe(0);
  expect((await readMaster(originalPath)).master).not.toBeNull();
  expect(await readdir(f.directory)).not.toContain('other.json');
});
it('CLI sources, validation and snapshot reuse injected storage without fetching', async () => {
  const f = await fixture();
  await collect({}, f.services);
  const count = f.adapter.collect.mock.calls.length;
  const output: string[] = [];
  const dependencies = {
    createServices: async () => f.services,
    io: {
      stdout: (s: string) => {
        output.push(s);
      },
      stderr: (s: string) => {
        output.push(s);
      },
    },
  };
  expect(await runCollectorCli(['sources'], dependencies)).toBe(0);
  expect(await runCollectorCli(['validate'], dependencies)).toBe(0);
  const target = join(f.directory, 'public.json');
  expect(await runCollectorCli(['snapshot', '--output', target], dependencies)).toBe(0);
  expect(JSON.parse(await readFile(target, 'utf8')).schemaVersion).toBe(1);
  expect(f.adapter.collect.mock.calls.length).toBe(count);
});

it.each(['before-rename', 'after-rename'] as const)(
  'distinguishes %s commit failure and records the outcome in retained forensic report',
  async (phase) => {
    const f = await fixture();
    const actual = masterStorage.withMasterWriter;
    const spy = vi
      .spyOn(masterStorage, 'withMasterWriter')
      .mockImplementation(async (path, action) =>
        actual(path, (writer) =>
          action({
            path: writer.path,
            load: () => writer.load(),
            assertOwnership: () => writer.assertOwnership(),
            replace: async (loaded, proposal) => {
              if (phase === 'after-rename') await writer.replace(loaded, proposal);
              throw new Error('simulated flush failure');
            },
          }),
        ),
      );
    try {
      const result = await collect({}, f.services);
      expect(result.exitCode).toBe(1);
      expect(result.committed).toBe(phase === 'after-rename');
      expect(result.commitOutcome).toBe(phase === 'after-rename' ? 'committed' : 'not-committed');
      const full = JSON.parse(await readFile(result.reportPath!, 'utf8'));
      expect(full.commitOutcome).toBe(result.commitOutcome);
      expect(full.committed).toBe(result.committed);
      expect((await readMaster(f.services.paths.masterPath)).master !== null).toBe(
        result.committed,
      );
    } finally {
      spy.mockRestore();
    }
  },
);

it('refuses a lossy/corrupt detailed baseline rather than reconstructing observations from master', async () => {
  const f = await fixture();
  const first = await collect({}, f.services);
  await writeFile(first.reportPath!, Buffer.from([0xff]));
  const result = await collect({}, f.services);
  expect(result.exitCode).toBe(2);
  expect(result.summary.rejected).toBe(1);
  expect(f.adapter.collect).toHaveBeenCalledTimes(1);
  expect(result.master?.occurrences[0]?.facts).toEqual(first.master?.occurrences[0]?.facts);
  expect(result.diagnostics).toContainEqual({
    code: 'source-baseline-unavailable',
    providerId: 'provider:fixture',
  });
});

it('separates fixed interpretation reference from advancing provider observation clock', async () => {
  const f = await fixture();
  let ticks = 0;
  f.services.clock = () =>
    new Date(Date.parse('2026-10-24T12:00:00Z') + ticks++ * 1000).toISOString();
  const original = f.adapter.collect.getMockImplementation()!;
  f.adapter.collect.mockImplementation(async (request, runtime) => {
    expect(runtime.referenceTime).toBe('2026-10-24T12:00:00.000Z');
    const before = runtime.clock();
    const after = runtime.clock();
    expect(after > before).toBe(true);
    expect(runtime.referenceTime).toBe('2026-10-24T12:00:00.000Z');
    const provider = await original(request, runtime);
    for (const source of provider.sources) source.finishedAt = runtime.clock();
    provider.finishedAt = runtime.clock();
    return provider;
  });
  const result = await collect({}, f.services);
  expect(result.exitCode).toBe(0);
  expect(f.adapter.collect).toHaveBeenCalledTimes(1);
});

it.each([
  ['2026-11-09T23:30:00Z', '2026-11-10'],
  ['2026-06-30T22:30:00Z', '2026-07-01'],
])('freezes the default upcoming scope on the Berlin day at %s', async (now, day) => {
  const f = await fixture();
  let calls = 0;
  f.services.clock = () => (calls++ === 0 ? now : '2027-01-01T00:00:00Z');
  await collect({ dryRun: true }, f.services);
  expect(f.adapter.collect.mock.calls[0]?.[0].scope).toEqual({
    kind: 'date-bounded',
    from: day,
    to: null,
  });
  expect(f.adapter.collect.mock.calls[0]?.[1].referenceTime).toBe(now);
});
it('keeps explicit historical scopes opt-in and rejects incompatible flags before I/O', async () => {
  const f = await fixture();
  await collect({ allPublished: true, dryRun: true }, f.services);
  expect(f.adapter.collect.mock.calls[0]?.[0].scope).toEqual({ kind: 'all-published' });
  await collect({ to: '2026-01-01', dryRun: true }, f.services);
  expect(f.adapter.collect.mock.calls[1]?.[0].scope).toEqual({
    kind: 'date-bounded',
    from: null,
    to: '2026-01-01',
  });
  expect((await collect({ allPublished: true, from: '2026-01-01' }, f.services)).exitCode).toBe(1);
  expect(f.runtimeCount()).toBe(2);
  const factory = vi.fn(async () => f.services);
  const dependencies = { createServices: factory, io: { stdout: () => {}, stderr: () => {} } };
  expect(
    await runCollectorCli(['collect', '--all-published', '--to', '2026-01-01'], dependencies),
  ).toBe(1);
  expect(factory).not.toHaveBeenCalled();
  expect(await runCollectorCli(['collect', '--all-published', '--dry-run'], dependencies)).toBe(0);
  expect(f.adapter.collect.mock.calls[2]?.[0].scope).toEqual({ kind: 'all-published' });
});

it('preserves previously collected history as the default Berlin date window advances', async () => {
  const f = await fixture();
  const initial = await collect({ allPublished: true }, f.services);
  const historical = initial.master!.sourceOccurrences[0]!;
  f.services.clock = () => '2028-01-01T00:00:00Z';
  const original = f.adapter.collect.getMockImplementation()!;
  f.adapter.collect.mockImplementation(async (r, s) => {
    const result = await original(r, s);
    for (const source of result.sources) {
      source.observations = [];
      for (const p of source.partitions) {
        p.recordCount = 0;
        p.publishedDateExtrema = { from: null, to: null };
        p.emptyEvidence = p.terminationEvidence;
      }
    }
    return result;
  });
  const next = await collect({}, f.services);
  expect(next.master!.sourceOccurrences.find((o) => o.id === historical.id)).toEqual(historical);
  expect(next.master!.occurrences[0]!.freshness.state).not.toBe('missing');
});
