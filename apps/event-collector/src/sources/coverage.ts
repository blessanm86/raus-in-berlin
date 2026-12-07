import { coverageGate } from './coverage-gate.js';
import { randomUUID } from 'node:crypto';
import { BasicCrawler, Configuration, RequestQueue, log } from '@crawlee/basic';
import { MemoryStorage } from '@crawlee/memory-storage';
import {
  SourceDefinitionSchema,
  SourceOutcomeSchema,
  SourceOccurrenceSchema,
  ProviderResultSchema,
  CollectionReportSchema,
  type SourceDefinition,
  type SourceOutcome,
  type SourceOccurrence,
  type CollectionScope,
  type EvidenceRef,
  type Diagnostic,
  type ProviderRegistry,
  type ProviderResult,
  type RunId,
  type LocationId,
} from '@raus-in-berlin/events';
import {
  SourceError,
  type SourceTransport,
  type SourceResult,
  type SourceBudget,
} from './transport.js';

export interface DiscoveryLink {
  url: string;
  kind: 'page' | 'month' | 'detail';
}
/** Reviewed deterministic adapter output, never inferred from HTTP success or date extrema. */
export interface ParsedPage {
  observations: SourceOccurrence[];
  links: DiscoveryLink[];
  termination: 'source-end' | 'explicit-empty' | null;
  emptyEvidence: boolean;
  hydrationMatched: boolean;
  scopeProven: boolean;
  /** Rooms whose scope was checked, including rooms with no published events. */
  locationIds: LocationId[];
  /** Positive in-scope room claims read from the listing, not from normalized observations. */
  listedLocationIds?: LocationId[];
  evidenceLocator: string;
}
export interface FixtureValidation {
  adapterVersion: string;
  passed: boolean;
  reference: string;
}
export interface CrawlRequest {
  source: SourceDefinition;
  runId: RunId;
  scope: CollectionScope;
  fixture: FixtureValidation;
  previous?: SourceOutcome;
}
export interface CrawlServices {
  transport: Pick<SourceTransport, 'get'>;
  parse(
    page: SourceResult,
    context: {
      source: SourceDefinition;
      runId: RunId;
      scope: CollectionScope;
      kind: DiscoveryLink['kind'];
    },
  ): ParsedPage;
  now?: () => number;
}
const diagnostic = (code: string, evidence: EvidenceRef[] = []): Diagnostic => ({
  code,
  message: code.replaceAll('-', ' '),
  evidence,
});
export { presence } from './coverage-gate.js';
/** Uses Crawlee only for fresh deterministic graph scheduling; SourceTransport owns all wire retries. */
export async function crawlSource(
  request: CrawlRequest,
  services: CrawlServices,
): Promise<SourceOutcome> {
  const source = SourceDefinitionSchema.parse(request.source);
  const now = services.now ?? Date.now;
  const started = now();
  if (source.discovery === 'browser')
    return SourceOutcomeSchema.parse({
      schemaVersion: 1,
      sourceId: source.id,
      adapterVersion: source.adapterVersion,
      runId: request.runId,
      startedAt: new Date(started).toISOString(),
      finishedAt: new Date(started).toISOString(),
      requestedScope: request.scope,
      status: 'blocked',
      scopeComplete: false,
      scopeEvidence: [],
      requestCount: 0,
      partitions: [],
      observations: [],
      diagnostics: [diagnostic('browser-runtime-unavailable')],
    });
  const budget: SourceBudget = {
    remainingRequests: source.maxRequests,
    deadline: started + source.maxDurationMs,
    allowedHosts: source.allowedHosts,
    sourceId: source.id,
  };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), source.maxDurationMs);
  const config = new Configuration({
    storageClient: new MemoryStorage({ persistStorage: false, writeMetadata: false }),
    persistStorage: false,
    purgeOnStart: false,
  });
  const queue = await RequestQueue.open(`source-${randomUUID()}`, { config });
  const logger = log.child({ prefix: 'source-runtime' });
  logger.setLevel(0);
  const diagnostics: Diagnostic[] = [];
  const visited: string[] = [];
  const hashes = new Set<string>();
  const observations = new Map<string, SourceOccurrence>();
  const observationIds = new Set<string>();
  const termEvidence: EvidenceRef[] = [];
  const emptyEvidence: EvidenceRef[] = [];
  const locations = new Set<string>();
  const listedRooms = new Map<LocationId, EvidenceRef>();
  let detailFailures = 0;
  let duplicateCount = 0;
  let termination:
    'source-end' | 'explicit-empty' | 'request-cap' | 'time-cap' | 'loop' | 'failed' | 'unknown' =
    'unknown';
  let scopeProven = false;
  const graph = new Map<string, Set<string>>();
  const reaches = (from: string, target: string, seen = new Set<string>()): boolean => {
    if (from === target) return true;
    if (seen.has(from)) return false;
    seen.add(from);
    return [...(graph.get(from) ?? [])].some((next) => reaches(next, target, seen));
  };
  const kinds = new Map<string, DiscoveryLink['kind']>();
  const canonical = (input: string, base?: string) => {
    let url: URL;
    try {
      url = new URL(input, base);
    } catch {
      throw new SourceError('policy', 'Invalid discovery link');
    }
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      !source.allowedHosts.includes(url.hostname) ||
      url.port ||
      [...url.searchParams.keys()].some((k) =>
        /^(token|access_token|api[_-]?key|authorization|password|secret|signature)$/i.test(k),
      )
    )
      throw new SourceError('policy', 'Disallowed discovery URL');
    url.hash = '';
    return url.href;
  };
  try {
    const crawler = new BasicCrawler(
      {
        requestQueue: queue,
        maxConcurrency: 1,
        minConcurrency: 1,
        maxRequestRetries: 0,
        useSessionPool: false,
        maxSessionRotations: 0,
        requestHandlerTimeoutSecs: Math.max(1, source.maxDurationMs / 1000 + 1),
        log: logger,
        async requestHandler({ request: item }) {
          const kind = kinds.get(item.url) ?? 'page';
          if (controller.signal.aborted || now() >= budget.deadline) {
            termination = 'time-cap';
            diagnostics.push(diagnostic('time-cap'));
            return;
          }
          if (budget.remainingRequests <= 0) {
            termination = 'request-cap';
            diagnostics.push(diagnostic('request-cap'));
            return;
          }
          try {
            const page = await services.transport.get(item.url, controller.signal, budget);
            visited.push(item.url);
            const evidence: EvidenceRef = {
              sourceId: source.id,
              runId: request.runId,
              url: page.url,
              captureHash: page.capture.sha256,
              locator: 'response',
              excerpt: null,
            };
            if (kind !== 'detail' && hashes.has(page.capture.sha256)) {
              termination = 'loop';
              diagnostics.push(diagnostic('repeated-page', [evidence]));
              return;
            }
            if (kind !== 'detail') hashes.add(page.capture.sha256);
            const parsed = services.parse(page, {
              source,
              runId: request.runId,
              scope: request.scope,
              kind,
            });
            if (controller.signal.aborted || now() >= budget.deadline) {
              termination = 'time-cap';
              diagnostics.push(diagnostic('time-cap', [evidence]));
              return;
            }
            if (!parsed.evidenceLocator?.trim())
              throw new SourceError('policy', 'Missing adapter evidence locator');
            evidence.locator = parsed.evidenceLocator;
            if (kind === 'detail' && parsed.observations.length === 0)
              throw new SourceError('policy', 'Required detail omitted observation');
            if (parsed.termination === 'explicit-empty' && parsed.observations.length)
              throw new SourceError('policy', 'Contradictory empty programme');
            if (!parsed.hydrationMatched) {
              termination = 'failed';
              diagnostics.push(diagnostic('hydration-mismatch', [evidence]));
              return;
            }
            for (const id of parsed.locationIds) {
              if (!source.servedLocationIds.includes(id))
                throw new SourceError('policy', 'Unexpected source room');
              locations.add(id);
            }
            for (const id of parsed.listedLocationIds ?? []) {
              if (!source.servedLocationIds.includes(id))
                throw new SourceError('policy', 'Unexpected listed source room');
              if (!listedRooms.has(id)) listedRooms.set(id, evidence);
            }
            for (const candidate of parsed.observations) {
              const observation = SourceOccurrenceSchema.parse(candidate);
              if (
                observation.identity.sourceId !== source.id ||
                observation.facts.locationIds.some(
                  (id) => !source.servedLocationIds.includes(id),
                ) ||
                observation.evidence.some(
                  (e) => e.sourceId !== source.id || e.runId !== request.runId,
                ) ||
                !observation.evidence.some((e) => e.captureHash === page.capture.sha256)
              )
                throw new SourceError('policy', 'Invalid observation provenance');
              const previous = observations.get(observation.identity.occurrenceKey);
              if (previous) {
                if (
                  previous.id !== observation.id ||
                  JSON.stringify(previous.facts) !== JSON.stringify(observation.facts)
                )
                  throw new SourceError('policy', 'Contradictory source observation');
                previous.evidence = [
                  ...new Map(
                    [...previous.evidence, ...observation.evidence].map((e) => [
                      JSON.stringify(e),
                      e,
                    ]),
                  ).values(),
                ];
                previous.ticketUrls = [
                  ...new Set([...previous.ticketUrls, ...observation.ticketUrls]),
                ];
                previous.identity.aliases = [
                  ...new Set([...previous.identity.aliases, ...observation.identity.aliases]),
                ];
                duplicateCount++;
                continue;
              }
              if (observationIds.has(observation.id))
                throw new SourceError('policy', 'Duplicate source identity');
              observations.set(observation.identity.occurrenceKey, observation);
              observationIds.add(observation.id);
            }
            const ancestors = item.userData.ancestors as string[];
            let continuation = false;
            for (const link of parsed.links) {
              const url = canonical(link.url, page.url);
              if (link.kind !== 'detail') continuation = true;
              if (
                link.kind !== 'detail' &&
                ([...ancestors, item.url].includes(url) || reaches(url, item.url))
              ) {
                termination = 'loop';
                diagnostics.push(diagnostic('pagination-loop', [evidence]));
                continue;
              }
              if (link.kind !== 'detail') {
                const edges = graph.get(item.url) ?? new Set<string>();
                edges.add(url);
                graph.set(item.url, edges);
              }
              const existingKind = kinds.get(url);
              if (existingKind && existingKind !== link.kind)
                throw new SourceError('policy', 'Inconsistent page identity');
              if (!existingKind) {
                if (kinds.size >= source.maxRequests) {
                  termination = 'request-cap';
                  diagnostics.push(diagnostic('discovery-cap', [evidence]));
                  continue;
                }
                kinds.set(url, link.kind);
                await queue.addRequest({
                  url,
                  uniqueKey: url,
                  userData: { ancestors: [...ancestors, item.url] },
                });
              }
            }
            if (kind !== 'detail') {
              if (!continuation && !parsed.termination)
                diagnostics.push(diagnostic('unproven-termination', [evidence]));
              if (parsed.termination) {
                if (!parsed.scopeProven)
                  diagnostics.push(diagnostic('terminal-scope-unproven', [evidence]));
                termEvidence.push(evidence);
                scopeProven ||= parsed.scopeProven;
                if (termination === 'unknown') termination = parsed.termination;
              }
              if (parsed.emptyEvidence) emptyEvidence.push(evidence);
            }
          } catch (error) {
            if (kind === 'detail') detailFailures++;
            const reason =
              error instanceof SourceError &&
              error.code === 'limit' &&
              budget.remainingRequests <= 0
                ? 'request-cap'
                : controller.signal.aborted ||
                    (error instanceof SourceError && error.code === 'timeout')
                  ? 'time-cap'
                  : 'failed';
            termination = reason;
            const evidence: EvidenceRef[] =
              error instanceof SourceError && error.capture
                ? [
                    {
                      sourceId: source.id,
                      runId: request.runId,
                      url: item.url,
                      captureHash: error.capture.sha256,
                      locator: 'http-error',
                      excerpt: null,
                    },
                  ]
                : [];
            diagnostics.push(
              diagnostic(kind === 'detail' ? 'required-detail-failed' : reason, evidence),
            );
            if (error instanceof SourceError)
              diagnostics.push(
                diagnostic(
                  `transport-${error.code}${error.status === undefined ? '' : `-${error.status}`}`,
                  evidence,
                ),
              );
          }
        },
      },
      config,
    );
    for (const entry of source.entryUrls) {
      if (kinds.size >= source.maxRequests) {
        termination = 'request-cap';
        diagnostics.push(diagnostic('discovery-cap'));
        break;
      }
      const url = canonical(entry);
      kinds.set(url, 'page');
      await queue.addRequest({ url, uniqueKey: url, userData: { ancestors: [] } });
    }
    await crawler.run();
  } finally {
    clearTimeout(timeout);
    await queue.drop();
  }
  const records = [...observations.values()];
  if (
    !request.fixture.passed ||
    !request.fixture.reference.trim() ||
    request.fixture.adapterVersion !== source.adapterVersion
  )
    diagnostics.push(diagnostic('fixture-validation-required'));
  for (const { code, evidence } of coverageGate({
    source,
    scope: request.scope,
    referenceTime: started,
    observations,
    locations,
    listedRooms,
    unprovenScope: scopeProven && termEvidence.length ? null : 'scope-unproven',
    emptyProven: emptyEvidence.length > 0,
    ...(request.previous && { previous: SourceOutcomeSchema.parse(request.previous) }),
  }))
    diagnostics.push(diagnostic(code, evidence));
  const complete =
    diagnostics.length === 0 && ['source-end', 'explicit-empty'].includes(termination);
  return SourceOutcomeSchema.parse({
    schemaVersion: 1,
    sourceId: source.id,
    adapterVersion: source.adapterVersion,
    runId: request.runId,
    startedAt: new Date(started).toISOString(),
    finishedAt: new Date(now()).toISOString(),
    requestedScope: request.scope,
    status: complete ? 'success' : visited.length ? 'partial' : 'failed',
    scopeComplete: complete,
    scopeEvidence: complete ? termEvidence : [],
    requestCount: source.maxRequests - budget.remainingRequests,
    partitions: [
      {
        id: 'source-programme',
        scope: request.scope,
        locationIds: [...locations],
        complete,
        termination,
        terminationEvidence: termEvidence,
        visitedUrls: visited,
        publishedDateExtrema: { from: null, to: null },
        recordCount: records.length,
        duplicateCount,
        detailFailureCount: detailFailures,
        emptyEvidence,
        warnings: diagnostics,
      },
    ],
    observations: records,
    diagnostics,
  });
}

export { gateProviders } from './gate-providers.js';
/** Failed candidates do not replace previous records; reconciliation consumes accepted partitions only. */
export function promotableObservations(
  result: ProviderResult,
  locationIds: readonly string[],
): SourceOccurrence[] {
  const validated = ProviderResultSchema.parse(result);
  if (validated.disposition !== 'accepted') return [];
  return validated.sources.flatMap((source) =>
    validated.acceptedPartitions.some((p) => p.sourceId === source.sourceId)
      ? source.observations.filter((o) =>
          o.facts.locationIds.some((id) => locationIds.includes(id)),
        )
      : [],
  );
}
