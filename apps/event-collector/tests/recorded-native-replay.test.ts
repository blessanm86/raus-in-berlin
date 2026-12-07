import { RunIdSchema } from '@raus-in-berlin/events';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { replayNative } from '../acceptance/legacy-recorded-native-entry.js';
import { createMaintenanceStore } from '../src/maintenance/candidates.js';
import { LegacyReplayBindingSchema } from '../src/maintenance/legacy-worker-receipt.js';
import {
  planPrivatclubPrefixReplay,
  privatclubPrefixCaseBindings,
  privatclubPrefixWorkerTask,
} from '../src/maintenance/privatclub-prefix-replay.js';
import { canonical, digest } from '../src/maintenance/venue-data.js';
import {
  loadNativeControlFixture,
  loadNativeReplayFixture,
  nativeReplayCaseBindings,
  planNativeReplay,
  NativeReplayCaseSchema,
  NativeReplayCasesSchema,
  OriginalNativeGraphReviewSchema,
} from '../src/maintenance/recorded-native-replay.js';

const url = 'https://privatclub-berlin.de/';
const instant = '2026-11-19T05:33:39.914Z';
const scope = { kind: 'all-published' };
const sourceId = 'source:privatclub-programme';
const sourceRuntime = { maxRequests: 8, runTimeoutMs: 900_000 };
let base: string;
let store: ReturnType<typeof createMaintenanceStore>;

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'native-replay-test-'));
  store = createMaintenanceStore(join(base, '.local/event-collector/maintenance/test'));
});

async function input(kind: 'continued' | 'terminal' | 'rejected') {
  const rows = JSON.parse(
    await readFile(new URL('./fixtures/privatclub/cases.json', import.meta.url), 'utf8'),
  );
  const { header, detail, json } = rows.find((row: { id: string }) => row.id === '20435');
  const selected =
    kind === 'rejected' ? header.replace('</a>', '<div class="label">Verlegt</div></a>') : header;
  const next = kind === 'terminal' ? '' : '<a href="/events/2/">Nächste Events</a>';
  const html =
    '<!doctype html><html><body><section class="programm"><div id="id_20435" class="event_wrapper">' +
    selected +
    detail +
    '</div><script type="application/ld+json">' +
    JSON.stringify([json]) +
    '</script>' +
    '<section class="footer"><div class="footer_nav">' +
    next +
    '</div></section></section></body></html>';
  const runId = 'run:synthetic-native-boundary';
  const body = Buffer.from(html);
  const sidecar = {
    requestedUrl: url,
    finalUrl: url,
    requestAccept: 'text/html',
    status: 200,
    contentType: 'text/html',
    attempts: 1,
    safePaginationHeaders: {},
    capturedAt: instant,
    sourceRuntime,
    runId,
    sha256: digest(body),
    bytes: body.length,
  };
  return {
    runId,
    scope,
    referenceTime: instant,
    sourceStartedAt: instant,
    sourceFinishedAt: instant,
    providerFinishedAt: instant,
    mode: 'failed-prefix',
    responses: [
      {
        sidecar,
        sidecarHash: digest(JSON.stringify(sidecar, null, 2)),
        body: body.toString('base64'),
      },
    ],
  };
}

