import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { retainedProductionPaths, retainOperationalState } from './retention-state.mjs';
import { reportPath } from './object-paths.mjs';
import { stableJson } from '../../apps/event-collector/dist/storage/master.js';
import {
  appendVenueHealth,
  VenueHealthHistorySchema,
  venueHealthGaugePoints,
  venueHealthMarkdown,
  venueHealthRun,
} from '../../apps/event-collector/dist/storage/venue-health.js';
import {
  checkpointFileLimit,
  reportCaptureIndexPath,
  sha256,
  venueHealthPath,
} from '../checkpoints/store.mjs';
test('operational retention removes backups and unreachable captures but always preserves financial authority', () => {
  const cap = 'a'.repeat(64),
    other = 'b'.repeat(64);
  assert.deepEqual(
    retainedProductionPaths(
      [
        'data/master.json',
        'data/master.json.backup-' + other + '.json',
        reportPath('run:keep'),
        reportPath('run:drop'),
        '.local/event-collector/captures/sha256/' + cap,
        '.local/event-collector/captures/sha256/' + other,
        '.local/event-collector/budget-ledgers/unknown-paid-work.json',
      ],
      { runIds: ['run:keep'], captureHashes: [cap] },
    ),
    [
      'data/master.json',
      reportPath('run:keep'),
      '.local/event-collector/captures/sha256/' + cap,
      '.local/event-collector/budget-ledgers/unknown-paid-work.json',
    ],
  );
});
test('retention protects report-only captures without reloading an unchanged report', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'retention-overlay-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const fixture = JSON.parse(
    await readFile(
      new URL(
        '../../apps/event-collector/acceptance/fixtures/recovery-drill.json',
        import.meta.url,
      ),
    ),
  );
  const master = fixture.master;
  await mkdir(join(root, 'data/runs'), { recursive: true });
  await writeFile(join(root, 'data/master.json'), stableJson(master));
  const body = Buffer.from('report-only original response');
  const cap = sha256(body),
    path = '.local/event-collector/captures/sha256/' + cap;
  await mkdir(join(root, '.local/event-collector/captures/sha256'), { recursive: true });
  await writeFile(join(root, path), body);
  const report = reportPath('run:fixture');
  const reportBytes = (captureHash) =>
    JSON.stringify({ observations: [{ evidence: [{ captureHash }] }] });
  const priorFiles = new Map([[report, sha256(reportBytes(cap))]]);
  await writeFile(join(root, report), reportBytes(cap));
  const result = await retainOperationalState({
    root,
    master,
    now: '2026-11-19T12:00:00.000Z',
    priorPaths: [path, report],
    priorFiles,
  });
  assert(result.dependencies.captureHashes.includes(cap));
  assert(!result.removePaths.includes(path));
  assert.deepEqual(await readFile(join(root, path)), body);

  await rm(join(root, report));
  const options = {
    root,
    master: result.master,
    now: '2026-11-19T12:00:00.000Z',
    priorPaths: [path, report, reportCaptureIndexPath],
    priorFiles,
  };
  const indexed = await retainOperationalState({
    ...options,
    restoreMissing: () => assert.fail('Unchanged report should not be downloaded'),
  });
  assert.deepEqual(indexed.dependencies.captureHashes, result.dependencies.captureHashes);
  assert(!indexed.removePaths.includes(path));

  const changedCap = sha256('new report-only capture');
  priorFiles.set(report, sha256(reportBytes(changedCap)));
  const refreshed = await retainOperationalState({
    ...options,
    async restoreMissing(paths) {
      assert.deepEqual(paths, [report]);
      await writeFile(join(root, report), reportBytes(changedCap));
    },
  });
  assert(refreshed.dependencies.captureHashes.includes(changedCap));
  assert(refreshed.removePaths.includes(path));
});

test('capture sidecars use the UUID directory while summaries use the run-prefixed ID', () =>
  assert.deepEqual(
    retainedProductionPaths(
      [
        '.local/event-collector/captures/runs/fixture/source_a.json',
        '.local/event-collector/captures/runs/obsolete/source_b.json',
      ],
      { runIds: ['run:fixture'], captureHashes: [] },
    ),
    ['.local/event-collector/captures/runs/fixture/source_a.json'],
  ));

test('venue health outlives report retention without making old reports or captures reachable', () => {
  const paths = [
    'data/venue-health.json',
    reportPath('run:old'),
    `.local/event-collector/captures/sha256/${'a'.repeat(64)}`,
  ];
  assert.deepEqual(retainedProductionPaths(paths, { runIds: [], captureHashes: [] }), [
    'data/venue-health.json',
  ]);
});

