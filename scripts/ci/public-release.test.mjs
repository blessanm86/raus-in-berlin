import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { readPublicRelease } from './public-homepage.mjs';
import {
  assessPublishedData,
  assessRelease,
  confirmPublicRelease,
  exportPublicationGauge,
  mainReleaseHistory,
  productionWatchEvidence,
  publicationTimestamp,
} from './public-release.mjs';

const [newest, target, firstOutstanding, older, outsideMain] = ['a', 'b', 'c', 'd', 'e'].map((x) =>
  x.repeat(40),
);
const committed = 1_800_000_000;
const history = [
  { sha: newest, committedAt: committed + 7170 },
  { sha: target, committedAt: committed + 3600 },
  { sha: firstOutstanding, committedAt: committed },
  { sha: older, committedAt: committed - 86400 },
];
const now = committed + 7201;
const marker = (sha) => `<meta name="release-sha" content="${sha}">`;
const homepage = (inner) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8">${inner}</head><body>Public listings</body></html>`;
const response = (html, { status = 200, headers } = {}) =>
  new Response(html, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', ...headers },
  });
// sha256sum of the literal test homepage with forty b's in the marker.
const checksum = 'c5f27d4b9f4beebf27f8bce01d2531e7dbd06a3b3367112bfe4df07c7c096f1d';

test('checks the public apex directly and binds an exact SHA to uploaded HTML bytes', async () => {
  const observation = await readPublicRelease(1000, async (url, options) => {
    assert.equal(url, 'https://rausinberlin.de/');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers['Cache-Control'], 'no-cache');
    assert(!options.signal.aborted);
    return response(homepage(marker(target)), { headers: { Age: '42', 'X-Vercel-Cache': 'HIT' } });
  });
  assert.equal(observation.sha, target);
  assert.equal(observation.checksum, checksum);
  assert.equal(assessRelease(history, observation, target, checksum, now).live, 'exact');
  assert.equal(assessRelease(history, observation, target, '0'.repeat(64), now).live, 'unverified');
});

test('only fresh, strictly newer first-parent main releases can excuse a different upload', async () => {
  for (const [sha, headers, verdict] of [
    [older, {}, 'different'],
    [outsideMain, {}, 'unknown'],
    [newest, { 'X-Vercel-Cache': 'MISS' }, 'newer'],
    [newest, { Age: '3' }, 'different'],
    [newest, { 'X-Vercel-Cache': 'HIT' }, 'different'],
    [newest, { 'X-Vercel-Cache': 'STALE' }, 'unknown'],
  ]) {
    const observation = await readPublicRelease(1000, async () =>
      response(homepage(marker(sha)), { headers }),
    );
    assert.equal(
      assessRelease(history, observation, target, checksum, now).live,
      verdict,
      `${sha} ${JSON.stringify(headers)}`,
    );
    if (verdict === 'newer')
      assert.equal(
        assessRelease(history, observation, outsideMain, checksum, now).live,
        'different',
      );
  }
});

test('HTTP errors, network errors, malformed and lookalike markers never prove a release', async () => {
  for (const request of [
    async () => {
      throw new Error('connection refused');
    },
    async () => response(homepage(marker(newest)), { status: 503 }),
    async () => response(homepage(marker(newest)), { status: 302 }),
    async () => response(homepage(marker(newest)), { headers: { 'Content-Type': 'text/plain' } }),
    async () => response(homepage(marker('ab') + marker(newest))),
    async () => response(homepage(marker(newest) + marker(target))),
    async () => response(homepage(`<!--${marker(newest)}-->`)),
    async () => response(homepage('').replace('Public listings', marker(newest))),
    async () => response(homepage(marker(newest)).replace('</body></html>', '')),
    async () => response(homepage(marker(newest)) + ' '.repeat(4 * 1024 * 1024)),
  ]) {
    const observation = await readPublicRelease(1000, request);
    assert.equal(assessRelease(history, observation, target, checksum, now).live, 'unknown');
    assert(observation.reason);
  }
});

