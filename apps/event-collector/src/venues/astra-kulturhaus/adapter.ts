import { bindSourceTransport } from '../../sources/bind-transport.js';
import {
  LocalDateSchema,
  SourceOutcomeSchema,
  type SourceOutcome,
  type SourceDefinition,
  type RunId,
  type CollectionScope,
  type EvidenceRef,
  type ProviderAdapter,
  type SourceOccurrence,
} from '@raus-in-berlin/events';
import type { ParsedPage, DiscoveryLink } from '../../sources/coverage.js';
import { crawlLegacyCoverage as crawlSource } from '../../sources/legacy-coverage.js';
import { droppedRow, gateLegacyProviders, optionalFieldLoss } from '../../parsing/event-rows.js';
import { SourceError, type SourceResult, type SourceTransport } from '../../sources/transport.js';
import { providerStageSync, type ProviderSignals } from '../../observability/signals.js';
import { astraRegistry, HOME, ARCHIVE, VERSION } from './definition.js';
import { attr, cls, nodes, one, tag, clean, document, official, fail, type Node } from './html.js';
import { createUpcomingAstraParser, upcomingScope } from './upcoming.js';
import {
  parseCard,
  parseDetail,
  compatible,
  hash,
  payload,
  type Card,
  type Claim,
} from './normalize.js';
export interface AstraServices {
  transport: Pick<SourceTransport, 'get'>;
  clock: () => string;
  referenceTime?: string;
  signal?: AbortSignal;
  telemetry?: ProviderSignals;
  previousSources?: ReadonlyMap<string, SourceOutcome>;
}
const inScope = (date: string, scope: CollectionScope) =>
  scope.kind === 'all-published' ||
  ((scope.from === null || date >= scope.from) && (scope.to === null || date <= scope.to));
