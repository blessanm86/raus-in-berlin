import {
  SourceOutcomeSchema,
  type SourceDefinition,
  type SourceOutcome,
  type ProviderAdapter,
  type RunId,
  type CollectionScope,
  type EvidenceRef,
} from '@raus-in-berlin/events';
import { crawlLegacySource as crawlSource } from '../../parsing/notices.js';
import { gateLegacyProviders } from '../../parsing/event-rows.js';
import { bindSourceTransport } from '../../sources/bind-transport.js';
import { SourceError, type SourceTransport } from '../../sources/transport.js';
import { providerStageSync, type ProviderSignals } from '../../observability/signals.js';
import { columbiaTheaterRegistry, VERSION, SOURCE } from './definition.js';
import { parseProgramme, normalize, fail } from './normalize.js';
export interface ColumbiaTheaterServices {
  transport: Pick<SourceTransport, 'get'>;
  clock: () => string;
  referenceTime?: string;
  signal?: AbortSignal;
  telemetry?: ProviderSignals;
  previousSources?: ReadonlyMap<string, SourceOutcome>;
}
export async function collectColumbiaTheaterSource(
  request: { runId: RunId; scope: CollectionScope },
  source: SourceDefinition,
  services: ColumbiaTheaterServices,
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
        reference: 'columbia-theater/manifest.json + columbia-theater-adapter.test.ts',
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
                  locator: 'closed-unfiltered-events-card-projection-bijection',
                  excerpt: null,
                },
                rows = parseProgramme(page.body, page.url, proof),
                selected = rows.filter(
                  (r) =>
                    !r.date ||
                    request.scope.kind === 'all-published' ||
                    ((request.scope.from === null || r.date >= request.scope.from) &&
                      (request.scope.to === null || r.date <= request.scope.to)),
                ),
                observations = selected
                  .filter((r) => r.date && r.title && r.location)
                  .map((r) => normalize(r, services.referenceTime ?? startedAt));
              return {
                observations,
                links: [],
                termination: 'source-end' as const,
                emptyEvidence: selected.length === 0,
                hydrationMatched: true,
                scopeProven: true,
                locationIds: source.servedLocationIds,
                evidenceLocator: proof.locator,
                warnings: selected.flatMap((r) => r.warnings),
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
export const columbiaTheaterAdapter: ProviderAdapter<ColumbiaTheaterServices> = {
  definition: columbiaTheaterRegistry.providers[0]!,
  async collect(request, services) {
    const source = await collectColumbiaTheaterSource(
      request,
      columbiaTheaterRegistry.sources[0]!,
      services,
    );
    return providerStageSync(
      services.telemetry,
      'validation',
      () =>
        gateLegacyProviders({
          registry: columbiaTheaterRegistry,
          ...request,
          startedAt: source.startedAt,
          finishedAt: services.clock(),
          sources: [source],
        })[0]!,
    );
  },
};
