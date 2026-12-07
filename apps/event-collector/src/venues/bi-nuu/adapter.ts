import {
  SourceOutcomeSchema,
  type SourceOutcome,
  type ProviderAdapter,
  type RunId,
  type CollectionScope,
  type Diagnostic,
  type EvidenceRef,
} from '@raus-in-berlin/events';
import {
  crawlLegacySource as crawlSource,
  type ParsedPageWithNotices as ParsedPage,
} from '../../parsing/notices.js';
import { droppedRow, gateLegacyProviders } from '../../parsing/event-rows.js';
import { startedDuringDetail } from '../../sources/legacy-detail.js';
import { bindSourceTransport } from '../../sources/bind-transport.js';
import { markSourceIncomplete } from '../../sources/incomplete.js';
import { SourceError, type SourceTransport, type SourceResult } from '../../sources/transport.js';
import { providerStageSync, type ProviderSignals } from '../../observability/signals.js';
import { EN, DE, SOURCE, LOCATION, VERSION, biNuuRegistry } from './definition.js';
import { parseInventory, parseDetail, utcTime, fail, type Row } from './normalize.js';
export interface BiNuuServices {
  transport: Pick<SourceTransport, 'get'>;
  clock: () => string;
  referenceTime?: string;
  signal?: AbortSignal;
  telemetry?: ProviderSignals;
  previousSources?: ReadonlyMap<string, SourceOutcome>;
}
export function createBiNuuParser(runId: RunId, timestamp: string, scope: CollectionScope) {
  const inventories = new Set<string>(),
    rows = new Map<string, Row>(),
    details = new Set<string>(),
    proofs: EvidenceRef[] = [];
  const insideDate = (date: string) =>
    scope.kind === 'all-published' ||
    ((scope.from === null || date >= scope.from) && (scope.to === null || date <= scope.to));
  const inside = (row: Row) => !row.start || insideDate(utcTime(row.start).localDate);
  return {
    closure: () =>
      inventories.size === 2 && details.size === [...rows.values()].filter(inside).length,
    parse(page: SourceResult, observedAt = timestamp): ParsedPage {
      if (page.status !== 200 || !page.contentType?.toLowerCase().includes('text/html'))
        fail('non-html-source-response');
      const evidence: EvidenceRef = {
        sourceId: SOURCE,
        runId,
        url: page.url,
        captureHash: page.capture.sha256,
        locator: 'selected-programme',
        excerpt: null,
      };
      if (page.url === EN || page.url === DE) {
        if (inventories.has(page.url)) fail('duplicate-inventory-view');
        const current = parseInventory(page.body, page.url, evidence),
          links: ParsedPage['links'] = [];
        // A required field gap needs terminal verification, not a placeholder observation.
        for (const r of current) {
          const old = rows.get(r.id);
          if (old) {
            for (const k of ['title', 'start', 'soldout', 'subtitle', 'subtitle2'] as const)
              if (old[k] !== r[k]) fail('language-inventory-disagreement');
          } else {
            rows.set(r.id, r);
            if (inside(r)) links.push({ url: r.url, kind: 'page' });
          }
        }
        inventories.add(page.url);
        proofs.push({ ...evidence, locator: 'closed-unfiltered-inventory' });
        return {
          observations: [],
          links,
          termination: 'source-end',
          emptyEvidence: current.every((r) => !inside(r)),
          hydrationMatched: true,
          scopeProven: true,
          locationIds: [LOCATION],
          evidenceLocator: 'closed-unfiltered-inventory',
        };
      }
      const id = page.url.split('/').at(-1)!,
        row = rows.get(id);
      if (!row || row.url !== page.url || details.has(id)) fail('unexpected-required-detail');
      const warnings: Diagnostic[] = [],
        value = parseDetail(page.body, page.url, row, evidence, timestamp, warnings);
      details.add(id);
      if ('notice' in value) {
        const drop = droppedRow(value.reason, evidence, 1);
        return {
          observations: [],
          links: [],
          termination: 'source-end',
          emptyEvidence: false,
          hydrationMatched: true,
          scopeProven: true,
          locationIds: [LOCATION],
          evidenceLocator: 'verified-native-detail-' + value.reason,
          warnings: [
            ...warnings,
            drop,
            ...(value.notice
              ? [
                  {
                    code: 'dropped-row-status-notice',
                    message: value.notice,
                    evidence: drop.evidence,
                  },
                ]
              : []),
          ],
        };
      }
      const { observation, detailConfirmsStart } = value;
      const eligible =
        insideDate(observation.facts.schedule.show!.localDate) &&
        !(detailConfirmsStart && startedDuringDetail(observation, scope, timestamp, observedAt));
      observation.evidence = [...observation.evidence, ...proofs];
      return {
        observations: eligible ? [observation] : [],
        links: [],
        termination: 'source-end',
        emptyEvidence: !eligible,
        hydrationMatched: true,
        scopeProven: true,
        locationIds: [LOCATION],
        evidenceLocator: 'selected-native-detail',
        warnings,
      };
    },
  };
}
export async function collectBiNuuSource(
  request: { runId: RunId; scope: CollectionScope },
  services: BiNuuServices,
  limits: { maxRequests?: number; maxDurationMs?: number } = {},
): Promise<SourceOutcome> {
  const source = { ...biNuuRegistry.sources[0]!, ...limits },
    startedAt = services.clock(),
    parser = createBiNuuParser(request.runId, services.referenceTime ?? startedAt, request.scope),
    diagnostics: SourceOutcome['diagnostics'] = [],
    previous = services.previousSources?.get(SOURCE);
  const outcome = await crawlSource(
    {
      ...request,
      source,
      fixture: {
        adapterVersion: VERSION,
        passed: true,
        reference: 'bi-nuu/manifest.json + bi-nuu-adapter.test.ts',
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
            () => parser.parse(page, services.clock()),
            {
              sourceId: SOURCE,
              adapterVersion: VERSION,
            },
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
                locator: 'rejected-selected-source-fields',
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
  if (!parser.closure()) {
    markSourceIncomplete(outcome);
    outcome.diagnostics.push({
      code: 'inventory-detail-closure-incomplete',
      message: 'Both official inventories and every required selected detail must close',
      evidence: [],
    });
  }
  outcome.startedAt = startedAt;
  outcome.finishedAt = services.clock();
  return SourceOutcomeSchema.parse(outcome);
}
export const biNuuAdapter: ProviderAdapter<BiNuuServices> = {
  definition: biNuuRegistry.providers[0]!,
  async collect(request, services) {
    const source = await collectBiNuuSource(request, services);
    return providerStageSync(
      services.telemetry,
      'validation',
      () =>
        gateLegacyProviders({
          registry: biNuuRegistry,
          ...request,
          startedAt: source.startedAt,
          finishedAt: services.clock(),
          sources: [source],
        })[0]!,
    );
  },
};
