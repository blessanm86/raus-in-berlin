import {
  SourceOutcomeSchema,
  type SourceDefinition,
  type SourceOutcome,
  type ProviderAdapter,
  type RunId,
  type CollectionScope,
  type EvidenceRef,
} from '@raus-in-berlin/events';
import { gateLegacyProviders as gateProviders } from '../../parsing/event-rows.js';
import { crawlLegacySource as crawlSource } from '../../parsing/notices.js';
import { bindSourceTransport } from '../../sources/bind-transport.js';
import { SourceError, type SourceTransport } from '../../sources/transport.js';
import { providerStageSync, type ProviderSignals } from '../../observability/signals.js';
import { gretchenRegistry, VERSION, SOURCE } from './definition.js';
import { parseProgramme, normalize, fail } from './normalize.js';
export interface GretchenServices {
  transport: Pick<SourceTransport, 'get'>;
  clock: () => string;
  referenceTime?: string;
  signal?: AbortSignal;
  telemetry?: ProviderSignals;
  previousSources?: ReadonlyMap<string, SourceOutcome>;
}
export async function collectGretchenSource(
  request: { runId: RunId; scope: CollectionScope },
  source: SourceDefinition,
  services: GretchenServices,
  limits: { maxRequests?: number; maxDurationMs?: number } = {},
): Promise<SourceOutcome> {
  const startedAt = services.clock(),
    diagnostics: SourceOutcome['diagnostics'] = [],
    previous = services.previousSources?.get(SOURCE);
  const result = await crawlSource(
    {
      ...request,
      source: { ...source, ...limits },
      fixture: {
        adapterVersion: VERSION,
        passed: true,
        reference: 'gretchen/manifest.json + gretchen-adapter.test.ts',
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
          return providerStageSync(
            services.telemetry,
            'extraction',
            () => {
              if (page.status !== 200 || !page.contentType?.toLowerCase().includes('text/html'))
                fail('non-html-source-response');
              const proof: EvidenceRef = {
                  sourceId: SOURCE,
                  runId: request.runId,
                  url: page.url,
                  captureHash: page.capture.sha256,
                  locator: 'closed-unfiltered-gig-inventory',
                  excerpt: null,
                },
                inScope = (date: string) =>
                  request.scope.kind === 'all-published' ||
                  ((request.scope.from === null || date >= request.scope.from) &&
                    (request.scope.to === null || date <= request.scope.to)),
                dropped: SourceOutcome['diagnostics'] = [],
                rows = parseProgramme(page.body, page.url, proof, (diagnostic, date) => {
                  if (date === null || inScope(date)) dropped.push(diagnostic);
                }),
                selected = rows.filter((r) => inScope(r.date)),
                observations = selected.map((r) =>
                  normalize(r, services.referenceTime ?? startedAt),
                );
              if (
                new Set(observations.map((o) => o.identity.occurrenceKey)).size !==
                observations.length
              )
                fail('duplicate-performance-identity');
              return {
                observations,
                links: [],
                termination: 'source-end' as const,
                emptyEvidence: observations.length === 0 && dropped.length === 0,
                hydrationMatched: true,
                scopeProven: true,
                locationIds: source.servedLocationIds,
                evidenceLocator: proof.locator,
                warnings: [...dropped, ...selected.flatMap((r) => r.warnings)],
              };
            },
            { sourceId: SOURCE, adapterVersion: VERSION },
          );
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
  result.diagnostics.push(...diagnostics);
  result.startedAt = startedAt;
  result.finishedAt = services.clock();
  return providerStageSync(
    services.telemetry,
    'validation',
    () => SourceOutcomeSchema.parse(result),
    { sourceId: SOURCE, adapterVersion: VERSION },
  );
}
export const gretchenAdapter: ProviderAdapter<GretchenServices> = {
  definition: gretchenRegistry.providers[0]!,
  async collect(request, services) {
    const source = await collectGretchenSource(request, gretchenRegistry.sources[0]!, services);
    return providerStageSync(
      services.telemetry,
      'validation',
      () =>
        gateProviders({
          registry: gretchenRegistry,
          ...request,
          startedAt: source.startedAt,
          finishedAt: services.clock(),
          sources: [source],
        })[0]!,
    );
  },
};
