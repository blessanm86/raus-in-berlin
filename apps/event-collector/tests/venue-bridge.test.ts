import { mkdtemp, rm, readFile, readdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import {
  type CollectionScope,
  type CollectionReport,
  type ProviderRegistry,
  ProviderRegistrySchema,
  RunIdSchema,
  SourceOutcomeSchema,
  resolveBerlinCivilTime,
} from '@raus-in-berlin/events';
import { createMaintenanceStore, canonical, digest } from '../src/maintenance/candidates.js';
import { assertVenueParser } from '../src/maintenance/venue-syntax.js';
import {
  VenueBundleResponseSchema,
  ReplayGraphManifestSchema,
  ReplayInputSchema,
  VenueWorkerBundleResponseSchema,
} from '../src/maintenance/venue-contract.js';
import {
  runVenueMachine,
  stageVenueEngine,
  venueEngineHash,
} from '../src/maintenance/venue-engine.js';
import {
  combineGeneratedRegistry,
  createVenueAdapter,
  generatedRuntimeContractHash,
} from '../src/maintenance/venue-runtime.js';
import {
  stageVenueParsing,
  venueParsingClosureHash,
} from '../src/maintenance/venue-parsing-stage.js';
import { venueParsingHelpers } from '../src/parsing/venue-helpers.js';
import { venueHealthRun } from '../src/storage/venue-health.js';
import { withHostedTransition } from '../src/maintenance/hosted-transition.js';
import {
  freezeVenueReplaySuite,
  replayVenueBundle,
  VenueReplayReportSchema,
  graphWrapper,
} from '../src/maintenance/venue-replay.js';
import {
  installationFiles,
  gitBlobSha,
  catalogIndex,
  applyVenueInstallation,
  planVenueInstallation,
  reviewVenueInstallation,
  simulateVenueInstallation,
} from '../src/maintenance/venue-install.js';
import { COMPILER_FILES, COMPILER_VERSION } from '../src/maintenance/compiler-pin.js';
import {
  HOSTED_LEGACY_REPLAY_IMAGE,
  ISOLATION_IMAGE,
  ISOLATION_VERSION,
  createHostedVenueIsolation,
} from '../src/maintenance/isolation.js';
import { orchestrateVenueWorker } from '../src/maintenance/venue-worker.js';
import {
  syntheticBundle,
  syntheticTransition,
  syntheticWorker,
  scenarios,
  scenarioInput,
  home,
  now,
  row,
  response,
  expectedObservation,
  expectedValue,
} from '../acceptance/fixtures/venue-machine.mjs';
import { reportHostedIsolationOnFailure } from './helpers/hosted-isolation-diagnostics.js';

vi.mock(import('../src/maintenance/isolation.js'), async (original) => {
  const { observeHostedIsolation } = await import('./helpers/hosted-isolation-diagnostics.js');
  return observeHostedIsolation(await original());
});

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});
async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'ble265-'));
  dirs.push(dir);
  const store = createMaintenanceStore(join(dir, '.local/event-collector/maintenance/unit'));
  const bundle = VenueBundleResponseSchema.parse(syntheticBundle());
  const bundleHash = await store.put(canonical(bundle));
  const cases = [];
  for (const scenario of scenarios()) {
    const input = ReplayInputSchema.parse(scenarioInput(scenario));
    SourceOutcomeSchema.parse(scenario.expected.source);
    cases.push({
      id: scenario.id,
      split: scenario.split,
      productionGroup: scenario.productionGroup,
      inputHash: await store.put(canonical(input)),
      expectation: { kind: 'value', value: scenario.expected },
    });
  }
  return {
    dir,
    store,
    bundle,
    bundleHash,
    suite: { schemaVersion: 1, kind: 'venue-graph-suite', bundleHash, cases },
  };
}

// A trusted synthetic wire fixture, not a venue parser or live qualification.
const rowParser =
  'export function transition({state,context,response}) {' +
  'if ("previous" in context || "runId" in context || "captureHash" in response) throw Error("host metadata leaked");' +
  'const input=JSON.parse(response.body);' +
  'return {state,page:{rows:Array.isArray(input)?input:input.rows,nonEventLocators:input.nonEventLocators,links:input.links??[],termination:context.kind==="detail"?null:"source-end",emptyEvidence:false,' +
  'hydrationMatched:true,scopeProven:true,locationIds:input.locationIds??["location:synthetic"],evidenceLocator:"#programme"}};}';
const synthetic = syntheticBundle();
const rowBundle = VenueBundleResponseSchema.parse({
  ...synthetic,
  format: 'row-facts-v2',
  contract: {
    ...synthetic.contract,
    sources: synthetic.contract.sources.map((source) => ({
      ...source,
      detailTriggers: [{ id: 'notice', when: 'Detail supplies the reschedule notice' }],
    })),
  },
  parser: { language: 'javascript-module', code: rowParser },
});
async function rowGraph(
  listing: unknown[] | { rows: unknown[]; nonEventLocators: unknown[] },
  previous: unknown = null,
  runId = 'run:rows',
  referenceTime = '2026-10-22T10:00:00.000Z',
  scope: CollectionScope = { kind: 'all-published' },
) {
  return replayRows({
    responses: [response(home, listing)],
    previous,
    runId,
    referenceTime,
    scope,
  });
}

