import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { criticalLossProjection, incidentSummary, sourceDiagnostics } from './diagnostics.mjs';
import { classifyIncident, reportIncidentRoutes } from './incident-triage.mjs';
import { formatIncidentBrief, readIncidentRouting } from './incident-brief.mjs';
import { writeFailureDossiers } from './failure-dossiers.mjs';
import { reportPath } from './object-paths.mjs';
import { saveObjectCheckpoint, TransferBudget } from '../checkpoints/objects.mjs';
import { sha256 } from '../checkpoints/store.mjs';
import { writeDetailedReport } from '../../apps/event-collector/dist/collector/report.js';
import { summarizeRun } from '../../apps/event-collector/dist/storage/master.js';
import { venueHealthRun } from '../../apps/event-collector/dist/storage/venue-health.js';
const source = () => ({
  sourceId: 'source:example',
  status: 'failed',
  scopeComplete: false,
  requestCount: 3,
  observations: [{ private: 'DO_NOT_EXPORT' }],
  diagnostics: [
    {
      code: 'transport-http-403',
      message: 'SECRET_MESSAGE',
      evidence: [
        {
          url: 'https://user:password@example.invalid/?token=SECRET_QUERY',
          excerpt: 'SECRET_BODY',
          captureHash: 'a'.repeat(64),
        },
      ],
    },
  ],
});
const report = (sources) => ({
  runId: 'run:retained',
  results: [
    { providerId: 'provider:failed', disposition: 'quarantined', sources },
    { providerId: 'provider:healthy', disposition: 'accepted', sources: [] },
  ],
});

test('incident summary exposes only explicit provider decisions, codes and aggregate counts', () => {
  const input = report([source(), { ...source(), requestCount: 8, observations: [] }]);
  input.results[0].disposition = 'partial';
  input.results[0].reasons = [
    ...source().diagnostics,
    ...source().diagnostics,
    { code: 'https://private.invalid/raw' },
  ];
  input.results[1].reasons = [];
  const registry = {
    providers: input.results.map((p) => ({
      id: p.providerId,
      venueId: 'venue:hall',
      sourceIds: ['source:example'],
    })),
    sources: [{ id: 'source:example', adapterVersion: 'https://private.invalid/version' }],
  };
  for (const s of input.results[0].sources) s.adapterVersion = registry.sources[0].adapterVersion;
  const failedRequests = new Map([
    [
      'provider:failed',
      new Map([
        [
          'source:example',
          {
            url: 'https://example.invalid/programme?token=SECRET_QUERY#SECRET_FRAGMENT',
            httpStatus: 403,
            captureHash: 'a'.repeat(64),
          },
        ],
      ]),
    ],
  ]);
  const summary = incidentSummary(input, registry, undefined, undefined, undefined, failedRequests);
  assert.equal(summary.schemaVersion, 1);
  assert.deepEqual(
    summary.providers.map(({ providerDefinitionSha256, ...p }) => {
      assert.match(providerDefinitionSha256, /^[a-f0-9]{64}$/);
      return p;
    }),
    [
      {
        providerId: 'provider:failed',
        venueId: 'venue:hall',
        accepted: false,
        codes: ['transport-http-403', '[redacted]'],
        firstFailure: {
          code: 'transport-http-403',
          sourceId: 'source:example',
          sourceStatus: 'failed',
          httpStatus: 403,
          captureHash: 'a'.repeat(64),
        },
        observations: 1,
        requests: 11,
      },
      {
        providerId: 'provider:healthy',
        venueId: 'venue:hall',
        accepted: true,
        codes: [],
        observations: 0,
        requests: 0,
      },
    ],
  );
  assert.notEqual(
    summary.providers[0].providerDefinitionSha256,
    summary.providers[1].providerDefinitionSha256,
  );
  assert.doesNotMatch(
    JSON.stringify(summary),
    /private\.invalid|example\.invalid|SECRET|DO_NOT_EXPORT/,
  );
  const changed = structuredClone(registry);
  changed.sources[0].adapterVersion = 'example-html-v2';
  assert.notEqual(
    incidentSummary(input, changed).providers[0].providerDefinitionSha256,
    summary.providers[0].providerDefinitionSha256,
  );
});

