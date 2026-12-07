/** Explicit bounded official-source acceptance. No credential discovery, models, backend export or production master writes. */
import { randomUUID, createHash } from 'node:crypto';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { defaultServices } from '../dist/cli/config.js';
import { collect } from '../dist/collector/collect.js';
import { SourceTransport } from '../dist/sources/transport.js';
import { writePublicSnapshot } from '../dist/snapshot/write.js';
import { exportPublicSnapshot } from '../dist/snapshot/export.js';
const live = process.argv.length === 3 && process.argv[2] === '--live';
const replayPath =
  process.argv.length === 4 && process.argv[2] === '--replay' ? process.argv[3] : null;
if (!live && !replayPath) {
  process.stderr.write(
    'Usage: node apps/event-collector/acceptance/cassiopeia-live.mjs --live OR --replay /absolute/acceptance.json\n',
  );
  process.exitCode = 1;
} else {
  const defaults = await defaultServices();
  const replay = replayPath ? JSON.parse(await readFile(replayPath, 'utf8')) : null;
  const day = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  const base = join(defaults.paths.captureDirectory, '..', 'acceptance', `cassiopeia-${day}`);
  const runId = `run:cassiopeia-${replay ? 'replay' : 'live'}-${Date.now()}-${randomUUID().slice(0, 8)}`;
  const directory = join(base, runId.slice(4));
  await mkdir(directory, { recursive: true });
  const startedAt = new Date().toISOString();
  let allocation = 0;
  const clock = replay ? () => replay.sourceReferenceTime : () => new Date().toISOString();
  const captures = [];
  const services = {
    ...defaults,
    clock,
    allocateRunId: () => (allocation++ === 0 ? runId : runId + '-repeat'),
    paths: {
      masterPath: join(directory, 'master.json'),
      reportDirectory: join(directory, 'runs'),
      captureDirectory: join(base, 'captures'),
      ledgerDirectory: join(directory, 'ledgers'),
    },
    createRuntime: ({ runId: activeRunId }) => {
      const transport = new SourceTransport({
        runId: activeRunId,
        allowedHosts: ['www.cassiopeia-berlin.de', 'cassiopeia-berlin.de'],
        captureRoot: join(base, 'captures'),
        globalConcurrency: 1,
        perHostConcurrency: 1,
        maxRequests: 160,
        maxBytes: 3000000,
        requestTimeoutMs: 20000,
        runTimeoutMs: 180000,
        ...(replay
          ? {
              now: () => Date.parse(clock()),
              fetch: async (input) => {
                const captured = replay.captures.find((c) => c.url === String(input));
                if (!captured) throw new Error('Saved request unavailable');
                const body = await readFile(join(replay.paths.captures, 'sha256', captured.sha256));
                if (createHash('sha256').update(body).digest('hex') !== captured.sha256)
                  throw new Error('Saved body hash mismatch');
                return new Response(body, {
                  status: captured.status,
                  headers: { 'content-type': captured.contentType },
                });
              },
            }
          : {}),
      });
      return {
        clock,
        transport: {
          get: async (...args) => {
            if (live) await delay(650);
            const response = await transport.get(...args);
            captures.push({
              url: response.url,
              status: response.status,
              contentType: response.contentType,
              sha256: response.capture.sha256,
              bytes: response.body.byteLength,
              capturedAt: new Date().toISOString(),
            });
            return response;
          },
        },
      };
    },
  };
  let result = await collect(
    { ...(replay ? { allPublished: true } : {}), venueIds: ['venue:cassiopeia'] },
    services,
  );
  let repeatProof = null;
  if (replay && result.committed && result.master) {
    const first = result;
    const initialMasterSHA256 = createHash('sha256')
      .update(await readFile(services.paths.masterPath))
      .digest('hex');
    result = await collect(
      { ...(replay ? { allPublished: true } : {}), venueIds: ['venue:cassiopeia'] },
      services,
    );
    const semantic = (master) =>
      JSON.stringify(
        master.sourceOccurrences.map((o) => [
          o.id,
          o.identity,
          o.payloadHash,
          { ...o.facts, notices: o.facts.notices.map(({ evidence, ...note }) => note) },
        ]),
      );
    const identityStable =
      JSON.stringify(first.master.occurrences.map((o) => o.id).sort()) ===
      JSON.stringify(result.master?.occurrences.map((o) => o.id).sort());
    const sourceSemanticsStable =
      result.master && semantic(first.master) === semantic(result.master);
    if (
      !result.committed ||
      !identityStable ||
      !sourceSemanticsStable ||
      result.summary.identityReviews !== 0
    )
      throw new Error('Saved collector repeat did not preserve identity/semantics');
    repeatProof = {
      initialRunId: first.runId,
      repeatedRunId: result.runId,
      initialMasterSHA256,
      repeatedMasterSHA256: createHash('sha256')
        .update(await readFile(services.paths.masterPath))
        .digest('hex'),
      identityStable,
      sourceSemanticsStable,
      masterRevision: result.master.revision,
      offlineHTTPRequests: captures.length,
    };
  }
  const provider = result.collection?.results[0];
  const sources = provider?.sources ?? [];
  const source = sources[0];
  const master = result.master;
  let snapshot;
  const snapshotTime = clock();
  if (result.committed && master) {
    await writePublicSnapshot({
      masterPath: services.paths.masterPath,
      outputPath: join(directory, 'public.json'),
      now: snapshotTime,
    });
    snapshot = exportPublicSnapshot(master, { now: snapshotTime });
  }
  const summary = {
    schemaVersion: 1,
    mode: replay ? 'offline-saved-live-graph' : 'live-public-GET',
    originalLiveManifest: replayPath ?? null,
    runId: result.runId,
    repeatProof,
    startedAt,
    finishedAt: new Date().toISOString(),
    sourceReferenceTime: source?.startedAt ?? clock(),
    berlinReferenceTime: source
      ? new Intl.DateTimeFormat('sv-SE', {
          timeZone: 'Europe/Berlin',
          dateStyle: 'short',
          timeStyle: 'long',
          hourCycle: 'h23',
        }).format(new Date(source.startedAt))
      : null,
    snapshotTime,
    exitCode: result.exitCode,
    committed: result.committed,
    commitOutcome: result.commitOutcome,
    providerDisposition: provider?.disposition,
    sourceStatus: source?.status,
    scopeComplete: source?.scopeComplete,
    sourceObservationCount: sources.reduce((n, s) => n + s.observations.length, 0),
    sources: sources.map((s) => ({
      sourceId: s.sourceId,
      status: s.status,
      scopeComplete: s.scopeComplete,
      requestCount: s.requestCount,
      observations: s.observations.length,
      diagnosticCodes: s.diagnostics.map((d) => d.code),
      partitions: s.partitions.map((p) => ({
        complete: p.complete,
        termination: p.termination,
        recordCount: p.recordCount,
        duplicateCount: p.duplicateCount,
        visitedUrls: p.visitedUrls,
        terminationEvidence: p.terminationEvidence,
        emptyEvidence: p.emptyEvidence,
      })),
    })),
    masterSourceObservationCount: master?.sourceOccurrences.length ?? 0,
    masterCanonicalCount: master?.occurrences.length ?? 0,
    summary: result.summary,
    distinctClassificationInputs: new Set(
      master?.occurrences.map((o) => o.classification?.inputHash).filter(Boolean),
    ).size,
    sourceDiagnosticCodes: sources.flatMap((s) => s.diagnostics.map((d) => d.code)),
    diagnosticCodes: [...new Set(result.diagnostics.map((d) => d.code))],
    publicEventCount: snapshot?.events.length ?? 0,
    publicNoticeCount: snapshot?.notices.length ?? 0,
    lifecycleCounts:
      source?.observations.reduce(
        (counts, o) => ({ ...counts, [o.facts.lifecycle]: (counts[o.facts.lifecycle] ?? 0) + 1 }),
        {},
      ) ?? {},
    partitions:
      source?.partitions.map((p) => ({
        complete: p.complete,
        termination: p.termination,
        recordCount: p.recordCount,
        visitedUrls: p.visitedUrls,
      })) ?? [],
    paths: {
      master: services.paths.masterPath,
      report: result.reportPath,
      snapshot: snapshot ? join(directory, 'public.json') : null,
      captures: services.paths.captureDirectory,
    },
    captures,
    liveRequestCount: live ? captures.length : 0,
    modelCalls: 0,
    backendExports: 0,
    productionMasterTouched: false,
    supportedRuleTags:
      master?.occurrences.reduce(
        (n, o) =>
          n +
          (o.classification?.ruleTags.eventTypes.length ?? 0) +
          (o.classification?.ruleTags.musicGenres.length ?? 0),
        0,
      ) ?? 0,
    availabilityCounts:
      master?.sourceOccurrences.reduce(
        (counts, o) => ({
          ...counts,
          [o.facts.availability]: (counts[o.facts.availability] ?? 0) + 1,
        }),
        {},
      ) ?? {},
    artifacts: [],
  };
  for (const path of [
    services.paths.masterPath,
    result.reportPath,
    snapshot ? join(directory, 'public.json') : null,
  ].filter(Boolean)) {
    const bytes = await readFile(path);
    summary.artifacts.push({
      path,
      bytes: bytes.byteLength,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    });
  }
  await writeFile(join(directory, 'acceptance.json'), JSON.stringify(summary, null, 2) + '\n', {
    flag: 'wx',
  });
  process.stdout.write(
    JSON.stringify(
      {
        acceptancePath: join(directory, 'acceptance.json'),
        ...Object.fromEntries(
          Object.entries(summary).filter(
            ([key]) => !['paths', 'captures', 'partitions'].includes(key),
          ),
        ),
      },
      null,
      2,
    ) + '\n',
  );
  process.exitCode = result.exitCode;
}