test('venue health reports failed candidates, weights fields by observations, and omits private facts', () => {
  const startedAt = '2026-11-01T10:00:00.000Z',
    finishedAt = '2026-11-01T10:00:01.234Z';
  const observed = {
    description: 'private-description',
    locationIds: ['location:private'],
    lifecycle: 'scheduled',
    availability: 'unknown',
    schedule: { show: { localTime: '19:00' }, doors: { localTime: '18:00' }, end: null },
    sourceLabels: [{ field: 'type', value: 'concert' }],
  };
  const sparse = {
    description: null,
    locationIds: [],
    lifecycle: 'unknown',
    availability: 'unknown',
    schedule: { show: null, doors: null, end: null },
    sourceLabels: [],
  };
  const report = {
    runId: 'run:health',
    finishedAt,
    registry: {
      providers: [
        { id: 'provider:fixture', sourceIds: ['source:a', 'source:b'] },
        { id: 'provider:blocked', sourceIds: ['source:c'] },
      ],
      sources: [
        { id: 'source:a', adapterVersion: 'adapter-v1' },
        { id: 'source:b', adapterVersion: 'adapter-v2' },
        { id: 'source:c', adapterVersion: 'https://private.example/token' },
      ],
    },
    results: [
      {
        providerId: 'provider:fixture',
        disposition: 'quarantined',
        startedAt,
        finishedAt,
        reasons: [{ message: 'private-reason' }],
        sources: [
          {
            sourceId: 'source:a',
            partitions: [{ termination: 'request-cap', recordCount: 9 }],
            observations: [{ facts: observed, ticketUrls: ['https://ticket.example/active'] }],
          },
          {
            sourceId: 'source:b',
            partitions: [{ termination: 'source-end' }],
            observations: [
              { facts: sparse, ticketUrls: [] },
              {
                facts: sparse,
                ticketUrls: ['https://ticket.example/stale'],
                currentTicketUrls: [],
              },
            ],
          },
        ],
      },
      {
        providerId: 'provider:blocked',
        disposition: 'blocked',
        startedAt,
        finishedAt,
        sources: [],
      },
    ],
  };
  const row = venueHealthRun(report);
  assert.deepEqual(row.providers, [
    {
      providerId: 'provider:fixture',
      status: 'quarantined',
      recordCount: 3,
      fieldPresence: {
        description: 1 / 3,
        location: 1 / 3,
        lifecycle: 1 / 3,
        availability: 0,
        showTime: 1 / 3,
        show: 1 / 3,
        doors: 1 / 3,
        end: 0,
        tickets: 1 / 3,
        labels: 1 / 3,
      },
      terminationReasons: ['request-cap', 'source-end'],
      adapterVersions: ['adapter-v1', 'adapter-v2'],
      durationMs: 1234,
    },
    {
      providerId: 'provider:blocked',
      status: 'blocked',
      recordCount: 0,
      fieldPresence: null,
      terminationReasons: ['unknown'],
      adapterVersions: [],
      durationMs: 1234,
    },
  ]);
  const points = venueHealthGaugePoints(row);
  const pointsFor = (provider) =>
    points.filter((p) => p.attributes['collector.provider.id'] === `provider:${provider}`);
  assert.deepEqual(Object.fromEntries(pointsFor('fixture').map((p) => [p.name, p.value])), {
    'collector.provider.run.records': 3,
    'collector.provider.run.duration': 1234,
    'collector.provider.run.rejectionStreak': 1,
    'collector.provider.run.info': 1,
    'collector.provider.run.presence.description': 1 / 3,
    'collector.provider.run.presence.location': 1 / 3,
    'collector.provider.run.presence.lifecycle': 1 / 3,
    'collector.provider.run.presence.availability': 0,
    'collector.provider.run.presence.showTime': 1 / 3,
    'collector.provider.run.presence.show': 1 / 3,
    'collector.provider.run.presence.doors': 1 / 3,
    'collector.provider.run.presence.end': 0,
    'collector.provider.run.presence.tickets': 1 / 3,
    'collector.provider.run.presence.labels': 1 / 3,
  });
  assert.deepEqual(pointsFor('fixture').find((p) => p.name.endsWith('.info')).attributes, {
    'collector.provider.id': 'provider:fixture',
    'collector.provider.status': 'quarantined',
    'collector.termination.reason': 'request-cap,source-end',
    'collector.adapter.version': 'adapter-v1,adapter-v2',
  });
  assert.deepEqual(
    pointsFor('blocked').map((p) => p.value),
    [0, 1234, 1, 1],
  );
  assert.doesNotMatch(JSON.stringify(points), /run:health|private/);
});

