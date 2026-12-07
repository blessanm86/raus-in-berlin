import {
  SourceOutcomeSchema,
  type SourceOutcome,
  type SourceDefinition,
  type ProviderAdapter,
  type RunId,
  type CollectionScope,
  type SourceOccurrence,
  type EvidenceRef,
} from '@raus-in-berlin/events';
import { droppedRow, gateLegacyProviders } from '../../parsing/event-rows.js';
import {
  crawlLegacySource as crawlSource,
  type ParsedPageWithNotices as ParsedPage,
} from '../../parsing/notices.js';
import { bindSourceTransport } from '../../sources/bind-transport.js';
import { markSourceIncomplete } from '../../sources/incomplete.js';
import { SourceError, type SourceTransport, type SourceResult } from '../../sources/transport.js';
import { providerStageSync, type ProviderSignals } from '../../observability/signals.js';
import { privatclubRegistry, VERSION, SOURCE, LOCATION } from './definition.js';
import { parseProgramme, normalize, fail, type Row } from './normalize.js';
export interface PrivatclubServices {
  transport: Pick<SourceTransport, 'get'>;
  clock: () => string;
  referenceTime?: string;
  signal?: AbortSignal;
  telemetry?: ProviderSignals;
  previousSources?: ReadonlyMap<string, SourceOutcome>;
}
export function createPrivatclubParser(
  source: SourceDefinition,
  runId: RunId,
  timestamp: string,
  scope: CollectionScope,
) {
  const pages = new Set<number>(),
    ids = new Map<string, Row>(),
    proofs: EvidenceRef[] = [];
  let complete = false,
    candidates: SourceOccurrence[] = [],
    lastDate: string | null = null;
  return {
    get omittedSignedTickets() {
      return [...ids.values()].reduce((n, r) => n + r.omittedSignedTickets, 0);
    },
    closure: () => complete,
    get candidates() {
      return candidates;
    },
    parse(page: SourceResult): ParsedPage {
      if (page.status !== 200 || !page.contentType?.toLowerCase().includes('text/html'))
        fail('non-html-source-response');
      const evidence: EvidenceRef = {
          sourceId: source.id,
          runId,
          url: page.url,
          captureHash: page.capture.sha256,
          locator: 'complete-unfiltered-programme-page',
          excerpt: null,
        },
        inventory = parseProgramme(page.body, page.url, evidence);
      if (complete || pages.has(inventory.page) || inventory.page !== pages.size + 1)
        fail('unexpected-programme-page');
      const first = inventory.rows.find((r) => r.date)?.date;
      if (lastDate !== null && first && first < lastDate) fail('cross-page-date-order');
      for (const row of inventory.rows) {
        if (ids.has(row.id)) fail('cross-page-performance-duplicate');
        ids.set(row.id, row);
      }
      lastDate = inventory.rows.findLast((r) => r.date)?.date ?? lastDate;
      pages.add(inventory.page);
      proofs.push(evidence);
      const inScope = (r: Row) =>
        r.date === null ||
        scope.kind === 'all-published' ||
        ((scope.from === null || r.date >= scope.from) &&
          (scope.to === null || r.date <= scope.to));
      const scoped = [...ids.values()].filter(inScope);
      candidates = scoped
        .filter((r) => r.title && r.date)
        .map((r) => {
          const o = normalize(r, timestamp);
          o.evidence = [
            ...new Map([...o.evidence, ...proofs].map((e) => [JSON.stringify(e), e])).values(),
          ];
          return o;
        });
      const warnings = inventory.rows.filter(inScope).flatMap((r) => [
        ...r.warnings,
        ...(r.title && r.date
          ? []
          : [
              droppedRow(r.title ? 'missing-date' : 'missing-title', r.evidence, r.listingIndex),
              ...r.notices.map((n) => ({
                code: 'dropped-row-status-notice',
                message: n.text,
                evidence: n.evidence,
              })),
            ]),
      ]);
      complete = inventory.next === null;
      return {
        observations: complete ? candidates : [],
        links: inventory.next ? [{ url: inventory.next, kind: 'page' }] : [],
        termination: complete ? 'source-end' : null,
        emptyEvidence: complete && !scoped.length,
        hydrationMatched: true,
        scopeProven: complete,
        locationIds: complete ? [LOCATION] : [],
        evidenceLocator: evidence.locator,
        warnings,
      };
    },
  };
}
export async function collectPrivatclubSource(
  request: { runId: RunId; scope: CollectionScope },
  source: SourceDefinition,
  services: PrivatclubServices,
  limits: { maxRequests?: number; maxDurationMs?: number } = {},
): Promise<SourceOutcome> {
  const startedAt = services.clock(),
    parser = createPrivatclubParser(
      source,
      request.runId,
      services.referenceTime ?? startedAt,
      request.scope,
    ),
    diagnostics: SourceOutcome['diagnostics'] = [],
    previous = services.previousSources?.get(SOURCE);
  const outcome = await crawlSource(
    {
      ...request,
      source: { ...source, ...limits },
      fixture: {
        adapterVersion: VERSION,
        passed: true,
        reference: 'privatclub/manifest.json + privatclub-adapter.test.ts',
      },
      ...(previous ? { previous } : {}),
    },
    {
      now: () => Date.parse(services.clock()),
      transport: bindSourceTransport(services.transport, {
        signal: services.signal,
        representation: 'html',
      }),
      parse: (page) => {
        try {
          return providerStageSync(services.telemetry, 'extraction', () => parser.parse(page), {
            sourceId: SOURCE,
            adapterVersion: VERSION,
          });
        } catch (error) {
          const code =
            error instanceof SourceError && /^[a-z-]+$/.test(error.message)
              ? error.message
              : 'invalid-source-layout';
          diagnostics.push({
            code,
            message: code.replaceAll('-', ' '),
            evidence: [
              {
                sourceId: SOURCE,
                runId: request.runId,
                url: page.url,
                captureHash: page.capture.sha256,
                locator: 'rejected-programme-fields',
                excerpt: null,
              },
            ],
          });
          throw error;
        }
      },
    },
  );
  outcome.diagnostics.push(...diagnostics);
  if (parser.omittedSignedTickets)
    outcome.diagnostics.push({
      code: 'optional-signed-ticket-link-omitted',
      message: 'Optional expiring checkout links omitted; native performance identity retained',
      evidence: [],
    });
  if (!parser.closure()) {
    markSourceIncomplete(outcome);
    outcome.diagnostics.push({
      code: 'programme-page-closure-incomplete',
      message: 'Every required programme page must close',
      evidence: [],
    });
  }
  if (outcome.status !== 'success' && parser.candidates.length) {
    outcome.observations = parser.candidates;
    for (const p of outcome.partitions) p.recordCount = parser.candidates.length;
  }
  outcome.startedAt = startedAt;
  outcome.finishedAt = services.clock();
  return providerStageSync(
    services.telemetry,
    'validation',
    () => SourceOutcomeSchema.parse(outcome),
    { sourceId: SOURCE, adapterVersion: VERSION },
  );
}
export const privatclubAdapter: ProviderAdapter<PrivatclubServices> = {
  definition: privatclubRegistry.providers[0]!,
  async collect(request, services) {
    const source = await collectPrivatclubSource(request, privatclubRegistry.sources[0]!, services);
    return providerStageSync(
      services.telemetry,
      'validation',
      () =>
        gateLegacyProviders({
          registry: privatclubRegistry,
          ...request,
          startedAt: source.startedAt,
          finishedAt: services.clock(),
          sources: [source],
        })[0]!,
    );
  },
};
