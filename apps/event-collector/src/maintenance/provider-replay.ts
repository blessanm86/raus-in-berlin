import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CollectionReportSchema,
  InstantSchema,
  ProviderIdSchema,
  RunIdSchema,
  SourceIdSchema,
  type ProviderResult,
  type SourceOutcome,
} from '@raus-in-berlin/events';
import { z } from 'zod';
import type { CollectServices } from '../collector/collect.js';
import { SourceRuntimePolicySchema } from '../sources/runtime-policy.js';
import { isRedirectStatus, SourceError, SourceTransport } from '../sources/transport.js';
import { RunSummarySchema, summarizeRun } from '../storage/master.js';
import type { MaintenanceStore } from './candidates.js';
import { loadReplayReport } from './replay-report.js';
import { canonical, digest } from './venue-data.js';
import {
  MAX_VENUE_GRAPH_BYTES,
  MAX_VENUE_GRAPH_REQUESTS,
  venueResponseLimit,
} from './venue-response-limit.js';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const graphSchema = z.strictObject({
  reportHash: hash,
  compressedReportHash: hash.optional(),
  previousContextReportHash: hash.optional(),
  responses: z
    .array(z.strictObject({ sidecarHash: hash, bodyHash: hash }))
    .min(1)
    .max(MAX_VENUE_GRAPH_REQUESTS),
});
const suiteSchema = z.strictObject({
  schemaVersion: z.literal(1),
  providerId: ProviderIdSchema,
  authorityHash: hash,
  previousGood: hash,
  heldOut: hash,
  changedLayout: hash,
  dossierHash: hash,
});
const retainedRunsSchema = z.array(RunSummarySchema).min(3);
const dossierSchema = z.object({
  schemaVersion: z.literal(1),
  key: hash,
  runId: RunIdSchema,
  providerId: ProviderIdSchema,
  disposition: z.literal('quarantined'),
  sources: z
    .array(
      z.object({
        sourceId: SourceIdSchema,
        adapterVersion: z.string(),
        captures: z
          .array(
            z.object({
              failing: z.object({
                captureHash: hash,
                url: z.url(),
                runId: RunIdSchema,
                status: z.string(),
              }),
            }),
          )
          .max(2),
      }),
    )
    .max(16),
});
const sidecarSchema = z.strictObject({
  requestedUrl: z.url().max(2048),
  finalUrl: z.url().max(2048),
  requestAccept: z.enum([
    'text/html',
    'application/json',
    'application/json,text/html,text/plain;q=0.9',
  ]),
  status: z.number().int().min(200).max(599),
  contentType: z.string().max(256).nullable(),
  attempts: z.literal(1),
  capturedAt: InstantSchema,
  runId: RunIdSchema,
  sha256: hash,
  sourceRuntime: SourceRuntimePolicySchema,
  bytes: z.number().int().min(0).max(5_000_000),
  safePaginationHeaders: z.partialRecord(
    z.enum(['link', 'x-wp-total', 'x-wp-totalpages']),
    z.string().max(16_384),
  ),
});

function projection(result: ProviderResult) {
  // Keep the entire semantic result, including coverage, evidence, identities and facts;
  // wall clock duration is not a deterministic result of replaying saved bytes.
  const { startedAt: _start, finishedAt: _finish, sources, ...provider } = result;
  return {
    ...provider,
    sources: sources.map(({ startedAt: _start, finishedAt: _finish, ...source }) => source),
  };
}

type Services = Pick<CollectServices, 'registry' | 'adapters'>;
type Store = Pick<MaintenanceStore, 'blob' | 'load'>;

export class ReplayRedirectUnsupported extends Error {
  readonly code = 'replay-redirect-unsupported';
  constructor() {
    super('Recorded redirect hops are not supported by installed replay');
  }
}

function providerSources(registry: Services['registry'], sourceIds: readonly string[]) {
  return registry.sources
    .filter((source) => sourceIds.includes(source.id))
    .sort((a, b) => a.id.localeCompare(b.id));
}