test('the two-hour clock follows the first outstanding commit across repeated supersession', () => {
  const live = { sha: older };
  assert.equal(assessRelease(history.slice(2), live, undefined, undefined, now - 2).stale, null);
  assert.equal(assessRelease(history.slice(1), live, undefined, undefined, now - 1).stale, null);
  assert.equal(
    assessRelease(history, live, undefined, undefined, now).stale?.sha,
    firstOutstanding,
  );
  assert.equal(
    assessRelease(history, { sha: firstOutstanding }, undefined, undefined, now).stale,
    null,
  );
  assert.equal(assessRelease(history, { sha: newest }, undefined, undefined, now).stale, null);
});

test('programme freshness is independent of the release marker and allows grace for rollback', async () => {
  const old = '2026-12-01T10:00:00.000Z';
  const live = '2026-12-02T10:00:00.000Z';
  const programme = `<div data-programme data-generated-at="${live}"></div>`;
  const observation = await readPublicRelease(1_000, async () =>
    response(homepage(marker(target)).replace('Public listings', programme)),
  );
  assert.equal(observation.sha, target);
  assert.equal(observation.dataGeneratedAt, live);
  const rollbackAt = Date.parse('2026-12-02T12:30:00Z');
  assert.equal(assessPublishedData(live, old, rollbackAt, rollbackAt + 7_200_000), 'waiting');
  assert.equal(assessPublishedData(live, old, rollbackAt, rollbackAt + 7_200_001), 'mismatch');
  assert.equal(
    assessPublishedData(live, '2026-12-02T10:00:00Z', rollbackAt, rollbackAt),
    'current',
  );
  assert.equal(
    assessPublishedData(live, '2026-11-31T10:00:00Z', rollbackAt, rollbackAt),
    'unknown',
  );
});

test('the same public observation yields a timestamp for valid and old programmes only', async () => {
  const at = 1_796_450_400_000; // 2026-12-05T06:00:00Z
  const fixtures = [
    ['2026-12-04T12:30:04.123Z', 200, 1_796_387_404_123],
    ['2026-11-25T04:35:12Z', 200, 1_795_581_312_000],
    ['2026-12-05T06:00:00.001Z', 200, undefined],
    ['2026-11-31T10:00:00Z', 200, undefined],
    [null, 200, undefined],
    ['2026-12-04T12:30:04Z', 503, undefined],
  ];
  for (const [markerValue, status, expected] of fixtures) {
    const programme = markerValue
      ? `<div data-programme data-generated-at="${markerValue}"></div>`
      : '';
    const observation = await readPublicRelease(1000, async () =>
      response(homepage(marker(target)).replace('Public listings', programme), { status }),
    );
    assert.equal(
      publicationTimestamp(observation.dataGeneratedAt, at),
      expected,
      `${markerValue}, HTTP ${status}`,
    );
  }
});

