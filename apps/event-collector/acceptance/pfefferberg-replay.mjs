/** Offline only. Full inventory proof deliberately cannot accept missing audit details. */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { SourceTransport, SourceError } from '../dist/sources/transport.js';
import { pfefferbergAdapter } from '../dist/venues/pfefferberg-theater/adapter.js';
const directory = process.argv[2];
if (process.argv.length !== 3 || !directory || !isAbsolute(directory)) {
  process.stderr.write(
    'Usage: node acceptance/pfefferberg-replay.mjs /absolute/primary/audit/pfefferberg-2026-10-28\n',
  );
  process.exitCode = 1;
} else {
  const fixture = new URL('../tests/fixtures/pfefferberg-audit/', import.meta.url);
  const manifestBytes = await readFile(new URL('manifest.json', fixture));
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  const inventory = JSON.parse(await readFile(new URL('inventory.json', fixture), 'utf8'));
  const examples = JSON.parse(await readFile(new URL('examples.json', fixture), 'utf8'));
  const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
  const output = join(directory, 'replays', `ble65-${Date.now()}-${randomUUID().slice(0, 8)}`);
  await mkdir(output, { recursive: true });
  const sourceReferenceTime = manifest.capturedAtStart;
  const selected = new Set(examples.details.map((d) => d.url));
  const originalBody = new Map();
  for (const record of manifest.requests) {
    if (!isAbsolute(record.bodyPath)) throw Error('Expected absolute retained body path');
    const bytes = await readFile(record.bodyPath);
    if (hash(bytes) !== record.sha256 || bytes.byteLength !== record.bytes)
      throw Error('Retained official body mismatch');
    originalBody.set(record.requestedUrl, bytes);
  }
  const projected = new Map(originalBody);
  const projections = [];
  for (const calendar of inventory.calendars) {
    const raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      originalBody.get(calendar.url),
    );
    const removed = calendar.cards.filter((c) => !selected.has(c.url));
    let changed = raw;
    for (const card of [...removed].sort((a, b) => b.rangeUTF16[0] - a.rangeUTF16[0])) {
      const [from, to] = card.rangeUTF16;
      if (hash(Buffer.from(raw.slice(from, to))) !== card.sha256)
        throw Error('Card slice hash mismatch');
      changed = changed.slice(0, from) + changed.slice(to);
    }
    const body = Buffer.from(changed);
    projected.set(calendar.url, body);
    projections.push({
      url: calendar.url,
      originalSHA256: hash(originalBody.get(calendar.url)),
      projectionSHA256: hash(body),
      originalCards: calendar.cards.length,
      retainedCards: calendar.cards.length - removed.length,
      note: 'Synthetic subset calendar envelope; unchanged original details. Not full201-performance acceptance.',
    });
  }
  const proof = [];
  let previous;
  let firstSemantic;
  const semantic = (provider) =>
    JSON.stringify(
      provider.sources.flatMap((s) =>
        s.observations.map((o) => [
          o.id,
          o.identity,
          o.payloadHash,
          { ...o.facts, notices: o.facts.notices.map(({ evidence, ...n }) => n) },
        ]),
      ),
    );
  for (const mode of [
    'full-saved-inventory-missing-details',
    'synthetic-envelope-saved-subset',
    'synthetic-envelope-saved-subset-repeat',
  ]) {
    const bodies = mode === 'full-saved-inventory-missing-details' ? originalBody : projected;
    const calls = [];
    const missing = [];
    const runId = `run:pfefferberg-replay-${Date.now()}-${randomUUID().slice(0, 8)}`;
    const clock = () => sourceReferenceTime;
    const transport = new SourceTransport({
      runId,
      allowedHosts: ['pfefferberg-theater.de', 'www.pfefferberg-theater.de'],
      captureRoot: join(output, 'captures'),
      globalConcurrency: 1,
      perHostConcurrency: 1,
      maxRequests: 1000,
      runTimeoutMs: 180000,
      now: () => Date.parse(sourceReferenceTime),
      fetch: async (input) => {
        const url = String(input);
        const body = bodies.get(url);
        if (!body) throw Error('Unlisted fake HTTP request');
        calls.push(url);
        return new Response(body, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      },
    });
    const result = await pfefferbergAdapter.collect(
      { runId, scope: { kind: 'all-published' } },
      {
        clock,
        referenceTime: sourceReferenceTime,
        ...(mode.endsWith('-repeat') ? { previousSources: previous } : {}),
        transport: {
          get: async (...args) => {
            if (!bodies.has(args[0])) {
              missing.push(args[0]);
              throw new SourceError('policy', 'saved-body-unavailable');
            }
            return transport.get(...args);
          },
        },
      },
    );
    const filename = `${mode}.json`;
    const bytes = JSON.stringify(result, null, 2) + '\n';
    await writeFile(join(output, filename), bytes, { flag: 'wx' });
    if (mode === 'full-saved-inventory-missing-details') {
      if (
        result.disposition !== 'quarantined' ||
        missing.length !== 190 ||
        result.sources.reduce((n, s) => n + s.observations.length, 0) !== 11
      )
        throw Error(
          'Full saved inventory must retain eleven candidates and quarantine190 missing detail bodies',
        );
    } else {
      if (result.disposition !== 'accepted' || missing.length)
        throw Error('Controlled complete subset should accept');
      if (firstSemantic && firstSemantic !== semantic(result))
        throw Error('Controlled subset identity/semantic repeat differs');
      firstSemantic = semantic(result);
      previous = new Map(result.sources.map((s) => [s.sourceId, s]));
    }
    proof.push({
      mode,
      runId,
      disposition: result.disposition,
      successfulFakeHTTPRequests: calls.length,
      unavailableSavedDetailCount: missing.length,
      unavailableSavedDetailURLs: missing,
      sources: result.sources.map((s) => ({
        sourceId: s.sourceId,
        status: s.status,
        scopeComplete: s.scopeComplete,
        observations: s.observations.length,
        detailFailureCount: s.partitions.reduce((n, p) => n + p.detailFailureCount, 0),
        diagnosticCodes: [...new Set(s.diagnostics.map((d) => d.code))],
      })),
      filename,
      sha256: hash(bytes),
      bytes: Buffer.byteLength(bytes),
    });
  }
  const summary = {
    schemaVersion: 1,
    ticket: 'BLE-65',
    mode: 'offline-saved-source-and-explicit-synthetic-subset',
    sourceCapturedAt: sourceReferenceTime,
    verifiedAt: new Date().toISOString(),
    manifestSHA256: hash(manifestBytes),
    liveRequests: 0,
    modelCalls: 0,
    backendExports: 0,
    productionWrites: 0,
    fullSourceAcceptance: false,
    controlledSubsetRepeatStable: true,
    projections,
    proof,
  };
  const path = join(output, 'summary.json');
  await writeFile(path, JSON.stringify(summary, null, 2) + '\n', { flag: 'wx' });
  process.stdout.write(JSON.stringify({ summaryPath: path, ...summary }, null, 2) + '\n');
}