describe('Native no-response boundary with synthetic source markup', () => {
  it('records the exact continuation and page-one facts after retaining only the first native capture', async () => {
    const saved = await input('continued');
    const captureRoot = join(base, 'captures');
    const hashInputs: string[] = [];
    const observed = await replayNative(
      {
        body: JSON.stringify(saved),
        hash: (bytes) => {
          hashInputs.push(Buffer.from(bytes).toString('utf8'));
          return digest(bytes);
        },
      },
      captureRoot,
    );
    const pageOne = hashInputs.at(-1)!;
    expect(JSON.parse(pageOne)).toMatchObject([
      {
        identity: { nativePerformanceId: '20435' },
        facts: {
          title: 'NICO GOMEZ',
          schedule: { show: { localTime: '20:00' }, doors: { localTime: '19:00' } },
        },
      },
    ]);
    expect(observed).toEqual({
      kind: 'native-failed-prefix',
      runId: saved.runId,
      served: [
        {
          bodyHash: saved.responses[0]!.sidecar.sha256,
          sidecarHash: saved.responses[0]!.sidecarHash,
        },
      ],
      continuation: {
        url: url + 'events/2/',
        method: 'GET',
        accept: 'text/html',
        credentials: 'omit',
        redirect: 'manual',
      },
      pageOne: { count: 1, observationsHash: digest(pageOne) },
    });
    expect(await readdir(join(captureRoot, 'sha256'))).toEqual([
      saved.responses[0]!.sidecar.sha256,
    ]);
    expect(await readdir(join(captureRoot, 'runs', saved.runId.slice(4)))).toHaveLength(1);
  });

  it.each(['terminal', 'rejected'] as const)(
    'rejects a %s first response without the continuation',
    async (kind) => {
      const saved = await input(kind);
      await expect(
        replayNative({ body: JSON.stringify(saved), hash: digest }, join(base, 'captures')),
      ).rejects.toThrow('did not consume the exact native graph');
    },
  );

  it('rejects an extra body in prefix mode and detects capture drift', async () => {
    const saved = await input('continued');
    const captureRoot = join(base, 'captures');
    await expect(
      replayNative(
        {
          body: JSON.stringify({ ...saved, responses: [...saved.responses, ...saved.responses] }),
          hash: digest,
        },
        captureRoot,
      ),
    ).rejects.toThrow('exactly one saved prefix');
    saved.responses[0]!.sidecarHash = '0'.repeat(64);
    await expect(
      replayNative({ body: JSON.stringify(saved), hash: digest }, captureRoot),
    ).rejects.toThrow('did not consume the exact native graph');
  });

  it('requires the second saved response for full native coverage and preserves a layout quarantine', async () => {
    const saved = await input('continued');
    const rows = JSON.parse(
      await readFile(new URL('./fixtures/privatclub/cases.json', import.meta.url), 'utf8'),
    );
    const { header, detail, json } = rows.find((row: { id: string }) => row.id === '20652');
    const html = Buffer.from(
      '<!doctype html><html><body><section class="programm"><div id="id_20652" class="event_wrapper">' +
        header +
        detail +
        '</div><script type="application/ld+json">' +
        JSON.stringify([json]) +
        '</script>' +
        '<section class="footer"><div class="footer_nav"><a href="/">Vorherige Events</a></div></section></section></body></html>',
    );
    const secondUrl = url + 'events/2/';
    const sidecar = {
      ...saved.responses[0]!.sidecar,
      requestedUrl: secondUrl,
      finalUrl: secondUrl,
      sha256: digest(html),
      bytes: html.length,
    };
    const response = {
      sidecar,
      sidecarHash: digest(JSON.stringify(sidecar, null, 2)),
      body: html.toString('base64'),
    };
    const run = (responses: typeof saved.responses, folder: string) =>
      replayNative(
        {
          body: JSON.stringify({ ...saved, mode: undefined, responses }),
          hash: digest,
        },
        join(base, folder),
      );
    await expect(run(saved.responses, 'truncated')).rejects.toThrow('exact native graph');
    await expect(run([...saved.responses, response], 'complete')).resolves.toMatchObject({
      disposition: 'accepted',
      sources: [
        {
          scopeComplete: true,
          requestCount: 2,
          observations: [
            { identity: { nativePerformanceId: '20435' } },
            { identity: { nativePerformanceId: '20652' } },
          ],
        },
      ],
    });
    const changed = await input('rejected');
    await expect(run(changed.responses, 'changed-layout')).resolves.toMatchObject({
      disposition: 'quarantined',
      acceptedPartitions: [],
      sources: [
        {
          scopeComplete: false,
          requestCount: 1,
          observations: [],
          diagnostics: expect.arrayContaining([
            expect.objectContaining({ code: 'unknown-selected-status' }),
          ]),
        },
      ],
    });
  });
});
afterEach(async () => rm(base, { recursive: true, force: true }));