test('publication export sends only the bounded gauge and a failure cannot alter watch outputs', async (t) => {
  t.mock.method(Date, 'now', () => 1_796_450_400_000);
  const env = {
    DASH0_OTLP_ENDPOINT: 'https://otlp.example.invalid',
    DASH0_DATASET: 'fixture-dataset',
    DASH0_AUTH_TOKEN: 'fixture-token',
  };
  const packets = [];
  const receive = async (url, request) => {
    packets.push([url.href, request]);
    return new Response(null, { status: 200 });
  };
  await exportPublicationGauge('1796450400001', env, receive);
  await exportPublicationGauge('', env, receive);
  await exportPublicationGauge('1796387404123', { ...env, DASH0_AUTH_TOKEN: '' }, receive);
  assert.equal(packets.length, 0);
  await exportPublicationGauge('1796387404123', env, receive);
  assert.equal(packets.length, 1);
  const [[url, request]] = packets;
  assert.equal(url, 'https://otlp.example.invalid/v1/metrics');
  assert.equal(request.method, 'POST');
  assert.equal(request.redirect, 'error');
  assert(request.signal instanceof AbortSignal && !request.signal.aborted);
  assert.deepEqual(request.headers, {
    'Content-Type': 'application/json',
    Authorization: 'Bearer fixture-token',
    'Dash0-Dataset': 'fixture-dataset',
  });
  assert.deepEqual(JSON.parse(request.body).resourceMetrics, [
    {
      resource: {
        attributes: [
          { key: 'service.name', value: { stringValue: 'raus-publication-watch' } },
          { key: 'deployment.environment.name', value: { stringValue: 'production' } },
        ],
      },
      scopeMetrics: [
        {
          scope: { name: 'publication-watch' },
          metrics: [
            {
              name: 'publication.data.generatedAt',
              unit: 's',
              gauge: {
                dataPoints: [{ timeUnixNano: '1796450400000000000', asDouble: 1796387404.123 }],
              },
            },
          ],
        },
      ],
    },
  ]);

  const cwd = mkdtempSync(join(tmpdir(), 'publication-export-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const output = join(cwd, 'output');
  const original = `status=stale\nsha=${target}\ndata-status=mismatch\ngenerated-at-ms=1796387404123\n`;
  writeFileSync(output, original);
  // This runs the workflow's real CLI path, without a Git checkout or R2 access.
  const stub = 'globalThis.fetch = async () => { throw Error("private-backend-error"); };';
  const proc = spawnSync(
    process.execPath,
    [
      '--import',
      `data:text/javascript,${encodeURIComponent(stub)}`,
      new URL('./public-release.mjs', import.meta.url).pathname,
      '--export-publication-gauge',
    ],
    {
      cwd,
      encoding: 'utf8',
      env: { ...env, PUBLIC_GENERATED_AT_MS: '1796387404123', GITHUB_OUTPUT: output },
    },
  );
  assert.equal(proc.status, 0, proc.stderr);
  assert.equal(proc.stderr, 'publication-metric-export-failed\n');
  assert.equal(await readFile(output, 'utf8'), original);
});

test('the watch ignores old docs and collector commits but still times an undeployed web change', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'release-watch-'));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  try {
    git('init', '-q');
    git('config', 'user.name', 'Release tests');
    git('config', 'user.email', 'release-tests@example.invalid');
    git('commit', '-qm', 'live release', '--allow-empty');
    const sha = git('rev-parse', 'HEAD');
    const commit = (path) => {
      mkdirSync(join(cwd, dirname(path)), { recursive: true });
      writeFileSync(join(cwd, path), 'content\n');
      git('add', path);
      git('commit', '-qm', path);
      return git('rev-parse', 'HEAD');
    };
    commit('docs/ci/timing.md');
    const collector = commit('apps/event-collector/src/example.ts');
    const current = mainReleaseHistory(cwd);
    const oldEnough = current[0].committedAt + 7201;
    const observed = { sha, cached: false };
    const status = (revision, time) => ({
      ...assessRelease(revision, observed, undefined, undefined, time),
      observedSha: sha,
      cached: false,
    });
    assert.deepEqual(productionWatchEvidence(current, status(current, oldEnough), collector), {
      status: 'current',
      sha,
    });
    const web = commit('apps/web/src/example.ts');
    const latest = commit('docs/ci/notes.md');
    const pending = mainReleaseHistory(cwd);
    const webTime = pending[1].committedAt;
    assert.equal(status(pending, webTime + 7200).stale, null);
    const stale = status(pending, webTime + 7201);
    assert.equal(stale.stale?.sha, web);
    assert.deepEqual(productionWatchEvidence(pending, stale, latest), { status: 'stale', sha });
  } finally {
    rmSync(cwd, { force: true, recursive: true });
  }
});

test('a confirmed upload retries old evidence while a skipped upload only checks age', async () => {
  let attempts = 0;
  const probe = async (timeout) => {
    assert(timeout > 0 && timeout <= 1000);
    return ++attempts === 1 ? { sha: older } : { sha: target, checksum };
  };
  const options = { probe, deadlineMs: 1000, intervalMs: 0 };
  assert.equal((await confirmPublicRelease(history, target, checksum, options)).live, 'exact');
  assert.equal(attempts, 2);
  attempts = 0;
  assert.equal(
    (await confirmPublicRelease(history, undefined, undefined, options)).observedSha,
    older,
  );
  assert.equal(attempts, 1);
});

