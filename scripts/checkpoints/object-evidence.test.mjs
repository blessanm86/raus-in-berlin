import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  objectLatestKey,
  objectPointerReadLimit,
  saveObjectCheckpoint,
  TransferBudget,
} from './objects.mjs';
import { exportDiagnosticEvidence, exportObjectEvidence } from './object-evidence.mjs';
import {
  currentEvidenceBounds,
  recoverCurrentNativeEvidence,
  validateCurrentEvidencePlan,
} from './current-native-evidence.mjs';
import { recoveryBytes, recoverRetainedEvidence } from './retained-evidence.mjs';
import { sha256 } from './store.mjs';
import { reportPath } from '../collection/object-paths.mjs';
const sourceCommit = 'a'.repeat(40),
  budget = () => new TransferBudget(1024 ** 2),
  validateMaster = (bytes) => JSON.parse(bytes);
test('selected export reads only its object pack and refuses drift or financial paths', async (t) => {
  const parent = await mkdtemp(join(tmpdir(), 'selected-evidence-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const root = join(parent, 'seed');
  await mkdir(join(root, 'data/runs'), { recursive: true });
  await writeFile(join(root, 'data/master.json'), '{}');
  const report = 'data/runs/' + 'a'.repeat(64) + '.json';
  await writeFile(join(root, report), 'selected report');
  let version = 0;
  const blobs = new Map(),
    reads = [];
  const store = {
    async get(k) {
      reads.push(k);
      return blobs.get(k) ?? null;
    },
    async put(k, b, e) {
      assert.equal(blobs.get(k)?.etag ?? null, e);
      blobs.set(k, { bytes: Buffer.from(b), etag: String(++version) });
    },
    async usedBytes() {
      return [...blobs.values()].reduce((n, b) => n + b.bytes.length, 0);
    },
  };
  const saved = await saveObjectCheckpoint({
    store,
    root,
    base: null,
    sourceCommit,
    validateMaster,
    budget: budget(),
    bootstrap: true,
  });
  reads.length = 0;
  const result = await exportObjectEvidence({
    reader: store,
    root: join(parent, 'export'),
    expectedManifestSha256: saved.pointer.manifest.sha256,
    paths: [report],
    budget: budget(),
    validateMaster,
  });
  assert.equal(result.files, 1);
  assert.equal(await readFile(join(parent, 'export', report), 'utf8'), 'selected report');
  assert.equal(reads.filter((k) => k.includes('/objects/')).length, 1);
  const masterObject = saved.manifest.files.find((f) => f.path === 'data/master.json').object.key;
  assert(!reads.includes(masterObject));
  const getBeforeDrift = store.get;
  let drifted = false;
  const driftingReader = {
    get: async (key) => {
      const value = await getBeforeDrift(key);
      if (!drifted && key.includes('/objects/')) {
        drifted = true;
        const pointer = blobs.get('collector/v2/latest.json');
        blobs.set('collector/v2/latest.json', { ...pointer, etag: 'changed-during-export' });
      }
      return value;
    },
  };
  await assert.rejects(
    exportObjectEvidence({
      reader: driftingReader,
      root: join(parent, 'drift'),
      expectedManifestSha256: saved.pointer.manifest.sha256,
      paths: [report],
      budget: budget(),
      validateMaster,
    }),
    /during evidence export/,
  );
  await assert.rejects(
    exportObjectEvidence({
      reader: store,
      root: join(parent, 'bad'),
      expectedManifestSha256: '0'.repeat(64),
      paths: [report],
      budget: budget(),
      validateMaster,
    }),
    /changed/,
  );
  await assert.rejects(
    exportObjectEvidence({
      reader: store,
      root: join(parent, 'financial'),
      expectedManifestSha256: saved.pointer.manifest.sha256,
      paths: ['.local/event-collector/budget-ledgers/paid.json'],
      budget: budget(),
      validateMaster,
    }),
    /Bounded/,
  );
});

const captureRoot = '.local/event-collector/captures';

const currentRun = 'run:4f6cca0b-fad0-4b3f-885b-c80c99bd4b5a';
const runtime = { maxRequests: 12000, runTimeoutMs: 900000 };
const currentStarted = '2026-11-24T18:01:08.103Z';
const currentFinished = '2026-11-24T18:01:08.836Z';

async function currentFixture(t, variant = '', asDiagnostic = false) {
  const parent = await mkdtemp(join(tmpdir(), 'current-evidence-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const root = join(parent, 'seed');
  const put = async (path, bytes) => {
    const file = join(root, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, bytes);
  };
  await put('data/master.json', '{}');
  // Mirror the November 24 selection shape with synthetic content and literal outcomes.
  const responses = [
    ['tempodrom', 'https://www.tempodrom.de/event/dieter_nuhr_2027-01-15_20/', false],
    ['tempodrom', 'https://www.tempodrom.de/programm-und-tickets/', true],
    ['bi-nuu', 'https://binuu.de/en/events', true],
    ['bi-nuu', 'https://binuu.de/de/events', true],
    ['privatclub', 'https://privatclub-berlin.de/', false],
    ['lido', 'https://www.lido-berlin.de/', true],
    ['columbia-theater', 'https://columbia-theater.de/', true],
  ];
  const sources = new Map();
  const selections = [],
    nativeBytes = [],
    bodyBytes = [];
  for (const [i, [venue, url, exportBody]] of responses.entries()) {
    const providerId = 'provider:' + venue;
    const sourceId = 'source:' + venue + '-programme';
    const body = Buffer.from(
      i === 2 ? '{"original":"JSON"}\n' : '<html>original ' + i + '</html>\r\n',
    );
    const sha = sha256(body);
    const pin = { providerId, sourceId, requestedUrl: url, responseSha256: sha, exportBody };
    selections.push(pin);
    bodyBytes.push(body);
    const finalUrl = i === 2 ? 'https://binuu.de/en/events?redirected=1' : url;
    const ref = { sourceId, runId: currentRun, url: finalUrl, captureHash: sha };
    if (!sources.has(venue))
      sources.set(venue, {
        sourceId,
        runId: currentRun,
        startedAt: currentStarted,
        finishedAt: currentFinished,
        requestCount: 0,
        partitions: [{ visitedUrls: [], terminationEvidence: [], emptyEvidence: [], warnings: [] }],
        scopeEvidence: [],
        observations: [],
        diagnostics: [{ evidence: [] }],
      });
    const source = sources.get(venue);
    const attempts = i === 2 ? 2 : 1;
    source.requestCount += attempts;
    source.partitions[0].visitedUrls.push(i === 2 ? url : finalUrl);
    if (!(variant === 'report-evidence' && i === 0)) source.diagnostics[0].evidence.push(ref);
    const provenance = {
      runId: currentRun,
      requestedUrl: url,
      finalUrl,
      sha256: sha,
      bytes: body.length,
      contentType: i === 2 ? 'application/json; charset=UTF-8' : 'text/html',
      status: i === 2 ? 503 : 200,
      attempts,
      capturedAt: currentStarted,
      requestAccept: i === 2 ? 'application/json' : 'text/html',
      sourceRuntime: runtime,
      safePaginationHeaders:
        i === 2
          ? { 'x-wp-totalpages': '2', link: '<https://binuu.de/en/events?page=2>; rel="next"' }
          : {},
    };
    if (i === 0) {
      if (variant === 'time') provenance.capturedAt = '2026-11-24T18:02:00.000Z';
      if (variant === 'status') provenance.status = 700;
      if (variant === 'representation') provenance.requestAccept = 'application/xml';
      if (variant === 'attempts') provenance.attempts = 0;
      if (variant === 'runtime') provenance.sourceRuntime = { ...runtime, maxRequests: 1000 };
      if (variant === 'metadata')
        provenance.safePaginationHeaders = { link: '<https://binuu.de/?token=secret>' };
      if (variant === 'bytes') provenance.bytes++;
      if (variant === 'missing') provenance.sha256 = 'f'.repeat(64);
    }
    const bytes = Buffer.from(JSON.stringify(provenance, null, 2) + '\n');
    nativeBytes.push(bytes);
    if (!(i === 0 && variant === 'missing-body')) await put(captureRoot + '/sha256/' + sha, body);
    await put(captureRoot + '/runs/' + currentRun.slice(4) + '/random-' + i + '.json', bytes);
    if (i === 0 && variant === 'duplicate')
      await put(captureRoot + '/runs/' + currentRun.slice(4) + '/duplicate.json', bytes);
  }
  const tempodrom = sources.get('tempodrom');
  tempodrom.requestCount = 152;
  tempodrom.partitions[0].visitedUrls.push('https://www.tempodrom.de/event/unselected/');
  await put(captureRoot + '/runs/other-run/invalid.json', 'unrelated and deliberately invalid');
  if (variant === 'large-diagnostic') {
    const sibling = createHash('shake256', { outputLength: 256 * 1024 })
      .update('synthetic')
      .digest();
    await put(`${captureRoot}/sha256/${sha256(sibling)}`, sibling);
  }
  let detailed = {
    schemaVersion: 1,
    committed: true,
    commitOutcome: 'committed',
    sourceRuntime: runtime,
    collection: {
      schemaVersion: 1,
      runId: currentRun,
      results: [...sources].map(([venue, source]) => ({
        providerId: 'provider:' + venue,
        runId: currentRun,
        sources: [source],
      })),
    },
  };
  if (asDiagnostic) {
    // Start with a real DetailedReportSchema fixture, including the embedded registry.
    ({ detailed } = JSON.parse(
      await readFile(
        new URL(
          '../../apps/event-collector/acceptance/fixtures/recovery-drill.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ));
    const { collection } = detailed;
    const [provider] = collection.results;
    const [source] = provider.sources;
    const diagnosis = (evidence) => ({
      code: 'layout-changed',
      message: 'Synthetic diagnostic',
      evidence,
    });
    const ref = (i, sourceId = source.sourceId, runId = currentRun) => ({
      sourceId,
      runId,
      url: `https://example.invalid/programme?page=${i}`,
      locator: 'main',
      excerpt: null,
      captureHash: selections[i].responseSha256,
    });
    collection.runId = provider.runId = source.runId = currentRun;
    Object.assign(source, {
      status: 'partial',
      scopeComplete: false,
      scopeEvidence: [],
      observations: [],
      partitions: [],
      requestCount: 3,
      diagnostics: [
        diagnosis([ref(2), { ...ref(2), url: 'https://example.invalid/duplicate-body' }]),
      ],
    });
    const sibling = 'source:sibling';
    collection.registry.providers[0].sourceIds.push(sibling);
    collection.registry.sources.push({ ...collection.registry.sources[0], id: sibling });
    provider.sources.push({
      ...source,
      sourceId: sibling,
      diagnostics: [diagnosis([ref(0, sibling)])],
    });
    Object.assign(provider, {
      disposition: 'quarantined',
      health: 'failed',
      acceptedPartitions: [],
      reasons: [diagnosis([ref(3), ref(4, sibling), ref(5, source.sourceId, 'run:other')])],
    });
    Object.assign(detailed.summary, { accepted: 0, rejected: 1, additions: 0 });
    detailed.classifications = [];
  }
  const report = JSON.stringify(detailed);
  await put(reportPath(currentRun), report);
  const blobs = new Map(),
    reads = [];
  const store = {
    get: async (key) => blobs.get(key) ?? null,
    put: async (key, bytes) => blobs.set(key, { bytes, etag: sha256(bytes) }),
    usedBytes: async () => 0,
  };
  const saved = await saveObjectCheckpoint({
    store,
    root,
    base: null,
    sourceCommit,
    validateMaster,
    budget: budget(),
    bootstrap: true,
    now: currentFinished,
    compressManifest: variant === 'compressed',
  });
  const plan = {
    schemaVersion: 1,
    currentManifestSha256: saved.pointer.manifest.sha256,
    sourceRunId: currentRun,
    originalReport: { path: reportPath(currentRun), sha256: sha256(report) },
    selections,
    bounds: currentEvidenceBounds,
  };
  const reader = {
    async get(key, maxBytes, options) {
      assert.equal(this, reader);
      reads.push(key);
      const blob = blobs.get(key);
      if (key === objectLatestKey) {
        assert.equal(options.useCache, false);
        if (reads.length > 1 && variant === 'drift') return { ...blob, etag: 'changed' };
        if (reads.length > 1 && variant === 'advanced-manifest') {
          const pointer = JSON.parse(blob.bytes);
          pointer.manifest.sha256 = 'b'.repeat(64);
          pointer.manifest.key = `collector/v2/manifests/${pointer.manifest.sha256}.json`;
          return { ...blob, bytes: Buffer.from(JSON.stringify(pointer)), etag: 'changed' };
        }
      }
      if (key.includes('/objects/') && variant === 'corrupt')
        return { ...blob, bytes: Buffer.alloc(blob.bytes.length) };
      if (key.includes('/objects/') && variant === 'missing-object') return null;
      assert.ok(blob && blob.bytes.length <= maxBytes, 'Unexpected or unbounded read');
      return blob;
    },
  };
  const output = join(parent, 'private-output');
  const run = (reviewedPlan = plan, transfer = budget(), destination = output) =>
    recoverCurrentNativeEvidence({
      reader,
      output: destination,
      plan: reviewedPlan,
      budget: transfer,
    });
  async function replaceManifest(change) {
    const manifest = structuredClone(saved.manifest);
    change(manifest.files);
    const bytes = Buffer.from(JSON.stringify(manifest) + '\n');
    const sha = sha256(bytes),
      key = `collector/v2/manifests/${sha}.json`;
    await store.put(key, bytes);
    await store.put(
      objectLatestKey,
      Buffer.from(
        JSON.stringify({ ...saved.pointer, manifest: { key, sha256: sha, size: bytes.length } }),
      ),
    );
    return { ...plan, currentManifestSha256: sha };
  }
  const diagnostic = (options = {}) =>
    exportDiagnosticEvidence({
      reader,
      output,
      expectedManifestSha256: plan.currentManifestSha256,
      runId: currentRun,
      reportSha256: plan.originalReport.sha256,
      providerId: 'provider:fixture',
      sourceId: 'source:programme',
      captureHashes: selections.slice(2, 4).map((s) => s.responseSha256),
      ...options,
    });
  return {
    parent,
    output,
    reads,
    plan,
    saved,
    nativeBytes,
    bodyBytes,
    run,
    replaceManifest,
    report,
    diagnostic,
    blobs,
  };
}

test('diagnostic export fits the large-manifest case and restores selected packed bodies only once', async (t) => {
  const f = await currentFixture(t, 'large-diagnostic', true);
  const { path: reportPath, sha256: reportSha256 } = f.plan.originalReport;
  const [first, second] = f.plan.selections.slice(2, 4).map((s) => s.responseSha256);
  const paths = [first, second].map((hash) => `${captureRoot}/sha256/${hash}`);
  const [bodyEntry, siblingEntry] = paths.map((path) =>
    f.saved.manifest.files.find((e) => e.path === path),
  );
  assert.equal(bodyEntry.object.key, siblingEntry.object.key, 'fixture bodies share a pack');
  const manifest = await f.replaceManifest((files) => {
    const sidecar = files.find((entry) => entry.path.endsWith('/random-0.json'));
    const entry = (i) => ({
      ...sidecar,
      path: `${captureRoot}/runs/filler/${String(i).padStart(8, '0')}.json`,
    });
    const count = Math.floor(
      (16_700_000 - f.saved.pointer.manifest.size) / (JSON.stringify(entry(0)).length + 1),
    );
    for (let i = 0; i < count; i++) files.push(entry(i));
  });
  const key = `collector/v2/manifests/${manifest.currentManifestSha256}.json`;
  const reportKey = f.saved.manifest.files.find((entry) => entry.path === reportPath).object.key;
  const receipt = await f.diagnostic({
    expectedManifestSha256: manifest.currentManifestSha256,
    captureHashes: [first, second, first],
  });
  assert.deepEqual(f.reads, [
    objectLatestKey,
    key,
    reportKey,
    bodyEntry.object.key,
    objectLatestKey,
  ]);
  assert.deepEqual(receipt.report, { path: reportPath, sha256: reportSha256 });
  assert.deepEqual(receipt.captures, [
    { path: paths[0], sha256: first },
    { path: paths[1], sha256: second },
  ]);
  assert.equal(receipt.transfer.manifestCacheHits, 1);
  const actual = f.reads.reduce((sum, k) => sum + f.blobs.get(k).bytes.length, 0);
  assert.equal(receipt.transfer.receivedBytes, actual);
  assert.ok(actual < 32 * 1024 ** 2 && actual + f.blobs.get(key).bytes.length > 32 * 1024 ** 2);
  assert.equal(await readFile(join(f.output, reportPath), 'utf8'), f.report);
  for (const [i, path] of paths.entries())
    assert.deepEqual(await readFile(join(f.output, path)), f.bodyBytes[2 + i]);
  assert.deepEqual(
    (await readdir(join(f.output, captureRoot, 'sha256'))).sort(),
    [first, second].sort(),
  );
  assert.deepEqual(await readdir(join(f.output, captureRoot)), ['sha256']);
  assert.deepEqual(await readdir(f.parent), ['private-output', 'seed']);
  t.diagnostic(`Manifest ${f.blobs.get(key).bytes.length} bytes; ${actual} bytes across five GETs`);
});

test('diagnostic report-only export reads no capture or master pack', async (t) => {
  const f = await currentFixture(t, 'compressed', true);
  const path = f.plan.originalReport.path;
  const reportKey = f.saved.manifest.files.find((entry) => entry.path === path).object.key;
  const receipt = await f.diagnostic({ captureHashes: [] });
  assert.deepEqual(f.reads, [
    objectLatestKey,
    f.saved.pointer.manifest.key,
    reportKey,
    objectLatestKey,
  ]);
  assert.deepEqual(receipt.captures, []);
  assert.deepEqual(await readdir(f.output), ['data']);
  assert.deepEqual(await readdir(join(f.output, 'data')), ['runs']);
  assert.equal(await readFile(join(f.output, path), 'utf8'), f.report);
});

test('diagnostic export requires the exact report source and fresh authority before delivering anything', async (t) => {
  for (const [variant, select, error, count] of [
    [
      '',
      (f) => ({ captureHashes: [f.plan.selections[0].responseSha256] }),
      /lacks pinned source/,
      3,
    ],
    [
      '',
      (f) => ({ captureHashes: [f.plan.selections[4].responseSha256] }),
      /lacks pinned source/,
      3,
    ],
    [
      '',
      (f) => ({ captureHashes: [f.plan.selections[5].responseSha256] }),
      /lacks pinned source/,
      3,
    ],
    ['', () => ({ sourceId: 'source:other' }), /Unique pinned source/, 3],
    ['', () => ({ reportSha256: '0'.repeat(64) }), /Pinned report entry/, 2],
    ['drift', () => ({}), /Authority changed/, 5],
    ['advanced-manifest', () => ({}), /outside reviewed/, 5],
  ]) {
    const f = await currentFixture(t, variant, true);
    await assert.rejects(f.diagnostic(select(f)), error);
    assert.equal(f.reads.length, count);
    assert.deepEqual(await readdir(f.parent), ['seed']);
  }
});

test('diagnostic export preflights the joint decoded and wire limits before payload GETs', async (t) => {
  const f = await currentFixture(t, '', true);
  const [first, second] = f.plan.selections.slice(2, 4).map((s) => s.responseSha256);
  await assert.rejects(
    f.diagnostic({
      captureHashes: Array.from({ length: 64 }, (_, i) => String(i).padStart(64, '0')),
    }),
    /path bound/,
  );
  assert.deepEqual(f.reads, []);
  const { path, sha256: reportSha256 } = f.plan.originalReport;
  const report = f.saved.manifest.files.find((entry) => entry.path === path);
  const pack = f.saved.manifest.files.find(
    (entry) => entry.path === `${captureRoot}/sha256/${first}`,
  ).object;
  const bytes =
    f.blobs.get(objectLatestKey).bytes.length +
    f.saved.pointer.manifest.size +
    report.object.size +
    pack.size +
    objectPointerReadLimit;
  await assert.rejects(f.diagnostic({ budget: new TransferBudget(bytes - 1) }), /budget exhausted/);
  assert.deepEqual(f.reads.splice(0), [objectLatestKey, f.saved.pointer.manifest.key]);
  const oversize = await f.replaceManifest((entries) => {
    for (const [i, digest] of [reportSha256, first, second].entries()) {
      const file = entries.find((entry) => entry.sha256 === digest);
      const sha256 = String(i).repeat(64);
      file.offset = 0;
      file.size = 96 * 1024 ** 2;
      file.object = {
        key: `collector/v2/objects/${sha256}.gz`,
        sha256,
        size: 1024,
        decodedSize: file.size,
      };
    }
  });
  await assert.rejects(
    f.diagnostic({ expectedManifestSha256: oversize.currentManifestSha256 }),
    /decoded size exceeds/,
  );
  assert.deepEqual(f.reads, [
    objectLatestKey,
    `collector/v2/manifests/${oversize.currentManifestSha256}.json`,
  ]);
  assert.deepEqual(await readdir(f.parent), ['seed']);
});

test('current evidence exports only the exact original sidecars and opted-in bodies with scoped graph receipts', async (t) => {
  const f = await currentFixture(t, 'compressed');
  const receipt = await f.run();
  assert.deepEqual(
    receipt.sources.map((s) => [s.sourceId, s.coverage, s.selectedResponses, s.selectedAttempts]),
    [
      ['source:tempodrom-programme', 'authenticated-subset', 2, 2],
      ['source:bi-nuu-programme', 'full-native-request-graph', 2, 3],
      ['source:privatclub-programme', 'full-native-request-graph', 1, 1],
      ['source:lido-programme', 'full-native-request-graph', 1, 1],
      ['source:columbia-theater-programme', 'full-native-request-graph', 1, 1],
    ],
  );
  assert.deepEqual((await readdir(f.output)).sort(), [
    'receipt.json',
    'response-1.provenance.json',
    'response-2.body',
    'response-2.provenance.json',
    'response-3.body',
    'response-3.provenance.json',
    'response-4.body',
    'response-4.provenance.json',
    'response-5.provenance.json',
    'response-6.body',
    'response-6.provenance.json',
    'response-7.body',
    'response-7.provenance.json',
  ]);
  for (const [i, response] of receipt.responses.entries()) {
    assert.deepEqual(await readFile(join(f.output, response.provenanceFile)), f.nativeBytes[i]);
    assert.equal(response.provenanceSha256, sha256(f.nativeBytes[i]));
    assert.equal(response.responseSha256, sha256(f.bodyBytes[i]));
    if (response.bodyFile)
      assert.deepEqual(await readFile(join(f.output, response.bodyFile)), f.bodyBytes[i]);
  }
  assert.equal(receipt.provenanceEntriesInspected, 7);
  assert.equal(receipt.payloadObjects, 2);
  assert.equal(f.reads.length, 5);
  assert.equal(f.reads.filter((key) => key === objectLatestKey).length, 2);
  assert(
    !f.reads.includes(
      f.saved.manifest.files.find((file) => file.path === 'data/master.json').object.key,
    ),
  );
  assert.deepEqual(await readdir(f.parent), ['private-output', 'seed']);
});

test('November 24 report and already-local Privatclub body pins fit the exact reviewed plan schema', () => {
  const plan = {
    schemaVersion: 1,
    currentManifestSha256: 'c69eaa2dcfeaabfbfa2ac2431ad34ca8512e80e4b6201f5d7aeb8c0ff4b018e4',
    sourceRunId: currentRun,
    originalReport: {
      path: 'data/runs/c56a9b180ddce7a533bba386049767c55c014565571be44f57d70e32b2c3927a.json',
      sha256: 'a415e6a949d43fe7a59d5ff1507809844067cba353b10ab1057a36b7c244573d',
    },
    selections: [
      {
        providerId: 'provider:privatclub',
        sourceId: 'source:privatclub-programme',
        requestedUrl: 'https://privatclub-berlin.de/',
        responseSha256: '8ef0297b1435c4b648fbb0afb84aaa44210949fa8c24a6c24c7a1d0644c5020e',
        exportBody: false,
      },
    ],
    bounds: currentEvidenceBounds,
  };
  assert.doesNotThrow(() => validateCurrentEvidencePlan(plan));
});

test('current evidence stops without output on absent or ambiguous provenance, metadata drift, and authority change', async (t) => {
  for (const [variant, message] of [
    ['missing', /Unique native provenance/],
    ['duplicate', /Unique native provenance/],
    ['missing-body', /Pinned response entry/],
    ['report-evidence', /lacks exact report evidence/],
    ['time', /metadata differs/],
    ['status', /metadata differs/],
    ['representation', /metadata differs/],
    ['attempts', /metadata differs/],
    ['runtime', /metadata differs/],
    ['metadata', /metadata differs/],
    ['bytes', /metadata differs/],
    ['drift', /Authority changed/],
    ['advanced-manifest', /outside reviewed/],
    ['missing-object', /missing blob/],
    ['corrupt', /hash mismatch/],
  ]) {
    await t.test(variant, async (st) => {
      const f = await currentFixture(st, variant);
      await assert.rejects(f.run(), message);
      assert.deepEqual(await readdir(f.parent), ['seed']);
      assert(!f.reads.includes(`collector/v2/manifests/${'b'.repeat(64)}.json`));
    });
  }
});

test('current evidence enforces exact pre-I/O, report, transfer, packed-object and sidecar bounds', async (t) => {
  const f = await currentFixture(t);
  await assert.rejects(
    f.run({ ...f.plan, bounds: { ...currentEvidenceBounds, maxAttempts: 2 } }),
    /Exact reviewed/,
  );
  await assert.rejects(
    f.run({ ...f.plan, selections: Array(9).fill(f.plan.selections[0]) }),
    /Exact reviewed/,
  );
  await assert.rejects(
    f.run({ ...f.plan, originalReport: { ...f.plan.originalReport, path: 'data/master.json' } }),
    /Exact reviewed/,
  );
  await assert.rejects(f.run(f.plan, budget(), join(f.parent, 'seed')), /Fresh output/);
  assert.deepEqual(f.reads, []);
  await assert.rejects(
    f.run({ ...f.plan, currentManifestSha256: 'b'.repeat(64) }),
    /outside reviewed/,
  );
  assert.deepEqual(f.reads.splice(0), [objectLatestKey]);
  await assert.rejects(
    f.run({ ...f.plan, originalReport: { ...f.plan.originalReport, sha256: 'b'.repeat(64) } }),
    /Pinned report entry/,
  );
  assert.equal(f.reads.splice(0).length, 2);
  await assert.rejects(
    f.run(f.plan, new TransferBudget(4096 + f.saved.pointer.manifest.size)),
    /Transfer budget exhausted/,
  );
  assert.equal(f.reads.splice(0).length, 2);
  const sidecar = f.saved.manifest.files.find((file) => file.path.includes('/random-0.json'));
  const sidecarPlan = await f.replaceManifest((files) => {
    for (let i = 0; i < 1018; i++)
      files.push({ ...sidecar, path: sidecar.path.replace('random-0', 'extra-' + i) });
  });
  await assert.rejects(f.run(sidecarPlan), /Run provenance inventory exceeds bound/);
  assert.equal(f.reads.splice(0).length, 2);
  const objectPlan = await f.replaceManifest((files) => {
    for (let i = 1; i <= 17; i++) {
      const sha = String(i).padStart(64, '0');
      files.push({
        ...sidecar,
        path: sidecar.path.replace('random-0', 'extra-' + i),
        offset: 0,
        sha256: sha,
        object: {
          key: `collector/v2/objects/${sha}.gz`,
          sha256: sha,
          size: 100,
          decodedSize: sidecar.size,
        },
      });
    }
  });
  await assert.rejects(f.run(objectPlan), /Selected object count or decoded size exceeds bound/);
  assert.equal(f.reads.splice(0).length, 2);
  const decodedPlan = await f.replaceManifest((files) => {
    const report = files.find((file) => file.path === f.plan.originalReport.path);
    report.size = report.object.decodedSize = 64 * 1024 ** 2;
  });
  await assert.rejects(f.run(decodedPlan), /Selected object count or decoded size exceeds bound/);
  assert.equal(f.reads.length, 2);
  assert.deepEqual(await readdir(f.parent), ['seed']);
});

const retainedRun = 'run:synthetic';
const retainedUrl = 'https://www.gretchen-club.de/';
const retainedStart = '2026-11-20T12:00:00.000Z';
const retainedEnd = '2026-11-20T12:00:10.000Z';
const retainedNow = '2026-11-26T12:00:00.000Z';

async function retainedFixture(t, variant, sidecarCount = 2) {
  const parent = await mkdtemp(join(tmpdir(), 'retained-evidence-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const root = join(parent, 'seed');
  const putFile = async (path, value) => {
    const file = join(root, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, value);
  };
  const body = '<html>independent fixture response</html>';
  const bodyHash = sha256(body);
  const entry = {
    sourceId: 'source:gretchen-programme',
    runId: retainedRun,
    url: retainedUrl,
    captureHash: bodyHash,
  };
  const source = {
    sourceId: entry.sourceId,
    runId: retainedRun,
    startedAt: retainedStart,
    finishedAt: retainedEnd,
    requestCount: 1,
    partitions: [
      {
        visitedUrls:
          variant === 'graph' ? [retainedUrl, 'https://fixture.example/missing/'] : [retainedUrl],
        terminationEvidence: [entry],
        emptyEvidence: [],
        warnings: [],
      },
    ],
    scopeEvidence: [entry],
    diagnostics: [],
    observations: [],
  };
  const report = JSON.stringify({
    schemaVersion: 1,
    committed: true,
    commitOutcome: 'committed',
    collection: {
      schemaVersion: 1,
      runId: retainedRun,
      results: [
        { providerId: 'provider:gretchen', runId: retainedRun, sources: [source] },
        { providerId: 'provider:other', unrelated: 'PRIVATE REPORT DETAIL' },
      ],
    },
  });
  const provenance = {
    runId: retainedRun,
    requestedUrl: retainedUrl,
    finalUrl: retainedUrl,
    capturedAt: retainedStart,
    sha256: bodyHash,
    bytes: Buffer.byteLength(body),
    contentType: 'text/html; charset=utf-8',
    status: 200,
    attempts: 1,
    requestAccept: 'text/html',
    safePaginationHeaders: {},
    sourceRuntime: { maxRequests: 5, runTimeoutMs: 10000 },
  };
  const native =
    variant === 'time'
      ? { ...provenance, capturedAt: retainedNow }
      : variant === 'digest'
        ? { ...provenance, sha256: 'c'.repeat(64) }
        : variant === 'metadata'
          ? { ...provenance, safePaginationHeaders: { link: '<https://unrelated.example/>' } }
          : provenance;
  await putFile('data/master.json', '{}');
  await putFile(reportPath(retainedRun), report);
  await putFile(captureRoot + '/sha256/' + bodyHash, body);
  await putFile(captureRoot + '/runs/synthetic/target.json', JSON.stringify(native));
  const unrelatedProvenance = {
    ...provenance,
    requestedUrl: 'https://unrelated.example/',
    finalUrl: 'https://unrelated.example/',
  };
  await putFile(
    captureRoot + '/runs/synthetic/other.json',
    JSON.stringify(variant === 'duplicate' ? provenance : unrelatedProvenance),
  );
  await putFile(captureRoot + '/runs/other-run/irrelevant.json', 'unrelated run sidecar');
  for (let index = 2; index < sidecarCount; index++) {
    let sibling = unrelatedProvenance;
    if (variant === 'packed') {
      // Unique, reproducible bodies force realistic pack reads without a checked-in capture.
      const payload = createHash('shake256', { outputLength: 16 * 1024 })
        .update(String(index))
        .digest();
      const digest = sha256(payload);
      const url = 'https://unrelated.example/event/' + index;
      sibling = {
        ...unrelatedProvenance,
        sha256: digest,
        bytes: payload.length,
        requestedUrl: url,
        finalUrl: url,
      };
      await putFile(captureRoot + '/sha256/' + digest, payload);
    }
    await putFile(
      captureRoot + '/runs/synthetic/extra-' + index + '.json',
      JSON.stringify(sibling),
    );
  }
  const blobs = new Map();
  const store = {
    get: async (key) => blobs.get(key) ?? null,
    put: async (key, bytes) => {
      blobs.set(key, { bytes, etag: sha256(bytes) });
    },
    usedBytes: async () => [...blobs.values()].reduce((n, blob) => n + blob.bytes.length, 0),
  };
  const first = await saveObjectCheckpoint({
    store,
    root,
    base: null,
    sourceCommit,
    validateMaster,
    budget: budget(),
    bootstrap: true,
    now: retainedEnd,
    compressManifest: variant === 'compressed',
  });
  await unlink(join(root, reportPath(retainedRun)));
  const second = await saveObjectCheckpoint({
    store,
    root,
    base: { ...first, etag: blobs.get(objectLatestKey).etag },
    sourceCommit,
    validateMaster,
    budget: budget(),
    now: retainedNow,
    removePaths: [reportPath(retainedRun)],
  });
  const plan = {
    lastRecordedCurrentManifestSha256: second.pointer.manifest.sha256,
    candidate: {
      checkpointId: first.manifest.checkpointId,
      checkpointSequence: 1,
      manifest: first.pointer.manifest,
      runId: retainedRun,
      sourceId: entry.sourceId,
      providerId: 'provider:gretchen',
      requestedUrl: retainedUrl,
      reportSha256: sha256(report),
      responseSha256: bodyHash,
    },
  };
  const reads = [];
  const initialPointer = blobs.get(objectLatestKey);
  const reader = Object.freeze({
    async get(key, maxBytes, options) {
      reads.push(key);
      const blob = blobs.get(key);
      assert.ok(blob, 'Unexpected object read');
      assert.ok(blob.bytes.length <= maxBytes, 'Per-read reservation too small');
      if (key === objectLatestKey) assert.equal(options.useCache, false);
      if (key === objectLatestKey && variant === 'drift' && reads.length > 1)
        return { ...blob, etag: 'changed' };
      return blob;
    },
  });
  const output = join(parent, 'export');
  return {
    parent,
    output,
    reads,
    first,
    second,
    initialPointer,
    blobs,
    body,
    native,
    plan,
    run: (transfer = budget(), now = retainedNow) =>
      recoverRetainedEvidence({ reader, output, budget: transfer, plan, now }),
  };
}

test('recover only the pinned historical report and response pack using a GET-only capability', async (t) => {
  const fixture = await retainedFixture(t, 'compressed');
  const receipt = await fixture.run();
  const { reads, first, second, output } = fixture;
  const objectKeys = ['data/runs/', captureRoot + '/sha256/'].map(
    (prefix) => first.manifest.files.find((file) => file.path.startsWith(prefix)).object.key,
  );
  assert.deepEqual(reads, [
    objectLatestKey,
    second.pointer.manifest.key,
    first.pointer.manifest.key,
    ...objectKeys,
    objectLatestKey,
  ]);
  assert.equal(receipt.provenanceEntriesInspected, 2);
  assert.equal(receipt.payloadObjects, 2);
  assert.equal(
    receipt.transfer.receivedBytes,
    reads.reduce((n, key) => n + fixture.blobs.get(key).bytes.length, 0),
  );
  assert.equal(receipt.transfer.manifestCacheHits, 1);
  assert.equal(receipt.storageWrites, 0);
  assert.deepEqual((await readdir(output)).sort(), [
    'provenance.json',
    'receipt.json',
    'response.html',
  ]);
  assert.equal(await readFile(join(output, 'response.html'), 'utf8'), fixture.body);
  assert.equal(
    await readFile(join(output, 'provenance.json'), 'utf8'),
    JSON.stringify(fixture.native),
  );
  assert.doesNotMatch(
    await readFile(join(output, 'receipt.json'), 'utf8'),
    /PRIVATE REPORT DETAIL|unrelated\.example/,
  );
});

test('compressed retained recovery rejects a different historical wire pin before reading that root', async (t) => {
  const fixture = await retainedFixture(t, 'compressed');
  fixture.plan.candidate.manifest = {
    ...fixture.plan.candidate.manifest,
    wireSha256: 'b'.repeat(64),
  };
  await assert.rejects(fixture.run(), /Exact retained root required/);
  assert.deepEqual(fixture.reads, [objectLatestKey, fixture.second.pointer.manifest.key]);
  assert.deepEqual(await readdir(fixture.parent), ['seed']);
});

test('wrong authority, fence, missing root, expiry and wrong historical coordinates stop before payload GET', async (t) => {
  const cases = [
    [
      'current pin',
      (f) => {
        f.plan.lastRecordedCurrentManifestSha256 = 'a'.repeat(64);
      },
      /outside reviewed/,
      1,
    ],
    [
      'fence',
      (f) => {
        f.blobs.set(objectLatestKey, {
          ...f.initialPointer,
          bytes: Buffer.from(JSON.stringify({ ...f.second.pointer, maintenance: {} })),
        });
      },
      /fence/,
      1,
    ],
    [
      'descriptor',
      (f) => {
        f.plan.candidate.manifest = { ...f.plan.candidate.manifest, size: 1 };
      },
      /retained root/,
      2,
    ],
    ['expiry', () => {}, /expired/, 2, '2026-12-05T12:00:00.000Z'],
    [
      'sequence',
      (f) => {
        f.plan.candidate.checkpointSequence = 2;
      },
      /identity differs/,
      3,
    ],
    [
      'corruption',
      (f) => {
        const key = f.first.pointer.manifest.key;
        const bytes = Buffer.from(f.blobs.get(key).bytes);
        bytes[0] ^= 1;
        f.blobs.set(key, { bytes });
      },
      /manifest hash/,
      3,
    ],
    [
      'report',
      (f) => {
        f.plan.candidate.reportSha256 = '0'.repeat(64);
      },
      /report entry/,
      3,
    ],
  ];
  for (const [name, change, error, readCount, now] of cases) {
    await t.test(name, async (sub) => {
      const fixture = await retainedFixture(sub);
      change(fixture);
      await assert.rejects(fixture.run(undefined, now), error);
      assert.equal(fixture.reads.length, readCount);
      assert.deepEqual(await readdir(fixture.parent), ['seed']);
    });
  }
});

test('preflight reserves final pointer and rejects excessive run sidecars before payload', async (t) => {
  const fixture = await retainedFixture(t);
  const bytesBeforeFinal = [...fixture.blobs.values()].reduce(
    (n, blob) => n + blob.bytes.length,
    0,
  );
  await assert.rejects(fixture.run(new TransferBudget(bytesBeforeFinal)), /budget exhausted/);
  assert.equal(fixture.reads.length, 3);
  const crowded = await retainedFixture(t, undefined, 1_025);
  await assert.rejects(crowded.run(new TransferBudget(recoveryBytes)), /provenance inventory/);
  assert.deepEqual(crowded.reads, [
    objectLatestKey,
    crowded.second.pointer.manifest.key,
    crowded.first.pointer.manifest.key,
  ]);
  assert.deepEqual(await readdir(crowded.parent), ['seed']);
});

test('612 native sidecars in shared packs leave one exact Gretchen match within existing ceilings', async (t) => {
  const fixture = await retainedFixture(t, 'packed', 612);
  const receipt = await fixture.run(new TransferBudget(recoveryBytes));
  const payloadKeys = fixture.reads.filter((key) => key.startsWith('collector/v2/objects/'));
  assert.equal(receipt.provenanceEntriesInspected, 612);
  assert.equal(receipt.payloadObjects, 3);
  assert.equal(new Set(payloadKeys).size, payloadKeys.length);
  assert.equal(payloadKeys.length, receipt.payloadObjects);
  assert.ok(receipt.transfer.receivedBytes < 32 * 1024 ** 2);
  assert.equal(
    await readFile(join(fixture.output, 'provenance.json'), 'utf8'),
    JSON.stringify(fixture.native),
  );
  assert.equal(await readFile(join(fixture.output, 'response.html'), 'utf8'), fixture.body);
  assert.deepEqual((await readdir(fixture.output)).sort(), [
    'provenance.json',
    'receipt.json',
    'response.html',
  ]);
  t.diagnostic(
    JSON.stringify({
      sidecars: receipt.provenanceEntriesInspected,
      payloadObjects: receipt.payloadObjects,
      transfer: receipt.transfer,
    }),
  );
});

test('invalid graph, ambiguous provenance and stale final authority leave no output or scratch', async (t) => {
  for (const [variant, reason] of [
    ['graph', /request graph/],
    ['duplicate', /Unique native provenance/],
    ['digest', /provenance differs/],
    ['time', /provenance differs/],
    ['metadata', /unsupported metadata/],
    ['drift', /Authority changed/],
  ]) {
    await t.test(variant, async (sub) => {
      const fixture = await retainedFixture(sub, variant);
      await assert.rejects(fixture.run(), reason);
      assert.deepEqual(await readdir(fixture.parent), ['seed']);
    });
  }
});

test('damaged payload stops before output and preserves the original read budget', async (t) => {
  const fixture = await retainedFixture(t);
  const file = fixture.first.manifest.files.find((f) => f.path === reportPath(retainedRun));
  const blob = fixture.blobs.get(file.object.key);
  const bytes = Buffer.from(blob.bytes);
  bytes[0] ^= 1;
  fixture.blobs.set(file.object.key, { ...blob, bytes });
  const transfer = budget();
  await assert.rejects(fixture.run(transfer), /hash mismatch/);
  assert.equal(transfer.summary().attempts, 4);
  assert.equal(fixture.reads.at(-1), file.object.key);
  assert.deepEqual(await readdir(fixture.parent), ['seed']);
});
