import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { collect, type CollectServices } from '../src/collector/collect.js';
import { SourceTransport } from '../src/sources/transport.js';
import { kesselhausAdapter } from '../src/venues/kesselhaus/adapter.js';
import { CALENDAR, kesselhausRegistry } from '../src/venues/kesselhaus/definition.js';
import { createCollectorTelemetry } from '../src/observability/telemetry.js';
import { writePublicSnapshot } from '../src/snapshot/write.js';
const heldout = JSON.parse(
  readFileSync(new URL('./fixtures/kesselhaus-acceptance/heldout.json', import.meta.url), 'utf8'),
);
// Exact official safe values are held out from BLE-58; HTML/state wrappers are labelled synthetic.
const markup = (state: unknown) =>
  heldout.navigationParts.map((p: string) => `<a href="?part=${p}">${p}</a>`).join('') +
  '<script id="serverApp-state">' +
  JSON.stringify(state)
    .replaceAll('&', '&a;')
    .replaceAll('"', '&q;')
    .replaceAll("'", '&s;')
    .replaceAll('<', '&l;')
    .replaceAll('>', '&g;') +
  '</script>';
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((f) => f()));
});
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'kesselhaus-accept-'));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  let run = 0,
    failed = false,
    layout = false;
  const exporter = new InMemorySpanExporter(),
    telemetry = createCollectorTelemetry({
      enabled: true,
      providerIds: ['provider:kesselhaus'],
      spanExporter: exporter,
    });
  cleanup.push(() => telemetry.shutdown());
  const fetch = vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (failed) return new Response('synthetic private outage', { status: 404 });
    let state;
    if (url === CALENDAR) state = {};
    else if (url === CALENDAR + '?part=2002-10') state = layout ? {} : heldout.monthState;
    else if (url === CALENDAR + '/' + heldout.id) state = heldout.detailState;
    else throw Error('Unlisted offline request');
    return new Response(markup(state), { headers: { 'content-type': 'text/html' } });
  });
  const clock = () => heldout.sourceReferenceTime;
  const services: CollectServices = {
    registry: structuredClone(kesselhausRegistry),
    adapters: { 'provider:kesselhaus': kesselhausAdapter },
    clock,
    allocateRunId: () => `run:kesselhaus-accept-${++run}`,
    telemetry,
    paths: {
      masterPath: join(directory, 'master.json'),
      reportDirectory: join(directory, 'runs'),
      captureDirectory: join(directory, 'captures'),
      ledgerDirectory: join(directory, 'ledgers'),
    },
    createRuntime: (context) => ({
      clock,
      transport: new SourceTransport({
        runId: context.runId,
        allowedHosts: ['www.kesselhaus.net'],
        ...context.sourceRuntime,
        captureRoot: join(directory, 'captures'),
        fetch,
        now: () => Date.parse(clock()),
        sleep: async () => {},
      }),
    }),
  };
  return {
    services,
    directory,
    fetch,
    telemetry,
    exporter,
    fail: () => {
      failed = true;
    },
    malform: () => {
      layout = true;
    },
  };
}
const request = { venueIds: ['venue:kesselhaus'], from: '2002-10-05', to: '2002-10-05' };
it('replays held-out official historical values through scoped collect/master/classification/snapshot/local telemetry, without a full archive claim', async () => {
  const f = await fixture(),
    result = await collect(request, f.services);
  expect(result.summary.accepted, JSON.stringify(result.collection?.results)).toBe(1);
  expect(result.committed).toBe(true);
  expect(result.exitCode).toBe(2);
  expect(f.fetch).toHaveBeenCalledTimes(3);
  expect(result.collection!.results[0]!.requestedScope).toEqual({
    kind: 'date-bounded',
    from: '2002-10-05',
    to: '2002-10-05',
  });
  const row = result.master!.sourceOccurrences[0]!;
  expect(result.master!.sourceOccurrences).toHaveLength(1);
  expect(row.facts.title).toBe(heldout.expected.title);
  expect(row.facts.schedule.show).toMatchObject({
    localDate: heldout.expected.date,
    localTime: heldout.expected.show,
  });
  expect(row.facts.locationIds).toEqual(heldout.expected.locationIds);
  expect(result.master!.occurrences[0]!.classification).not.toBeNull();
  expect(result.summary.classificationPending).toBeGreaterThan(0);
  const detailed = JSON.parse(await readFile(result.reportPath!, 'utf8'));
  expect(detailed.attempts).toEqual([]);
  expect(await readdir(f.directory)).not.toContain('ledgers');
  const ids = result.master!.occurrences.map((o) => o.id);
  const repeated = await collect(request, f.services);
  expect(repeated.master!.occurrences.map((o) => o.id)).toEqual(ids);
  expect(repeated.master!.sourceOccurrences.map((o) => o.payloadHash)).toEqual(
    result.master!.sourceOccurrences.map((o) => o.payloadHash),
  );
  const output = join(f.directory, 'public.json');
  await writePublicSnapshot({
    masterPath: f.services.paths.masterPath,
    outputPath: output,
    now: f.services.clock(),
  });
  const snapshot = JSON.parse(await readFile(output, 'utf8'));
  expect(snapshot.events).toEqual([]); // Historical facts stay in master; no invented upcoming performance.
  await f.telemetry.flush();
  const spans = f.exporter.getFinishedSpans();
  for (const stage of [
    'run',
    'provider',
    'fetch',
    'discovery',
    'extraction',
    'validation',
    'reconciliation',
    'classification',
    'master',
    'report',
  ])
    expect(spans.some((s) => s.name === `collector.${stage}`)).toBe(true);
  expect(JSON.stringify(spans.map((s) => s.attributes))).not.toContain('synthetic private outage');
});
it('source outage, malformed target query and a shared cap preserve previously accepted facts instead of proving absence', async () => {
  for (const kind of ['outage', 'layout', 'cap']) {
    const f = await fixture(),
      first = await collect(request, f.services);
    expect(first.summary.accepted).toBe(1);
    if (kind === 'outage') f.fail();
    if (kind === 'layout') f.malform();
    const result = await collect(
      { ...request, ...(kind === 'cap' ? { sourceMaxRequests: 1 } : {}) },
      f.services,
    );
    expect(result.summary.rejected).toBe(1);
    expect(result.master!.sourceOccurrences).toEqual(first.master!.sourceOccurrences);
    expect(result.master!.occurrences.map((o) => o.id)).toEqual(
      first.master!.occurrences.map((o) => o.id),
    );
    expect(result.master!.occurrences[0]!.facts).toEqual(first.master!.occurrences[0]!.facts);
    expect(result.master!.occurrences[0]!.freshness.state).toBe('stale');
    expect(JSON.parse(await readFile(result.reportPath!, 'utf8')).attempts).toEqual([]);
  }
}, 15000);
it('dry-run proposes scoped held-out facts while writing only ignored-style capture evidence', async () => {
  const f = await fixture(),
    result = await collect({ ...request, dryRun: true }, f.services);
  expect(result.summary.accepted).toBe(1);
  expect(result.committed).toBe(false);
  expect(result.reportPath).toBeNull();
  expect(await readdir(f.directory)).toEqual(['captures']);
});