test('triage sees allowlisted source failures and requires complete graph evidence for every configured source', () => {
  const first = {
    ...source(),
    diagnostics: [...source().diagnostics, { code: 'private-source-sentinel' }],
  };
  const second = { ...source(), sourceId: 'source:other', diagnostics: [] };
  const input = report([first, second]);
  input.results.pop();
  input.results[0].reasons = [{ code: 'required-room-missing' }];
  const registry = {
    providers: [
      {
        id: 'provider:failed',
        venueId: 'venue:hall',
        sourceIds: [first.sourceId, second.sourceId],
      },
    ],
    sources: [first, second].map(({ sourceId }) => ({ id: sourceId, adapterVersion: 'v2' })),
  };
  const project = () => incidentSummary(input, registry).providers[0];
  const incomplete = project();
  assert.deepEqual(incomplete.codes, ['transport-http-403', 'required-room-missing']);
  assert.equal(incomplete.completeGraph, undefined);
  const proof = {
    status: 'success',
    scopeComplete: true,
    scopeEvidence: [{ private: 'SECRET_GRAPH_PROOF' }],
    partitions: [{ complete: true }],
  };
  Object.assign(first, proof);
  assert.equal(project().completeGraph, undefined);
  Object.assign(second, proof);
  assert.equal(project().completeGraph, true);
  assert.deepEqual(project().codes, ['required-room-missing']);
  assert.doesNotMatch(JSON.stringify(project()), /SECRET|private-source-sentinel/);

  Object.assign(first, {
    status: 'failed',
    diagnostics: [
      ...Array.from({ length: 36 }, (_, i) => ({ code: `transport-http-${500 + i}` })),
      { code: 'transport-http-429' },
    ],
  });
  assert.equal(project().codes.length, 32);
  assert.equal(project().codes[0], 'transport-http-429');
});

test('a proven parse failure routes on its first occurrence even without graph closure', () => {
  const failed = source();
  failed.diagnostics[0].code = 'parse-invalid-civil-date';
  const input = report([failed]);
  input.results.pop();
  input.results[0].reasons = [{ code: 'scope-unproven' }];
  const registry = {
    providers: [{ id: 'provider:failed', venueId: 'venue:hall', sourceIds: [failed.sourceId] }],
    sources: [{ id: failed.sourceId }],
  };
  const project = () => incidentSummary(input, registry).providers[0];
  const summary = project();
  assert.equal(summary.completeGraph, undefined);
  assert.ok(summary.codes.includes('parse-invalid-civil-date'));
  assert.equal(classifyIncident(summary), 'parser-or-layout');
  failed.diagnostics.push({ code: 'transport-http-403' });
  assert.equal(classifyIncident(project()), 'access-blocked');
  failed.diagnostics = [{ code: 'unrecognized-status-notice' }];
  assert.equal(classifyIncident(project()), 'unknown');
});

test('December 30 response leads route by evidence, including when provider names change', () => {
  const shared = '81af9804f2b92031137015314094e4685f50b8ed7108b513352aed42f5828282';
  const capture = (code, captureHash) => ({ code, captureHash, httpStatus: 200 });
  // Kesselhaus's matching capture was available only in BLE-646's native replay.
  const providers = [
    ['kesselhaus', 1, ['unexplained-empty'], capture('failed', shared)],
    ['maschinenhaus', 1, ['unexplained-empty'], capture('maschinenhaus-year-navigation', shared)],
    [
      'so36',
      2,
      ['unexplained-empty'],
      capture('so36-unsupported-multi-date-ticket', 'c'.repeat(64)),
    ],
    ['columbiahalle', 2, ['parse-unsupported-selected-change-notice']],
    ['bka-theater', 1, ['unexplained-empty'], capture('bka-programme-card-layout', 'e'.repeat(64))],
    ['unreviewed', 1, ['transport-http-403'], capture('new-adapter-layout', 'a'.repeat(64))],
  ].map(([name, requests, codes, firstFailure]) => ({
    providerId: `provider:${name}`,
    accepted: false,
    requests,
    codes,
    firstFailure,
  }));
  const expected = [
    'hold-shared-source',
    'hold-shared-source',
    'request-native-evidence',
    'request-native-evidence',
    'investigate-isolated',
    'access-blocked',
  ];
  assert.deepEqual(
    reportIncidentRoutes(providers, 1).map((p) => p.routeAtRun),
    expected,
  );
  assert.deepEqual(
    reportIncidentRoutes(
      providers.map((p, i) => ({ ...p, providerId: `provider:new-${i}` })),
      1,
    ).map((p) => p.routeAtRun),
    expected,
  );
  assert.ok(reportIncidentRoutes(providers, 2).every((p) => p.routeAtRun === 'hold-rerun'));
});