async function replayCase(
  split: 'reproduction' | 'training' | 'held-out' | 'changed-layout' | 'previous-good',
) {
  const runId = 'run:synthetic-' + split;
  const accepted = split !== 'reproduction' && split !== 'changed-layout';
  const requestedUrls = [url, url + 'events/2/'];
  const responses = await Promise.all(
    requestedUrls.map(async (request, index) => {
      const body = '<html>' + split + ' response ' + index + '</html>';
      const bodyHash = await store.put(body);
      const sidecarHash = await store.put(
        JSON.stringify(
          {
            requestedUrl: request,
            finalUrl: request,
            requestAccept: 'text/html',
            status: 200,
            contentType: 'text/html',
            attempts: 1,
            safePaginationHeaders: {},
            // This recorded collector clock is independent of real capture wall time.
            capturedAt: '2026-11-19T05:33:4' + index + '.000Z',
            sourceRuntime,
            runId,
            sha256: bodyHash,
            bytes: body.length,
          },
          null,
          2,
        ),
      );
      return { bodyHash, sidecarHash };
    }),
  );
  const evidence = {
    sourceId,
    runId,
    url: requestedUrls[1],
    captureHash: responses[1]!.bodyHash,
    locator: 'synthetic complete evidence',
    excerpt: null,
  };
  const diagnostic = {
    code: 'synthetic-error',
    message: 'Synthetic rejection',
    evidence: [evidence],
  };
  const id = 'synthetic-' + split;
  return NativeReplayCaseSchema.parse({
    id,
    split,
    productionGroup: id,
    origin: 'synthetic',
    runId,
    scope,
    referenceTime: instant,
    sourceStartedAt: instant,
    sourceFinishedAt: instant,
    providerFinishedAt: instant,
    responses,
    expected: {
      schemaVersion: 1,
      providerId: 'provider:privatclub',
      runId,
      requestedScope: scope,
      startedAt: instant,
      finishedAt: instant,
      disposition: accepted ? 'accepted' : 'quarantined',
      health: accepted ? 'healthy' : 'degraded',
      reasons: accepted ? [] : [diagnostic],
      acceptedPartitions: accepted ? [{ sourceId, partitionId: 'synthetic' }] : [],
      sources: [
        {
          schemaVersion: 1,
          sourceId,
          adapterVersion: 'privatclub-programme-v1',
          runId,
          requestedScope: scope,
          startedAt: instant,
          finishedAt: instant,
          status: accepted ? 'success' : 'partial',
          scopeComplete: accepted,
          scopeEvidence: accepted ? [evidence] : [],
          requestCount: 2,
          observations: [],
          diagnostics: accepted ? [] : [diagnostic],
          partitions: [
            {
              id: 'synthetic',
              scope,
              locationIds: [],
              complete: accepted,
              termination: accepted ? 'explicit-empty' : 'failed',
              terminationEvidence: [evidence],
              visitedUrls: requestedUrls,
              publishedDateExtrema: { from: null, to: null },
              recordCount: 0,
              duplicateCount: 0,
              detailFailureCount: 0,
              emptyEvidence: accepted ? [evidence] : [],
              warnings: [],
            },
          ],
        },
      ],
    },
  });
}