async function readGraph(store: Store, graphHash: string, providerId: string, services: Services) {
  const graph = await store.load(graphHash, graphSchema);
  const report = await loadReplayReport(store, graph);
  const { collection, sourceRuntime } = report;
  const expected = collection.results.find((row) => row.providerId === providerId);
  const provider = services.registry.providers.find(
    (row) => row.id === providerId && row.state === 'enabled',
  );
  const venue = services.registry.venues.find(
    (row) => row.id === provider?.venueId && row.state === 'enabled',
  );
  const adapter = services.adapters[providerId];
  const sources = providerSources(services.registry, provider?.sourceIds ?? []);
  const reportSources = providerSources(collection.registry, provider?.sourceIds ?? []);
  const hosts = [...new Set(sources.flatMap((source) => source.allowedHosts))];
  if (
    !expected ||
    !provider ||
    !venue ||
    !adapter ||
    !sourceRuntime ||
    !report.committed ||
    !report.summary.requestedProviders.includes(providerId) ||
    canonical(adapter.definition) !== canonical(provider) ||
    canonical(collection.registry.providers.find((row) => row.id === providerId) ?? null) !==
      canonical(provider) ||
    canonical(reportSources) !== canonical(sources) ||
    expected.sources.length !== sources.length ||
    expected.sources.some(
      (source) =>
        !sources.some(
          (definition) =>
            definition.id === source.sourceId &&
            definition.adapterVersion === source.adapterVersion,
        ),
    ) ||
    expected.sources.reduce((count, source) => count + source.requestCount, 0) !==
      graph.responses.length ||
    graph.responses.length > sourceRuntime.maxRequests
  )
    throw new Error('Recorded graph does not match an enabled provider and committed report');

  const responses = [];
  let bytes = 0;
  const maxBody = venueResponseLimit(sources.length === 1 ? sources[0]!.id : '');
  let previousCaptureTime = Date.parse(collection.startedAt);
  for (const { sidecarHash, bodyHash } of graph.responses) {
    const [sidecar, body] = await Promise.all([
      store.load(sidecarHash, sidecarSchema),
      store.blob(bodyHash),
    ]);
    bytes += body.length;
    const url = new URL(sidecar.requestedUrl);
    const time = Date.parse(sidecar.capturedAt);
    if (
      bytes > MAX_VENUE_GRAPH_BYTES ||
      body.length > maxBody ||
      digest(body) !== bodyHash ||
      sidecar.bytes !== body.length ||
      sidecar.sha256 !== bodyHash ||
      sidecar.runId !== collection.runId ||
      canonical(sidecar.sourceRuntime) !== canonical(sourceRuntime) ||
      time < previousCaptureTime ||
      time > Date.parse(collection.finishedAt) ||
      url.href !== sidecar.requestedUrl ||
      !['http:', 'https:'].includes(url.protocol) ||
      !hosts.includes(url.host) ||
      url.username ||
      url.password ||
      url.hash ||
      ([204, 205, 304].includes(sidecar.status) && body.length !== 0) ||
      sidecar.requestedUrl !== sidecar.finalUrl ||
      [408, 429, 500, 502, 503, 504].includes(sidecar.status)
    ) {
      throw new Error('Recorded response does not match the direct one-attempt graph');
    }
    previousCaptureTime = time;
    responses.push({ sidecar, bodyHash });
  }

  const previousSources = new Map<string, SourceOutcome>();
  if (graph.previousContextReportHash) {
    const prior = await loadReplayReport(store, { reportHash: graph.previousContextReportHash });
    const accepted = prior.collection.results.find(
      (row) => row.providerId === providerId && row.disposition === 'accepted',
    );
    if (
      !prior.committed ||
      !accepted ||
      Date.parse(prior.collection.finishedAt) >= Date.parse(collection.startedAt) ||
      canonical(accepted.requestedScope) !== canonical(expected.requestedScope)
    ) {
      throw new Error(
        'Previous adapter context must come from an earlier accepted report for this scope',
      );
    }
    for (const source of accepted.sources) {
      if (
        sources.some(
          (definition) =>
            definition.id === source.sourceId &&
            definition.adapterVersion === source.adapterVersion,
        )
      ) {
        previousSources.set(source.sourceId, source);
      }
    }
  }
  return {
    collection,
    sourceRuntime,
    responses,
    expected,
    adapter,
    hosts,
    previousSources,
    provider,
    graphHash,
    store,
  };
}