test('watch evidence distinguishes actual recovery from a younger outstanding release', async () => {
  for (const [observed, cached, scheduled, status, sha] of [
    [older, false, newest, 'stale', older],
    [older, false, older, 'stale', older],
    [outsideMain, false, newest, 'age-unknown', ''],
    [target, false, newest, 'not-stale', target],
    [target, false, target, 'not-stale', target],
    [target, false, firstOutstanding, 'newer', target],
    [target, true, firstOutstanding, 'not-stale', target],
    [newest, false, target, 'current', newest],
    [newest, false, outsideMain, 'indeterminate', ''],
  ]) {
    const observation = await readPublicRelease(1000, async () =>
      response(homepage(marker(observed)), { headers: { Age: cached ? '1' : '0' } }),
    );
    const result = {
      ...assessRelease(history, observation, undefined, undefined, now),
      observedSha: observation.sha,
      cached: observation.cached,
    };
    assert.deepEqual(
      productionWatchEvidence(history, result, scheduled),
      { status, sha },
      `${observed} / ${cached} / ${scheduled}`,
    );
  }
});

test('the existing schedule runs one trusted, non-deploy watch with the only issue-write grant', async () => {
  const [wrapper, workflow] = await Promise.all(
    ['web-main.yml', 'web-deploy.yml'].map((file) =>
      readFile(new URL(`../../.github/workflows/${file}`, import.meta.url), 'utf8'),
    ),
  );
  assert.deepEqual(
    [...(wrapper + workflow).matchAll(/^\s+- cron: (.*)$/gm)].map((m) => m[1]),
    ["'37 0,6,12,18 * * *'"],
  );
  assert.match(wrapper, /validate:\n    if: github\.event_name != 'schedule'\n    uses:/);
  const jobs = (workflow + wrapper).split(/^  ([a-z][a-z-]+):\n/m);
  const job = (name) => jobs[jobs.indexOf(name) + 1];
  const watch = job('production-watch'),
    annotate = job('public-release'),
    deploy = job('deploy');
  assert.match(watch, /if: github\.event_name == 'schedule' && github\.ref == 'refs\/heads\/main'/);
  assert.match(
    watch,
    /permissions:\n      contents: read\n      id-token: write\n      issues: write\n    steps:/,
  );
  assert.match(watch, /ref: refs\/heads\/main\n          fetch-depth: 0/);
  assert.match(
    watch,
    /if: steps\.check\.outcome == 'success'[\s\S]*RELEASE_WATCH_STATUS: \$\{\{ steps\.check\.outputs\.status \}\}[\s\S]*await syncProductionReleaseIncident\(/,
  );
  assert.doesNotMatch(watch, /needs:|VERCEL_DEPLOY_TOKEN|\b(?:secrets|vars)\./);
  assert.match(
    watch,
    /path: \/ci\/storage[\s\S]*PRIVATE_STORAGE_BACKEND: r2\s+PRIVATE_STORAGE_R2: \$\{\{ steps\.storage\.outputs\.values \}\}/,
  );
  assert.match(watch, /RELEASE_WATCH_DATA_STATUS: \$\{\{ steps\.check\.outputs\.data-status \}\}/);
  const [incident, exporter] = watch.split(
    '      - name: Export observed public programme timestamp\n',
  );
  assert.doesNotMatch(incident, /DASH0_AUTH_TOKEN/);
  assert.match(incident, /await syncProductionReleaseIncident\(/);
  assert.match(
    incident,
    /steps\.check\.outputs\.generated-at-ms != ''[^\n]*\n        id: telemetry/,
  );
  assert.match(exporter, /if: steps\.dataset\.outcome == 'success'/);
  assert.match(
    exporter,
    /continue-on-error: true\n[\s\S]*run: node scripts\/ci\/public-release\.mjs --export-publication-gauge/,
  );
  assert.doesNotMatch(exporter, /PRIVATE_STORAGE_R2|RELEASE_WATCH_/);
  assert.equal([...(wrapper + workflow).matchAll(/issues: write/g)].length, 1);
  assert.match(
    annotate,
    /github\.event_name == 'push' \|\| github\.event_name == 'workflow_dispatch'/,
  );
  assert.doesNotMatch(
    annotate + deploy,
    /syncProductionReleaseIncident|WATCH_BASE_SHA|--export-publication-gauge/,
  );
});