async function replayRows(
  fields: {
    responses: ReturnType<typeof response>[];
    previous?: unknown;
    runId?: string;
    referenceTime?: string;
    scope?: CollectionScope;
  },
  bundle = rowBundle,
) {
  const input = ReplayInputSchema.parse({
    sourceId: bundle.registry.sources[0]!.id,
    runId: 'run:rows',
    referenceTime: now,
    scope: { kind: 'all-published' },
    previous: null,
    ...fields,
  });
  const dir = await mkdtemp(join(tmpdir(), 'row-graph-'));
  dirs.push(dir);
  await stageVenueParsing(dir);
  expect(await stageVenueEngine(dir, venueEngineHash())).toBe(true);
  await writeFile(join(dir, 'graph.mjs'), graphWrapper(rowParser, bundle));
  const replay = JSON.parse(
    execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
    import {createHash} from 'node:crypto';
    import {parse} from './graph.mjs';
    console.log(JSON.stringify(await parse({body:process.argv[1],hash:text=>createHash('sha256').update(text).digest('hex')})));
  `,
        JSON.stringify(input),
      ],
      { cwd: dir, encoding: 'utf8' },
    ),
  );
  return SourceOutcomeSchema.parse(replay.source);
}

it.each(['both', 'programme only', 'row only', 'unknown row URL', 'unknown notice URL'] as const)(
  'binds corroboration to earlier captured responses: %s',
  async (variant) => {
    const detailUrl = 'https://official.example/event/elvis';
    const unobserved = 'https://official.example/event/unobserved';
    const programme = response(home, {
      rows: [],
      links: [{ url: detailUrl, kind: 'detail', representation: 'json', reason: 'notice' }],
    });
    const detail = response(detailUrl, [
      {
        title: 'The Elvis Story',
        locator: '#elvis',
        eventUrl: detailUrl,
        room: 'location:synthetic',
        show: { date: '2027-05-31', time: '20:00' },
        corroboratingUrls: [variant === 'unknown row URL' ? unobserved : home],
        notices: [
          {
            kind: 'reschedule',
            text: 'Vom 17.11.2026 auf den 31.05.2027 verschoben.',
            priorSchedule: { show: { date: '2026-11-17', time: '20:00' } },
            ...(variant !== 'row only' && {
              evidenceUrls:
                variant === 'both'
                  ? [detailUrl, home]
                  : [variant === 'unknown notice URL' ? unobserved : home],
            }),
          },
        ],
      },
    ]);
    const outcome = await replayRows({ responses: [programme, detail] });
    expect(outcome.requestCount).toBe(2);
    if (variant.startsWith('unknown')) {
      expect(outcome.scopeComplete).toBe(false);
      expect(outcome.observations).toEqual([]);
      expect(outcome.diagnostics.map(({ code }) => code)).toContain(
        'transition-evidence-reference',
      );
      return;
    }
    const observation = outcome.observations[0]!;
    const expectedRef = (url: string, captureHash: string, locator: string) => ({
      sourceId: 'source:synthetic',
      runId: 'run:rows',
      url,
      captureHash,
      locator,
      excerpt: null,
    });
    const ownRef = expectedRef(detailUrl, detail.captureHash, '#elvis');
    const programmeRef = expectedRef(home, programme.captureHash, '#programme');
    expect(outcome.scopeComplete).toBe(true);
    expect(observation.evidence).toEqual([ownRef, programmeRef]);
    expect(observation.facts.notices).toMatchObject([
      {
        kind: 'reschedule',
        text: 'Vom 17.11.2026 auf den 31.05.2027 verschoben.',
        priorSchedule: { show: { localDate: '2026-11-17', localTime: '20:00' } },
        evidence:
          variant === 'both'
            ? [ownRef, programmeRef]
            : variant === 'programme only'
              ? [programmeRef]
              : [ownRef],
      },
    ]);
  },
);

it('warns from the earlier programme capture without changing typed notice facts', async () => {
  const detailUrl = 'https://official.example/event/elvis';
  const programme = response(home, {
    rows: [],
    links: [{ url: detailUrl, kind: 'detail', representation: 'json', reason: 'notice' }],
  });
  const badge = { kind: 'other', text: 'Abendkasse in Vorbereitung', evidenceUrls: [home] };
  const locator = '.elvis .no-tickets';
  const replay = (evidenceUrls?: string[]) =>
    replayRows({
      responses: [
        programme,
        response(detailUrl, [
          {
            title: 'The Elvis Story',
            locator: '#elvis',
            eventUrl: detailUrl,
            room: 'location:synthetic',
            lifecycle: 'unknown',
            show: { date: '2027-05-31', time: '20:00' },
            notices: [
              evidenceUrls ? { ...badge, evidenceUrls, programmeBadgeLocator: locator } : badge,
              {
                kind: 'reschedule',
                text: 'New date',
                priorSchedule: { show: { date: '2026-11-17', time: '19:00' } },
              },
            ],
          },
        ]),
      ],
    });
  const baseline = await replay();
  const warned = await replay([home]);
  expect(baseline.diagnostics).toEqual([]);
  expect(warned.scopeComplete).toBe(true);
  // Fixture output is embedded in the synthetic detail response, so its hash changes.
  const facts = (outcome: typeof warned) =>
    outcome.observations.map(({ id, payloadHash, facts }) => ({
      id,
      payloadHash,
      facts: {
        ...facts,
        notices: facts.notices.map(({ evidence, ...notice }) => ({
          ...notice,
          urls: evidence.map(({ url }) => url),
        })),
      },
    }));
  expect(facts(warned)).toEqual(facts(baseline));
  expect(warned.diagnostics).toEqual([
    expect.objectContaining({
      code: 'unrecognized-status-notice',
      evidence: [
        expect.objectContaining({ url: home, captureHash: programme.captureHash, locator }),
      ],
    }),
  ]);
  for (const url of [detailUrl, 'https://official.example/unfetched']) {
    const rejected = await replay([url]);
    expect(rejected.scopeComplete).toBe(false);
    expect(rejected.observations).toEqual([]);
  }
});

it.each([
  ['continuous range', null, '2027-01-31', true],
  ['range ending on the first scoped day', null, '2027-01-28', true],
  ['range ending before scope', null, '2027-01-27', false],
  ['discrete date-only slot', null, null, false],
  ['timed performance with a later end', '20:15', '2027-01-31', false],
] as const)('checks bounded scope for a %s', async (_case, time, end, inScope) => {
  const outcome = await rowGraph(
    [
      {
        title: 'Snooker German Masters',
        locator: '#programme',
        room: 'location:synthetic',
        eventUrl: '/snooker',
        show: { date: '2027-01-25', time },
        end: end === null ? null : { date: end, time: null },
      },
    ],
    null,
    'run:rows',
    '2026-10-30T07:47:25.412Z',
    { kind: 'date-bounded', from: '2027-01-28', to: '2027-01-28' },
  );
  if (inScope) {
    expect(outcome.status).toBe('success');
    expect(outcome.observations).toHaveLength(1);
    expect(outcome.observations[0]?.facts.schedule).toMatchObject({
      show: { localDate: '2027-01-25', localTime: null },
      end: { localDate: end, localTime: null },
    });
  } else {
    expect(outcome.observations).toEqual([]);
    expect(outcome.diagnostics.map(({ code }) => code)).toContain('transition-row-out-of-scope');
  }
});

it('builds stable row identity and evidence in the staged graph without delegating clocks or history', async () => {
  const common = {
    title: 'Same programme',
    rawDateText: '25.10.2026',
    room: 'location:synthetic',
    eventUrl: '/tour',
    ticketUrls: ['/tickets'],
  };
  const rows = [
    {
      ...common,
      locator: '#matinee',
      show: { date: '2026-10-25', time: '02:30', rawTimeText: '02:30 Uhr' },
    },
    {
      ...common,
      locator: '#evening',
      show: { date: '2026-10-25', time: '20:15' },
      noticeText: 'Room may change',
    },
    {
      ...common,
      locator: '#native',
      nativeId: 'slot-17',
      show: { date: '2026-10-25', time: null },
    },
  ];
  const prior = await rowGraph(rows);
  const next = await rowGraph([...rows].reverse(), prior, 'run:repeat', '2026-10-23T10:00:00.000Z');
  expect(next.status).toBe('success');
  expect(next.observations).toHaveLength(3);
  expect(next.observations.map((o) => [o.id, o.payloadHash])).toEqual(
    prior.observations.map((o) => [o.id, o.payloadHash]),
  );
  const [matinee, evening, native] = ['#matinee', '#evening', '#native'].map((locator) =>
    next.observations.find((o) => o.evidence[0]?.locator === locator)!,
  );
  expect(matinee!.facts.schedule.show).toMatchObject({
    resolution: 'ambiguous',
    instant: null,
    offset: null,
    rawText: '02:30 Uhr',
  });
  expect(evening!.facts.schedule.show).toMatchObject({
    resolution: 'resolved',
    instant: '2026-10-25T19:15:00.000Z',
    offset: '+01:00',
  });
  expect(native!.identity).toMatchObject({
    keyStrength: 'native_performance_id',
    occurrenceKey: 'native:slot-17',
  });
  expect(native!.facts.schedule.show).toMatchObject({
    resolution: 'date_only',
    localTime: null,
    instant: null,
  });
  expect(evening!.facts.notices[0]).toMatchObject({
    text: 'Room may change',
    evidence: [
      {
        runId: 'run:repeat',
        captureHash: digest(JSON.stringify([...rows].reverse())),
        url: home,
        locator: '#evening',
      },
    ],
  });
  expect(evening).toMatchObject({
    firstSeenAt: '2026-10-22T10:00:00.000Z',
    lastSeenAt: '2026-10-23T10:00:00.000Z',
    lastConfirmedRunId: 'run:repeat',
  });
  expect(
    (await rowGraph([{ ...rows[0], payloadHash: 'forged' }])).diagnostics.map((d) => d.code),
  ).toContain('transition-row-invalid');
});

it('stages a relocation with historical time and room without inventing a destination', async () => {
  const notice = {
    kind: 'relocation',
    text: 'The event will no longer take place in the main hall.',
    priorSchedule: { show: { date: '2026-10-25', time: '02:15' } },
    priorLocationIds: ['location:synthetic'],
  };
  const row = { title: 'Relocated concert', locator: '#relocation', notices: [notice] };
  const result = await rowGraph([row]);
  expect(result.scopeComplete).toBe(false);
  expect(result.diagnostics.map((d) => d.code)).toContain('required-room-missing');
  expect(result.observations[0]?.facts).toMatchObject({
    kind: 'notice',
    locationIds: [],
    schedule: { show: null },
    notices: [
      {
        ...notice,
        priorSchedule: {
          show: {
            localDate: '2026-10-25',
            localTime: '02:15',
            resolution: 'ambiguous',
            instant: null,
          },
        },
        replacementOccurrenceId: null,
        evidence: [{ url: home, locator: '#relocation' }],
      },
    ],
  });
  const malformed = await rowGraph([
    { ...row, notices: [{ ...notice, priorLocationIds: ['location:unregistered'] }] },
  ]);
  expect(malformed.scopeComplete).toBe(false);
  expect(malformed.observations).toEqual([]);
  expect(malformed.diagnostics.map((d) => d.code)).toContain('transition-row-invalid');
});

it('warns about aggregate optional field loss even when no previous key matches', async () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({
    title: `Show ${i}`,
    locator: `#slot-${i}`,
    room: 'location:synthetic',
    nativeId: `previous-${i}`,
    show: { date: '2026-10-25', time: '20:15' },
  }));
  const prior = await rowGraph(rows);
  expect(prior.status).toBe('success');
  const next = await rowGraph(
    rows.map((row, i) => ({
      ...row,
      nativeId: `next-${i}`,
      show: { ...row.show, time: i < 4 ? null : row.show.time },
    })),
    prior,
    'run:regression',
  );
  expect(next.observations).toHaveLength(10);
  expect(next.status).toBe('success');
  expect(next.diagnostics.map((d) => d.code)).toContain('field-regression-showTime');
});