describe('Recorded native replay with synthetic graph metadata', () => {
  it('binds both original-format sidecars and response bodies in the expected request order', async () => {
    const row = await replayCase('training');
    const {
      fixtures: [fixture],
    } = await loadNativeReplayFixture(store, row, sourceRuntime);
    const input = JSON.parse(fixture!.body);
    expect(input).not.toHaveProperty('expected');
    expect(
      input.responses.map((r: { sidecar: { requestedUrl: string } }) => r.sidecar.requestedUrl),
    ).toEqual([url, url + 'events/2/']);
    expect(Buffer.from(input.responses[1].body, 'base64').toString()).toBe(
      '<html>training response 1</html>',
    );
    await expect(
      loadNativeReplayFixture(store, { ...row, responses: row.responses.slice(1) }),
    ).rejects.toThrow('not closed');
    await expect(
      loadNativeReplayFixture(store, { ...row, responses: [...row.responses].reverse() }),
    ).rejects.toThrow('clock or runtime');
    await expect(
      loadNativeReplayFixture(store, row, { ...sourceRuntime, maxRequests: 9 }),
    ).rejects.toThrow('clock or runtime');
    const changed = structuredClone(row);
    changed.expected.sources[0]!.scopeEvidence[0]!.captureHash = row.responses[0]!.bodyHash;
    await expect(loadNativeReplayFixture(store, changed)).rejects.toThrow('not closed');
  });

  it('requires all splits and refuses training overlap or held-out quarantine', async () => {
    const cases = await Promise.all([
      replayCase('reproduction'),
      replayCase('training'),
      replayCase('held-out'),
      replayCase('changed-layout'),
      replayCase('previous-good'),
    ]);
    expect(NativeReplayCasesSchema.safeParse(cases).success).toBe(true);
    const [reproduction, training, heldOut, changedLayout, previousGood] = cases;
    expect(NativeReplayCasesSchema.safeParse(cases.slice(1)).success).toBe(false);
    expect(
      NativeReplayCasesSchema.safeParse([
        reproduction,
        training,
        { ...heldOut, productionGroup: training!.productionGroup },
        changedLayout,
        previousGood,
      ]).success,
    ).toBe(false);
    expect(
      NativeReplayCasesSchema.safeParse([
        reproduction,
        training,
        { ...heldOut, responses: training!.responses },
        changedLayout,
        previousGood,
      ]).success,
    ).toBe(false);
    expect(NativeReplayCaseSchema.safeParse({ ...changedLayout, split: 'held-out' }).success).toBe(
      false,
    );
  });

  it('keeps the candidate prefix, incumbent training failure and candidate training closure distinct and ordered', async () => {
    const cases = await prefixSuite();
    const plan = await planNativeReplay(store, cases, syntheticGate);
    expect(plan.map((row) => [row.request.fixtures[0]!.id, row.bundle])).toEqual([
      ['synthetic-reproduction', 'incumbent'],
      ['failed-prefix-0', 'candidate'],
      ['training-incumbent-1', 'incumbent'],
      ['synthetic-training', 'candidate'],
      ['synthetic-held-out', 'candidate'],
      ['synthetic-changed-layout', 'candidate'],
      ['synthetic-previous-good', 'incumbent'],
      ['previous-good-candidate-4', 'candidate'],
    ]);
    const [reproduction, prefix, failedTraining, fullTraining] = plan.map((row) =>
      JSON.parse(row.request.fixtures[0]!.body),
    );
    expect(prefix).toEqual({ ...reproduction, mode: 'failed-prefix' });
    expect(prefix.responses).toHaveLength(1);
    expect(failedTraining.responses[0]).toEqual(fullTraining.responses[0]);
    expect(failedTraining.responses).toHaveLength(1);
    expect(fullTraining.responses).toHaveLength(2);
    for (const body of [prefix, failedTraining, fullTraining]) {
      for (const field of ['prefix', 'incumbent', 'expected', 'originalReviewHash'])
        expect(body).not.toHaveProperty(field);
    }
    const bindings = await nativeReplayCaseBindings(store, cases, syntheticGate);
    expect(bindings[1]).toMatchObject({
      id: 'failed-prefix-0',
      expectedHash: digest(
        canonical({
          kind: 'native-failed-prefix',
          runId: cases[0]!.runId,
          served: cases[0]!.responses,
          ...cases[0]!.prefix,
        }),
      ),
    });
    cases[0]!.prefix!.pageOne.count++;
    const revised = await nativeReplayCaseBindings(store, cases, syntheticGate);
    expect(revised[1]!.fixtureHash).toBe(bindings[1]!.fixtureHash);
    expect(revised[1]!.expectedHash).not.toBe(bindings[1]!.expectedHash);
  });

  it('requires the specific first-response failure, full disjoint training and authentic slots for model output', async () => {
    const cases = await prefixSuite();
    await expect(
      planNativeReplay(store, cases, { ...syntheticGate, origin: 'model-output' }),
    ).rejects.toThrow('complete training');
    await expect(
      planNativeReplay(store, cases, { ...syntheticGate, failureCode: 'other-error' }),
    ).rejects.toThrow('failure family');
    const unrelated = structuredClone(cases);
    unrelated[1]!.incumbent!.sources[0]!.diagnostics.push({
      code: 'invalid-source-layout',
      evidence: [],
      message: 'Other failure',
    });
    await expect(planNativeReplay(store, unrelated, syntheticGate)).rejects.toThrow(
      'failure family',
    );
    const foreign = structuredClone(cases);
    foreign[1]!.responses[1] = cases[2]!.responses[1]!;
    foreign[2]!.responses[1] = cases[4]!.responses[1]!;
    foreign[4]!.responses[1] = cases[1]!.responses[1]!;
    await expect(planNativeReplay(store, foreign, syntheticGate)).rejects.toThrow(
      'clock or runtime',
    );
    const drift = structuredClone(cases);
    drift[0]!.prefix!.continuation.url = url + 'events/3/';
    await expect(planNativeReplay(store, drift, syntheticGate)).rejects.toThrow(
      'reviewed continuation',
    );
    const overlapping = structuredClone(cases);
    overlapping[3]!.productionGroup = cases[2]!.productionGroup;
    await expect(planNativeReplay(store, overlapping, syntheticGate)).rejects.toThrow('disjoint');
    const missing = structuredClone(cases);
    delete missing[1]!.incumbent;
    await expect(planNativeReplay(store, missing, syntheticGate)).rejects.toThrow(
      'complete training',
    );
  });

  it('refuses a relabelled corpus without staged review and rejects drift in a case pinned to a review', async () => {
    const cases = await prefixSuite();
    const relabelled = cases.map((row) => ({ ...row, origin: 'original' as const }));
    await expect(
      planNativeReplay(store, relabelled, { ...syntheticGate, origin: 'model-output' }),
    ).rejects.toThrow('independently reviewed');
    const row = relabelled[1]!;
    // Deliberately invalid review-shaped metadata over a synthetic case.
    row.originalReviewHash = await store.save(OriginalNativeGraphReviewSchema, {
      kind: 'original-native-graph-review',
      caseHash: '0'.repeat(64),
      reviewedBy: 'Offline negative control',
      evidenceHashes: [row.responses[0]!.bodyHash],
    });
    await expect(planNativeReplay(store, relabelled, syntheticGate)).rejects.toThrow(
      'review drift',
    );
  });
});