test('only bound artifacts can route or supersede issue observations', async () => {
  const repo = { id: 20, full_name: 'blessanm86/raus-in-berlin' };
  const headSha = 'f'.repeat(40);
  const run = 5100,
    later = 5200;
  const timestamp = (hour) => `2026-12-11T${hour}:00:00Z`;
  const meta = {
    id: run,
    run_attempt: 1,
    path: '.github/workflows/collector.yml',
    head_branch: 'main',
    head_sha: headSha,
    repository: repo,
    head_repository: repo,
    conclusion: 'success',
    run_started_at: timestamp('09'),
    updated_at: timestamp('11'),
  };
  const artifact = {
    name: 'collection-incidents-1',
    expired: false,
    size_in_bytes: 200,
    workflow_run: {
      id: run,
      head_branch: 'main',
      head_sha: headSha,
      repository_id: 20,
      head_repository_id: 20,
    },
  };
  const p = {
    providerId: 'provider:example',
    venueId: 'venue:example',
    accepted: false,
    requests: 2,
    codes: ['parse-rejected-card'],
  };
  const bot = { login: 'github-actions[bot]' };
  const runLine = (id) => `Run: https://github.com/blessanm86/raus-in-berlin/actions/runs/${id}`;
  const issue = {
    number: 51,
    state: 'closed',
    user: bot,
    labels: [{ name: 'incident' }, { name: 'venue:example' }],
    body: `<!-- collector-incident:provider:example -->\n${runLine(run)}\n\nCodes: \`parse-rejected-card\`.`,
    created_at: timestamp('10'),
  };
  const recovery = {
    user: bot,
    created_at: timestamp('13'),
    body: `<!-- collector-run:${later}:1 -->\nProvider accepted again.\n\n${runLine(later)}`,
  };
  let issues = [issue],
    comments = [recovery],
    missingOrigin = false;
  const request = async (path) => {
    if (path === `actions/runs/${run}/attempts/1`) return meta;
    if (path === `actions/runs/${later}/attempts/1`)
      return {
        ...meta,
        id: later,
        run_started_at: timestamp('12'),
        updated_at: timestamp('14'),
      };
    if (path === `actions/runs/${later}/artifacts?name=collection-incidents-1`)
      return {
        total_count: 1,
        artifacts: [{ ...artifact, workflow_run: { ...artifact.workflow_run, id: later } }],
      };
    if (path.startsWith('issues?')) return issues;
    if (/^issues\/\d+\/comments\?/.test(path)) return comments;
    assert.equal(path, `actions/runs/${run}/artifacts?name=collection-incidents-1`);
    return missingOrigin
      ? { total_count: 0, artifacts: [] }
      : { total_count: 1, artifacts: [artifact] };
  };
  const summary = (providers) => JSON.stringify({ schemaVersion: 1, providers });
  artifact.workflow_run.id--;
  await assert.rejects(
    readIncidentRouting(run, 1, request, () => assert.fail('Unbound artifact downloaded')),
    /unbound incident summary/,
  );
  artifact.workflow_run.id++;
  meta.path = '.github/workflows/unrelated.yml';
  await assert.rejects(
    readIncidentRouting(run, 1, request, () => assert.fail('Wrong workflow downloaded')),
    /Unrecognized/,
  );
  meta.path = '.github/workflows/collector.yml';
  await assert.rejects(
    readIncidentRouting(run, 1, request, () => summary([p, p])),
    /duplicate provider/,
  );

  let accepted = { ...p, accepted: true };
  const check = () =>
    readIncidentRouting(run, 1, request, (id) => summary(id === later ? [accepted] : [p]));
  const result = await check();
  assert.equal(result.mode, 'report-only');
  assert.equal(result.repairAuthorized, false);
  assert.equal(result.routes[0].routeAtRun, 'request-native-evidence');
  assert.deepEqual(result.routes[0].current, {
    issue: 51,
    issueState: 'closed',
    supersededByAcceptedRun: later,
  });
  assert.deepEqual(await check(), result);
  missingOrigin = true;
  const unverified = await check();
  assert.equal(unverified.routes[0].routeAtRun, 'hold-unverified-origin');
  assert.deepEqual(unverified.routes[0].current, result.routes[0].current);
  accepted = { ...accepted, providerId: 'provider:other' };
  assert.equal((await check()).routes[0].current.supersededByAcceptedRun, undefined);
  accepted = { ...p, accepted: true };
  comments = [{ ...recovery, user: { login: 'spoof' } }];
  assert.equal((await check()).routes[0].current.supersededByAcceptedRun, undefined);
  comments = [recovery];
  comments.push({
    user: bot,
    created_at: timestamp('15'),
    body: `<!-- collector-run:${run}:2 -->\n${runLine(run)}\n\nCodes: \`parse-rejected-card\`.`,
  });
  assert.equal((await check()).routes[0].current.supersededByAcceptedRun, undefined);
  comments = [recovery];
  issues = [issue, { ...issue, number: 52 }];
  assert.deepEqual((await check()).routes[0].current, { issueState: 'unverified' });
  issues = [{ ...issue, user: { login: 'spoof' } }];
  assert.deepEqual((await check()).routes, []);
});

