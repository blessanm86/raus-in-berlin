/** Explicit bounded official-source acceptance. No credential discovery, models, backend export or production master writes. */
import { randomUUID, createHash } from 'node:crypto';
import { mkdir, writeFile, readFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { Socket } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { defaultServices } from '../dist/cli/config.js';
import { collect } from '../dist/collector/collect.js';
import { SourceTransport } from '../dist/sources/transport.js';
import { writePublicSnapshot } from '../dist/snapshot/write.js';
import { exportPublicSnapshot } from '../dist/snapshot/export.js';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { createCollectorTelemetry } from '../dist/observability/telemetry.js';
import { kesselhausAdapter } from '../dist/venues/kesselhaus/adapter.js';
import { kesselhausRegistry } from '../dist/venues/kesselhaus/definition.js';
const live = process.argv.length === 3 && process.argv[2] === '--live';
const replayPath =
  process.argv.length === 4 && process.argv[2] === '--replay' ? process.argv[3] : null;
if (!live && !replayPath) {
  process.stderr.write(
    'Usage: node apps/event-collector/acceptance/kesselhaus-live.mjs --live OR --replay /absolute/acceptance.json\n',
  );
  process.exitCode = 1;
} else {
  const defaults = await defaultServices();
  const replay = replayPath ? JSON.parse(await readFile(replayPath, 'utf8')) : null;
  if (replay) {
    globalThis.fetch = () => {
      throw new Error('Offline replay forbids native fetch');
    };
    Socket.prototype.connect = function () {
      throw new Error('Offline replay forbids sockets');
    };
  }
  const day = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  const base = join(defaults.paths.captureDirectory, '..', 'acceptance', `kesselhaus-${day}`);
  const runId = `run:kesselhaus-${replay ? 'replay' : 'live'}-${Date.now()}-${randomUUID().slice(0, 8)}`;
  const directory = join(base, runId.slice(4));
  await mkdir(directory, { recursive: true });
  const startedAt = new Date().toISOString();
  const controller = new AbortController();
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => controller.abort());
  const exporter = new InMemorySpanExporter();
  const telemetry = createCollectorTelemetry({
    enabled: true,
    providerIds: ['provider:kesselhaus'],
    spanExporter: exporter,
  });
  let criticalFailure = null;
  let allocation = 0;
  const clock = replay ? () => replay.sourceReferenceTime : () => new Date().toISOString();
  const captures = [],
    failureCaptures = [];
  let physicalDispatches = 0;
  const checkpoint = async () => {
    const path = join(directory, 'progress.json');
    await writeFile(
      path + '.tmp',
      JSON.stringify(
        {
          schemaVersion: 1,
          startedAt,
          updatedAt: new Date().toISOString(),
          runId,
          criticalFailure,
          captures,
          failureCaptures,
          physicalDispatches,
          completeProgramme: false,
          modelCalls: 0,
          productionMasterTouched: false,
        },
        null,
        2,
      ) + '\n',
    );
    await rename(path + '.tmp', path);
  };
  const guardedAdapter = {
    definition: kesselhausAdapter.definition,
    collect: (request, runtime) =>
      kesselhausAdapter.collect(request, {
        ...runtime,
        telemetry: {
          ...runtime.telemetry,
          stageSync: (stage, action, source) =>
            runtime.telemetry.stageSync(
              stage,
              () => {
                try {
                  return action();
                } catch (error) {
                  if (stage === 'extraction') {
                    criticalFailure = {
                      stage,
                      code: 'critical-parser-failure',
                      at: new Date().toISOString(),
                    };
                    controller.abort();
                  }
                  throw error;
                }
              },
              source,
            ),
        },
      }),
  };
  const services = {
    registry: structuredClone(kesselhausRegistry),
    adapters: { 'provider:kesselhaus': guardedAdapter },
    telemetry,
    signal: controller.signal,
    clock,
    allocateRunId: () => (allocation++ === 0 ? runId : runId + '-repeat'),
    paths: {
      masterPath: join(directory, 'master.json'),
      reportDirectory: join(directory, 'runs'),
      captureDirectory: join(base, 'captures'),
      ledgerDirectory: join(directory, 'ledgers'),
    },
    createRuntime: ({ runId: activeRunId, sourceRuntime }) => {
      const transport = new SourceTransport({
        runId: activeRunId,
        allowedHosts: kesselhausRegistry.sources[0].allowedHosts,
        captureRoot: join(base, 'captures'),
        globalConcurrency: 1,
        perHostConcurrency: 1,
        ...sourceRuntime,
        maxBytes: 5000000,
        requestTimeoutMs: 20000,
        ...(!replay
          ? {
              fetch: async (...args) => {
                physicalDispatches++;
                return globalThis.fetch(...args);
              },
            }
          : {}),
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
            if (controller.signal.aborted) throw new Error('Acceptance stopped');
            if (live) await delay(650, undefined, { signal: controller.signal });
            let response;
            try {
              response = await transport.get(...args);
            } catch (error) {
              criticalFailure ??= {
                stage: 'fetch',
                code: 'required-fetch-failed',
                at: new Date().toISOString(),
              };
              if (error.capture)
                failureCaptures.push({
                  url: String(args[0]),
                  code: error.code,
                  status: error.status ?? null,
                  ...error.capture,
                });
              controller.abort();
              await checkpoint();
              throw error;
            }
            captures.push({
              url: response.url,
              status: response.status,
              contentType: response.contentType,
              sha256: response.capture.sha256,
              bodyPath: response.capture.bodyPath,
              provenancePath: response.capture.provenancePath,
              attempts: response.attempts,
              bytes: response.body.byteLength,
              capturedAt: new Date().toISOString(),
            });
            await checkpoint();
            if (replay && captures.length % 20 === 0) await telemetry.flush();
            if (captures.length % 20 === 0 || captures.length === 1)
              process.stdout.write(
                JSON.stringify({
                  stage: 'captured',
                  count: captures.length,
                  bytes: captures.reduce((n, c) => n + c.bytes, 0),
                  url: response.url,
                  elapsedMs: Date.now() - Date.parse(startedAt),
                }) + '\n',
              );
            return response;
          },
        },
      };
    },
  };
  let result = await collect(
    {
      ...(replay ? { allPublished: true } : {}),
      venueIds: ['venue:kesselhaus'],
      sourceMaxRequests: 12000,
      sourceRunTimeoutMs: 7200000,
    },
    services,
  );
  let repeatProof = null;
  if (
    replay &&
    result.committed &&
    result.master &&
    result.collection?.results[0]?.disposition === 'accepted'
  ) {
    const first = result;
    const initialMasterSHA256 = createHash('sha256')
      .update(await readFile(services.paths.masterPath))
      .digest('hex');
    result = await collect(
      {
        ...(replay ? { allPublished: true } : {}),
        venueIds: ['venue:kesselhaus'],
        sourceMaxRequests: 12000,
        sourceRunTimeoutMs: 7200000,
      },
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
  await telemetry.flush();
  const spans = exporter.getFinishedSpans();
  await writeFile(
    join(directory, 'telemetry.json'),
    JSON.stringify(
      spans.map((s) => ({
        name: s.name,
        attributes: s.attributes,
        status: s.status,
        traceId: s.spanContext().traceId,
        spanId: s.spanContext().spanId,
      })),
      null,
      2,
    ) + '\n',
    { flag: 'wx' },
  );
  await telemetry.shutdown();
  const summary = {
    criticalFailure,
    configuredSourceRuntime: result.sourceRuntime,
    telemetryStageCounts: spans.reduce((n, s) => ({ ...n, [s.name]: (n[s.name] ?? 0) + 1 }), {}),
    schemaVersion: 1,
    mode: replay
      ? replay.mode === 'staged-captured-source-graph'
        ? 'offline-saved-staged-graph'
        : 'offline-saved-partial-graph'
      : 'live-public-GET',
    originalGraphManifest: replayPath ?? null,
    captureBatches: replay?.batches ?? null,
    captureInterval: replay?.captureInterval ?? null,
    atomicLiveSnapshot: replay ? false : null,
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
    failureCaptures,
    capturedResponseCount: captures.length,
    livePhysicalRequestCount: live ? physicalDispatches : 0,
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
    join(directory, 'telemetry.json'),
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