it('accepts adding, typing and removing a status badge on the same dated occurrence', async () => {
  const row = {
    title: 'Cancelled performance',
    locator: '#show',
    noticeText: 'Abgesagt',
    nativeId: 'booking',
    room: 'location:synthetic',
    eventUrl: '/show',
    show: { date: '2026-10-25', time: '20:15' },
  };
  const previous = await rowGraph([{ ...row, noticeText: null }]);
  const added = await rowGraph([row], previous, 'run:added');
  expect(added.status).toBe('success');
  added.observations[0]!.facts.lifecycle = 'unknown';
  added.observations[0]!.facts.notices[0]!.kind = 'other';
  const typed = await rowGraph([row], added, 'run:typed');
  expect(typed.status).toBe('success');
  expect(typed.observations[0]?.facts.notices[0]).toMatchObject({
    kind: 'cancellation',
    text: 'Abgesagt',
  });

  const lost = await rowGraph([{ ...row, noticeText: null }], typed, 'run:lost');
  expect(lost.status).toBe('success');
  expect(lost.observations[0]?.id).toBe(previous.observations[0]?.id);
  expect(lost.observations[0]?.facts).toEqual(previous.observations[0]?.facts);
  expect(lost.diagnostics.map((d) => d.code)).toContain('optional-field-loss');
});

it('logs an undated announcement without treating it as inventory or a dropped row', async () => {
  const listing = {
    rows: [
      {
        title: 'Autumn concert',
        locator: '#programme article',
        show: { date: '2026-10-25', time: null },
      },
    ],
    nonEventLocators: ['#january-teaser'],
  };
  const source = await rowGraph(listing);
  expect(source.status).toBe('success');
  expect(source.observations.map((row) => row.facts.title)).toEqual(['Autumn concert']);
  expect(source.partitions[0]?.recordCount).toBe(1);
  expect(source.diagnostics.map((d) => d.code)).not.toContainEqual(
    expect.stringMatching(/^row-dropped-/),
  );
  expect(source.diagnostics).toContainEqual(
    expect.objectContaining({
      code: 'non-event-block-skipped',
      evidence: [
        expect.objectContaining({
          locator: '#january-teaser',
          url: home,
          captureHash: digest(JSON.stringify(listing)),
        }),
      ],
    }),
  );
  const noEvents = await rowGraph({ ...listing, rows: [] });
  expect(noEvents.status).toBe('partial');
  expect(noEvents.diagnostics.map((d) => d.code)).toContain('unexplained-empty');
});

it.each([
  ['title', { title: '' }, 'known-event-required-field-lost'],
  ['invalid date', { show: { date: '2026-02-30', time: null } }, 'known-event-required-field-lost'],
  ['date replaced with a status notice', { show: null }, 'critical-field-loss-review'],
] as const)(
  'reviews loss of a known occurrence’s %s below the row-drop limit',
  async (_field, change, code) => {
    const rows = Array.from({ length: 5 }, (_, i) => ({
      title: `Concert ${i}`,
      locator: `#show-${i}`,
      nativeId: `show-${i}`,
      show: { date: '2026-10-25', time: null },
    }));
    const previous = await rowGraph(rows);
    const result = await rowGraph(
      [{ ...rows[0], ...change, noticeText: 'Postponed' }, ...rows.slice(1)],
      previous,
      'run:missing-fact',
    );
    expect(result.status).toBe('partial');
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code,
        evidence: [expect.objectContaining({ locator: '#show-0' })],
      }),
    );
  },
);

it.each([
  [30, 1, 'accepted'],
  [30, 8, 'quarantined'],
  [30, 6, 'quarantined'], // Exactly 20%, but over the absolute limit.
  [9, 2, 'quarantined'], // Below the absolute limit, but over 20%.
  [25, 5, 'accepted'],
] as const)(
  'applies the venue row-drop limit to %i rows with %i bad rows',
  async (listed, bad, disposition) => {
    const rows = Array.from({ length: listed }, (_, i) => ({
      title: i >= 1 && i <= bad ? ' ' : `Show ${i + 1}`,
      locator: `#show-${i + 1}`,
      show: { date: '2026-10-25', time: '20:15' },
      room: 'location:synthetic',
      eventUrl: `/show-${i + 1}`,
    }));
    const body = JSON.stringify(rows);
    const captureHash = digest(body);
    const adapter = createVenueAdapter(rowBundle, () => ({
      state: {},
      page: {
        rows,
        links: [],
        termination: 'source-end',
        emptyEvidence: false,
        hydrationMatched: true,
        scopeProven: true,
        locationIds: ['location:synthetic'],
        evidenceLocator: '#programme',
      },
    }));
    const result = await adapter.collect(
      { runId: RunIdSchema.parse('run:rows'), scope: { kind: 'all-published' } },
      {
        clock: () => now,
        transport: {
          async get(url) {
            return {
              url,
              status: 200,
              body: Buffer.from(body),
              contentType: 'application/json',
              attempts: 1,
              capture: { sha256: captureHash, bodyPath: 'unused', provenancePath: 'unused' },
            };
          },
        },
      },
    );
    expect(result.disposition).toBe(disposition);
    expect(result.reasons.some(({ code }) => code === 'row-drop-limit-exceeded')).toBe(
      disposition === 'quarantined',
    );
    const source = result.sources[0]!;
    expect(source.observations).toHaveLength(listed - bad);
    // Consume the actual JavaScript CLI module through the two report projections used here.
    type Results = Pick<CollectionReport, 'results'>;
    const { eventRowsMarkdown, incidentSummary } = await vi.importActual<{
      eventRowsMarkdown(collection: Results, registry: ProviderRegistry): string;
      incidentSummary(
        collection: Results,
        registry: ProviderRegistry,
      ): {
        providers: { droppedRows?: unknown[] }[];
      };
    }>('../../../scripts/collection/diagnostics.mjs');
    expect(eventRowsMarkdown({ results: [result] }, rowBundle.registry)).toContain(
      `| venue:synthetic | ${listed} | ${listed - bad} | ${bad} |`,
    );
    const { providers } = incidentSummary({ results: [result] }, rowBundle.registry);
    const droppedRows = providers[0]?.droppedRows;
    expect(droppedRows).toHaveLength(bad);
    expect(droppedRows?.[0]).toEqual({
      code: 'row-dropped-missing-title',
      sourceId: source.sourceId,
      row: 2,
      captureHash,
    });
    expect(source.diagnostics[0]?.evidence[0]).toMatchObject({
      captureHash,
      url: home,
      locator: 'row:2',
    });
  },
);

