import { markSourceIncomplete } from '../../sources/incomplete.js';
import { bindSourceTransport } from '../../sources/bind-transport.js';
import {
  SourceOutcomeSchema,
  type SourceOutcome,
  type SourceDefinition,
  type SourceOccurrence,
  type ProviderAdapter,
  type RunId,
  type CollectionScope,
  type EvidenceRef,
  type Diagnostic,
} from '@raus-in-berlin/events';
import {
  crawlLegacySource as crawlSource,
  type ParsedPageWithNotices as ParsedPage,
} from '../../parsing/notices.js';
import { droppedRow, gateLegacyProviders, optionalFieldLoss } from '../../parsing/event-rows.js';
import { startedDuringDetail } from '../../sources/legacy-detail.js';
import { SourceError, type SourceTransport, type SourceResult } from '../../sources/transport.js';
import { providerStageSync, type ProviderSignals } from '../../observability/signals.js';
import { cassiopeiaRegistry, VERSION } from './definition.js';
import {
  attr,
  cls,
  find,
  one,
  tag,
  clean,
  document,
  official,
  detailURL,
  fail,
  type Node,
} from './html.js';
import {
  parseCard,
  parseDetail,
  listingObservation,
  normalizeClaims,
  hash,
  type Card,
  type Claim,
} from './normalize.js';
export interface CassiopeiaServices {
  transport: Pick<SourceTransport, 'get'>;
  clock: () => string;
  referenceTime?: string;
  signal?: AbortSignal;
  telemetry?: ProviderSignals;
  previousSources?: ReadonlyMap<string, SourceOutcome>;
}
const comparable = (card: Card) => JSON.stringify({ ...card, evidence: [] });
export function createCassiopeiaParser(
  source: SourceDefinition,
  runId: RunId,
  timestamp: string,
  scope: CollectionScope = { kind: 'all-published' },
) {
  const inScope = (date: string | null) =>
    date === null ||
    scope.kind === 'all-published' ||
    ((scope.from === null || date >= scope.from) && (scope.to === null || date <= scope.to));
  const entry = new URL(source.entryUrls[0]!);
  const cards = new Map<string, Card>();
  const claims = new Map<string, Claim>();
  const dropped = new Map<string, string | null>();
  const detailTimes = new Map<string, string>();
  const pageProofs: EvidenceRef[] = [];
  const pageFingerprints = new Set<string>();
  let pageNumber = 0,
    total: number | null = null,
    pageKey: string | null = null,
    terminal = false,
    explicitEmpty = false,
    duplicateCards = 0;
  function navigation(href: string, base: string) {
    const url = official(href, base);
    if (
      url.origin !== entry.origin ||
      url.pathname !== entry.pathname ||
      url.searchParams.size !== 1
    )
      fail('unexpected-pagination-url');
    const [key, value] = [...url.searchParams][0]!;
    if (
      !/^[A-Za-z0-9]+_page$/.test(key) ||
      !/^\d+$/.test(value) ||
      !Number.isSafeInteger(Number(value)) ||
      Number(value) < 1
    )
      fail('invalid-pagination-query');
    if (pageKey !== null && key !== pageKey) fail('changed-pagination-query');
    pageKey = key;
    return { url: url.href, page: Number(value) };
  }
  return {
    get claims() {
      return [...claims.values()];
    },
    get pageProofs() {
      return pageProofs;
    },
    get duplicateCards() {
      return duplicateCards;
    },
    closure() {
      return (
        terminal &&
        claims.size + dropped.size === cards.size &&
        [...cards.keys()].every((url) => claims.has(url) || dropped.has(url))
      );
    },
    conflictingDrops() {
      const known = new Set([...claims.values()].map((c) => c.ticketRef));
      for (const ticketRef of dropped.values()) {
        if (!ticketRef) continue;
        if (known.has(ticketRef)) return true;
        known.add(ticketRef);
      }
      return false;
    },
    started(o: SourceOccurrence) {
      const keys = o.identity.nativePerformanceId ? o.identity.aliases : [o.identity.occurrenceKey];
      return keys.some((key) => {
        const observedAt = detailTimes.get(key);
        return observedAt !== undefined && startedDuringDetail(o, scope, timestamp, observedAt);
      });
    },
    parse(page: SourceResult, observedAt = timestamp): ParsedPage {
      if (page.status !== 200 || !page.contentType?.includes('text/html'))
        fail('non-html-source-response');
      const doc = document(page.body);
      const url = official(page.url);
      const evidence: EvidenceRef = {
        sourceId: source.id,
        runId,
        url: page.url,
        captureHash: page.capture.sha256,
        locator: 'response',
        excerpt: null,
      };
      if (url.pathname.startsWith('/event/')) {
        const canonicalNode = one(
          doc,
          (n) => tag(n, 'link') && attr(n, 'rel') === 'canonical',
          'missing-canonical-url',
        );
        const declared = detailURL(attr(canonicalNode, 'href') ?? '', page.url);
        let card = cards.get(page.url);
        if (!card && declared === page.url) {
          const matches = [...cards.values()].filter((c) => {
            const linked = new URL(c.url);
            return linked.pathname === url.pathname && linked.search === url.search;
          });
          if (matches.length === 1) card = matches[0];
        }
        if (!card) fail('unlinked-detail-response');
        if (claims.has(card!.url) || dropped.has(card!.url)) fail('repeated-detail-response');
        const warnings: Diagnostic[] = [];
        const claim = parseDetail(
          doc,
          page.url,
          card!,
          source,
          { ...evidence, locator: 'event-fields' },
          timestamp,
          warnings,
        );
        if ('reason' in claim) {
          if (claim.unresolvedLocation) fail('unresolved-event-location');
          dropped.set(card!.url, claim.ticketRef);
          if (inScope(card!.date))
            warnings.push(
              droppedRow(claim.reason, evidence, 1),
              ...claim.notices.map((n) => ({
                code: 'dropped-row-status-notice',
                message: n.text,
                evidence: n.evidence,
              })),
            );
          return {
            observations: [],
            links: [],
            termination: 'source-end',
            emptyEvidence: false,
            hydrationMatched: true,
            scopeProven: true,
            locationIds: source.servedLocationIds,
            evidenceLocator: 'verified-detail-' + claim.reason,
            warnings,
          };
        }
        claims.set(card!.url, claim);
        if (claim.detailConfirmsStart)
          detailTimes.set(claim.observation.identity.occurrenceKey, observedAt);
        return {
          observations: [claim.observation],
          links: [],
          termination: 'source-end',
          emptyEvidence: false,
          hydrationMatched: true,
          scopeProven: true,
          locationIds: claim.observation.facts.locationIds,
          evidenceLocator: 'event-fields',
          warnings,
        };
      }
      if (url.origin !== entry.origin || url.pathname !== entry.pathname)
        fail('unexpected-programme-response');
      const current = url.search ? navigation(page.url, page.url).page : 1;
      if (current !== pageNumber + 1) fail('nonsequential-programme-page');
      const collection = one(
        doc,
        (n) => cls(n, 'event-list-wrapper') && cls(n, 'w-dyn-list'),
        'missing-programme-collection',
      );
      const items = find(collection, (n) => cls(n, 'event-item'));
      const nextNodes = find(collection, (n) => tag(n, 'a') && cls(n, 'w-pagination-next'));
      const previousNodes = find(collection, (n) => tag(n, 'a') && cls(n, 'w-pagination-previous'));
      if (nextNodes.length > 1 || previousNodes.length > 1) fail('ambiguous-pagination-links');
      const next = nextNodes[0] ? navigation(attr(nextNodes[0], 'href') ?? '', page.url) : null;
      const previous = previousNodes[0]
        ? navigation(attr(previousNodes[0], 'href') ?? '', page.url)
        : null;
      const emptyNodes = find(collection, (n) => cls(n, 'w-dyn-empty') && cls(n, 'empty-state'));
      const empty = emptyNodes.length === 1 && /keine Veranstaltungen/i.test(clean(emptyNodes[0]!));
      if (!items.length) {
        if (current !== 1 || next || previous || !empty) fail('unproven-empty-programme');
        terminal = true;
        explicitEmpty = true;
        pageNumber = current;
        pageProofs.push({ ...evidence, locator: 'explicit-empty-event-collection' });
        return {
          observations: [],
          links: [],
          termination: 'explicit-empty',
          emptyEvidence: true,
          hydrationMatched: true,
          scopeProven: true,
          locationIds: source.servedLocationIds,
          evidenceLocator: 'explicit-empty-event-collection',
        };
      }
      if (emptyNodes.length) fail('contradictory-empty-programme');
      const count = one(collection, (n) => cls(n, 'w-page-count'), 'missing-page-count');
      const label = /^Page (\d+) of (\d+)$/.exec(attr(count, 'aria-label') ?? '');
      const visual = /^(\d+)\s*\/\s*(\d+)$/.exec(clean(count));
      if (
        !label ||
        !visual ||
        Number(label[1]) !== current ||
        label[1] !== visual[1] ||
        label[2] !== visual[2] ||
        Number(label[2]) < current
      )
        fail('pagination-label-mismatch');
      if (total !== null && total !== Number(label![2])) fail('changed-page-total');
      total = Number(label![2]);
      if (
        current < total !== Boolean(next) ||
        (next && next.page !== current + 1) ||
        (current === 1 ? previous !== null : previous?.page !== current - 1)
      )
        fail('inconsistent-pagination-links');
      const pageEvidence = { ...evidence, locator: `programme-page-${current}-of-${total}` },
        warnings: Diagnostic[] = [];
      const parsed = items.map((n) => parseCard(n, pageEvidence, warnings));
      const fingerprint = hash(
        JSON.stringify(parsed.map((c) => [c.url, c.title, c.date, c.show, c.doors])),
      );
      if (pageFingerprints.has(fingerprint)) fail('repeated-card-page');
      pageFingerprints.add(fingerprint);
      const links: ParsedPage['links'] = next ? [{ url: next.url, kind: 'page' }] : [],
        observations: SourceOccurrence[] = [];
      for (const [index, card] of parsed.entries()) {
        if (!card.url) {
          if (!inScope(card.date)) continue;
          const ref = { ...pageEvidence, locator: `row:${index + 1}` };
          const observation = listingObservation({ ...card, evidence: [ref] }, source, timestamp);
          if (!observation) {
            const drop = droppedRow(card.title ? 'missing-date' : 'missing-title', ref, index + 1);
            warnings.push(
              drop,
              ...card.flags.map((message) => ({
                code: 'dropped-row-status-notice',
                message,
                evidence: drop.evidence,
              })),
            );
            continue;
          }
          const key = observation.identity.occurrenceKey;
          if (claims.has(key)) fail('duplicate-listing-only-performance');
          cards.set(key, card);
          claims.set(key, {
            observation,
            canonical: observation.eventUrl,
            date: card.date!,
            show: card.show,
            doors: card.doors,
            venue: '',
            ticketRef: null,
            paragraphs: [],
            outward: false,
          });
          observations.push(observation);
          warnings.push({
            code: 'programme-url-fallback',
            message: 'No own event link; using the official programme',
            evidence: [ref],
          });
          continue;
        }
        const before = cards.get(card.url);
        if (before) {
          if (comparable(before) !== comparable(card)) fail('contradictory-listing-card');
          before.evidence.push(pageEvidence);
          duplicateCards++;
        } else {
          cards.set(card.url, card);
          links.push({ url: card.url, kind: 'page' });
        }
      }
      pageNumber = current;
      terminal = next === null;
      pageProofs.push(pageEvidence);
      return {
        observations,
        links,
        termination: terminal ? 'source-end' : null,
        emptyEvidence:
          terminal &&
          scope.kind === 'date-bounded' &&
          ![...cards.values()].some((card) => inScope(card.date)),
        hydrationMatched: true,
        scopeProven: terminal,
        locationIds: source.servedLocationIds,
        evidenceLocator: pageEvidence.locator,
        warnings,
      };
    },
    get explicitEmpty() {
      return explicitEmpty;
    },
  };
}
const issue = (code: string, evidence: EvidenceRef[] = []): Diagnostic => ({
  code,
  message: code.replaceAll('-', ' '),
  evidence,
});
function urls(observation: SourceOccurrence) {
  return new Set(
    [observation.eventUrl, observation.detailUrl, ...observation.evidence.map((e) => e.url)].filter(
      (v): v is string => v !== null && new URL(v).pathname.startsWith('/event/'),
    ),
  );
}
function day(observation: SourceOccurrence) {
  return (
    observation.facts.schedule.show?.localDate ??
    observation.facts.notices.find((n) => n.priorSchedule?.show)?.priorSchedule?.show?.localDate
  );
}
function finalRegression(previous: SourceOutcome, outcome: SourceOutcome): EvidenceRef[] {
  const evidence: EvidenceRef[] = [];
  for (const before of previous.observations) {
    const references = urls(before);
    const after = outcome.observations.find(
      (o) => day(o) === day(before) && [...urls(o)].some((u) => references.has(u)),
    );
    if (!after) continue;
    if (before.facts.notices.some((n) => !after.facts.notices.some((a) => a.kind === n.kind)))
      evidence.push(...after.evidence.slice(0, 1));
    outcome.diagnostics.push(...optionalFieldLoss(before, after));
  }
  return evidence;
}
export async function collectCassiopeiaSource(
  request: { runId: RunId; scope: CollectionScope },
  source: SourceDefinition,
  services: CassiopeiaServices,
  limits: { maxRequests?: number; maxDurationMs?: number } = {},
): Promise<SourceOutcome> {
  const startedAt = services.clock();
  const parser = createCassiopeiaParser(
    source,
    request.runId,
    services.referenceTime ?? startedAt,
    request.scope,
  );
  const diagnostics: Diagnostic[] = [];
  const previous = services.previousSources?.get(source.id);
  const outcome = await crawlSource(
    {
      ...request,
      source: { ...source, ...limits },
      fixture: {
        adapterVersion: VERSION,
        passed: true,
        reference: 'cassiopeia-audit/manifest.json + cassiopeia-adapter.test.ts',
      },
      ...(previous ? { previous } : {}),
    },
    {
      now: () => Date.parse(services.clock()),
      transport: bindSourceTransport(services.transport, { signal: services.signal }),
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
          diagnostics.push(
            issue(code, [
              {
                sourceId: source.id,
                runId: request.runId,
                url: page.url,
                captureHash: page.capture.sha256,
                locator: 'rejected-source-fields',
                excerpt: null,
              },
            ]),
          );
          throw error;
        }
      },
    },
  );
  outcome.diagnostics.push(...diagnostics);
  const normalized = normalizeClaims(parser.claims);
  outcome.observations = normalized.observations.filter((o) => {
    if (parser.started(o)) return false;
    const date = day(o);
    return (
      request.scope.kind === 'all-published' ||
      (date !== undefined &&
        (request.scope.from === null || date >= request.scope.from) &&
        (request.scope.to === null || date <= request.scope.to))
    );
  });
  for (const o of outcome.observations)
    o.evidence = [
      ...new Map([...o.evidence, ...parser.pageProofs].map((e) => [JSON.stringify(e), e])).values(),
    ];
  for (const partition of outcome.partitions) {
    partition.recordCount = outcome.observations.length;
    if (partition.complete && !outcome.observations.length && request.scope.kind === 'date-bounded')
      partition.emptyEvidence = [...parser.pageProofs];
    partition.duplicateCount += normalized.duplicates + parser.duplicateCards;
  }
  if (!parser.closure()) {
    outcome.diagnostics.push(issue('detail-closure-incomplete', parser.pageProofs.slice(-1)));
    markSourceIncomplete(outcome);
  }
  if (parser.conflictingDrops()) {
    outcome.diagnostics.push(
      issue('conflicting-dropped-ticket-claim', parser.pageProofs.slice(-1)),
    );
    markSourceIncomplete(outcome);
  }
  if (normalized.conflicts.length) {
    outcome.diagnostics.push(
      issue(
        'conflicting-performance-ticket-claim',
        normalized.conflicts.flatMap((group) =>
          group.flatMap((c) => c.observation.evidence.slice(0, 1)),
        ),
      ),
    );
    markSourceIncomplete(outcome);
  }
  if (parser.claims.some((c) => c.outward || !c.observation.facts.locationIds.length)) {
    outcome.diagnostics.push(
      issue(
        'unresolved-event-location',
        parser.claims
          .filter((c) => c.outward || !c.observation.facts.locationIds.length)
          .flatMap((c) => c.observation.evidence.slice(-1)),
      ),
    );
    markSourceIncomplete(outcome);
  }
  if (
    previous &&
    previous.status === 'success' &&
    previous.adapterVersion === VERSION &&
    JSON.stringify(previous.requestedScope) === JSON.stringify(request.scope)
  ) {
    if (
      previous.observations.length >= 10 &&
      outcome.observations.length < previous.observations.length * 0.7
    ) {
      outcome.diagnostics.push(issue('normalized-count-drop-review', parser.pageProofs.slice(-1)));
      markSourceIncomplete(outcome);
    }
    const lost = finalRegression(previous, outcome);
    if (lost.length) {
      outcome.diagnostics.push(issue('normalized-critical-field-loss-review', lost));
      markSourceIncomplete(outcome);
    }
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
export const cassiopeiaAdapter: ProviderAdapter<CassiopeiaServices> = {
  definition: cassiopeiaRegistry.providers[0]!,
  async collect(request, services) {
    const sources: SourceOutcome[] = [];
    for (const source of cassiopeiaRegistry.sources)
      sources.push(await collectCassiopeiaSource(request, source, services));
    return providerStageSync(
      services.telemetry,
      'validation',
      () =>
        gateLegacyProviders({
          registry: cassiopeiaRegistry,
          ...request,
          startedAt: sources[0]!.startedAt,
          finishedAt: services.clock(),
          sources,
        })[0]!,
    );
  },
};
