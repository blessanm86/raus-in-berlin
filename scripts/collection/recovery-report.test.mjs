import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatRecoveryReport, readRecoveryReport, repairLeads } from './recovery-report.mjs';

const repo = { id: 10, full_name: 'blessanm86/raus-in-berlin' };
const now = Date.parse('2027-01-14T00:00:00Z');
const timestamp = (hour) => new Date(now - (240 - hour) * 3_600_000).toISOString();
const headSha = 'b'.repeat(40);
const fingerprint = 'a'.repeat(64);
const provider = (name, accepted, codes = []) => ({
  providerId: `provider:${name}`,
  venueId: `venue:${name}`,
  accepted,
  codes,
  requests: 1,
  adapterVersion: 'v1',
});
const layout = (name) => ({
  ...provider(name, false, ['invalid-source-layout']),
  firstFailure: {
    code: 'invalid-source-layout',
    sourceId: `source:${name}`,
    httpStatus: 200,
    captureHash: name.padEnd(64, '0'),
  },
});
const collect = (id, hour, scope, providers, extra = {}) => ({
  id,
  hour,
  report: { schemaVersion: 1, scope, providers, ...extra },
});
const release = (id, hour, value) => ({
  id,
  hour,
  workflow: 'web-main',
  report: { schemaVersion: 1, publicationFingerprint: value },
});
const incident = (number, name, id, hour, user = 'github-actions[bot]') => ({
  number,
  state: 'open',
  user: { login: user },
  comments: 0,
  created_at: timestamp(hour),
  labels: [{ name: 'incident' }, { name: `venue:${name}` }],
  body: `<!-- collector-incident:provider:${name} -->\nRun: https://github.com/${repo.full_name}/actions/runs/${id}\n\nCodes: do not echo arbitrary issue text.`,
});

function fixture(collections, { issues = [], releases = [] } = {}) {
  const entries = new Map([...collections, ...releases].map((row) => [row.id, row]));
  const downloads = [];
  const artifact = (row) => ({
    name: row.workflow ? 'live-programme-1' : 'collection-incidents-1',
    expired: false,
    size_in_bytes: 1000,
    created_at: timestamp(row.hour + 1),
    workflow_run: {
      id: row.id,
      head_branch: 'main',
      head_sha: row.artifactSha ?? headSha,
      repository_id: repo.id,
      head_repository_id: repo.id,
    },
  });
  return {
    now,
    downloads,
    request(path) {
      if (path.startsWith('issues?')) return issues;
      if (path.startsWith('actions/workflows/collector.yml/runs?'))
        return {
          total_count: collections.length,
          workflow_runs: collections
            .map((row) => ({
              id: row.id,
              run_attempt: row.attempt ?? 1,
              status: 'completed',
              created_at: timestamp(row.hour),
              updated_at: timestamp(row.hour + 2),
            }))
            .reverse(),
        };
      if (path === 'actions/artifacts?name=live-programme-1&per_page=100')
        return { total_count: releases.length, artifacts: releases.map(artifact) };
      const [, id, suffix] =
        /^actions\/runs\/(\d+)\/(attempts\/1|artifacts\?name=[\w-]+)$/.exec(path) ?? [];
      const row = entries.get(Number(id));
      assert(row, path);
      if (suffix.startsWith('artifacts')) return { total_count: 1, artifacts: [artifact(row)] };
      return {
        id: row.id,
        path: `.github/workflows/${row.workflow ?? 'collector'}.yml`,
        run_attempt: 1,
        head_branch: 'main',
        head_sha: headSha,
        repository: repo,
        head_repository: repo,
        run_started_at: timestamp(row.hour),
        updated_at: timestamp(row.hour + 2),
        conclusion: 'success',
        event: 'workflow_dispatch',
        actor: { login: row.report.scope === 'network-retry' ? 'github-actions[bot]' : 'operator' },
      };
    },
    download(id) {
      const row = entries.get(id);
      downloads.push(id);
      return JSON.stringify(row.report);
    },
  };
}