it('stages row field fallbacks, invalid optionals and typed literal notices in graph replay', async () => {
  const row = {
    title: 'Test performance',
    show: { date: '2026-10-25', time: '25:15' },
    ticketUrls: ['javascript:void(0)'],
  };
  const source = await rowGraph([
    { ...row, locator: '#cancelled', nativeId: 'cancelled', noticeText: 'Abgesagt', doors: 'late' },
    {
      ...row,
      locator: '#postponed',
      nativeId: 'postponed',
      noticeText: 'Postponed',
      room: 'location:unknown',
    },
    { ...row, locator: '#notice', nativeId: 'notice', noticeText: 'A different arrangement' },
    { ...row, locator: '#bad-date', show: { date: '2026-02-30', time: null } },
    { ...row, locator: '#bad-url', eventUrl: 'https://user:pass@official.example/show' },
  ]);
  expect(source.status).toBe('success');
  const [cancelled, notice, postponed] = source.observations;
  expect(cancelled).toMatchObject({
    eventUrl: home,
    ticketUrls: [],
    facts: {
      lifecycle: 'cancelled',
      notices: [{ kind: 'cancellation', text: 'Abgesagt' }],
      schedule: { show: { localDate: '2026-10-25', localTime: null }, doors: null },
      locationIds: ['location:synthetic'],
    },
  });
  expect(notice?.facts).toMatchObject({
    lifecycle: 'unknown',
    notices: [{ kind: 'other', text: 'A different arrangement' }],
  });
  expect(postponed?.facts).toMatchObject({
    lifecycle: 'postponed',
    notices: [{ kind: 'postponement', text: 'Postponed' }],
    locationIds: ['location:synthetic'],
  });
  expect(source.diagnostics.map(({ code, evidence }) => [code, evidence[0]?.locator])).toEqual(
    expect.arrayContaining([
      ['invalid-show-time', '#cancelled'],
      ['event-url-fallback', '#cancelled'],
      ['room-fallback', '#postponed'],
      ['invalid-doors', '#cancelled'],
      ['invalid-ticket-url', '#cancelled'],
      ['unrecognized-status-notice', '#notice'],
      ['row-dropped-missing-date', 'row:4'],
      ['row-dropped-missing-event-url', 'row:5'],
    ]),
  );
});

it('keeps an uncorroborated clock date-only and warns only for that row', async () => {
  const show = { date: '2026-10-25', time: null, rawTimeText: 'Beginn 19:45 Uhr' };
  const source = await rowGraph([
    { title: 'Visible clock', locator: '#visible', nativeId: 'a', show, unusableShowTime: true },
    { title: 'Date only', locator: '#date', nativeId: 'b', show: { ...show, rawTimeText: null } },
  ]);
  expect(source.status).toBe('success');
  expect(source.observations.map(({ facts }) => facts.schedule.show)).toMatchObject([
    { localDate: '2026-10-25', localTime: null, instant: null, rawText: 'Beginn 19:45 Uhr' },
    { localDate: '2026-10-25', localTime: null, instant: null, rawText: null },
  ]);
  expect(
    source.diagnostics
      .filter(({ code }) => code.includes('show-time'))
      .map(({ code, evidence }) => [code, evidence[0]?.locator]),
  ).toEqual([['unusable-show-time', '#visible']]);
});

it('warns when a row selects a served fallback instead of the first registered room', async () => {
  const bundle = structuredClone(rowBundle);
  const main = bundle.registry.locations[0]!;
  const building = ProviderRegistrySchema.shape.locations.element.parse({
    ...main,
    id: 'location:synthetic-building',
    name: 'Synthetic building',
  });
  bundle.registry.locations.push(building);
  bundle.registry.sources[0]!.servedLocationIds.push(building.id);
  bundle.registry.venues[0]!.locationIds.push(building.id);
  bundle.registry.providers[0]!.locationIds.push(building.id);
  const first = {
    title: 'Fallback performance',
    show: { date: '2026-11-21', time: '20:00' },
    locator: '#fallback',
    fallbackRoom: building.id,
    nativeId: 'a',
  };
  const page = response(home, {
    locationIds: [main.id, building.id],
    rows: [
      first,
      { ...first, locator: '#known', nativeId: 'b', room: main.id },
      { ...first, locator: '#default', nativeId: 'c', fallbackRoom: undefined },
    ],
  });
  const source = await replayRows({ responses: [page] }, bundle);
  expect(source.status, JSON.stringify(source.diagnostics)).toBe('success');
  expect(source.observations.map(({ facts }) => facts.locationIds)).toEqual([
    [building.id],
    [main.id],
    [main.id],
  ]);
  expect(
    source.diagnostics
      .filter(({ code }) => code === 'room-fallback')
      .map(({ evidence }) => [evidence[0]?.locator, evidence[0]?.captureHash]),
  ).toEqual([
    ['#fallback', page.captureHash],
    ['#default', page.captureHash],
  ]);

  const invalid = await replayRows({
    responses: [response(home, [{ ...first, fallbackRoom: building.id }])],
  });
  expect(invalid.observations).toEqual([]);
  expect(invalid.diagnostics.map(({ code }) => code)).toContain('transition-fallback-room');
});

it('same shared engine replays full pagination, future dates, changed layout and previous-good facts', async () => {
  const bundle = VenueBundleResponseSchema.parse(syntheticBundle());
  for (const scenario of scenarios()) {
    const input = ReplayInputSchema.parse(scenarioInput(scenario));
    const source = bundle.registry.sources[0]!;
    const output = await runVenueMachine(
      {
        source,
        ...input,
        contract: {
          ...bundle.contract.sources[0],
          initialState: bundle.contract.initialState,
          stateBytes: bundle.contract.stateBytes,
        },
      },
      syntheticTransition,
      async (wire) => {
        const found = input.responses.find((r) => (r.requestedUrl ?? r.url) === wire.url);
        if (!found) throw Error('missing');
        return found;
      },
      digest,
    );
    expect(output).toEqual(scenario.expected);
    SourceOutcomeSchema.parse((output as { source: unknown }).source);
  }
});

