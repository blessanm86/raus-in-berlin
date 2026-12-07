/** Explicit offline saved-source replay only: never falls back to network or enables models/export. */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { join, isAbsolute, basename } from 'node:path';
import { SourceTransport } from '../dist/sources/transport.js';
import { collectSchokoladenSource } from '../dist/venues/schokoladen/adapter.js';
const directory = process.argv[2];
if (!directory || !isAbsolute(directory) || process.argv.length !== 3) {
  process.stderr.write(
    'Usage: node apps/event-collector/acceptance/schokoladen-replay.mjs /absolute/primary/.local/event-collector/audit/schokoladen-2026-10-24\n',
  );
  process.exitCode = 1;
} else {
  const manifestBytes = await readFile(
    new URL('../tests/fixtures/schokoladen-audit/manifest.json', import.meta.url),
  );
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  const clock = () => manifest.capturedAtStart;
  const hash = (body) => createHash('sha256').update(body).digest('hex');
  const replayDirectory = join(
    directory,
    'replays',
    `ble50-${Date.now()}-${randomUUID().slice(0, 8)}`,
  );
  await mkdir(replayDirectory, { recursive: true });
  const summaries = [];
  let previous;
  for (let index = 0; index < 2; index++) {
    const runId = `run:schokoladen-saved-${Date.now()}-${randomUUID().slice(0, 8)}`;
    const urls = [];
    const transport = new SourceTransport({
      runId,
      allowedHosts: ['www.schokoladen-mitte.de'],
      captureRoot: join(replayDirectory, 'captures'),
      globalConcurrency: 1,
      perHostConcurrency: 1,
      maxRequests: 100,
      requestTimeoutMs: 20000,
      runTimeoutMs: 120000,
      now: () => Date.parse(clock()),
      fetch: async (input) => {
        const url = String(input);
        urls.push(url);
        const request = manifest.requests.find((request) => request.url === url);
        if (!request || basename(request.rawBody) !== request.rawBody)
          throw new Error('Saved official graph request unavailable');
        const body = await readFile(join(directory, request.rawBody));
        if (hash(body) !== request.sha256) throw new Error('Saved official body hash mismatch');
        return new Response(body, {
          status: request.status,
          headers: { 'content-type': request.contentType },
        });
      },
    });
    const outcome = await collectSchokoladenSource(
      { runId, scope: { kind: 'all-published' } },
      {
        transport,
        clock,
        referenceTime: manifest.capturedAtStart,
        ...(previous ? { previous } : {}),
      },
    );
    const body = JSON.stringify(outcome, null, 2) + '\n';
    const filename = `source-${index + 1}.json`;
    await writeFile(join(replayDirectory, filename), body, { flag: 'wx' });
    summaries.push({
      runId,
      status: outcome.status,
      scopeComplete: outcome.scopeComplete,
      requestCount: outcome.requestCount,
      urls,
      observations: outcome.observations.length,
      uniqueProductionIds: new Set(outcome.observations.map((o) => o.identity.productionId)).size,
      uniqueFallbackKeys: new Set(outcome.observations.map((o) => o.identity.occurrenceKey)).size,
      showTimes: outcome.observations.filter((o) => o.facts.schedule.show?.localTime != null)
        .length,
      doorsTimes: outcome.observations.filter((o) => o.facts.schedule.doors?.localTime != null)
        .length,
      lifecycleCounts: outcome.observations.reduce(
        (counts, o) => ({ ...counts, [o.facts.lifecycle]: (counts[o.facts.lifecycle] ?? 0) + 1 }),
        {},
      ),
      soldOut: outcome.observations.filter((o) => o.facts.availability === 'sold_out').length,
      diagnosticCodes: outcome.diagnostics.map((d) => d.code),
      sha256: hash(body),
      filename,
    });
    if (previous) {
      const compare = (value) =>
        JSON.stringify(
          value.observations.map((o) => [
            o.id,
            o.identity,
            { ...o.facts, notices: o.facts.notices.map(({ evidence, ...note }) => note) },
            o.payloadHash,
          ]),
        );
      if (compare(previous) !== compare(outcome))
        throw new Error('Replay identity/facts/payload changed');
    }
    previous = outcome;
  }
  const summary = {
    schemaVersion: 1,
    mode: 'offline-saved-official-graph',
    sourceReferenceTime: manifest.capturedAtStart,
    finishedAt: new Date().toISOString(),
    originalManifestSHA256: hash(manifestBytes),
    liveRequests: 0,
    modelCalls: 0,
    backendExports: 0,
    productionMasterWrites: 0,
    deterministicRepeat: true,
    replays: summaries,
  };
  await writeFile(join(replayDirectory, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', {
    flag: 'wx',
  });
  process.stdout.write(
    JSON.stringify({ summaryPath: join(replayDirectory, 'summary.json'), ...summary }, null, 2) +
      '\n',
  );
  if (summaries.some((s) => s.status !== 'success')) process.exitCode = 1;
}
