/** Offline saved official-source graph only; every request must match a retained body SHA. */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { join, isAbsolute, basename } from 'node:path';
import { SourceTransport } from '../dist/sources/transport.js';
import { cassiopeiaAdapter } from '../dist/venues/cassiopeia/adapter.js';
const directory = process.argv[2];
if (!directory || !isAbsolute(directory) || process.argv.length !== 3) {
  process.stderr.write(
    'Usage: node apps/event-collector/acceptance/cassiopeia-replay.mjs /absolute/primary/.local/event-collector/audit/cassiopeia-2026-10-25\n',
  );
  process.exitCode = 1;
} else {
  const manifestBytes = await readFile(
    new URL('../tests/fixtures/cassiopeia-audit/manifest.json', import.meta.url),
  );
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  const hash = (b) => createHash('sha256').update(b).digest('hex');
  const clock = () => manifest.capturedAtStart;
  const output = join(directory, 'replays', `ble54-${Date.now()}-${randomUUID().slice(0, 8)}`);
  await mkdir(output, { recursive: true });
  const summaries = [];
  let previousSources;
  const semantic = (result) =>
    JSON.stringify(
      result.sources.map((s) =>
        s.observations.map((o) => [
          o.id,
          o.identity,
          o.payloadHash,
          { ...o.facts, notices: o.facts.notices.map(({ evidence, ...n }) => n) },
        ]),
      ),
    );
  let before;
  for (let index = 0; index < 2; index++) {
    const runId = `run:cassiopeia-replay-${Date.now()}-${randomUUID().slice(0, 8)}`;
    const urls = [];
    const transport = new SourceTransport({
      runId,
      allowedHosts: ['www.cassiopeia-berlin.de', 'cassiopeia-berlin.de'],
      captureRoot: join(output, 'captures'),
      globalConcurrency: 1,
      perHostConcurrency: 1,
      maxRequests: 320,
      runTimeoutMs: 180000,
      now: () => Date.parse(clock()),
      fetch: async (input) => {
        const url = String(input);
        urls.push(url);
        const request = manifest.requests.find((r) => r.url === url);
        if (!request || basename(request.rawBody) !== request.rawBody)
          throw new Error('Request not in saved official graph');
        const body = await readFile(join(directory, request.rawBody));
        if (hash(body) !== request.sha256) throw new Error('Saved official body hash mismatch');
        return new Response(body, {
          status: request.status,
          headers: { 'content-type': request.contentType },
        });
      },
    });
    const result = await cassiopeiaAdapter.collect(
      { runId, scope: { kind: 'all-published' } },
      {
        transport,
        clock,
        referenceTime: manifest.capturedAtStart,
        ...(previousSources ? { previousSources } : {}),
      },
    );
    const bytes = JSON.stringify(result, null, 2) + '\n';
    const filename = `provider-${index + 1}.json`;
    await writeFile(join(output, filename), bytes, { flag: 'wx' });
    summaries.push({
      runId,
      disposition: result.disposition,
      requestCount: urls.length,
      urls,
      sources: result.sources.map((s) => ({
        sourceId: s.sourceId,
        status: s.status,
        scopeComplete: s.scopeComplete,
        observations: s.observations.length,
        duplicateCount: s.partitions.reduce((sum, p) => sum + p.duplicateCount, 0),
        diagnosticCodes: s.diagnostics.map((d) => d.code),
        lifecycleCounts: s.observations.reduce(
          (counts, o) => ({ ...counts, [o.facts.lifecycle]: (counts[o.facts.lifecycle] ?? 0) + 1 }),
          {},
        ),
        availabilityCounts: s.observations.reduce(
          (counts, o) => ({
            ...counts,
            [o.facts.availability]: (counts[o.facts.availability] ?? 0) + 1,
          }),
          {},
        ),
      })),
      sha256: hash(bytes),
      filename,
    });
    if (before && semantic(before) !== semantic(result))
      throw new Error('Saved-source semantic/identity repeat mismatch');
    before = result;
    previousSources = new Map(result.sources.map((s) => [s.sourceId, s]));
  }
  const summary = {
    schemaVersion: 1,
    mode: 'offline-saved-official-graph',
    sourceCapturedAt: manifest.capturedAtStart,
    verifiedAt: new Date().toISOString(),
    manifestSHA256: hash(manifestBytes),
    liveRequests: 0,
    modelCalls: 0,
    backendExports: 0,
    productionWrites: 0,
    deterministicRepeat: true,
    replays: summaries,
  };
  await writeFile(join(output, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', {
    flag: 'wx',
  });
  process.stdout.write(
    JSON.stringify({ summaryPath: join(output, 'summary.json'), ...summary }, null, 2) + '\n',
  );
  if (summaries.some((r) => r.disposition !== 'accepted')) process.exitCode = 1;
}