it.each([
  [[1_327_571], 'success', 1, undefined],
  [[2_097_152], 'success', 1, undefined],
  [[2_097_153], 'failed', 0, 'response-size-limit'],
  [[...Array<number>(4).fill(2_097_152), 512], 'success', 5, undefined],
] as const)(
  'measures individual page limits in UTF-8 bytes: %j',
  async (sizes, status, parsedPages, code) => {
    const bundle = VenueBundleResponseSchema.parse(syntheticBundle());
    const responses = sizes.map((size, index) => {
      const page = response(`${home}?page=${index}`, {
        rows: [row(`show-${index}`, `Show ${index}`)],
        next: index + 1 < sizes.length ? `${home}?page=${index + 1}` : null,
      });
      const padding = size - Buffer.byteLength(page.body);
      const body = page.body.replace(
        /}$/,
        `,"padding":"${'é'.repeat(Math.floor((padding - 13) / 2))}${'x'.repeat((padding - 13) % 2)}"}`,
      );
      expect(Buffer.byteLength(body)).toBe(size);
      return { ...page, body, captureHash: digest(body) };
    });
    const input = { ...scenarioInput(scenarios()[0]!), responses };
    expect(ReplayInputSchema.safeParse(input).success).toBe(code !== 'response-size-limit');
    const output = (await runVenueMachine(
      {
        ...input,
        source: { ...bundle.registry.sources[0]!, entryUrls: [responses[0]!.url] },
        contract: {
          ...bundle.contract.sources[0],
          initialState: bundle.contract.initialState,
          stateBytes: bundle.contract.stateBytes,
        },
      },
      (transitionInput, helpers) => {
        const { response } = transitionInput as { response: { body: string; captureHash: string } };
        if (helpers.sha256(response.body) !== response.captureHash) throw Error('unexpected-body');
        return syntheticTransition(transitionInput, helpers);
      },
      async ({ url }) => responses.find((page) => page.url === url),
      digest,
    )) as { source: unknown };
    const result = SourceOutcomeSchema.parse(output.source);
    expect(result.status).toBe(status);
    expect(result.observations.map((entry) => entry.facts.title)).toEqual(
      Array.from({ length: parsedPages }, (_, index) => `Show ${index}`),
    );
    expect(result.diagnostics[0]?.code).toBe(code);
  },
);

it('retains the unreviewed limits and requires the exact reviewed raised attempt sum', () => {
  const input = syntheticBundle();
  const source = input.registry.sources[0]!;
  source.maxRequests = 128;
  source.maxDurationMs = 300_000;
  expect(VenueBundleResponseSchema.safeParse(input).success).toBe(true);
  source.maxRequests = 129;
  expect(VenueBundleResponseSchema.safeParse(input).success).toBe(false);
  expect(
    VenueBundleResponseSchema.safeParse({ ...input, reviewedRequestBudget: 130 }).success,
  ).toBe(false);
  expect(
    VenueBundleResponseSchema.safeParse({ ...input, reviewedRequestBudget: 129 }).success,
  ).toBe(true);
  expect(
    VenueWorkerBundleResponseSchema.safeParse({ ...input, reviewedRequestBudget: 129 }).success,
  ).toBe(false);
  source.maxDurationMs++;
  expect(
    VenueBundleResponseSchema.safeParse({ ...input, reviewedRequestBudget: 129 }).success,
  ).toBe(false);
  source.maxDurationMs--;
  source.maxRequests = 3_001;
  expect(
    VenueBundleResponseSchema.safeParse({ ...input, reviewedRequestBudget: 3_001 }).success,
  ).toBe(false);
});

it('bounds saved raw bytes independently of response count', () => {
  const input = scenarioInput(scenarios()[0]!);
  const fullPage = { ...input.responses[0]!, body: 'é'.repeat(1024 * 1024) };
  const fullGraph = Array.from({ length: 64 }, () => fullPage);
  expect(ReplayInputSchema.safeParse({ ...input, responses: fullGraph }).success).toBe(true);
  expect(
    ReplayInputSchema.safeParse({ ...input, responses: [...fullGraph, input.responses[0]!] })
      .success,
  ).toBe(false);
  const tinyPage = input.responses[0]!;
  const fullCount = Array.from({ length: 3_000 }, () => tinyPage);
  expect(ReplayInputSchema.safeParse({ ...input, responses: fullCount }).success).toBe(true);
  expect(
    ReplayInputSchema.safeParse({ ...input, responses: [...fullCount, tinyPage] }).success,
  ).toBe(false);
});

// Exact-head generated CI pulls this image. Ordinary Node-only runs do not.
it.skipIf(
  !existsSync('/var/run/docker.sock') ||
    spawnSync(
      '/usr/bin/docker',
      ['--host', 'unix:///var/run/docker.sock', 'image', 'inspect', HOSTED_LEGACY_REPLAY_IMAGE],
      { stdio: 'ignore', timeout: 5000 },
    ).status !== 0,
)(
  'replays a 145-page graph over 8 MiB inside the unchanged sandbox',
  async () => {
    reportHostedIsolationOnFailure();
    const raw = syntheticBundle();
    raw.registry.sources[0]!.maxRequests = 200;
    const bundle = VenueBundleResponseSchema.parse({ ...raw, reviewedRequestBudget: 200 });
    const pages = new Map<string, Buffer>();
    const observations = [];
    const responses = [];
    const padding = 'é'.repeat(30_000);
    for (let i = 0; i < 145; i++) {
      const event = row(`show-${String(i).padStart(3, '0')}`, `Show ${i}`);
      const page = response(i === 0 ? home : `${home}?page=${i}`, {
        rows: [event],
        next: i < 144 ? `${home}?page=${i + 1}` : null,
        padding,
      });
      pages.set(page.captureHash, Buffer.from(page.body));
      observations.push(expectedObservation(event, page));
      responses.push(page);
    }
    expect([...pages.values()].reduce((bytes, page) => bytes + page.length, 0)).toBeGreaterThan(
      8_388_608,
    );
    const input = ReplayGraphManifestSchema.parse({
      ...scenarioInput(scenarios()[0]!),
      responses: responses.map(({ body: _body, ...metadata }) => metadata),
    });
    const body = canonical(input);
    const code = graphWrapper(bundle.parser.code, bundle);
    const sandbox = createHostedVenueIsolation();
    expect((await sandbox.verify()).verified).toBe(true);
    const request = {
      schemaVersion: 1 as const,
      artifact: { language: 'javascript-module' as const, code, sha256: digest(code) },
      fixtures: [{ id: 'large-graph', body, sha256: digest(body) }],
    };
    const graphPages = {
      sourceId: input.sourceId,
      hashes: responses.map(({ captureHash }) => captureHash),
      async read(hash: string) {
        return pages.get(hash)!;
      },
    };
    expect(
      await sandbox.executeGraphDigest(
        request,
        undefined,
        venueParsingClosureHash(),
        venueEngineHash(),
        graphPages,
      ),
    ).toMatchObject({
      status: 'accepted',
      value: {
        results: [{ value: { sha256: digest(canonical(expectedValue(responses, observations))) } }],
      },
    });
    const lastHash = graphPages.hashes.at(-1)!;
    pages.set(lastHash, Buffer.from('tampered page'));
    expect(
      await sandbox.executeGraphDigest(
        request,
        undefined,
        venueParsingClosureHash(),
        venueEngineHash(),
        graphPages,
      ),
    ).toEqual({
      status: 'rejected',
      code: 'graph-page-hash-or-size',
    });
  },
  45_000,
);

it.skipIf(!process.env.GITHUB_ACTIONS && !existsSync('/var/run/docker.sock'))(
  'accepts the Zig Zag programme when its complete feed exceeds 2 MiB',
  async () => {
    const { replayCases } = await import('../acceptance/venue-acceptance.js');
    const { generatedProviders } = await import('../src/generated-venues/index.js');
    const fixture = new URL(
      './fixtures/zig-zag-jazz-club/programme-v1-replay.json',
      import.meta.url,
    );
    const cases = JSON.parse(await readFile(fixture, 'utf8'));
    const { input, expected } = cases.find((row: { id: string }) => row.id === 'training');
    const [response] = input.responses;
    const body = response.body.replace(/}$/, `,"siteMetadata":"${'é'.repeat(1_100_000)}"}`);
    const captureHash = digest(body);
    expect(Buffer.byteLength(body)).toBeGreaterThan(2_097_152);
    const largeFeed = { ...input, responses: [{ ...response, body, captureHash }] };
    ReplayInputSchema.parse(largeFeed);
    const entry = generatedProviders.find((row) => row.slug === 'zig-zag-jazz-club' && row.active);
    expect(entry).toBeDefined();
    await replayCases(await entry!.load(), [
      {
        id: 'large-feed',
        input: largeFeed,
        expected: JSON.parse(
          JSON.stringify(expected).replaceAll(response.captureHash, captureHash),
        ),
      },
    ]);
  },
  20_000,
);