function selector(input: string, base = HOME): string {
  const u = official(input, base);
  if (u.pathname !== '/') fail('unexpected-home-selector');
  const keys = [...u.searchParams.keys()].sort();
  if (
    keys.join(',') === 'month,year' &&
    u.searchParams.getAll('month').length === 1 &&
    u.searchParams.getAll('year').length === 1 &&
    /^(?:[1-9]|1[0-2])$/.test(u.searchParams.get('month')!) &&
    /^\d{4}$/.test(u.searchParams.get('year')!)
  )
    return u.href;
  if (
    keys.join(',') === 'coming' &&
    u.searchParams.getAll('coming').length === 1 &&
    LocalDateSchema.safeParse(u.searchParams.get('coming')).success
  )
    return u.href;
  return fail('invalid-home-selector');
}
function pageNumber(input: string, base = ARCHIVE): number {
  const u = official(input, base);
  if (u.pathname !== '/events') fail('unexpected-archive-route');
  if (!u.search) return 1;
  if (
    u.searchParams.size !== 1 ||
    u.searchParams.getAll('page').length !== 1 ||
    !/^\d+$/.test(u.searchParams.get('page') ?? '')
  )
    fail('invalid-archive-page');
  const n = Number(u.searchParams.get('page'));
  if (!Number.isSafeInteger(n) || n < 1) fail('invalid-archive-page');
  return n;
}
export function createAstraParser(
  source: SourceDefinition,
  runId: RunId,
  timestamp: string,
  scope: CollectionScope = { kind: 'all-published' },
) {
  const cards = new Map<string, Card>();
  const claims = new Map<string, Claim>();
  const drops: SourceOutcome['diagnostics'] = [];
  const homeIds = new Set<string>();
  const selectorIds = new Set<string>();
  const requiredSelectors = new Set<string>();
  const visitedSelectors = new Set<string>();
  const proofs: EvidenceRef[] = [];
  const fingerprints = new Set<string>();
  let home = false,
    archivePage = 0,
    archiveTotal: number | null = null,
    archiveEnd = false,
    duplicates = 0;
  const add = (card: Card, links: DiscoveryLink[]) => {
    const before = cards.get(card.url);
    if (before) {
      if (
        !compatible(before, card) ||
        Boolean(before.sortingConflict) !== Boolean(card.sortingConflict)
      )
        fail('contradictory-listing-card');
      if (before.date === null) before.date = card.date;
      before.labels = [...new Set([...before.labels, ...card.labels])];
      before.evidence.push(...card.evidence);
      duplicates++;
    } else {
      cards.set(card.url, card);
      links.push({ url: card.url, kind: 'page' });
    }
  };
  return {
    drops,
    get claims() {
      return [...claims.values()];
    },
    get cards() {
      return cards;
    },
    get proofs() {
      return proofs;
    },
    get duplicates() {
      return duplicates;
    },
    closure() {
      return (
        home &&
        archiveEnd &&
        [...requiredSelectors].every((u) => visitedSelectors.has(u)) &&
        [...homeIds].every((u) => selectorIds.has(u)) &&
        claims.size === cards.size &&
        [...cards.keys()].every((u) => claims.has(u)) &&
        [...claims.values()].every((c) => c.navigation.every((u) => cards.has(u)))
      );
    },
    parse(page: SourceResult): ParsedPage {
      if (page.status !== 200 || !page.contentType?.includes('text/html'))
        fail('non-html-source-response');
      const doc = document(page.body);
      const u = official(page.url);
      const main = one(
        doc,
        (n) => tag(n, 'main') && cls(n, 'page-content'),
        'missing-programme-main',
      );
      const evidence: EvidenceRef = {
        sourceId: source.id,
        runId,
        url: page.url,
        captureHash: page.capture.sha256,
        locator: 'selected-programme-fields',
        excerpt: null,
      };
      if (u.pathname.startsWith('/events/')) {
        const card = cards.get(u.href);
        if (!card) fail('unlinked-selected-detail');
        if (claims.has(u.href)) fail('repeated-selected-detail');
        const claim = parseDetail(
          main,
          u.href,
          card!,
          source,
          { ...evidence, locator: 'selected-detail-header-json-description' },
          timestamp,
        );
        claims.set(u.href, claim);
        if (claim.missingDetailTitle && inScope(day(claim.observation)!, scope)) {
          const drop = droppedRow('missing-title', evidence, 1);
          drops.push(
            drop,
            ...claim.observation.facts.notices.map((n) => ({
              code: 'dropped-row-status-notice',
              message: n.text,
              evidence: n.evidence,
            })),
          );
        }
        return {
          observations: claim.missingDetailTitle ? [] : [claim.observation],
          links: [],
          termination: 'source-end',
          emptyEvidence: false,
          hydrationMatched: true,
          scopeProven: true,
          locationIds: claim.observation.facts.locationIds,
          evidenceLocator: 'selected-detail-header-json-description',
        };
      }
      const elements = nodes(
        main,
        (n) => cls(n, 'event') && (cls(n, 'event--preview') || cls(n, 'event--teaser')),
      );
      if (!elements.length) fail('unproven-empty-programme');
      const parsed = elements.map((n) => parseCard(n, evidence, timestamp));
      const links: DiscoveryLink[] = [];
      if (u.pathname === '/') {
        const filters = one(
          main,
          (n) => cls(n, 'month-filter__list'),
          'missing-home-month-selectors',
        );
        const filterLinks = nodes(filters, (n) => tag(n, 'a')).map((n) =>
          official(attr(n, 'href') ?? '', u.href),
        );
        if (!filterLinks.some((v) => v.href === HOME)) fail('missing-home-unfiltered-selector');
        const advertised = new Set(
          filterLinks.filter((v) => v.href !== HOME).map((v) => selector(v.href)),
        );
        if (!advertised.size) fail('missing-advertised-home-selectors');
        if (u.href === HOME) {
          if (home) fail('repeated-home-response');
          home = true;
          for (const card of parsed) homeIds.add(card.url);
          for (const link of advertised) {
            requiredSelectors.add(link);
            links.push({ url: link, kind: 'month' });
          }
        } else {
          const selected = selector(u.href);
          if (!requiredSelectors.has(selected) || visitedSelectors.has(selected))
            fail('unlinked-or-repeated-home-selector');
          visitedSelectors.add(selected);
          for (const card of parsed) selectorIds.add(card.url);
        }
        if (
          home &&
          (advertised.size !== requiredSelectors.size ||
            [...advertised].some((v) => !requiredSelectors.has(v)))
        )
          fail('changed-home-selector-set');
        if (u.href !== HOME && parsed.some((card) => !homeIds.has(card.url)))
          fail('selector-outside-unfiltered-inventory');
        for (const card of parsed) add(card, links);
        proofs.push({
          ...evidence,
          locator: u.href === HOME ? 'home-unfiltered-inventory' : 'advertised-month-coming-subset',
        });
        return {
          observations: [],
          links,
          termination: u.href === HOME ? null : 'source-end',
          emptyEvidence: false,
          hydrationMatched: true,
          scopeProven: u.href !== HOME,
          locationIds: source.servedLocationIds,
          evidenceLocator: proofs.at(-1)!.locator,
        };
      }
      if (u.pathname !== '/events') fail('unexpected-programme-response');
      const current = pageNumber(u.href);
      if (current !== archivePage + 1) fail('nonsequential-archive-page');
      const pagination = one(
        main,
        (n) => tag(n, 'ul') && cls(n, 'pagination'),
        'missing-archive-pagination',
      );
      const active = one(
        pagination,
        (n) => tag(n, 'li') && cls(n, 'active'),
        'missing-archive-active-page',
      );
      if (clean(active) !== String(current)) fail('archive-active-page-mismatch');
      const linkNumbers = (test: (n: Node) => boolean) => [
        ...new Set(
          nodes(pagination, (n) => tag(n, 'a') && test(n)).map((n) =>
            pageNumber(attr(n, 'href') ?? '', u.href),
          ),
        ),
      ];
      const next = linkNumbers((n) => (attr(n, 'rel') ?? '').split(/\s+/).includes('next'));
      const previous = linkNumbers((n) => (attr(n, 'rel') ?? '').split(/\s+/).includes('prev'));
      const last = nodes(pagination, (n) => tag(n, 'li') && cls(n, 'last')).flatMap((n) =>
        nodes(n, (v) => tag(v, 'a')).map((v) => pageNumber(attr(v, 'href') ?? '', u.href)),
      );
      if (next.length > 1 || previous.length > 1 || last.length > 1)
        fail('ambiguous-archive-navigation');
      if (archiveTotal === null) archiveTotal = last[0] ?? current;
      else if (last.length && last[0] !== archiveTotal) fail('changed-archive-last-page');
      if (
        archiveTotal! < current ||
        current < archiveTotal! !== Boolean(next.length) ||
        (next.length && next[0] !== current + 1) ||
        (current === 1 ? previous.length !== 0 : previous[0] !== current - 1)
      )
        fail('inconsistent-archive-navigation');
      const fingerprint = hash(JSON.stringify(parsed.map((c) => [c.url, c.date, c.show, c.doors])));
      if (fingerprints.has(fingerprint)) fail('repeated-archive-card-page');
      fingerprints.add(fingerprint);
      if (next.length) links.push({ url: ARCHIVE + '?page=' + next[0], kind: 'page' });
      for (const card of parsed) add(card, links);
      archivePage = current;
      archiveEnd = current === archiveTotal;
      proofs.push({ ...evidence, locator: `archive-page-${current}-of-${archiveTotal}` });
      return {
        observations: [],
        links,
        termination: archiveEnd ? 'source-end' : null,
        emptyEvidence: false,
        hydrationMatched: true,
        scopeProven: archiveEnd,
        locationIds: source.servedLocationIds,
        evidenceLocator: proofs.at(-1)!.locator,
      };
    },
  };
}
const day = (o: SourceOccurrence) =>
  o.facts.schedule.show?.localDate ?? o.facts.schedule.doors?.localDate;