function requireDirectGraphs(...graphs: Awaited<ReturnType<typeof readGraph>>[]) {
  if (
    graphs.some((graph) => graph.responses.some(({ sidecar }) => isRedirectStatus(sidecar.status)))
  ) {
    throw new ReplayRedirectUnsupported();
  }
}

async function executeGraph(graph: Awaited<ReturnType<typeof readGraph>>) {
  const {
    collection,
    sourceRuntime,
    responses,
    expected,
    adapter,
    hosts,
    previousSources,
    provider,
    store,
  } = graph;
  const directory = await mkdtemp(join(tmpdir(), 'provider-replay-'));
  let consumed = 0;
  let mismatch = false;
  try {
    const started = performance.now();
    const reference = Date.parse(collection.startedAt);
    const signal = AbortSignal.timeout(sourceRuntime.runTimeoutMs);
    const captureTimes = new WeakMap<Response, string>();
    const transport = new SourceTransport({
      ...sourceRuntime,
      runId: collection.runId,
      allowedHosts: hosts,
      captureRoot: directory,
      now: () => reference + (performance.now() - started),
      recordedCaptureTime: (response) => captureTimes.get(response)!,
      fetch: async (url, init) => {
        const row = responses[consumed];
        if (
          !row ||
          url !== row.sidecar.requestedUrl ||
          init?.redirect !== 'manual' ||
          init.credentials !== 'omit' ||
          (init.method ?? 'GET') !== 'GET' ||
          new Headers(init.headers).get('accept') !== row.sidecar.requestAccept
        ) {
          mismatch = true;
          throw new SourceError('policy', 'Unexpected recorded request');
        }
        consumed++;
        const { sidecar, bodyHash } = row;
        const body = await store.blob(bodyHash);
        if (body.length !== sidecar.bytes || digest(body) !== bodyHash) {
          mismatch = true;
          throw new SourceError('policy', 'Recorded body changed after validation');
        }
        const response = new Response(
          [204, 205, 304].includes(sidecar.status) ? null : new Uint8Array(body),
          {
            status: sidecar.status,
            headers: {
              ...sidecar.safePaginationHeaders,
              ...(sidecar.contentType === null ? {} : { 'content-type': sidecar.contentType }),
            },
          },
        );
        captureTimes.set(response, sidecar.capturedAt);
        return response;
      },
    });
    const previous =
      provider.sourceIds.length === 1 ? previousSources.get(provider.sourceIds[0]!) : undefined;
    const result = await adapter.collect(
      { runId: collection.runId, scope: expected.requestedScope },
      {
        transport,
        clock: () => collection.startedAt,
        referenceTime: collection.startedAt,
        previousSources,
        signal,
        ...(previous ? { previous } : {}),
      },
    );
    if (signal.aborted || performance.now() - started >= sourceRuntime.runTimeoutMs)
      throw new Error('Recorded replay exceeded its time limit');
    if (mismatch || consumed !== responses.length)
      throw new Error('Recorded request order, representation or closure mismatch');
    const actual = CollectionReportSchema.parse({ ...collection, results: [result] }).results[0]!;
    const actualHash = digest(canonical(projection(actual)));
    const expectedHash = digest(canonical(projection(expected)));
    return {
      graphHash: graph.graphHash,
      runId: collection.runId,
      actualHash,
      expectedHash,
      passed: actualHash === expectedHash,
    };
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
}

/** Replay repository-reviewed, installed adapters only. Never use this lane to execute a candidate or grant repair eligibility. */
export async function replayInstalledProvider(
  store: Store,
  providerId: string,
  graphHash: string,
  services: Services,
) {
  const graph = await readGraph(store, graphHash, ProviderIdSchema.parse(providerId), services);
  requireDirectGraphs(graph);
  return executeGraph(graph);
}

/** Resolve all four roles before execution; only verified dossier bodies are marked as training. */
export async function replayInstalledProviderSuite(
  store: Store,
  suiteHash: string,
  services: Services,
) {
  const { providerId, authorityHash, previousGood, heldOut, changedLayout, dossierHash } =
    await store.load(suiteHash, suiteSchema);
  const authority = await store.load(authorityHash, retainedRunsSchema);
  const failed = await readGraph(store, changedLayout, providerId, services);
  const summaries = new Map(authority.map((run) => [run.runId, run]));
  const agreesWithAuthority = (collection: typeof failed.collection) =>
    canonical(summaries.get(collection.runId) ?? null) === canonical(summarizeRun(collection));
  if (summaries.size !== authority.length || !agreesWithAuthority(failed.collection)) {
    throw new Error('Replay failure report does not match retained run authority');
  }
  const definition = canonical(failed.provider);
  const sources = canonical(providerSources(failed.collection.registry, failed.provider.sourceIds));
  const accepted = authority
    .filter(
      (run) =>
        Date.parse(run.finishedAt) < Date.parse(failed.collection.startedAt) &&
        run.results.some(
          (result) =>
            result.providerId === providerId &&
            result.disposition === 'accepted' &&
            result.requestedScope.kind === failed.expected.requestedScope.kind,
        ) &&
        canonical(run.registry.providers.find((provider) => provider.id === providerId) ?? null) ===
          definition &&
        canonical(providerSources(run.registry, failed.provider.sourceIds)) === sources,
    )
    .sort((a, b) => Date.parse(b.finishedAt) - Date.parse(a.finishedAt));
  if (
    !accepted[0] ||
    (accepted[1] && Date.parse(accepted[0].finishedAt) === Date.parse(accepted[1].finishedAt))
  ) {
    throw new Error('Retained run authority cannot identify a unique latest accepted run');
  }
  const good = await readGraph(store, previousGood, providerId, services);
  if (good.collection.runId !== accepted[0].runId || !agreesWithAuthority(good.collection)) {
    throw new Error('Previous-good graph must match the latest accepted run in retained authority');
  }
  const held = await readGraph(store, heldOut, providerId, services);
  if (
    !accepted.slice(1).some((run) => run.runId === held.collection.runId) ||
    !agreesWithAuthority(held.collection) ||
    Date.parse(held.collection.finishedAt) >= Date.parse(good.collection.startedAt)
  ) {
    throw new Error(
      'Held-out graph must match a distinct earlier accepted run in retained authority',
    );
  }
  const dossier = await store.load(dossierHash, dossierSchema);
  const failedHashes = new Set(failed.responses.map((row) => row.bodyHash));
  const training = dossier.sources.flatMap((source) =>
    source.captures.map(({ failing }) => ({ source, failing })),
  );
  if (
    failed.expected.disposition !== 'quarantined' ||
    dossier.providerId !== providerId ||
    dossier.runId !== failed.collection.runId ||
    dossier.key !== digest(JSON.stringify([dossier.runId, providerId])) ||
    !training.length ||
    training.some(({ source, failing }) => {
      const result = failed.expected.sources.find(
        (row) => row.sourceId === source.sourceId && row.adapterVersion === source.adapterVersion,
      );
      return (
        failing.status !== 'verified' ||
        failing.runId !== dossier.runId ||
        !failedHashes.has(failing.captureHash) ||
        !result ||
        ![...result.diagnostics, ...failed.expected.reasons].some((row) =>
          row.evidence.some(
            (ref) =>
              ref.captureHash === failing.captureHash &&
              ref.runId === failing.runId &&
              ref.sourceId === source.sourceId &&
              ref.url === failing.url,
          ),
        ) ||
        !failed.responses.some(
          ({ sidecar }) =>
            sidecar.sha256 === failing.captureHash && sidecar.finalUrl === failing.url,
        )
      );
    })
  )
    throw new Error('Replay suite requires verified failing dossier evidence');

  // An unchanged response can occur in separate runs. Only dossier training bytes are barred from held-out.
  const trainingCaptureHashes = new Set(training.map((row) => row.failing.captureHash));
  if (held.responses.some(({ bodyHash }) => trainingCaptureHashes.has(bodyHash))) {
    throw new Error('Held-out graph contains a dossier training capture');
  }
  requireDirectGraphs(good, held, failed);
  return {
    suiteHash,
    providerId,
    trainingCaptureHashes: [...trainingCaptureHashes],
    previousGood: await executeGraph(good),
    heldOut: await executeGraph(held),
    changedLayout: await executeGraph(failed),
  };
}