it.skipIf(!process.env.GITHUB_ACTIONS && !existsSync('/var/run/docker.sock'))(
  'round-trips response bytes and hash through hosted frames with Unicode line separators',
  async () => {
    const body = 'programme\u2028middle\u2029end' + 'a'.repeat(1_300_000);
    const result = await withHostedTransition(
      'export function transition({ response }, helpers) { return { body: response.body, sha256: helpers.sha256(response.body) }; }',
      AbortSignal.timeout(15_000),
      (transition) => transition({ response: { body } }),
    );
    expect(result).toEqual({ body, sha256: digest(body) });
  },
  20_000,
);

it('registry/source contracts and self-contained module syntax are enforced without running candidate code', () => {
  expect(() => VenueBundleResponseSchema.parse(syntheticBundle())).not.toThrow();
  for (const code of [
    'export function transition(){return fetch("https://outside.invalid");}',
    'import fs from "node:fs";export function transition(){}',
    '// @ts-nocheck\nexport function transition(){}',
    'const x=JSON.parse("{}"); export function transition(){}',
    'export function transition(){return Math.random();}',
    'export function transition(){return [].constructor;}',
  ])
    expect(() => assertVenueParser(code)).toThrow();
  expect(() =>
    assertVenueParser(
      '/** @param {any} x */ export function transition(x){return {text:"@ts-nocheck",state:x};}',
    ),
  ).not.toThrow();
  const b = syntheticBundle();
  b.contract.sources[0]!.terminationRule = 'unreviewed';
  expect(() => VenueBundleResponseSchema.parse(b)).toThrow();
});
it('graph validation remains unavailable without actual isolation and never treats it as acceptance', async () => {
  const f = await setup();
  const suiteHash = await freezeVenueReplaySuite(f.store, f.suite);
  const replayHash = await replayVenueBundle(f.store, {
    bundleHash: f.bundleHash,
    suiteHash,
    compilerDirectory: '/not-a-compiler',
  });
  const report = await f.store.load(replayHash, VenueReplayReportSchema);
  expect(report.outcome).toBe('unavailable');
  expect(report.results).toEqual([]);
  expect(report.engineHash).toBe(venueEngineHash());
  expect(report.helperClosureHash).toBe(venueParsingClosureHash());
});

it('binds every staged runtime file and gives native and staged helpers the same inputs and answers', async () => {
  const { dir, bundle } = await setup();
  const staged = join(dir, 'venue-parsing');
  const actual = await stageVenueParsing(dir);
  const files = (await readdir(staged, { recursive: true, withFileTypes: true })).filter((file) =>
    file.isFile(),
  );
  const paths = files
    .map((file) =>
      join(file.parentPath, file.name)
        .slice(staged.length + 1)
        .replaceAll('\\', '/'),
    )
    .sort();
  expect(paths).toEqual(
    expect.arrayContaining([
      'venue-helpers.js',
      'html.js',
      'primitives.js',
      'civil-time.js',
      'package.json',
      'node_modules/htmlparser2/package.json',
      'node_modules/domutils/package.json',
      'node_modules/entities/package.json',
    ]),
  );
  const expected = digest(
    JSON.stringify(
      await Promise.all(
        paths.map(async (path) => ({ path, sha256: digest(await readFile(join(staged, path))) })),
      ),
    ),
  );
  expect(actual).toBe(expected);
  expect(venueParsingClosureHash()).toBe(expected);
  const second = await mkdtemp(join(dir, 'second-'));
  expect(await stageVenueParsing(second)).toBe(expected);
  const helpers = venueParsingHelpers(resolveBerlinCivilTime);
  const date = '2026-10-25',
    time = '02:30';
  const isolated = JSON.parse(
    execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
  import {venueParsingHelpers} from './venue-parsing/venue-helpers.js';
  import {resolveBerlinCivilTime} from './venue-parsing/civil-time.js';
  const helpers=venueParsingHelpers(resolveBerlinCivilTime);
  console.log(JSON.stringify([helpers.decodeEntities('A&amp;B'),helpers.resolveBerlinCivilTime('${date}','${time}')]));
 `,
      ],
      { cwd: dir, encoding: 'utf8' },
    ),
  );
  expect(isolated).toEqual(['A&B', helpers.resolveBerlinCivilTime(date, time)]);

  const scenario = scenarios()[0]!,
    input = ReplayInputSchema.parse(scenarioInput(scenario));
  // Run only the checked-in synthetic transition; this is not Docker capability qualification.
  expect(await stageVenueEngine(dir, '0'.repeat(64))).toBe(false);
  expect(await stageVenueEngine(dir, venueEngineHash())).toBe(true);
  await writeFile(join(dir, 'graph.mjs'), graphWrapper(bundle.parser.code, bundle));
  const stagedGraph = JSON.parse(
    execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
  import {createHash} from 'node:crypto';
  import {parse} from './graph.mjs';
  console.log(JSON.stringify(await parse({body:process.argv[1],hash:text=>createHash('sha256').update(text).digest('hex')})));
 `,
        JSON.stringify(input),
      ],
      { cwd: dir, encoding: 'utf8' },
    ),
  );
  expect(stagedGraph).toEqual(scenario.expected);
  const adapter = createVenueAdapter(bundle, syntheticTransition);
  const result = await adapter.collect(
    { runId: RunIdSchema.parse(input.runId), scope: input.scope },
    {
      clock: () => now,
      transport: {
        async get(url) {
          const found = scenario.responses.find((r) => r.url === url)!;
          return {
            url,
            status: 200,
            contentType: 'application/json',
            body: Buffer.from(found.body),
            attempts: 1,
            capture: { sha256: found.captureHash, bodyPath: 'unused', provenancePath: 'unused' },
          };
        },
      },
    },
  );
  const registry = combineGeneratedRegistry(
    { schemaVersion: 1, venues: [], locations: [], sources: [], providers: [] },
    [bundle],
  );
  const version = digest(JSON.stringify([bundle.providerId, bundle.version, expected]));
  expect(bundle.registry.sources[0]!.adapterVersion).toBe('v1');
  expect(result.sources[0]).toEqual({ ...stagedGraph.source, adapterVersion: version });
  expect(
    venueHealthRun({
      schemaVersion: 1,
      registry,
      results: [result],
      runId: result.runId,
      startedAt: now,
      finishedAt: now,
    }).providers[0]!.adapterVersions,
  ).toEqual([version]);
  const installation = JSON.parse(
    Object.entries(installationFiles(bundle, 'a'.repeat(64))).find(([path]) =>
      path.endsWith('/installation.json'),
    )![1],
  );
  expect(installation.helperClosureHash).toBe(expected);
  expect(installation.runtimeContractHash).toBe(
    digest(JSON.stringify({ core: installation.runtimeCoreHash, helperClosureHash: expected })),
  );
});

it('requalifies an immutable install without changing its effective checkpoint registry', () => {
  const incumbent = VenueBundleResponseSchema.parse(syntheticBundle());
  const replacement = { ...incumbent, version: 'v2', registryVersion: incumbent.version };
  const baseline = ProviderRegistrySchema.parse({
    schemaVersion: 1,
    venues: [],
    locations: [],
    sources: [],
    providers: [],
  });
  expect(
    combineGeneratedRegistry(baseline, [VenueBundleResponseSchema.parse(replacement)]),
  ).toEqual(combineGeneratedRegistry(baseline, [incumbent]));
  expect(VenueWorkerBundleResponseSchema.safeParse(replacement).success).toBe(false);
});