export async function collectAstraSource(
  request: { runId: RunId; scope: CollectionScope },
  source: SourceDefinition,
  services: AstraServices,
  limits: { maxRequests?: number; maxDurationMs?: number } = {},
): Promise<SourceOutcome> {
  const startedAt = services.clock();
  const reference = services.referenceTime ?? startedAt,
    isUpcoming = upcomingScope(request.scope, reference);
  const parser = isUpcoming
    ? createUpcomingAstraParser(source, request.runId, reference, request.scope)
    : createAstraParser(source, request.runId, reference, request.scope);
  const diagnostics: SourceOutcome['diagnostics'] = [];
  const previous = services.previousSources?.get(source.id);
  const outcome = await crawlSource(
    {
      ...request,
      source: { ...source, entryUrls: isUpcoming ? [HOME] : [HOME, ARCHIVE], ...limits },
      fixture: {
        adapterVersion: VERSION,
        passed: true,
        reference: 'astra-audit/examples.json + astra-adapter.test.ts',
      },
      ...(previous && request.scope.kind === 'all-published' ? { previous } : {}),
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
              sourceId: source.id,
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
                sourceId: source.id,
                runId: request.runId,
                url: page.url,
                captureHash: page.capture.sha256,
                locator: 'rejected-astra-fields',
                excerpt: null,
              },
            ],
          });
          throw error;
        }
      },
    },
  );
  outcome.diagnostics.push(...diagnostics, ...parser.drops);
  outcome.observations = outcome.observations.filter(
    (o) => day(o) !== undefined && inScope(day(o)!, request.scope),
  );
  for (const o of outcome.observations) {
    const card = parser.cards.get(o.eventUrl)!;
    o.evidence = [
      ...new Map([...o.evidence, ...card.evidence].map((e) => [JSON.stringify(e), e])).values(),
    ];
    o.facts.sourceLabels = [
      ...new Map(
        [
          ...o.facts.sourceLabels,
          ...card.labels.map((value) => ({ field: 'category', value })),
        ].map((l) => [JSON.stringify(l), l]),
      ).values(),
    ].sort((a, b) => a.value.localeCompare(b.value, 'en'));
    o.payloadHash = payload(o);
  }
  const reject = (code: string) => {
    outcome.diagnostics.push({
      code,
      message: code.replaceAll('-', ' '),
      evidence: parser.proofs.slice(-1),
    });
    if (outcome.status !== 'failed') outcome.status = 'partial';
    outcome.scopeComplete = false;
    outcome.scopeEvidence = [];
    for (const p of outcome.partitions) p.complete = false;
  };
  if (!parser.closure()) reject('programme-detail-closure-incomplete');
  if ('claims' in parser && parser.claims.some((c) => c.unresolvedLocation))
    reject('unresolved-relocation-destination');
  if (
    isUpcoming &&
    previous &&
    previous.status === 'success' &&
    previous.adapterVersion === VERSION &&
    JSON.stringify(previous.requestedScope) === JSON.stringify(request.scope)
  ) {
    if (
      previous.observations.length >= 10 &&
      outcome.observations.length < previous.observations.length * 0.7
    )
      reject('upcoming-count-drop-review');
    for (const before of previous.observations) {
      const after = outcome.observations.find(
        (o) => o.identity.occurrenceKey === before.identity.occurrenceKey,
      );
      if (!after) continue;
      const lost =
        before.id !== after.id ||
        before.identity.keyStrength !== after.identity.keyStrength ||
        (before.facts.locationIds.length > 0 && after.facts.locationIds.length === 0) ||
        before.facts.notices.some((n) => !after.facts.notices.some((v) => v.kind === n.kind));
      if (lost) reject('upcoming-required-fact-loss-review');
      outcome.diagnostics.push(...optionalFieldLoss(before, after));
    }
  }
  if (
    !isUpcoming &&
    previous &&
    request.scope.kind === 'date-bounded' &&
    previous.status === 'success' &&
    previous.adapterVersion === VERSION &&
    JSON.stringify(previous.requestedScope) === JSON.stringify(request.scope)
  ) {
    if (
      previous.observations.length >= 10 &&
      outcome.observations.length < previous.observations.length * 0.7
    )
      reject('bounded-count-drop-review');
    for (const before of previous.observations) {
      const after = outcome.observations.find(
        (o) => o.identity.occurrenceKey === before.identity.occurrenceKey,
      );
      if (!after) continue;
      if (before.facts.notices.some((n) => !after.facts.notices.some((v) => v.kind === n.kind)))
        reject('bounded-critical-field-loss-review');
      outcome.diagnostics.push(...optionalFieldLoss(before, after));
    }
  }
  for (const partition of outcome.partitions) {
    partition.recordCount = outcome.observations.length;
    partition.duplicateCount += parser.duplicates;
    if (partition.complete && !outcome.observations.length && request.scope.kind === 'date-bounded')
      partition.emptyEvidence = [...parser.proofs];
  }
  outcome.startedAt = startedAt;
  outcome.finishedAt = services.clock();
  return providerStageSync(
    services.telemetry,
    'validation',
    () => SourceOutcomeSchema.parse(outcome),
    { sourceId: source.id, adapterVersion: VERSION },
  );
}
export const astraAdapter: ProviderAdapter<AstraServices> = {
  definition: astraRegistry.providers[0]!,
  async collect(request, services) {
    const source = await collectAstraSource(request, astraRegistry.sources[0]!, services);
    return providerStageSync(
      services.telemetry,
      'validation',
      () =>
        gateLegacyProviders({
          registry: astraRegistry,
          ...request,
          startedAt: source.startedAt,
          finishedAt: services.clock(),
          sources: [source],
        })[0]!,
    );
  },
};