test('incident brief leads with the failed source, not the provider guard or a successful source', () => {
  const captureHash = 'b'.repeat(64);
  const dossier = {
    runId: 'run:broken',
    diagnostics: { sample: [{ code: 'source-not-accepted' }] },
    firstFailure: {
      code: 'transition-page-invalid',
      sourceId: 'source:second',
      sourceStatus: 'partial',
      httpStatus: 200,
      captureHash,
    },
    sources: [
      { sourceId: 'source:first', status: 'success', captures: [] },
      {
        sourceId: 'source:second',
        status: 'partial',
        diagnostics: { sample: [] },
        captures: [
          { failing: { captureHash: 'c'.repeat(64), url: 'https://example.invalid/wrong' } },
          {
            failing: {
              captureHash,
              url: 'https://example.invalid/failed',
              status: 'verified',
              htmlContext: [{ html: '<p>Retained\nbody</p>' }],
            },
          },
        ],
      },
    ],
    history: [{ status: 'accepted', runId: 'run:older', recordCount: 19 }],
    lastGood: { runId: 'run:previous', records: 83, requests: 11 },
  };
  const brief = formatIncidentBrief(
    {
      number: 123,
      title: 'Example rejection',
      body: 'Codes: `source-not-accepted`.\n\n[Collector trace in Dash0](https://app.dash0.com/goto/traces/explorer?trace_id=example)',
    },
    dossier,
  );
  assert.equal(brief.split('\n')[1], 'First diagnostic: transition-page-invalid');
  assert.match(
    brief,
    /source:second \(partial\)\nRequest URL: https:\/\/example\.invalid\/failed \(HTTP 200\)/,
  );
  assert.match(brief, /run:previous — records: 83, requests: 11/);
  assert.match(brief, /Trace: https:\/\/app\.dash0\.com\//);
  assert.match(brief, /Retained body sample \(untrusted text\): <p>Retained\\nbody<\/p>/);
  assert.doesNotMatch(brief, /\/wrong|run:older/);
});

test('read-only projection retains actionable codes/counts/hashes and excludes private fields', () => {
  const input = report([source()]),
    before = JSON.stringify(input),
    out = sourceDiagnostics(input);
  assert.equal(out.rejectedProviderCount, 1);
  assert.equal(out.providers.length, 1);
  assert.deepEqual(out.providers[0].sources[0].diagnostics[0], {
    code: 'transport-http-403',
    evidenceCount: 1,
    evidenceTruncated: false,
    evidence: [{ captureHash: 'a'.repeat(64) }],
  });
  assert.equal(out.providers[0].sources[0].observationCount, 1);
  assert.doesNotMatch(JSON.stringify(out), /SECRET|DO_NOT_EXPORT|password|example.invalid/);
  assert.equal(JSON.stringify(input), before);
});
test('untrusted strings and hashes cannot inject raw content through projected fields', () => {
  const s = source();
  s.sourceId = 'source:https://private.invalid/?token=secret';
  s.diagnostics[0].code = 'vercel_blob_rw_secret';
  s.diagnostics[0].evidence[0].captureHash = 'SECRET_HASH';
  const out = sourceDiagnostics(report([s]));
  assert.equal(out.providers[0].sources[0].sourceId, '[redacted]');
  assert.equal(out.providers[0].sources[0].diagnostics[0].code, '[redacted]');
  assert.equal(out.providers[0].sources[0].diagnostics[0].evidence[0].captureHash, null);
  assert.doesNotMatch(JSON.stringify(out), /secret|SECRET/);
});
test('all variable-length output is bounded and omissions are explicit', () => {
  const s = source();
  s.diagnostics = Array.from({ length: 40 }, (_, i) => ({
    ...s.diagnostics[0],
    code: 'controlled-' + i,
    evidence: Array.from({ length: 9 }, () => s.diagnostics[0].evidence[0]),
  }));
  const input = report(Array.from({ length: 20 }, () => s));
  input.results = Array.from({ length: 35 }, () => input.results[0]);
  const out = sourceDiagnostics(input),
    p = out.providers[0],
    ss = p.sources[0],
    d = ss.diagnostics[0];
  assert(out.providersTruncated);
  assert.equal(out.providers.length, 32);
  assert(p.sourcesTruncated);
  assert.equal(p.sources.length, 16);
  assert(ss.diagnosticsTruncated);
  assert.equal(ss.diagnostics.length, 32);
  assert(d.evidenceTruncated);
  assert.equal(d.evidence.length, 4);
});

test('repeated informational notices cannot crowd out the final failure code', () => {
  const s = source();
  s.diagnostics = [
    ...Array.from({ length: 1000 }, () => ({
      code: 'retained-production-context',
      message: 'private context',
      evidence: [],
    })),
    ...s.diagnostics,
  ];
  const out = sourceDiagnostics(report([s])).providers[0].sources[0];
  assert.equal(out.diagnosticCount, 1001);
  assert.equal(out.distinctDiagnosticCount, 2);
  assert.equal(out.diagnosticsTruncated, false);
  assert.deepEqual(
    out.diagnostics.map((d) => d.code),
    ['retained-production-context', 'transport-http-403'],
  );
});

const observation = (key, date) => ({
  identity: { occurrenceKey: key },
  facts: {
    lifecycle: 'scheduled',
    availability: 'available',
    notices: [{ kind: 'rescheduled', evidence: [{ secret: 'PRIVATE_NOTICE' }] }],
    schedule: {
      show: { localDate: date, localTime: '20:00' },
      doors: { localTime: '19:00' },
      end: null,
    },
  },
  ticketUrls: ['https://private.invalid/ticket'],
  evidence: [{ captureHash: 'a'.repeat(64), excerpt: 'PRIVATE_BODY' }],
});
test('retained baseline comparison distinguishes past/future losses without changing acceptance policy', () => {
  const before = [
      observation('PRIVATE_ID_1', '2025-01-01'),
      observation('PRIVATE_ID_2', '2027-01-01'),
    ],
    after = structuredClone(before);
  after[0].facts.schedule.doors = null;
  after[1].facts.availability = 'unknown';
  after[1].facts.notices = [];
  const source = {
      requestedScope: { kind: 'date-bounded', from: '2026-11-16', to: null },
      observations: after,
    },
    baseline = { runId: 'run:baseline', observations: before },
    out = criticalLossProjection(source, baseline);
  assert.equal(out.lossCount, 2);
  assert.deepEqual(out.records[0].lostFields, ['doors']);
  assert.equal(out.records[0].beforeInRequestedScope, false);
  assert.equal(out.records[1].afterInRequestedScope, true);
  assert.deepEqual(out.records[1].lostFields, ['availability', 'notice:rescheduled']);
  assert.doesNotMatch(JSON.stringify(out), /PRIVATE|https|ticketUrls|evidence/);
  assert.match(out.records[0].identitySha256, /^[a-f0-9]{64}$/);
});
test('provenance changes and additions do not become critical field losses; missing baseline records are not guessed', () => {
  const before = observation('PRIVATE_ID', '2027-01-01'),
    after = structuredClone(before);
  after.evidence = [{ captureHash: 'b'.repeat(64) }];
  after.facts.notices[0].evidence = [];
  after.facts.notices.push({ kind: 'relocated' });
  const source = {
    requestedScope: { kind: 'all-published' },
    observations: [after, observation('new', '2028-01-01')],
  };
  assert.equal(
    criticalLossProjection(source, { runId: 'run:baseline', observations: [before] }).lossCount,
    0,
  );
});
test('critical comparison reports loss count while bounding disclosed records', () => {
  const observations = Array.from({ length: 30 }, (_, i) =>
      observation('private-' + i, '2027-01-01'),
    ),
    after = structuredClone(observations);
  for (const o of after) o.facts.schedule.doors = null;
  const out = criticalLossProjection(
    { requestedScope: { kind: 'all-published' }, observations: after },
    { runId: 'run:baseline', observations },
  );
  assert.equal(out.lossCount, 30);
  assert(out.truncated);
  assert.equal(out.records.length, 16);
});

test('the demonstrated optional-ticket-only loss no longer appears as required field loss', () => {
  const before = observation('retained-key', '2026-12-18'),
    after = structuredClone(before);
  after.ticketUrls = [];
  assert.equal(
    criticalLossProjection(
      {
        requestedScope: { kind: 'date-bounded', from: '2026-11-16', to: null },
        observations: [after],
      },
      { runId: 'run:accepted', observations: [before] },
    ).lossCount,
    0,
  );
});

test('private dossiers pair exact URLs and separate private evidence from incident facts', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'failure-dossiers-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { detailed } = JSON.parse(
    await readFile(
      new URL(
        '../../apps/event-collector/acceptance/fixtures/recovery-drill.json',
        import.meta.url,
      ),
    ),
  );
  const older = detailed.collection,
    baseline = older.results[0].sources[0];
  const scopeRef = baseline.scopeEvidence[0];
  const target = 'https://fixture.invalid/programme?view=private',
    wrong = 'https://fixture.invalid/programme?view=wrong';
  const bodies = [
    '<main><article class="private-card">Start Earlier End</article></main>',
    `<main><section class="private-card">Start Later End</section></main><!--${'x'.repeat(530_000)}-->`,
    '<div>Wrong URL</div>',
  ];
  const captureDir = join(root, '.local/event-collector/captures/sha256');
  await mkdir(captureDir, { recursive: true });
  for (const body of bodies) await writeFile(join(captureDir, sha256(body)), body);
  Object.assign(scopeRef, {
    url: target,
    locator: 'article.private-card',
    excerpt: null,
    captureHash: sha256(bodies[0]),
  });
  baseline.partitions[0].terminationEvidence = [scopeRef];
  baseline.observations[0].facts.description = 'private earlier description';
  await writeDetailedReport(join(root, 'data/runs'), older.runId, detailed);
  const newer = structuredClone(detailed);
  newer.collection.runId = 'run:wrong-url';
  const newerProvider = newer.collection.results[0],
    newerSource = newerProvider.sources[0];
  newerProvider.runId = newerSource.runId = newer.collection.runId;
  newerSource.scopeEvidence = newerSource.partitions[0].terminationEvidence = [
    { ...scopeRef, runId: newer.collection.runId, url: wrong, captureHash: sha256(bodies[2]) },
  ];
  newerSource.observations[0].evidence = newerSource.scopeEvidence;
  await writeDetailedReport(join(root, 'data/runs'), newer.collection.runId, newer);

  const collection = structuredClone(older);
  const provider = collection.results[0],
    candidate = provider.sources[0];
  collection.runId = provider.runId = candidate.runId = 'run:rejected';
  const failing = {
    ...scopeRef,
    runId: collection.runId,
    locator: '.private-card',
    captureHash: sha256(bodies[1]),
  };
  provider.disposition = 'quarantined';
  provider.acceptedPartitions = [];
  provider.health = 'failed';
  provider.reasons = candidate.diagnostics = [
    {
      code: 'layout-changed',
      message: 'PRIVATE_DIAGNOSTIC',
      evidence: [
        failing,
        { ...failing, url: 'https://fixture.invalid/unpaired', captureHash: 'b'.repeat(64) },
      ],
    },
  ];
  candidate.status = 'partial';
  candidate.scopeComplete = false;
  candidate.scopeEvidence = candidate.partitions[0].terminationEvidence = [failing];
  candidate.partitions[0].complete = false;
  candidate.partitions[0].termination = 'failed';
  candidate.observations[0].facts.description = null;
  candidate.observations[0].evidence = [failing];
  await writeDetailedReport(join(root, 'data/runs'), collection.runId, { ...detailed, collection });
  await writeFile(join(root, 'data/master.json'), '{}');
  const blobs = new Map(),
    reads = [];
  const store = {
    get: async (key) => {
      reads.push(key);
      return blobs.get(key) ?? null;
    },
    put: async (key, bytes) => {
      blobs.set(key, { bytes, etag: sha256(bytes) });
    },
    usedBytes: async () => 0,
  };
  const validateMaster = JSON.parse;
  const checkpoint = await saveObjectCheckpoint({
    store,
    root,
    base: null,
    sourceCommit: 'a'.repeat(40),
    validateMaster,
    budget: new TransferBudget(1024 ** 2),
    bootstrap: true,
  });
  await unlink(join(captureDir, sha256(bodies[0]))); // Historical capture must come from the authenticated pack.
  const currentHealth = venueHealthRun(collection);
  const history = {
    runs: [
      ...Array.from({ length: 12 }, (_, i) => ({
        runId: `run:health-${i}`,
        finishedAt: older.finishedAt,
        providers:
          i === 9
            ? [{ ...currentHealth.providers[0], providerId: 'provider:other' }]
            : [{ ...currentHealth.providers[0], recordCount: i + 10 }],
      })),
      currentHealth,
    ],
  };
  const master = { runs: [older, newer.collection, collection].map(summarizeRun) };
  const directory = join(root, 'dossiers');
  const input = {
    root,
    directory,
    collection,
    history,
    master,
    checkpoint,
    store: { get: store.get },
    validateMaster,
  };
  reads.length = 0;
  const keys = await writeFailureDossiers({ ...input, budget: new TransferBudget(1024 ** 2) });
  const key = keys.get(provider.providerId);
  assert.match(key, /^[a-f0-9]{64}$/);
  assert.deepEqual(await readdir(directory), [`${key}.json`]);
  const bytes = await readFile(join(directory, `${key}.json`));
  assert(bytes.length <= 128 * 1024);
  const dossier = JSON.parse(bytes);
  assert.equal(dossier.reportPath, reportPath(collection.runId));
  assert.equal(dossier.diagnostics.sample[0].message, 'PRIVATE_DIAGNOSTIC');
  assert.deepEqual(dossier.lastGood, {
    runId: 'run:wrong-url',
    records: 1,
    requests: baseline.requestCount,
  });
  assert.deepEqual(
    dossier.history.map((row) => row.recordCount),
    [14, 15, 16, 17, 18, 20, 21, 1],
  );
  const [source] = dossier.sources;
  assert.deepEqual(source.terminationReasons, ['failed']);
  assert.equal(source.fieldPresence.delta.description, -1);
  const [paired, missing] = source.captures;
  assert.deepEqual(reads, [
    checkpoint.manifest.files.find((f) => f.path.endsWith(sha256(bodies[0]))).object.key,
  ]);
  assert.equal(paired.lastGood.runId, older.runId);
  assert.equal(paired.lastGood.url, paired.failing.url);
  assert.match(paired.lastGood.htmlContext[0].html, /article class="private-card"/);
  assert.match(paired.failing.htmlContext[0].html, /section class="private-card"/);
  assert.equal(paired.diff.sampled, true);
  assert.deepEqual(paired.diff.structure.sample, [
    { path: 'main/article.private-card', before: 1, after: 0 },
    { path: 'main/section.private-card', before: 0, after: 1 },
  ]);
  assert.deepEqual(paired.diff.text, { offset: 6, before: 'Earli', after: 'Lat' });
  assert.equal(missing.failing.status, 'not-retained');
  assert.equal(missing.diff.status, 'no-retained-same-url-baseline');
  assert(!checkpoint.manifest.files.some((f) => f.path.includes(key)));
  const summary = incidentSummary(collection, collection.registry, keys);
  assert.equal(summary.providers[0].dossierKey, key);
  assert.doesNotMatch(
    JSON.stringify(summary),
    /fixture\.invalid|private-card|PRIVATE_DIAGNOSTIC|run:health/,
  );

  await unlink(join(captureDir, sha256(bodies[0])));
  reads.length = 0;
  const boundedDir = join(root, 'limited');
  await writeFailureDossiers({ ...input, directory: boundedDir, budget: new TransferBudget(0) });
  const bounded = JSON.parse(await readFile(join(boundedDir, `${key}.json`)));
  assert.deepEqual(reads, []);
  assert.equal(bounded.sources[0].captures[0].lastGood.status, 'transfer-limit');
  assert.equal(bounded.sources[0].captures[0].diff.status, 'unavailable');
  const acceptedDirectory = join(root, 'accepted');
  assert.equal(
    (
      await writeFailureDossiers({
        ...input,
        directory: acceptedDirectory,
        collection: older,
        budget: new TransferBudget(0),
      })
    ).size,
    0,
  );
  await assert.rejects(readdir(acceptedDirectory), { code: 'ENOENT' });
});