it('held-out response overlap and incomplete per-source suites are rejected', async () => {
  const f = await setup();
  const bad = structuredClone(f.suite);
  bad.cases[1]!.inputHash = bad.cases[0]!.inputHash;
  await expect(freezeVenueReplaySuite(f.store, bad)).rejects.toThrow();

  const [training, held] = scenarios();
  const input = scenarioInput(held!);
  const pages = await Promise.all(
    input.responses.map(async ({ body, ...page }) => ({
      ...page,
      captureHash: await f.store.put(body),
    })),
  );
  const manifest = ReplayGraphManifestSchema.parse({ ...input, responses: pages });
  const suite = structuredClone(f.suite);
  suite.cases[1]!.inputHash = await f.store.put(canonical(manifest));
  await expect(freezeVenueReplaySuite(f.store, suite)).resolves.toMatch(/^[a-f0-9]{64}$/);
  manifest.responses[1]!.captureHash = await f.store.put(training!.responses[0]!.body);
  suite.cases[1]!.inputHash = await f.store.put(canonical(manifest));
  await expect(freezeVenueReplaySuite(f.store, suite)).rejects.toThrow(
    'Source-body train/held-out overlap',
  );
});
it('installer projections preserve exact model code and immutable source versions; no synthetic installation enters a checkout', async () => {
  const bundle = syntheticBundle(),
    files = installationFiles(bundle, 'a'.repeat(64));
  expect(files['apps/event-collector/src/generated-venues/synthetic/v1/parser.mjs']).toBe(
    bundle.parser.code,
  );
  expect(
    JSON.parse(files['apps/event-collector/src/generated-venues/synthetic/v1/bundle.json']!),
  ).toEqual(bundle);
  expect(gitBlobSha('hello\n')).toBe('ce013625030ba8dba906f756967f9e9ca394464a');
  expect(
    catalogIndex([
      {
        slug: 'synthetic',
        version: 'v1',
        providerId: bundle.providerId,
        promotionHash: 'a'.repeat(64),
        active: false,
      },
    ]),
  ).toContain("load:()=>import('./synthetic/v1/adapter.js')");
});
it('accepts 1,024 catalog rows and rejects the next row', () => {
  const rows = Array.from({ length: 1025 }, (_, i) => ({
    slug: 'synthetic',
    version: `v${i + 1}`,
    providerId: 'synthetic',
    promotionHash: 'a'.repeat(64),
    active: i === 0,
  }));
  expect(catalogIndex(rows.slice(0, 1024))).toContain("import('./synthetic/v1024/adapter.js')");
  expect(() => catalogIndex(rows)).toThrow(/<=1024 items/);
});
it('a reviewed synthetic install writes an active exact package without activating existing inactive venues or allowing repository apply', async () => {
  const { dir, store, bundle, bundleHash, suite } = await setup();
  const { result } = await syntheticWorker({ orchestrateVenueWorker, store, root: dir });
  expect(result.report.bundleHash).toBe(bundleHash);
  const suiteHash = await freezeVenueReplaySuite(store, suite);
  // Model the installer input only. Real compiler/isolation is covered by the opt-in bridge, not this test.
  const parserHash = digest(bundle.parser.code);
  const isolation = {
    verified: true,
    image: ISOLATION_IMAGE,
    architecture: 'arm64',
    version: ISOLATION_VERSION,
    probes: [{ cleanupConfirmed: true }],
  };
  const replayHash = await store.save(VenueReplayReportSchema, {
    schemaVersion: 1,
    kind: 'venue-graph-replay',
    bundleHash,
    suiteHash,
    engineHash: venueEngineHash(),
    runtimeContractHash: generatedRuntimeContractHash(),
    helperClosureHash: venueParsingClosureHash(),
    parserHash,
    wrapperHash: digest(graphWrapper(bundle.parser.code, bundle)),
    isolation,
    compilation: {
      status: 'passed',
      candidateHash: parserHash,
      compilerVersion: COMPILER_VERSION,
      compilerFilesHash: digest(JSON.stringify(COMPILER_FILES)),
      exitCode: 0,
      signal: null,
      error: null,
    },
    outcome: 'passed',
    results: suite.cases.map(({ id, expectation }) => {
      const hash = digest(canonical(expectation.value));
      return { id, passed: true, status: 'accepted', expectedHash: hash, actualHash: hash };
    }),
  });
  const baselineRegistryHash = await store.save(ProviderRegistrySchema, {
    schemaVersion: 1,
    venues: [],
    locations: [],
    sources: [],
    providers: [],
  });
  const reviewInput = {
    workerReportHash: result.reportHash!,
    replayHash,
    baselineRegistryHash,
    previous: { kind: 'new-provider' },
    review: {
      reviewer: 'synthetic-test',
      kind: 'simulation',
      reviewedAt: now,
      evidenceHash: await store.put('synthetic review'),
      reason: 'Installer fixture only',
      attestation:
        'I reviewed this exact worker output, source contract, full graph replay, registry baseline and installation bytes.',
    },
  } as const;
  const replay = await store.load(replayHash, VenueReplayReportSchema);
  const { helperClosureHash: _, ...archived } = replay;
  const archivedHash = await store.save(VenueReplayReportSchema, archived);
  await expect(
    reviewVenueInstallation(store, { ...reviewInput, replayHash: archivedHash }),
  ).rejects.toThrow('Exact full graph replay required');
  const wrongArchitectureHash = await store.save(VenueReplayReportSchema, {
    ...replay,
    isolation: { ...isolation, architecture: 'amd64' },
  });
  await expect(
    reviewVenueInstallation(store, { ...reviewInput, replayHash: wrongArchitectureHash }),
  ).rejects.toThrow('Actual verified isolation/compiler required');
  const promotionHash = await reviewVenueInstallation(store, reviewInput);
  const inactive = {
    slug: 'disabled',
    version: 'v1',
    providerId: 'provider:disabled',
    promotionHash: 'a'.repeat(64),
    active: false,
  };
  const planHash = await planVenueInstallation(store, promotionHash, [inactive]);
  await expect(applyVenueInstallation(store, planHash, dir)).rejects.toThrow(
    'Synthetic installation cannot enter a repository',
  );
  const checkout = join(dir, '.local/event-collector/maintenance/simulation-checkout');
  const installed = await simulateVenueInstallation(store, planHash, checkout);
  expect(installed.active).toBe(true);
  const root = join(checkout, 'apps/event-collector/src/generated-venues');
  expect(JSON.parse(await readFile(join(root, 'catalog.json'), 'utf8'))).toEqual([
    inactive,
    {
      slug: 'synthetic',
      version: 'v1',
      providerId: 'provider:synthetic',
      promotionHash,
      active: true,
    },
  ]);
  expect(await readFile(join(root, 'index.ts'), 'utf8')).toContain(
    'providerId:"provider:synthetic",active:true',
  );
  expect(await readFile(join(root, 'synthetic/v1/parser.mjs'), 'utf8')).toBe(bundle.parser.code);
  expect(await readFile(join(root, 'synthetic/v1/worker-receipt.json'))).toEqual(
    await store.blob(result.reportHash!),
  );
});
it('installed runtime uses native mutable transport budgets and preserves explicit request representations', async () => {
  const bundle = VenueBundleResponseSchema.parse(syntheticBundle()),
    scenario = scenarios()[0]!;
  const budgets: unknown[] = [],
    representations: unknown[] = [];
  const adapter = createVenueAdapter(bundle, syntheticTransition);
  const result = await adapter.collect(
    { runId: 'run:graph' as never, scope: { kind: 'date-bounded', from: '2026-11-20', to: null } },
    {
      clock: () => now,
      transport: {
        async get(url, _signal, budget, representation) {
          budgets.push(budget);
          representations.push(representation);
          if (!budget) throw Error();
          budget.remainingRequests--;
          const found = scenario.responses.find((r) => r.url === url)!;
          return {
            url,
            status: 200,
            contentType: 'application/json',
            body: Buffer.from(found.body),
            attempts: 1,
            capture: { sha256: found.captureHash, bodyPath: 'unused', provenancePath: 'unused' },
          };
        },
      },
    },
  );
  expect(result.disposition).toBe('accepted');
  expect(result.sources[0]!.observations.map((o) => o.facts.title)).toEqual([
    'Training A',
    'Training B',
  ]);
  expect(budgets[0]).toBe(budgets[1]);
  expect(representations).toEqual(['json', 'json']);
});