const healthLimit = checkpointFileLimit(venueHealthPath);
const healthRow = (id, recordCount, status = 'accepted', fieldPresence = null) => ({
  providerId: `provider:${id}`,
  status,
  recordCount,
  fieldPresence,
  terminationReasons: ['source-end'],
  adapterVersions: ['adapter-v1'],
  durationMs: 42,
});
const healthRun = (id, providers, finishedAt = '2026-11-01T10:00:00.000Z') => ({
  runId: `run:${id}`,
  finishedAt,
  providers,
});

test('provider rejection gauge compares the latest distinct checkpointed attempt', () => {
  const previous = [
    healthRun('old', [healthRow('b', 1, 'quarantined')]),
    healthRun('previous', [
      healthRow('a', 2, 'partial'),
      healthRow('b', 3),
      healthRow('c', 4, 'blocked'),
    ]),
    healthRun('scoped', [healthRow('d', 5, 'quarantined')]),
  ];
  const current = healthRun('current', [
    healthRow('a', 0, 'quarantined'),
    healthRow('b', 0, 'quarantined'),
    healthRow('c', 6),
    healthRow('new', 0, 'quarantined'),
  ]);
  const points = venueHealthGaugePoints(current, [...previous, current]);
  assert.deepEqual(
    points
      .filter((p) => p.name === 'collector.provider.run.rejectionStreak')
      .map((p) => [p.attributes, p.value]),
    [
      [{ 'collector.provider.id': 'provider:a' }, 2],
      [{ 'collector.provider.id': 'provider:b' }, 1],
      [{ 'collector.provider.id': 'provider:c' }, 0],
      [{ 'collector.provider.id': 'provider:new' }, 1],
    ],
  );
});

const healthRegistry = {
  venues: ['a', 'b', 'c', 'd'].map((id) => ({
    id: `venue:${id}`,
    state: id === 'd' ? 'disabled' : 'enabled',
  })),
  providers: ['a', 'b', 'c', 'd'].map((id) => ({
    id: `provider:${id}`,
    venueId: `venue:${id}`,
    state: id === 'c' ? 'disabled' : 'enabled',
  })),
};

test('scoped retries retain pre-disable health through re-enablement but prune removed providers', () => {
  const weekly = [
    healthRun('weekly-1', [healthRow('a', 5), healthRow('b', 17)]),
    healthRun('weekly-2', [healthRow('a', 8), healthRow('b', 19, 'quarantined')]),
  ];
  const enabledRegistry = {
    venues: healthRegistry.venues.map((venue) => ({ ...venue, state: 'enabled' })),
    providers: healthRegistry.providers.map((provider) => ({ ...provider, state: 'enabled' })),
  };
  const preDisable = healthRun('pre-disable', [
    healthRow('c', 31),
    healthRow('d', 41),
    healthRow('removed', 53),
  ]);
  const retained = { ...preDisable, providers: preDisable.providers.slice(0, 2) };
  let history = VenueHealthHistorySchema.parse(
    JSON.parse(JSON.stringify({ schemaVersion: 1, runs: [...weekly, preDisable] })),
  );
  const retry = (i) =>
    healthRun(`retry-${i}`, [healthRow('a', 100 + i)], '2026-10-31T10:00:00.000Z');
  history = appendVenueHealth(history, retry(1), healthRegistry, healthLimit);
  assert.deepEqual(history.runs, [...weekly, retained, retry(1)]);
  for (let i = 2; i <= 20; i++)
    history = appendVenueHealth(history, retry(i), healthRegistry, healthLimit);
  history = VenueHealthHistorySchema.parse(JSON.parse(JSON.stringify(history)));
  assert.deepEqual(history.runs, [
    ...weekly.map((run) => ({ ...run, providers: run.providers.slice(1) })),
    retained,
    ...Array.from({ length: 16 }, (_, i) => retry(i + 5)),
  ]);
  assert.deepEqual(
    appendVenueHealth(
      history,
      healthRun('retry-20', weekly[0].providers),
      healthRegistry,
      healthLimit,
    ),
    history,
  );
  assert.deepEqual(
    weekly.map((run) => run.providers.length),
    [2, 2],
  );
  assert.throws(
    () => VenueHealthHistorySchema.parse({ ...history, runs: [...history.runs, retry(21)] }),
    /Too many venue health rows for one provider/,
  );
  const reEnabled = healthRun('re-enabled', [healthRow('c', 32), healthRow('d', 42)]);
  assert.deepEqual(appendVenueHealth(history, reEnabled, enabledRegistry, healthLimit).runs, [
    ...history.runs,
    reEnabled,
  ]);
});