describe('Synthetic inputs to the incumbent control validator', () => {
  it('binds separate logical clocks, original-format report, receipt and ordered responses', async () => {
    const fixture = await replayCase('previous-good');
    const sourceFinishedAt = '2026-11-19T05:33:39.915Z';
    const providerFinishedAt = '2026-11-19T05:33:39.922Z';
    const expected = fixture.expected;
    expected.sources[0]!.finishedAt = sourceFinishedAt;
    expected.finishedAt = providerFinishedAt;
    const reportHash = await store.put(
      canonical({
        sourceRuntime,
        collection: {
          runId: fixture.runId,
          startedAt: instant,
          results: [expected],
        },
      }),
    );
    const receiptHash = await store.put('synthetic receipt for unit test only');
    // Synthetic original-shaped metadata for schema validation. It is outside the pinned catalog.
    const row = {
      ...fixture,
      split: 'previous-good',
      origin: 'original',
      sourceFinishedAt,
      providerFinishedAt,
      reportHash,
      receiptHash,
    };
    const profile = {
      host: 'privatclub-berlin.de',
      providerDirectory: 'privatclub',
      sourceId,
      adapterVersion: 'privatclub-programme-v1',
      maxRequests: 2,
      responseBytes: 128,
      graphBytes: 256,
    };
    const {
      fixtures: [input],
    } = await loadNativeControlFixture(store, row, profile);
    expect(JSON.parse(input!.body)).toMatchObject({
      sourceFinishedAt,
      providerFinishedAt,
      referenceTime: instant,
    });
    for (const key of ['expected', 'receiptHash', 'reportHash'])
      expect(JSON.parse(input!.body)).not.toHaveProperty(key);
    await expect(
      loadNativeControlFixture(store, { ...row, sourceFinishedAt: providerFinishedAt }, profile),
    ).rejects.toThrow('reviewed profile and clocks');
    await expect(
      loadNativeControlFixture(store, row, { ...profile, maxRequests: 1 }),
    ).rejects.toThrow('reviewed profile and clocks');
    await expect(
      loadNativeControlFixture(store, row, { ...profile, graphBytes: 45 }),
    ).rejects.toThrow('exceeds bounds');
    await expect(
      loadNativeControlFixture(store, row, { ...profile, host: 'example.test' }),
    ).rejects.toThrow('clock or runtime');
    await expect(
      loadNativeControlFixture(store, { ...row, responses: [...row.responses].reverse() }, profile),
    ).rejects.toThrow('clock or runtime');
    const drift = {
      blob: (hash: string) =>
        hash === receiptHash ? Promise.resolve(Buffer.from('different receipt')) : store.blob(hash),
    };
    await expect(loadNativeControlFixture(drift, row, profile)).rejects.toThrow('provenance drift');
    const changed = structuredClone(row);
    changed.expected.sources[0]!.partitions[0]!.duplicateCount = 1;
    await expect(loadNativeControlFixture(store, changed, profile)).rejects.toThrow(
      'original report',
    );
  });
});