test('the rebuilt queue parks duplicate, stale and unbound observations', async () => {
  const providers = [
    layout('a'),
    layout('b'),
    layout('c'),
    provider('net', false, ['transport-network']),
  ];
  const args = fixture(
    [
      collect(11, 10, 'weekly', providers, { collectorRunId: 'run:cold' }),
      { ...collect(12, 24, 'weekly', [provider('d', true)]), artifactSha: 'c'.repeat(40) },
      { ...collect(13, 48, 'scoped', [layout('e')], { collectorRunId: 'run:reran' }), attempt: 2 },
    ],
    {
      issues: [
        incident(101, 'a', 11, 11),
        incident(102, 'b', 11, 11),
        incident(103, 'b', 9, 1),
        incident(104, 'c', 11, 19),
        incident(105, 'd', 9, 1),
        incident(106, 'e', 13, 49),
        incident(107, 'net', 11, 11),
        incident(108, 'fake', 9, 1, 'operator'),
      ],
    },
  );
  const result = await readRecoveryReport(args);
  assert.deepEqual(await readRecoveryReport(args), result);
  assert.deepEqual(
    result.queue.map((row) => [row.providerId, row.state]),
    [
      ['provider:a', 'parser-candidate'],
      ['provider:b', 'parked-evidence'],
      ['provider:c', 'parked-evidence'],
      ['provider:d', 'parked-evidence'],
      ['provider:e', 'parked-evidence'],
      ['provider:net', 'network-retry'],
    ],
  );
  assert.deepEqual(result.gaps, [{ kind: 'collection', run: 12 }]);
  assert(!args.downloads.includes(12), 'Unbound artifacts must not be downloaded');
  assert.equal(result.repairAuthorized, false);
  assert.equal(result.candidateVerification, 'not-observed');
  assert.doesNotMatch(formatRecoveryReport(result), /arbitrary issue text|run:cold/);
});

test('only unambiguous reviewed providers after the last evidence gap get weekly repair leads', async () => {
  const zosch = layout('zosch');
  const club = layout('slaughterhouse');
  for (const [row, code, hash] of [
    [zosch, 'zosch-programme-missing', 'b'],
    [club, 'slaughterhouse-category', 'e'],
  ]) {
    row.codes = ['source-not-accepted'];
    row.firstFailure.code = code;
    row.firstFailure.captureHash = hash.repeat(64);
  }
  const report = await readRecoveryReport(
    fixture(
      [
        collect(11, 10, 'weekly', [layout('a')], { collectorRunId: 'run:first' }),
        { ...collect(12, 24, 'weekly', [provider('z', true)]), artifactSha: 'c'.repeat(40) },
        collect(13, 48, 'weekly', [zosch, layout('c'), layout('d'), club], {
          collectorRunId: 'run:next',
        }),
      ],
      {
        issues: ['a', 'zosch', 'c', 'd', 'slaughterhouse'].map((name, i) =>
          incident(101 + i, name, i ? 13 : 11, i ? 49 : 11),
        ),
      },
    ),
  );
  const reviewed = [
    'provider:zosch',
    'provider:a',
    'provider:c',
    'provider:slaughterhouse',
    'provider:c',
  ];
  assert.deepEqual(repairLeads(report, reviewed), [
    { providerId: 'provider:slaughterhouse', run: 13, issue: 105 },
    { providerId: 'provider:zosch', run: 13, issue: 102 },
  ]);
});