test('byte pressure preserves different providers’ latest rows before adding depth and reserves the full current run', () => {
  const big = (id, count, versions = 6000) => ({
    ...healthRow(id, count),
    adapterVersions: Array.from({ length: versions }, (_, i) => String(i).padStart(64, 'a')),
  });
  const weekly = healthRun('weekly', [big('b', 17), big('a', 18, 3000)]);
  const retry = healthRun('retry-1', [big('a', 14)]);
  const current = healthRun('current', [big('a', 5), healthRow('c', 11, 'blocked')]);
  const removed = healthRun('retired', [big('removed', 23, 500)]);
  const history = { schemaVersion: 1, runs: [weekly, retry, removed] };
  const expected = {
    schemaVersion: 1,
    runs: [{ ...weekly, providers: weekly.providers.slice(0, 1) }, current],
  };
  assert.deepEqual(appendVenueHealth(history, current, healthRegistry, healthLimit), expected);

  const exactBytes = Buffer.byteLength(JSON.stringify(expected) + '\n');
  assert.deepEqual(appendVenueHealth(history, current, healthRegistry, exactBytes), expected);
  assert.deepEqual(appendVenueHealth(history, current, healthRegistry, exactBytes - 1).runs, [
    current,
  ]);
  const oversized = healthRun('oversized', [big('a', 5, 16000), big('c', 11)]);
  assert.throws(
    () => appendVenueHealth(history, oversized, healthRegistry, healthLimit),
    /Current venue health run exceeds checkpoint file limit/,
  );
});

test('under byte pressure every active depth precedes even the newest disabled history', () => {
  const oldest = healthRun('oldest', [healthRow('a', 10), healthRow('b', 19)]);
  const latest = healthRun('latest', [healthRow('a', 11)]);
  const disabled = healthRun('paused-c', [healthRow('c', 20)]);
  const disabledVenue = healthRun('paused-d', [healthRow('d', 30)]);
  const current = healthRun('current', [healthRow('a', 12)]);
  const history = { schemaVersion: 1, runs: [oldest, latest, disabled, disabledVenue] };
  const activeOnly = { schemaVersion: 1, runs: [oldest, latest, current] };
  const withOneDisabled = { schemaVersion: 1, runs: [oldest, latest, disabledVenue, current] };
  const bytes = (expected) => Buffer.byteLength(JSON.stringify(expected) + '\n');

  assert.deepEqual(
    appendVenueHealth(history, current, healthRegistry, bytes(activeOnly)),
    activeOnly,
  );
  assert.deepEqual(
    appendVenueHealth(history, current, healthRegistry, bytes(withOneDisabled)),
    withOneDisabled,
  );
});

test('health summary shows one row per provider, the newest eight outcomes and latest failure presence only', () => {
  const presence = {
    description: 1 / 3,
    location: 1,
    lifecycle: 1,
    availability: 0,
    showTime: 0,
    show: 1,
  };
  const weekly = healthRun('weekly', [
    healthRow('b', 30, 'quarantined', presence),
    healthRow('c', 0, 'blocked'),
    healthRow('d', 4, 'quarantined', presence),
    ...Array.from({ length: 24 }, (_, i) => healthRow(`other-${i}`, 50 + i, 'accepted', presence)),
  ]);
  const retries = Array.from({ length: 10 }, (_, i) =>
    healthRun(`retry-${i}`, [
      healthRow('a', i + 10, i === 8 ? 'quarantined' : 'accepted', presence),
      ...(i === 9 ? [healthRow('d', 41, 'accepted', presence)] : []),
    ]),
  );
  const table = venueHealthMarkdown({ schemaVersion: 1, runs: [weekly, ...retries] });
  const rows = table.split('\n').filter((line) => line.startsWith('| `provider:'));
  assert.equal(rows.length, 28);
  assert.equal(new Set(rows.map((row) => row.split('`')[1])).size, 28);
  assert(
    table
      .split('\n')
      .filter((line) => line.startsWith('|'))
      .every((line) => line.split('|').length === 12),
  );
  assert.equal(
    rows[0],
    '| `provider:a` | accepted / 19 | quarantined / 18 | accepted / 17 | accepted / 16 | accepted / 15 | accepted / 14 | accepted / 13 | accepted / 12 | — |',
  );
  assert.equal(
    rows[1],
    '| `provider:b` | quarantined / 30 | — | — | — | — | — | — | — | description 33.3%, location 100.0%, lifecycle 100.0%, availability 0.0%, showTime 0.0%, show 100.0% |',
  );
  assert.equal(rows[2], '| `provider:c` | blocked / 0 | — | — | — | — | — | — | — | Unavailable |');
  assert.equal(
    rows[3],
    '| `provider:d` | accepted / 41 | quarantined / 4 | — | — | — | — | — | — | — |',
  );
  assert.equal(
    rows.at(-1),
    '| `provider:other-9` | accepted / 59 | — | — | — | — | — | — | — | — |',
  );
  assert.equal(table.match(/description 33\.3%/g)?.length, 1);
  assert.doesNotMatch(table, /run:|adapter-v1|source-end/);
});
