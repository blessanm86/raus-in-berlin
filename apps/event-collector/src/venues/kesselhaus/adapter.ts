import { bindSourceTransport } from '../../sources/bind-transport.js';
import {
  SourceOutcomeSchema,
  type SourceOutcome,
  type ProviderAdapter,
  type RunId,
  type CollectionScope,
  type EvidenceRef,
} from '@raus-in-berlin/events';
import { providerStageSync, type ProviderSignals } from '../../observability/signals.js';
import { gateLegacyProviders } from '../../parsing/event-rows.js';
import { startedDuringDetail } from '../../sources/legacy-detail.js';
import type { ParsedPage } from '../../sources/coverage.js';
import { crawlLegacyCoverage as crawlSource } from '../../sources/legacy-coverage.js';
import { SourceError, type SourceTransport, type SourceResult } from '../../sources/transport.js';
import { CALENDAR, SOURCE, VERSION, kesselhausRegistry } from './definition.js';
import {
  closure,
  decode,
  navigation,
  occurrence,
  object,
  entry,
  fail,
  renderedIds,
} from './state.js';
import { bodyDocument, decodeBodyDocument, type BodyDocument } from './body-document.js';
import { normalize, requiredDetail, utcTime } from './normalize.js';
export interface KesselhausServices {
  transport: Pick<SourceTransport, 'get'>;
  clock: () => string;
  referenceTime?: string;
  signal?: AbortSignal;
  telemetry?: ProviderSignals;
  previous?: SourceOutcome;
  previousSources?: ReadonlyMap<string, SourceOutcome>;
}
export function createCalendarParser(request: {
  runId: RunId;
  timestamp: string;
  scope?: CollectionScope;
}) {
  let expected: string[] | null = null,
    published: string[] | null = null;
  const inScope = (date: string) =>
    !request.scope ||
    request.scope.kind === 'all-published' ||
    ((!request.scope.from || date >= request.scope.from) &&
      (!request.scope.to || date <= request.scope.to));
  const visited = new Set<string>(),
    pending = new Map<
      string,
      {
        stamp: string;
        start: string | null;
        month: string;
        index: number;
        evidence: EvidenceRef;
        allowContext: boolean;
      }
    >(),
    seen = new Map<string, string>();
  const bodyDocuments = new Map<
    string,
    {
      document: BodyDocument;
      row: NonNullable<ReturnType<typeof occurrence>>;
      refs: EvidenceRef[];
      index: number;
    }
  >();
  const eligibleDetails = new Map<
    string,
    {
      document: BodyDocument;
      row: NonNullable<ReturnType<typeof occurrence>>;
      refs: EvidenceRef[];
      index: number;
    }
  >();
  const staleHtmlDetails: EvidenceRef[] = [];
  const inactiveContexts: EvidenceRef[] = [];
  const unknownHistorical: EvidenceRef[] = [],
    unknownUpcoming: EvidenceRef[] = [];
  const diagnostics: SourceOutcome['diagnostics'] = [];
  const evidence = (page: SourceResult, locator: string): EvidenceRef => ({
    sourceId: SOURCE,
    runId: request.runId,
    url: page.url,
    captureHash: page.capture.sha256,
    locator,
    excerpt: null,
  });
  const describe = (
    row: NonNullable<ReturnType<typeof occurrence>>,
    refs: EvidenceRef[],
    rowIndex: number,
    observedAt?: string,
  ) => {
    if (typeof row.base.start === 'string' && !inScope(utcTime(row.base.start).localDate!))
      return [];
    const value = normalize(row, refs, request.timestamp, {
      diagnostics,
      rowIndex,
      ...(observedAt && { detailEvidence: refs.at(-1)! }),
    });
    if (value && !value.facts.locationIds.length) {
      const date = value.facts.schedule.show?.localDate;
      const today = new Intl.DateTimeFormat('sv-SE', {
        timeZone: 'Europe/Berlin',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date(request.timestamp));
      (date && date < today ? unknownHistorical : unknownUpcoming).push(...refs);
    }
    return value ? [value] : [];
  };
  return {
    get complete() {
      return (
        !!expected &&
        visited.size === expected.length &&
        pending.size === 0 &&
        bodyDocuments.size === 0
      );
    },
    unknownHistorical,
    unknownUpcoming,
    inactiveContexts,
    staleHtmlDetails,
    diagnostics,
    isRequiredPrimary(url: string) {
      return [...pending].some(([id, row]) => !row.allowContext && url === `${CALENDAR}/${id}`);
    },
    parse(page: SourceResult, observedAt = request.timestamp): ParsedPage {
      const url = new URL(page.url);
      if (url.hostname === 'firestore.googleapis.com') {
        const prior = bodyDocuments.get(page.url);
        if (!prior) fail('unexpected-body-document-url');
        if (!page.contentType?.includes('application/json'))
          fail('unexpected-body-document-content-type');
        const body = decodeBodyDocument(page.body, prior!.document);
        const observations = describe(
          { ...prior!.row, body },
          [...prior!.refs, evidence(page, `native-body-document:${prior!.document.name}`)],
          prior!.index,
        );
        bodyDocuments.delete(page.url);
        return {
          observations,
          links: [],
          termination: 'source-end',
          emptyEvidence: false,
          hydrationMatched: true,
          scopeProven: true,
          locationIds: [],
          evidenceLocator: `native-body-document:${prior!.document.name}`,
        };
      }
      if (!page.contentType?.includes('text/html')) fail('unexpected-calendar-content-type');
      if (url.origin !== new URL(CALENDAR).origin || url.hash || url.username || url.password)
        fail('unexpected-calendar-url');
      const { state, document } = decode(Buffer.from(page.body).toString('utf8'));
      const detail = /^\/de\/calendar\/([A-Za-z0-9_-]+)$/.exec(url.pathname);
      const result: ParsedPage = {
        observations: [],
        links: [],
        termination: null,
        emptyEvidence: false,
        hydrationMatched: true,
        scopeProven: false,
        locationIds: [],
        evidenceLocator: 'calendar',
      };
      if (detail) {
        if (url.search) fail('unexpected-detail-query');
        const id = detail[1]!,
          prior = pending.get(id);
        if (!prior) fail('unexpected-required-detail');
        const row = occurrence(state, id, 'detail'),
          available = occurrence(state, id, false),
          eligible = eligibleDetails.get(id);
        const older =
          available &&
          Number.isFinite(Date.parse(available.copy.stamp)) &&
          Number.isFinite(Date.parse(prior!.stamp)) &&
          Date.parse(available.copy.stamp) < Date.parse(prior!.stamp);
        const currentUnhydrated =
          available &&
          available.copy.stamp === prior!.stamp &&
          (available.base.start ?? prior!.start) === prior!.start &&
          !row;
        if (eligible && (older || currentUnhydrated)) {
          if (bodyDocuments.has(eligible.document.url)) fail('duplicate-body-document');
          bodyDocuments.set(eligible.document.url, eligible);
          eligibleDetails.delete(id);
          pending.delete(id);
          staleHtmlDetails.push(evidence(page, `unresolved-primary-html:${id}`));
          return {
            ...result,
            links: [{ url: eligible.document.url, kind: 'detail' }],
            termination: 'source-end',
            scopeProven: true,
            evidenceLocator: `current-body-required:${id}`,
          };
        }
        if (!row) fail('required-detail-hydration-missing');
        const start = row!.base.start ?? prior!.start;
        if (
          row!.copy.stamp !== prior!.stamp ||
          (start !== null &&
            (typeof start !== 'string' ||
              !start.startsWith(prior!.month) ||
              (prior!.start !== null && start !== prior!.start)))
        )
          fail('occurrence-changed-during-crawl');
        if (
          eligible &&
          (row!.language !== eligible.row.language ||
            row!.copy.meta[row!.language] !== eligible.row.copy.meta[eligible.row.language] ||
            row!.copy.body?.[row!.language] !== eligible.row.copy.body?.[eligible.row.language])
        )
          fail('inconsistent-current-body-pointers');
        if (row!.base.active === false && prior!.allowContext && !renderedIds(document).has(id)) {
          inactiveContexts.push(prior!.evidence, evidence(page, `inactive-native-detail:${id}`));
          result.emptyEvidence = true;
        } else {
          if (prior!.allowContext) fail('query-publication-unresolved');
          result.observations = describe(
            { ...row!, base: { ...row!.base, start } },
            [prior!.evidence, evidence(page, `native-detail:${id}`)],
            prior!.index,
            observedAt,
          );
          if (
            row!.base.start &&
            result.observations.some((o) =>
              startedDuringDetail(o, request.scope, request.timestamp, observedAt),
            )
          ) {
            result.observations = [];
            result.emptyEvidence = true;
          }
        }
        result.termination = 'source-end';
        result.scopeProven = true;
        pending.delete(id);
        eligibleDetails.delete(id);
        result.evidenceLocator = `native-detail:${id}`;
        return result;
      }
      if (url.pathname !== '/de/calendar' || [...url.searchParams.keys()].some((k) => k !== 'part'))
        fail('unexpected-calendar-route');
      const advertised = closure(navigation(document));
      if (!url.search) {
        if (expected) fail('repeated-calendar-entry');
        published = advertised;
        const scope = request.scope;
        const from =
          scope?.kind === 'date-bounded' && scope.from
            ? new Date(Date.parse(scope.from + 'T00:00:00Z') - 86400000).toISOString().slice(0, 7)
            : null;
        const to = scope?.kind === 'date-bounded' && scope.to ? scope.to.slice(0, 7) : null;
        expected = advertised.filter((part) => (!from || part >= from) && (!to || part <= to));
        result.evidenceLocator = 'enabled-year-month-navigation';
        if (!expected.length) {
          result.termination = 'explicit-empty';
          result.emptyEvidence = true;
          result.scopeProven = true;
          result.locationIds = kesselhausRegistry.sources[0]!.servedLocationIds;
        } else {
          diagnostics.push({
            code: 'calendar-navigation',
            message: 'Enabled calendar navigation establishes the month request graph',
            evidence: [evidence(page, result.evidenceLocator)],
          });
        }
        result.links = expected!.map((part) => ({
          url: `${CALENDAR}?part=${part}`,
          kind: 'month',
        }));
        return result;
      }
      const part = url.searchParams.get('part');
      if (
        url.searchParams.getAll('part').length !== 1 ||
        !part ||
        !expected?.includes(part) ||
        visited.has(part)
      )
        fail('unexpected-or-repeated-month');
      if (JSON.stringify(published) !== JSON.stringify(advertised))
        fail('navigation-changed-during-crawl');
      const nextYear = Number(part!.slice(0, 4)) + (part!.endsWith('-12') ? 1 : 0),
        nextMonth = part!.endsWith('-12')
          ? '01'
          : String(Number(part!.slice(5)) + 1).padStart(2, '0');
      const querySuffix =
        '/events/content$query/partly|asc|' +
        JSON.stringify({
          filter: { start: { from: part, to: `${nextYear}-${nextMonth}` } },
          limit: 500,
        });
      const found = entry(state, querySuffix);
      if (!found) fail('missing-target-month-query');
      const query = object(found!.value);
      if (!Array.isArray(query.results) || !Array.isArray(query.nextCursor))
        fail('invalid-target-query');
      const rows = query.results as unknown[];
      if (!rows.length && (query.nextCursor as unknown[]).length)
        fail('contradictory-empty-cursor');
      if (rows.length >= 500) fail('target-month-query-cap');
      const ids = new Set<string>();
      let matched = 0;
      const proof = evidence(page, querySuffix);
      for (const [index, item] of rows.entries()) {
        const raw = object(item),
          id = raw.id;
        if (typeof id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(id) || ids.has(id))
          fail('duplicate-or-invalid-native-id');
        ids.add(id as string);
        const doc = object(raw.doc);
        if (
          raw.urlid !== `/events//${id}` ||
          raw.stamp !== 'current' ||
          (doc.start != null && (typeof doc.start !== 'string' || !doc.start.startsWith(part!))) ||
          (doc.active !== undefined && typeof doc.active !== 'boolean') ||
          typeof raw.prove !== 'string'
        )
          fail('invalid-target-month-membership');
        if (typeof doc.start === 'string' && !inScope(utcTime(doc.start).localDate!)) continue;
        if (seen.has(id as string)) fail('occurrence-repeated-across-months');
        seen.set(id as string, part!);
        const native = occurrence(state, id as string, false);
        // Missing current metadata is supplemented by the linked occurrence, never a neighboring preload.
        const stamp = typeof raw.prove === 'string' ? raw.prove : fail('missing-revision-proof');
        const start = doc.start ?? native?.base.start ?? null;
        if (
          (native &&
            (native.copy.stamp !== stamp ||
              (native.base.start != null && native.base.start !== start))) ||
          (start !== null && (typeof start !== 'string' || !start.startsWith(part!)))
        )
          fail('query-revision-mismatch');
        if (typeof start === 'string' && !inScope(utcTime(start).localDate!)) continue;
        const row = native ? { ...native, base: { ...native.base, start } } : null;
        const refs = [{ ...proof, locator: `${querySuffix}/id:${id}` }];
        if (native?.base.active === false) {
          if (doc.active === true || renderedIds(document).has(id as string))
            fail('inactive-rendered-publication-conflict');
          inactiveContexts.push({ ...refs[0]!, locator: `inactive-native-context:${id}` });
          continue;
        }
        if (row && doc.active !== true) fail('query-publication-unresolved');
        matched++;
        if (!row || (requiredDetail(row) && !row.body)) {
          const document = row ? bodyDocument(row) : null;
          if (document)
            eligibleDetails.set(id as string, { document, row: row!, refs, index: index + 1 });
          pending.set(id as string, {
            stamp,
            start: start as string | null,
            month: part!,
            index: index + 1,
            evidence: refs[0]!,
            allowContext: doc.active !== true,
          });
          result.links.push({
            url: `${CALENDAR}/${id}`,
            kind: 'page',
          });
        } else result.observations.push(...describe(row, refs, index + 1));
      }
      visited.add(part!);
      result.termination = matched ? 'source-end' : 'explicit-empty';
      result.emptyEvidence = matched === 0;
      result.scopeProven = true;
      result.locationIds = kesselhausRegistry.sources[0]!.servedLocationIds;
      result.evidenceLocator = `complete-target-month:${part}`;
      return result;
    },
  };
}
export async function collectKesselhausSource(
  request: { runId: RunId; scope: CollectionScope },
  services: KesselhausServices,
  limits: { maxRequests?: number; maxDurationMs?: number } = {},
): Promise<SourceOutcome> {
  const startedAt = services.clock(),
    parser = createCalendarParser({
      runId: request.runId,
      timestamp: services.referenceTime ?? startedAt,
      scope: request.scope,
    });
  const diagnostics: SourceOutcome['diagnostics'] = [],
    previous = services.previousSources?.get(SOURCE) ?? services.previous;
  const source = { ...kesselhausRegistry.sources[0]!, ...limits };
  const primaryFailures = new Set<string>();
  const primaryFailure = (url: string, evidence: EvidenceRef[]) => {
    if (parser.isRequiredPrimary(url) && !primaryFailures.has(url)) {
      primaryFailures.add(url);
      diagnostics.push({
        code: 'required-detail-failed',
        message:
          'Required primary HTML detail failed before an exact current body could complete it',
        evidence,
      });
    }
  };
  const boundTransport = bindSourceTransport(services.transport, { signal: services.signal });
  const outcome = await crawlSource(
    {
      ...request,
      source,
      fixture: {
        adapterVersion: VERSION,
        passed: true,
        reference: 'kesselhaus-audit/manifest.json + kesselhaus-adapter.test.ts',
      },
      ...(previous ? { previous } : {}),
    },
    {
      now: () => Date.parse(services.clock()),
      transport: {
        get: async (url, signal, budget) => {
          try {
            return await boundTransport.get(url, signal, budget);
          } catch (error) {
            primaryFailure(
              url,
              error instanceof SourceError && error.capture
                ? [
                    {
                      sourceId: SOURCE,
                      runId: request.runId,
                      url,
                      captureHash: error.capture.sha256,
                      locator: 'required-primary-html-http-error',
                      excerpt: null,
                    },
                  ]
                : [],
            );
            throw error;
          }
        },
      },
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
          primaryFailure(page.url, [
            {
              sourceId: SOURCE,
              runId: request.runId,
              url: page.url,
              captureHash: page.capture.sha256,
              locator: 'rejected-primary-html',
              excerpt: null,
            },
          ]);
          const code =
            error instanceof SourceError && /^[a-z-]+$/.test(error.message)
              ? error.message
              : 'invalid-calendar-layout';
          diagnostics.push({
            code,
            message: code.replaceAll('-', ' '),
            evidence: [
              {
                sourceId: SOURCE,
                runId: request.runId,
                url: page.url,
                captureHash: page.capture.sha256,
                locator: 'rejected-calendar-response',
                excerpt: null,
              },
            ],
          });
          throw error;
        }
      },
    },
  );
  outcome.diagnostics.push(...diagnostics, ...parser.diagnostics);
  for (const partition of outcome.partitions) partition.detailFailureCount += primaryFailures.size;
  if (parser.staleHtmlDetails.length)
    outcome.diagnostics.push({
      code: 'primary-html-body-fallback',
      message:
        'Primary HTML could not prove the current referenced body; only exact published body documents can complete these observations',
      evidence: parser.staleHtmlDetails,
    });
  if (parser.inactiveContexts.length)
    outcome.diagnostics.push({
      code: 'inactive-native-context',
      message:
        'Explicitly inactive, non-rendered native metadata retained as captured context; not a performance or cancellation',
      evidence: parser.inactiveContexts,
    });
  if (parser.unknownHistorical.length)
    outcome.diagnostics.push({
      code: 'historical-location-unresolved',
      message: 'Historical literal records retained without an inferred room',
      evidence: parser.unknownHistorical,
    });
  if (!parser.complete || parser.unknownUpcoming.length) {
    if (outcome.status === 'success') outcome.status = 'partial';
    outcome.scopeComplete = false;
    outcome.scopeEvidence = [];
    for (const p of outcome.partitions) p.complete = false;
    outcome.diagnostics.push({
      code: parser.unknownUpcoming.length
        ? 'upcoming-location-unresolved'
        : 'calendar-closure-incomplete',
      message: 'Complete published scope could not be proven',
      evidence: parser.unknownUpcoming,
    });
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
export const kesselhausAdapter: ProviderAdapter<KesselhausServices> = {
  definition: kesselhausRegistry.providers[0]!,
  async collect(request, services) {
    const source = await collectKesselhausSource(request, services);
    return providerStageSync(
      services.telemetry,
      'validation',
      () =>
        gateLegacyProviders({
          registry: kesselhausRegistry,
          ...request,
          startedAt: source.startedAt,
          finishedAt: source.finishedAt,
          sources: [source],
        })[0]!,
      { sourceId: SOURCE, adapterVersion: VERSION },
    );
  },
};