test('acceptance and release are attributed separately to the matching provider, scope and snapshot', async () => {
  const args = fixture(
    [
      collect(21, 12, 'weekly', [
        provider('net', false, ['transport-network']),
        layout('a'),
        layout('b'),
        layout('c'),
      ]),
      collect(22, 17, 'network-retry', [provider('net', true)], {
        publicationFingerprint: fingerprint,
      }),
      collect(23, 26, 'scoped', [{ ...provider('a', true), adapterVersion: 'v2' }]),
      collect(24, 32, 'weekly', [
        provider('b', true),
        { ...provider('c', true), venueId: 'venue:other' },
      ]),
    ],
    { releases: [release(61, 9, fingerprint), release(62, 19, 'd'.repeat(64))] },
  );
  const staged = await readRecoveryReport(args);
  assert.deepEqual(
    staged.recovered.map((row) => [row.providerId, row.attribution, row.release, row.releaseRun]),
    [
      ['provider:net', 'network-retry', 'snapshot-staged', undefined],
      ['provider:a', 'unattributed', 'not-established', undefined],
      ['provider:b', 'weekly-acceptance', 'not-established', undefined],
    ],
  );
  assert.deepEqual(
    staged.queue.map((row) => row.providerId),
    ['provider:c'],
  );
  const request = args.request;
  const download = args.download;
  const live = fixture([], { releases: [release(63, 25, fingerprint)] });
  const result = await readRecoveryReport({
    ...args,
    request: (path) =>
      path.includes('live-programme') || path.includes('/runs/63/')
        ? live.request(path)
        : request(path),
    download: (id) => (id === 63 ? live.download(id) : download(id)),
  });
  assert.equal(result.recovered[0].release, 'observed-live');
  assert.equal(result.recovered[0].releaseRun, 63);
  assert.equal(result.recovered[1].release, 'not-established');
});

test('a scoped acceptance keeps its own run when a later weekly publication reaches the site', async () => {
  const accepted = { ...provider('a', true), adapterVersion: 'v2' };
  const result = await readRecoveryReport(
    fixture(
      [
        { ...collect(30, 5, 'weekly', [layout('a')]), artifactSha: 'c'.repeat(40) },
        collect(31, 9, 'weekly', [layout('a')]),
        collect(32, 12, 'scoped', [accepted]),
        collect(33, 16, 'weekly', [accepted], { publicationFingerprint: 'e'.repeat(64) }),
        collect(34, 28, 'weekly', [accepted], { publicationFingerprint: fingerprint }),
      ],
      { releases: [release(60, 30, fingerprint)] },
    ),
  );
  assert.deepEqual(result.recovered, [
    {
      providerId: 'provider:a',
      venueId: 'venue:a',
      firstRejectedRun: 31,
      lastRejectedRun: 31,
      acceptedRun: 32,
      scope: 'scoped',
      attribution: 'unattributed',
      release: 'observed-live',
      publishingRun: 34,
      releaseRun: 60,
    },
  ]);
});

test('rejection, adapter change or ambiguous observations break the scoped-to-weekly join', async () => {
  const accepted = { ...provider('a', true), adapterVersion: 'v2' };
  for (const [reason, intervening] of [
    ['rejected', collect(53, 16, 'scoped', [layout('a')])],
    [
      'changed adapter then reverted',
      collect(53, 16, 'scoped', [{ ...accepted, adapterVersion: 'v3' }]),
    ],
    ['missing provider', collect(53, 16, 'weekly', [provider('b', true)])],
    ['unbound evidence', { ...collect(53, 16, 'weekly', [accepted]), artifactSha: 'c'.repeat(40) }],
    ['simultaneous observations', collect(59, 20, 'scoped', [layout('a')])],
  ]) {
    const result = await readRecoveryReport(
      fixture(
        [
          collect(51, 10, 'weekly', [layout('a')]),
          collect(52, 12, 'scoped', [accepted]),
          intervening,
          collect(54, 20, 'weekly', [accepted], { publicationFingerprint: fingerprint }),
        ],
        { releases: [release(69, 23, fingerprint)] },
      ),
    );
    const original = result.recovered.find((row) => row.acceptedRun === 52);
    assert.equal(original?.release, 'not-established', reason);
    assert.equal(original.publishingRun, undefined, reason);
    assert.equal(original.releaseRun, undefined, reason);
    if (reason === 'rejected')
      assert.equal(
        result.recovered.find((row) => row.acceptedRun === 54)?.releaseRun,
        69,
        'Only the new episode earns the live receipt',
      );
  }
});

test('a healthy weekly report determines no work without consulting publication or issue history', async () => {
  const result = await readRecoveryReport(
    fixture([collect(42, 9, 'weekly', [provider('healthy', true)])]),
  );
  assert.deepEqual(result.weekly, [{ run: 42, accepted: 1, rejected: 0 }]);
  assert.deepEqual([result.queue, result.recovered, result.gaps], [[], [], []]);
});