const syntheticGate = { origin: 'synthetic', failureCode: 'synthetic-error' } as const;

async function prefixSuite() {
  const rows = await Promise.all(
    (['reproduction', 'training', 'held-out', 'changed-layout', 'previous-good'] as const).map(
      replayCase,
    ),
  );
  function firstResponseFailure(row: (typeof rows)[number]) {
    const expected = structuredClone(row.expected);
    const source = expected.sources[0]!;
    const partition = source.partitions[0]!;
    expected.disposition = 'quarantined';
    expected.health = 'degraded';
    expected.acceptedPartitions = [];
    expected.reasons = [
      { code: 'source-not-accepted', message: 'Source not accepted', evidence: [] },
    ];
    source.requestCount = 1;
    source.status = 'partial';
    source.scopeComplete = false;
    source.scopeEvidence = [];
    source.diagnostics = [
      {
        code: 'synthetic-error',
        message: 'Synthetic rejection',
        evidence: [
          {
            sourceId: source.sourceId,
            runId: row.runId,
            url,
            captureHash: row.responses[0]!.bodyHash,
            locator: 'rejected-programme-fields',
            excerpt: null,
          },
        ],
      },
    ];
    partition.visitedUrls = [url];
    partition.complete = false;
    partition.termination = 'failed';
    partition.terminationEvidence = [];
    partition.emptyEvidence = [];
    return expected;
  }
  const reproduction = rows[0]!;
  reproduction.expected = firstResponseFailure(reproduction);
  reproduction.responses.splice(1);
  reproduction.prefix = {
    continuation: {
      url: url + 'events/2/',
      method: 'GET',
      accept: 'text/html',
      credentials: 'omit',
      redirect: 'manual',
    },
    pageOne: { count: 1, observationsHash: 'a'.repeat(64) },
  };
  rows[1]!.incumbent = firstResponseFailure(rows[1]!);
  return rows;
}