it('reconstructs exact SDK/source receipts and rejects edited bundles', async () => {
  const f = await setup();
  const { syntheticWorker } = await import('../acceptance/fixtures/venue-machine.mjs');
  const { orchestrateVenueWorker } = await import('../src/maintenance/venue-worker.js');
  const { verifiedVenueWorker } = await import('../src/maintenance/venue-install.js');
  const worker = await syntheticWorker({ orchestrateVenueWorker, store: f.store, root: f.dir });
  if (worker.result.report.code !== 'ready-for-validation') {
    const receipt = worker.result.report.attemptHashes.at(-1);
    if (receipt) {
      const r = JSON.parse((await f.store.blob(receipt)).toString());
      throw Error('Synthetic SDK failure: ' + r.result.error);
    }
  }
  expect(worker.result.report.code).toBe('ready-for-validation');
  expect(worker.result.report.status).toBe('ready-for-validation');
  const original = await verifiedVenueWorker(f.store, worker.result.reportHash!);
  expect(original.report.origin).toBe('synthetic');
  expect(worker.modelCalls).toBe(2);
  expect(worker.modelInputs[0]).toContain(
    'Synthetic source discovery and generated state machine only.',
  );
  expect(worker.modelInputs[1]).toContain('Synthetic public discovery');
  expect(worker.modelInputs.join('')).not.toContain('Held out future programme');
  const edited = structuredClone(original.bundle);
  edited.parser.code += '\n// changed after generation';
  const editedHash = await f.store.put(canonical(edited));
  const forged = await f.store.put(canonical({ ...original.report, bundleHash: editedHash }));
  await expect(verifiedVenueWorker(f.store, forged)).rejects.toThrow('Edited or substituted');
});

it('rejects cycles between separately seeded calendars even when another root has a valid empty termination', async () => {
  const bundle = VenueBundleResponseSchema.parse(syntheticBundle());
  const urls = [home + '?A', home + '?B', home + '?C'];
  const source = { ...bundle.registry.sources[0]!, entryUrls: urls };
  const fetched: string[] = [];
  const result = (await runVenueMachine(
    {
      source,
      scope: { kind: 'date-bounded', from: '2026-11-20', to: null },
      runId: 'run:cycle',
      referenceTime: now,
      previous: null,
      contract: { ...bundle.contract.sources[0], initialState: {}, stateBytes: 1024 },
    },
    (input: any) => ({
      state: {},
      page: {
        observations: [],
        links:
          input.response.url === urls[2]
            ? []
            : [
                {
                  url: input.response.url === urls[0] ? urls[1] : urls[0],
                  kind: 'page',
                  representation: 'json',
                  reason: null,
                },
              ],
        termination: input.response.url === urls[2] ? 'explicit-empty' : null,
        emptyEvidence: input.response.url === urls[2],
        hydrationMatched: true,
        scopeProven: true,
        locationIds: ['location:synthetic'],
        evidenceLocator: 'cycle-fixture',
      },
    }),
    async (wire) => {
      fetched.push(wire.url);
      return { url: wire.url, status: 200, body: wire.url, captureHash: digest(wire.url) };
    },
    digest,
  )) as any;
  expect(result.source.scopeComplete).toBe(false);
  expect(result.source.diagnostics.map((d: any) => d.code)).toContain('pagination-loop');
  expect(fetched).toEqual([urls[0], urls[1]]);
});
it('does not let a transition mutate host scope/budget authority or cite unobserved notice evidence', async () => {
  const bundle = VenueBundleResponseSchema.parse(syntheticBundle()),
    scenario = scenarios()[0]!,
    input = scenarioInput(scenario);
  const source = structuredClone(bundle.registry.sources[0]!);
  const config = {
    source,
    ...input,
    contract: {
      ...bundle.contract.sources[0],
      initialState: bundle.contract.initialState,
      stateBytes: bundle.contract.stateBytes,
    },
  };
  const get = async (wire: any) => input.responses.find((r) => r.url === wire.url)!;
  const mutation = (await runVenueMachine(
    config,
    (value: any) => {
      value.context.source.maxRequests = 1000;
      return {};
    },
    get,
    digest,
  )) as any;
  expect(mutation.source.scopeComplete).toBe(false);
  expect(source.maxRequests).toBe(8);
  const forged = (await runVenueMachine(
    config,
    (value: any, helpers: any) => {
      const result = syntheticTransition(value, helpers);
      const ref = {
        ...result.page.observations[0].evidence[0],
        url: 'https://official.example/unobserved',
      };
      result.page.observations[0].facts.notices = [
        {
          kind: 'other',
          text: 'Unobserved',
          priorSchedule: null,
          priorLocationIds: [],
          replacementOccurrenceId: null,
          evidence: [ref],
        },
      ];
      return result;
    },
    get,
    digest,
  )) as any;
  expect(forged.source.scopeComplete).toBe(false);
  expect(forged.source.diagnostics.map((d: any) => d.code)).toContain('observation-provenance');
});
it('preserves BOM bytes in native response envelopes so capture hashes match graph fixtures', async () => {
  const { normalizedResponse } = await import('../src/maintenance/venue-runtime.js');
  const body = Buffer.from('\uFEFF{}');
  const result = normalizedResponse({
    url: home,
    status: 200,
    contentType: 'application/json',
    body,
    attempts: 1,
    capture: { sha256: digest(body), bodyPath: 'unused', provenancePath: 'unused' },
  });
  expect(result.body).toBe('\uFEFF{}');
  expect(digest(result.body)).toBe(result.captureHash);
});
it('retains native HTTP failure evidence and reports physical retry attempts without parsing or accepting the source', async () => {
  const f = await setup(),
    bundle = f.bundle;
  const { SourceTransport } = await import('../src/sources/transport.js');
  let calls = 0,
    parses = 0;
  const transport = new SourceTransport({
    runId: 'run:graph',
    allowedHosts: ['official.example'],
    captureRoot: join(f.dir, 'captures'),
    maxRequests: 8,
    now: () => Date.parse(now),
    sleep: async () => {},
    fetch: async () => {
      calls++;
      return new Response('synthetic maintenance', {
        status: 503,
        headers: { 'content-type': 'text/plain' },
      });
    },
  });
  const adapter = createVenueAdapter(bundle, () => {
    parses++;
    return {};
  });
  const result = await adapter.collect(
    { runId: 'run:graph' as never, scope: { kind: 'date-bounded', from: '2026-11-20', to: null } },
    { transport, clock: () => now },
  );
  expect(result.disposition).toBe('quarantined');
  expect(calls).toBe(3);
  expect(parses).toBe(0);
  expect(result.sources[0]!.requestCount).toBe(3);
  const evidence = result.sources[0]!.diagnostics.find((d) => d.code === 'source-http-503')!
    .evidence[0]!;
  expect(evidence.captureHash).toBe(digest('synthetic maintenance'));
  expect(await readFile(join(f.dir, 'captures/sha256', evidence.captureHash), 'utf8')).toBe(
    'synthetic maintenance',
  );
});
