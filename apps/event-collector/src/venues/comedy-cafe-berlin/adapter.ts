import { bindSourceTransport } from '../../sources/bind-transport.js';
import { z } from 'zod';
import {
  SourceOutcomeSchema,
  type SourceOutcome,
  type SourceDefinition,
  type ProviderAdapter,
  type RunId,
  type CollectionScope,
  type EvidenceRef,
  type SourceOccurrence,
} from '@raus-in-berlin/events';
import { droppedRow, gateLegacyProviders } from '../../parsing/event-rows.js';
import {
  crawlLegacySource as crawlSource,
  type ParsedPageWithNotices as ParsedPage,
} from '../../parsing/notices.js';
import { SourceError, type SourceTransport, type SourceResult } from '../../sources/transport.js';
import { providerStageSync, type ProviderSignals } from '../../observability/signals.js';
import {
  comedyCafeRegistry,
  API,
  PROGRAMME,
  VERSION,
  SOURCE,
  MAIN,
  STUDIOS,
} from './definition.js';
import {
  apiDate,
  eventSchema,
  validateEvent,
  parseProgramme,
  normalize,
  type EventRow,
  type Programme,
} from './normalize.js';
import { fail, official } from './html.js';
export interface ComedyCafeServices {
  transport: Pick<SourceTransport, 'get'>;
  clock: () => string;
  referenceTime?: string;
  signal?: AbortSignal;
  telemetry?: ProviderSignals;
  previousSources?: ReadonlyMap<string, SourceOutcome>;
}
const meta = z.object({
  events: z.array(eventSchema),
  total: z.number().int().nonnegative(),
  total_pages: z.number().int().nonnegative(),
  rest_url: z.string(),
  next_rest_url: z.string().nullish(),
});
export function apiURL(day: string, page = 1) {
  const previous = new Date(Date.parse(day + 'T12:00:00Z') - 86400000).toISOString().slice(0, 10),
    u = new URL(API);
  u.searchParams.set('per_page', '25');
  u.searchParams.set('starts_after', previous + ' 00:00:00');
  u.searchParams.set('strict_dates', 'true');
  if (page > 1) u.searchParams.set('page', String(page));
  return u.href;
}
export function createComedyCafeParser(
  source: SourceDefinition,
  runId: RunId,
  timestamp: string,
  scope: CollectionScope,
) {
  const day = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Europe/Berlin',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(timestamp)),
    first = apiURL(day),
    rows = new Map<string, EventRow>(),
    ids = new Set<number>(),
    apiProofs: EvidenceRef[] = [],
    programmeProofs: EvidenceRef[] = [];
  const machine: Programme['records'] = new Map();
  let page = 0,
    total: number | null = null,
    totalPages: number | null = null,
    echo: string | null = null,
    apiComplete = false,
    htmlPage = 0,
    complete = false,
    candidates: SourceOccurrence[] = [];
  const bounded = (date: string | null) =>
    date === null ||
    (date >= day &&
      (scope.kind === 'all-published' ||
        ((scope.from === null || date >= scope.from) && (scope.to === null || date <= scope.to))));
  const htmlURL = (number: number) =>
    number === 1 ? PROGRAMME : PROGRAMME + 'page/' + number + '/';
  return {
    first,
    get candidates() {
      return candidates;
    },
    closure: () => complete,
    parse(response: SourceResult): ParsedPage {
      if (
        scope.kind === 'all-published' ||
        (scope.kind === 'date-bounded' && scope.from !== null && scope.from < day)
      )
        fail('historical-scope-not-established');
      const evidence: EvidenceRef = {
        sourceId: source.id,
        runId,
        url: response.url,
        captureHash: response.capture.sha256,
        locator: 'source-page',
        excerpt: null,
      };
      let links: ParsedPage['links'] = [],
        warnings: NonNullable<ParsedPage['warnings']> = [];
      const u = official(response.url);
      if (u.pathname === new URL(API).pathname) {
        if (
          apiComplete ||
          response.url !== apiURL(day, page + 1) ||
          !response.contentType?.includes('application/json')
        )
          fail('unexpected-api-page');
        let parsed: unknown;
        try {
          parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(response.body));
        } catch {
          return fail('invalid-api-json');
        }
        const a = meta.parse(parsed),
          rest = official(a.rest_url);
        page++;
        if (
          rest.pathname !== new URL(API).pathname + '/' ||
          rest.searchParams.get('page') !== String(page) ||
          rest.searchParams.get('per_page') !== '25' ||
          rest.searchParams.get('status') !== 'publish' ||
          [...rest.searchParams.keys()].some(
            (k) =>
              !['page', 'per_page', 'status', 'starts_after'].includes(k) ||
              rest.searchParams.getAll(k).length !== 1,
          )
        )
          fail('api-query-contract-conflict');
        const bound = rest.searchParams.get('starts_after');
        if (
          !bound ||
          !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(bound) ||
          bound > day + ' 00:00:00' ||
          bound < new URL(first).searchParams.get('starts_after')!
        )
          fail('unsafe-api-lower-bound');
        if (
          !Number.isFinite(Date.parse(bound!.replace(' ', 'T') + 'Z')) ||
          new Date(bound!.replace(' ', 'T') + 'Z').toISOString().slice(0, 19) !==
            bound!.replace(' ', 'T')
        )
          fail('invalid-api-lower-bound');
        if (echo !== null && echo !== bound) fail('api-query-boundary-drift');
        echo = bound;
        if (total !== null && (total !== a.total || totalPages !== a.total_pages))
          fail('api-pagination-total-drift');
        total = a.total;
        totalPages = a.total_pages;
        if (!total || !totalPages || totalPages !== Math.ceil(total / 25) || page > totalPages)
          fail('unproven-empty-or-page-total');
        const expected = page < totalPages ? 25 : total - 25 * (page - 1);
        if (a.events.length !== expected) fail('api-page-size-conflict');
        for (const e of a.events) {
          validateEvent(e);
          if (ids.has(e.id) || rows.has(e.url)) fail('repeated-api-performance');
          ids.add(e.id);
          rows.set(e.url, e);
        }
        apiProofs.push({ ...evidence, locator: 'native-api-page-' + page });
        if (page < totalPages) {
          if (!a.next_rest_url) fail('missing-api-next');
          const next = official(a.next_rest_url!);
          if (
            next.pathname !== new URL(API).pathname + '/' ||
            next.searchParams.get('page') !== String(page + 1) ||
            next.searchParams.get('per_page') !== '25' ||
            next.searchParams.get('status') !== 'publish' ||
            next.searchParams.get('starts_after') !== echo ||
            [...next.searchParams.keys()].some(
              (k) =>
                !['per_page', 'status', 'starts_after', 'page', 'strict_dates'].includes(k) ||
                next.searchParams.getAll(k).length !== 1,
            )
          )
            fail('api-next-query-conflict');
          if (
            next.searchParams.has('strict_dates') &&
            next.searchParams.get('strict_dates') !== 'true'
          )
            fail('api-next-strict-date-conflict');
          links = [{ url: apiURL(day, page + 1), kind: 'page' }];
        } else {
          if (a.next_rest_url || rows.size !== total) fail('api-terminal-inventory-conflict');
          apiComplete = true;
          links = [{ url: PROGRAMME, kind: 'page' }];
        }
      } else {
        if (
          !apiComplete ||
          response.url !== htmlURL(htmlPage + 1) ||
          !response.contentType?.includes('text/html')
        )
          fail('unexpected-programme-page');
        htmlPage++;
        const upcoming = new Map([...rows].filter(([, e]) => (apiDate(e) ?? day) >= day)),
          p = parseProgramme(response.body, evidence, upcoming);
        for (const [url, row] of p.records) {
          if (machine.has(url)) fail('repeated-programme-performance');
          machine.set(url, row);
        }
        programmeProofs.push({ ...evidence, locator: 'official-programme-page-' + htmlPage });
        if (p.next) {
          const next = official(p.next);
          if (next.href !== htmlURL(htmlPage + 1)) fail('nonsequential-programme-next');
          links = [{ url: next.href, kind: 'page' }];
        } else {
          if (
            machine.size !== upcoming.size ||
            [...upcoming.keys()].some((url) => !machine.has(url))
          )
            fail('api-programme-closure-incomplete');
          complete = true;
        }
        warnings = [...p.records.values()].flatMap((m) =>
          bounded(m.show?.localDate ?? null)
            ? [
                ...m.warnings,
                ...(!m.title || !m.show
                  ? [droppedRow(m.title ? 'missing-date' : 'missing-title', m.evidence, m.index)]
                  : []),
              ]
            : [],
        );
        candidates = [...machine].flatMap(([url, m]) =>
          m.show && m.title && bounded(m.show.localDate)
            ? [
                normalize(
                  rows.get(url)!,
                  m.title,
                  m.event,
                  m.show,
                  m.end,
                  [m.evidence, ...apiProofs, ...programmeProofs],
                  timestamp,
                ),
              ]
            : [],
        );
      }
      return {
        observations: complete ? candidates : [],
        links,
        termination: complete ? 'source-end' : null,
        emptyEvidence:
          complete && ![...machine.values()].some((m) => bounded(m.show?.localDate ?? null)),
        hydrationMatched: true,
        scopeProven: complete,
        locationIds: complete ? [MAIN, STUDIOS] : [],
        evidenceLocator: complete ? 'complete-api-and-programme' : 'required-discovery-page',
        warnings,
      };
    },
  };
}
export async function collectComedyCafeSource(
  request: { runId: RunId; scope: CollectionScope },
  source: SourceDefinition,
  services: ComedyCafeServices,
  limits: { maxRequests?: number; maxDurationMs?: number } = {},
): Promise<SourceOutcome> {
  const startedAt = services.clock(),
    parser = createComedyCafeParser(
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
      source: { ...source, ...limits, entryUrls: [parser.first] },
      fixture: {
        adapterVersion: VERSION,
        passed: true,
        reference: 'comedy-cafe-berlin-audit/manifest.json + comedy-cafe-berlin-adapter.test.ts',
      },
      ...(previous ? { previous } : {}),
    },
    {
      now: () => Date.parse(services.clock()),
      transport: bindSourceTransport(services.transport, {
        signal: services.signal,
        representation: (url) => (new URL(url).pathname.startsWith('/wp-json/') ? 'json' : 'html'),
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
                locator: 'rejected-source-fields',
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
    outcome.scopeComplete = false;
    outcome.scopeEvidence = [];
    if (outcome.status !== 'failed') outcome.status = 'partial';
    for (const p of outcome.partitions) p.complete = false;
    outcome.diagnostics.push({
      code: 'api-programme-closure-incomplete',
      message: 'All API and programme pages must close',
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
export const comedyCafeAdapter: ProviderAdapter<ComedyCafeServices> = {
  definition: comedyCafeRegistry.providers[0]!,
  async collect(request, services) {
    const source = await collectComedyCafeSource(request, comedyCafeRegistry.sources[0]!, services);
    return providerStageSync(
      services.telemetry,
      'validation',
      () =>
        gateLegacyProviders({
          registry: comedyCafeRegistry,
          ...request,
          startedAt: source.startedAt,
          finishedAt: services.clock(),
          sources: [source],
        })[0]!,
    );
  },
};