describe('Privatclub alternate prefix profile with synthetic qualification inputs', () => {
  async function alternateSuite() {
    const [failed, , held, , previous] = await prefixSuite();
    const { prefix, ...failedRow } = failed!;
    const freezeArchive = async <T extends typeof failedRow>(row: T) => ({
      ...row,
      origin: 'original' as const,
      receiptHash: await store.put('Synthetic archive-format receipt ' + row.id),
      reportHash: await store.put(
        canonical({
          sourceRuntime,
          collection: {
            startedAt: row.referenceTime,
            runId: row.runId,
            results: [row.expected],
          },
        }),
      ),
    });
    const acceptedInput = await input('terminal');
    const result = await replayNative(
      { body: JSON.stringify({ ...acceptedInput, mode: undefined }), hash: digest },
      join(base, 'accepted'),
    );
    if ('kind' in result) throw new Error('Expected synthetic provider result');
    for (const row of [held!, previous!]) {
      const source = row.expected.sources[0]!;
      const [observation] = result.sources[0]!.observations;
      source.observations = [{ ...observation!, evidence: source.scopeEvidence }];
      const [partition] = source.partitions;
      partition!.recordCount = 1;
      partition!.termination = 'source-end';
      partition!.emptyEvidence = [];
    }
    const syntheticLayout = {
      ...failedRow,
      id: 'layout-synthetic',
      split: 'changed-layout',
      origin: 'synthetic',
      runId: RunIdSchema.parse('run:synthetic-layout'),
      productionGroup: 'layout',
      responses: [] as typeof failedRow.responses,
    };
    const body = '<html><body>unrecognized synthetic layout</body></html>';
    const bodyHash = await store.put(body);
    const sidecarHash = await store.put(
      JSON.stringify(
        {
          ...acceptedInput.responses[0]!.sidecar,
          runId: syntheticLayout.runId,
          sha256: bodyHash,
          bytes: body.length,
        },
        null,
        2,
      ),
    );
    syntheticLayout.responses.push({ bodyHash, sidecarHash });
    syntheticLayout.expected = structuredClone(syntheticLayout.expected);
    syntheticLayout.expected.runId = syntheticLayout.runId;
    const layoutSource = syntheticLayout.expected.sources[0]!;
    layoutSource.runId = syntheticLayout.runId;
    layoutSource.diagnostics = [
      { code: 'invalid-source-layout', message: 'Synthetic layout rejection', evidence: [] },
    ];
    const fakePin = '1'.repeat(64);
    return {
      reproduction: await freezeArchive(failedRow),
      prefix: prefix!,
      previousGood: await freezeArchive(previous!),
      previousGoodPins: {
        bundle: fakePin,
        inventory: fakePin,
        compilerDependencies: fakePin,
        compilerSources: fakePin,
      },
      heldOut: held!,
      syntheticLayout,
      trainingExcerpt: { startByte: 6, endByte: 20 },
    };
  }

  it('binds every candidate check and the historical incumbent without mounting expected results', async () => {
    const cases = await alternateSuite();
    const plan = await planPrivatclubPrefixReplay(store, cases, syntheticGate);
    expect(plan.map(({ bundle, request }) => [bundle, request.fixtures[0]!.id])).toEqual([
      ['incumbent', 'synthetic-reproduction'],
      ['candidate', 'privatclub-candidate-prefix'],
      ['archived-previous', 'synthetic-previous-good'],
      ['candidate', 'privatclub-candidate-previous'],
      ['candidate', 'synthetic-held-out'],
      ['candidate', 'layout-synthetic'],
    ]);
    for (const step of plan) {
      const fixture = JSON.parse(step.request.fixtures[0]!.body);
      for (const key of ['expected', 'prefix', 'receiptHash', 'reportHash', 'originalReviewHash']) {
        expect(fixture).not.toHaveProperty(key);
      }
    }
    expect(JSON.parse(plan[1].request.fixtures[0]!.body)).toEqual({
      ...JSON.parse(plan[0].request.fixtures[0]!.body),
      mode: 'failed-prefix',
    });
    const bindings = await privatclubPrefixCaseBindings(store, cases, syntheticGate);
    expect(bindings.map((row) => row.id)).toEqual(plan.map((row) => row.request.fixtures[0]!.id));
    cases.prefix.continuation.url = url + 'events/3/';
    const drift = await privatclubPrefixCaseBindings(store, cases, syntheticGate);
    expect(drift[1]!.fixtureHash).toBe(bindings[1]!.fixtureHash);
    expect(drift[1]!.expectedHash).not.toBe(bindings[1]!.expectedHash);
    expect(drift.filter((_, index) => index !== 1)).toEqual(
      bindings.filter((_, index) => index !== 1),
    );
    const hash = '1'.repeat(64);
    const receipt = {
      schemaVersion: 1,
      origin: 'synthetic',
      baselineHash: hash,
      artifactHash: hash,
      files: [
        {
          path: 'normalize.ts',
          beforeGitBlobSha: '1'.repeat(40),
          afterGitBlobSha: '2'.repeat(40),
          sourceHash: hash,
        },
      ],
      compiledManifestHash: hash,
      compilerResolutionHash: hash,
      bundleHash: hash,
      cases: bindings,
    };
    expect(LegacyReplayBindingSchema.safeParse(receipt).success).toBe(true);
    expect(
      LegacyReplayBindingSchema.safeParse({
        ...receipt,
        cases: bindings.map((row, index) =>
          index === 1 ? { ...row, actualHash: drift[1]!.expectedHash } : row,
        ),
      }).success,
    ).toBe(false);
  });

  it('refuses a prefix-only suite, incomplete positive roles, reused captures and synthetic held-out evidence for model output', async () => {
    const cases = await alternateSuite();
    const check = (value: unknown) => planPrivatclubPrefixReplay(store, value, syntheticGate);
    await expect(
      check({ reproduction: cases.reproduction, prefix: cases.prefix }),
    ).rejects.toThrow();
    await expect(
      check({
        ...cases,
        heldOut: { ...cases.heldOut, responses: cases.heldOut.responses.slice(0, 1) },
      }),
    ).rejects.toThrow();
    await expect(
      check({ ...cases, heldOut: { ...cases.heldOut, responses: cases.previousGood.responses } }),
    ).rejects.toThrow('disjoint');
    await expect(
      check({ ...cases, heldOut: { ...cases.heldOut, origin: 'original' } }),
    ).rejects.toThrow('independently reviewed original');
    await expect(
      planPrivatclubPrefixReplay(store, cases, { ...syntheticGate, origin: 'model-output' }),
    ).rejects.toThrow('independently reviewed original');
    const syntheticAccepted = structuredClone(cases.syntheticLayout);
    const expected = syntheticAccepted.expected;
    const source = expected.sources[0]!;
    const partition = source.partitions[0]!;
    const evidence = {
      sourceId: source.sourceId,
      runId: syntheticAccepted.runId,
      url,
      captureHash: syntheticAccepted.responses[0]!.bodyHash,
      locator: 'synthetic false acceptance',
      excerpt: null,
    };
    Object.assign(expected, {
      disposition: 'accepted',
      health: 'healthy',
      reasons: [],
      acceptedPartitions: [{ sourceId: source.sourceId, partitionId: partition.id }],
    });
    Object.assign(source, {
      status: 'success',
      scopeComplete: true,
      scopeEvidence: [evidence],
      diagnostics: [],
    });
    Object.assign(partition, {
      complete: true,
      termination: 'explicit-empty',
      terminationEvidence: [evidence],
      emptyEvidence: [evidence],
    });
    await expect(
      check({ ...cases, heldOut: { ...cases.heldOut, expected: cases.syntheticLayout.expected } }),
    ).rejects.toThrow();
    await expect(check({ ...cases, syntheticLayout: syntheticAccepted })).rejects.toThrow(
      'reviewed profile and clocks',
    );
    await expect(
      check({ ...cases, syntheticLayout: { ...cases.syntheticLayout, origin: 'original' } }),
    ).rejects.toThrow();
  });

  it('constructs the worker task from original training bytes and pinned source alone', async () => {
    const cases = await alternateSuite();
    const body = await store.blob(cases.reproduction.responses[0]!.bodyHash);
    const task = privatclubPrefixWorkerTask(body, cases.trainingExcerpt, [
      { path: 'normalize.ts', source: 'synthetic source' },
    ]);
    expect(JSON.parse(task)).toEqual({
      task: expect.stringContaining('original acquisition stopped on page one'),
      originalHtmlExcerpt: 'reproduction r',
      sourceFiles: [{ path: 'normalize.ts', source: 'synthetic source' }],
    });
    for (const sentinel of [
      cases.prefix.pageOne.observationsHash,
      cases.heldOut.id,
      cases.previousGood.id,
      cases.syntheticLayout.id,
    ]) {
      expect(task).not.toContain(sentinel);
    }
    expect(() =>
      privatclubPrefixWorkerTask(body, { startByte: 0, endByte: body.length + 1 }, []),
    ).toThrow('outside');
  });
});
