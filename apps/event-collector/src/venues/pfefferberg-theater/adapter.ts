import { markSourceIncomplete } from '../../sources/incomplete.js';
import { bindSourceTransport } from '../../sources/bind-transport.js';
import {
  SourceOutcomeSchema,
  type SourceDefinition,
  type SourceOutcome,
  type SourceOccurrence,
  type EvidenceRef,
  type Diagnostic,
  type CollectionScope,
  type RunId,
  type ProviderAdapter,
} from '@raus-in-berlin/events';
import {
  crawlLegacySource as crawlSource,
  type ParsedPageWithNotices as ParsedPage,
} from '../../parsing/notices.js';
import {
  droppedRow,
  gateLegacyProviders,
  optionalFieldLoss,
  type RowDropReason,
} from '../../parsing/event-rows.js';
import { SourceError, type SourceResult, type SourceTransport } from '../../sources/transport.js';
import { providerStageSync, type ProviderSignals } from '../../observability/signals.js';
import { pfefferbergRegistry, VERSION, calendars } from './definition.js';
import { document, attr, tag, cls, nodes, clean, hidden, official, fail } from './html.js';
import {
  parseCard,
  parseDetail,
  listingObservation,
  retiredSelectedSlot,
  calendarFor,
  titleText,
  type Card,
} from './normalize.js';
export interface PfefferbergServices {
  transport: Pick<SourceTransport, 'get'>;
  clock: () => string;
  referenceTime?: string;
  signal?: AbortSignal;
  previousSources?: ReadonlyMap<string, SourceOutcome>;
  telemetry?: ProviderSignals;
}
const issue = (code: string, evidence: EvidenceRef[] = []): Diagnostic => ({
  code,
  message: code.replaceAll('-', ' '),
  evidence,
});
const comparable = (card: Card) => JSON.stringify({ ...card, evidence: [] });
// These failures invalidate one selected row, not the listing or response provenance.
const unusableDetailFields: Readonly<Partial<Record<string, RowDropReason>>> = {
  'missing-detail-layout': 'missing-title',
  'missing-visible-title': 'missing-title',
  'listing-detail-title-mismatch': 'missing-title',
  'jsonld-title-mismatch': 'missing-title',
  'missing-production-canonical': 'missing-event-url',
  'ambiguous-jsonld-block': 'missing-date',
  'ambiguous-selected-detail-date': 'missing-date',
  'invalid-selected-detail-date': 'missing-date',
  'listing-detail-date-mismatch': 'missing-date',
  'jsonld-selected-date-mismatch': 'missing-date',
  'jsonld-berlin-offset-mismatch': 'missing-date',
};
export function createPfefferbergParser(
  source: SourceDefinition,
  runId: RunId,
  timestamp: string,
  scope: CollectionScope = { kind: 'all-published' },
) {
  const entry = new URL(source.entryUrls[0]!);
  const cards = new Map<string, Card>();
  const occurrences = new Map<string, string>();
  const observations = new Map<string, SourceOccurrence>();
  const diagnostics: Diagnostic[] = [];
  const evidence: EvidenceRef[] = [];
  const outside = new Set<string>(),
    retired = new Set<string>(),
    dropped = new Set<string>();
  let listed = false,
    duplicates = 0,
    unresolved = false;
  const upcoming =
    scope.kind === 'date-bounded' &&
    scope.from !== null &&
    scope.from >=
      new Intl.DateTimeFormat('sv-SE', {
        timeZone: 'Europe/Berlin',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date(timestamp));
  const selected = (card: Card) =>
    card.date === null ||
    scope.kind === 'all-published' ||
    ((scope.from === null || card.date >= scope.from) &&
      (scope.to === null || card.date <= scope.to));
  return {
    get claims() {
      return [...cards.values()].map((c) => ({ id: c.id, evidence: c.evidence }));
    },
    get observations() {
      return [...observations.values()];
    },
    get diagnostics() {
      return diagnostics;
    },
    get evidence() {
      return evidence;
    },
    get duplicateCount() {
      return duplicates;
    },
    get unresolved() {
      return unresolved;
    },
    get discoveredCount() {
      return cards.size;
    },
    closure() {
      return (
        listed && observations.size + outside.size + retired.size + dropped.size === cards.size
      );
    },
    parse(response: SourceResult, observedAt = timestamp): ParsedPage {
      if (response.status !== 200 || !response.contentType?.includes('text/html'))
        fail('non-html-source-response');
      const raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(response.body);
      if (!/<\/html>\s*$/i.test(raw) || !/<\/body>/i.test(raw) || !/<\/main>/i.test(raw))
        fail('truncated-source-document');
      const doc = document(response.body);
      const url = official(response.url, entry.href);
      const ref: EvidenceRef = {
        sourceId: source.id,
        runId,
        url: response.url,
        captureHash: response.capture.sha256,
        locator: 'response',
        excerpt: null,
      };
      if (url.pathname === entry.pathname) {
        if (url.search || listed) fail('filtered-or-repeated-calendar');
        const menus = nodes(
          doc,
          (n) =>
            tag(n, 'li') &&
            cls(n, 'has-dropdown') &&
            nodes(n, (a) => tag(a, 'a') && clean(a) === 'Spielplan').length > 0,
        );
        if (!menus.length) fail('missing-programme-navigation');
        const expectedRoutes = calendars.map((c) => '/' + c.path).sort();
        for (const menu of menus) {
          const links = nodes(menu, (n) => tag(n, 'a') && attr(n, 'href') !== undefined);
          const routes = links
            .map((n) => {
              const target = official(attr(n, 'href')!, entry.href);
              if (target.search) fail('filtered-programme-navigation');
              return target.pathname;
            })
            .sort();
          if (JSON.stringify(routes) !== JSON.stringify(expectedRoutes))
            fail('programme-navigation-changed');
        }
        const mains = nodes(doc, (n) => tag(n, 'main'));
        if (mains.length !== 1) fail('missing-calendar-main');
        const main = mains[0]!;
        const headers = nodes(main, (n) => tag(n, 'h4'));
        if (!headers.some((n) => clean(n) === calendarFor(source).heading))
          fail('calendar-heading-mismatch');
        const containers = nodes(main, (n) => cls(n, 'content-calendar'));
        if (containers.length !== 1) fail('missing-calendar-structure');
        if (
          nodes(
            main,
            (n) =>
              tag(n, 'a') && (/\bnext\b/i.test(attr(n, 'rel') ?? '') || cls(n, 'pagination-next')),
          ).length
        )
          fail('unreviewed-calendar-pagination');
        const months = nodes(containers[0]!, (n) => cls(n, 'month-switch'));
        if (!months.length) fail('missing-month-navigation');
        const monthIDs = new Set<string>();
        for (const month of months) {
          const id = attr(month, 'id') ?? '';
          const m = /^month-switch-(\d{4})-([1-9]|1[0-2])$/.exec(id);
          if (!m || monthIDs.has(id)) fail('invalid-month-identity');
          monthIDs.add(id);
        }
        const ordered = [...monthIDs].map((id) => {
          const [, year, month] = /^month-switch-(\d{4})-(\d+)$/.exec(id)!;
          return Number(year) * 12 + Number(month);
        });
        if (ordered.some((v, i) => i > 0 && v !== ordered[i - 1]! + 1))
          fail('noncontiguous-month-navigation');
        for (const month of months) {
          const triggers = nodes(month, (n) => cls(n, 'month-trigger'));
          if (!triggers.length) fail('missing-month-trigger');
          for (const trigger of triggers) {
            if (attr(trigger, 'href') !== undefined) fail('remote-month-navigation-unreviewed');
            const year = attr(trigger, 'data-year'),
              m = attr(trigger, 'data-month');
            if (
              !/^\d{4}$/.test(year ?? '') ||
              !/^([1-9]|1[0-2])$/.test(m ?? '') ||
              !monthIDs.has(`month-switch-${year}-${m}`)
            )
              fail('undiscovered-month-target');
          }
        }
        const rawCards = nodes(main, (n) => cls(n, 'event') && attr(n, 'id') !== undefined, true);
        if (!rawCards.length) fail('unproven-empty-calendar');
        if (rawCards.some(hidden)) fail('hidden-calendar-claim');
        const options = new Map<string, string>();
        for (const option of nodes(
          main,
          (n) => tag(n, 'option') && attr(n, 'value') !== undefined,
        )) {
          const value = attr(option, 'value')!;
          const label = clean(option);
          if (value && options.has(value) && options.get(value) !== label)
            fail('conflicting-source-label');
          if (value) options.set(value, label);
        }
        const links: ParsedPage['links'] = [],
          warnings: Diagnostic[] = [],
          fallbacks: SourceOccurrence[] = [];
        const pageRef = { ...ref, locator: 'entire-unfiltered-calendar-card-DOM' };
        for (const [index, node] of rawCards.entries()) {
          const card = parseCard(node, source, pageRef, options, warnings),
            key = card.url ?? card.id;
          const old = cards.get(key);
          if (old) {
            if (comparable(old) !== comparable(card)) fail('conflicting-repeated-card');
            old.evidence.push(pageRef);
            duplicates++;
            continue;
          }
          if (occurrences.has(card.id)) fail('conflicting-native-occurrence-claim');
          cards.set(key, card);
          occurrences.set(card.id, key);
          if (!selected(card)) {
            outside.add(key);
            continue;
          }
          if (card.url) {
            // Still required for closure, but retirement or a typed row drop need not emit an event.
            links.push({ url: card.url, kind: 'page' });
            continue;
          }
          const found = listingObservation(card, source, timestamp);
          if (found) {
            observations.set(key, found);
            fallbacks.push(found);
            warnings.push({
              code: 'programme-url-fallback',
              message: 'No own event link; using the official programme',
              evidence: card.evidence,
            });
          } else {
            dropped.add(key);
            const drop = droppedRow(
              titleText(card.title) ? 'missing-date' : 'missing-title',
              pageRef,
              index + 1,
            );
            warnings.push(
              drop,
              ...[...card.title.matchAll(/\+{3}\s*(?:Abgesagt|Ausverkauft)\s*\+{3}/gi)].map(
                ([message]) => ({
                  code: 'dropped-row-status-notice',
                  message,
                  evidence: drop.evidence,
                }),
              ),
            );
          }
        }
        const known = new Set(cards.keys());
        for (const anchor of nodes(
          main,
          (n) => tag(n, 'a') && (attr(n, 'href') ?? '').includes('eventdate_id='),
        )) {
          if (!known.has(official(attr(anchor, 'href')!, entry.href).href))
            fail('unrepresented-occurrence-link');
        }
        listed = true;
        evidence.push(pageRef);
        return {
          observations: fallbacks,
          links,
          termination: 'source-end',
          emptyEvidence: scope.kind === 'date-bounded' && outside.size === cards.size,
          hydrationMatched: true,
          scopeProven: true,
          locationIds: [calendarFor(source).location],
          evidenceLocator: pageRef.locator,
          warnings,
        };
      }
      const card = cards.get(response.url);
      if (!listed || !card) fail('unlinked-detail-response');
      if (
        observations.has(response.url) ||
        retired.has(response.url) ||
        outside.has(response.url) ||
        dropped.has(response.url)
      )
        fail('repeated-or-unrequired-detail-response');
      const noRow = (
        locator: string,
        emptyEvidence: boolean,
        warnings?: Diagnostic[],
      ): ParsedPage => ({
        observations: [],
        links: [],
        termination: 'source-end',
        emptyEvidence,
        hydrationMatched: true,
        scopeProven: true,
        locationIds: [calendarFor(source).location],
        evidenceLocator: locator,
        ...(warnings && { warnings }),
      });
      const retire = (context: string) => {
        retired.add(response.url);
        const locator = `retired-past-native-slot:eventdate_id=${card!.id};${context}`;
        const proof = { ...ref, locator };
        evidence.push(proof);
        diagnostics.push(issue('past-selected-slot-retired', [proof]));
        return noRow(
          locator,
          observations.size === 0 && outside.size + retired.size === cards.size,
        );
      };
      let value: ReturnType<typeof parseDetail>;
      try {
        if (upcoming && retiredSelectedSlot(doc, response.url, card!, source, observedAt))
          return retire('responsive-no-current-dates');
        value = parseDetail(
          doc,
          response.url,
          card!,
          source,
          { ...ref, locator: 'selected-occurrence-fields' },
          timestamp,
        );
      } catch (error) {
        if (!(error instanceof SourceError) || error.code !== 'policy') throw error;
        const reason = unusableDetailFields[error.message];
        if (!reason) throw error;
        dropped.add(response.url);
        const rejected = { ...ref, locator: `eventdate_id=${card!.id};${error.message}` };
        return noRow(rejected.locator, false, [
          droppedRow(reason, rejected, 1),
          issue(error.message, [rejected]),
          ...[...card!.title.matchAll(/\+{3}\s*(?:Abgesagt|Ausverkauft)\s*\+{3}/gi)].map(
            ([message]) => ({
              code: 'dropped-row-status-notice',
              message,
              evidence: card!.evidence,
            }),
          ),
        ]);
      }
      if (!('droppedNotices' in value)) {
        const { schedule, notices } = value.observation.facts;
        const instant = schedule.show?.instant;
        if (
          upcoming &&
          value.detailConfirmsStart &&
          instant &&
          Date.parse(instant) >= Date.parse(timestamp) &&
          Date.parse(instant) <= Date.parse(observedAt) &&
          !value.unresolved &&
          notices.length === 0
        )
          return retire('verified-start-during-crawl');
      }
      diagnostics.push(...value.diagnostics);
      unresolved ||= value.unresolved;
      if ('droppedNotices' in value) {
        dropped.add(response.url);
        return noRow('verified-selected-detail-' + value.reason, false, [
          ...value.warnings,
          droppedRow(value.reason, ref, 1),
          ...value.droppedNotices.map((n) => ({
            code: 'dropped-row-status-notice',
            message: n.text,
            evidence: n.evidence,
          })),
        ]);
      }
      observations.set(response.url, value.observation);
      return {
        observations: [value.observation],
        links: [],
        termination: 'source-end',
        emptyEvidence: false,
        hydrationMatched: true,
        scopeProven: true,
        locationIds: value.observation.facts.locationIds,
        evidenceLocator: 'selected-occurrence-fields',
        warnings: value.warnings,
      };
    },
  };
}
async function collectSource(
  request: { runId: RunId; scope: CollectionScope },
  source: SourceDefinition,
  services: PfefferbergServices,
  limits: { maxRequests?: number; maxDurationMs?: number } = {},
): Promise<{ outcome: SourceOutcome; claims: { id: string; evidence: EvidenceRef[] }[] }> {
  const startedAt = services.clock();
  const parser = createPfefferbergParser(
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
        reference: 'pfefferberg-audit/manifest.json + pfefferberg-adapter.test.ts',
      },
      ...(previous && request.scope.kind === 'all-published' ? { previous } : {}),
    },
    {
      now: () => Date.parse(services.clock()),
      transport: bindSourceTransport(services.transport, { signal: services.signal }),
      parse: (response) => {
        try {
          return providerStageSync(
            services.telemetry,
            'extraction',
            () => parser.parse(response, services.clock()),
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
                url: response.url,
                captureHash: response.capture.sha256,
                locator: 'rejected-fields',
                excerpt: null,
              },
            ]),
          );
          throw error;
        }
      },
    },
  );
  outcome.diagnostics.push(...diagnostics, ...parser.diagnostics);
  outcome.observations = parser.observations.filter((o) => {
    const date = o.facts.schedule.show!.localDate;
    return (
      request.scope.kind === 'all-published' ||
      ((request.scope.from === null || date >= request.scope.from) &&
        (request.scope.to === null || date <= request.scope.to))
    );
  });
  for (const p of outcome.partitions) {
    p.recordCount = outcome.observations.length;
    p.duplicateCount += parser.duplicateCount;
    if (p.complete && !p.recordCount && request.scope.kind === 'date-bounded')
      p.emptyEvidence = [...parser.evidence];
  }
  if (!parser.closure()) {
    outcome.diagnostics.push(issue('detail-closure-incomplete', parser.evidence));
    markSourceIncomplete(outcome);
  }
  if (parser.unresolved) {
    outcome.diagnostics.push(issue('unresolved-detail-location-or-status', parser.evidence));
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
      outcome.diagnostics.push(issue('normalized-count-drop-review', parser.evidence));
      markSourceIncomplete(outcome);
    }
    for (const before of previous.observations) {
      const after = outcome.observations.find(
        (o) => o.identity.nativePerformanceId === before.identity.nativePerformanceId,
      );
      if (!after) continue;
      if (before.facts.notices.some((n) => !after.facts.notices.some((a) => a.kind === n.kind))) {
        outcome.diagnostics.push(issue('normalized-critical-field-loss-review', after.evidence));
        markSourceIncomplete(outcome);
      }
      outcome.diagnostics.push(...optionalFieldLoss(before, after));
    }
  }
  outcome.startedAt = startedAt;
  outcome.finishedAt = services.clock();
  return {
    outcome: providerStageSync(
      services.telemetry,
      'validation',
      () => SourceOutcomeSchema.parse(outcome),
      { sourceId: source.id, adapterVersion: VERSION },
    ),
    claims: parser.claims,
  };
}
export async function collectPfefferbergSource(
  request: { runId: RunId; scope: CollectionScope },
  source: SourceDefinition,
  services: PfefferbergServices,
  limits: { maxRequests?: number; maxDurationMs?: number } = {},
): Promise<SourceOutcome> {
  return (await collectSource(request, source, services, limits)).outcome;
}
export const pfefferbergAdapter: ProviderAdapter<PfefferbergServices> = {
  definition: pfefferbergRegistry.providers[0]!,
  async collect(request, services) {
    const sources: SourceOutcome[] = [];
    const claimed = new Map<string, { sourceId: string; evidence: EvidenceRef[] }>();
    let conflicts = false;
    const conflictEvidence: EvidenceRef[] = [];
    for (const source of pfefferbergRegistry.sources) {
      const value = await collectSource(request, source, services);
      sources.push(value.outcome);
      for (const claim of value.claims) {
        const before = claimed.get(claim.id);
        if (before && before.sourceId !== source.id) {
          conflicts = true;
          conflictEvidence.push(...before.evidence, ...claim.evidence);
          value.outcome.diagnostics.push(
            issue('cross-calendar-native-occurrence-conflict', claim.evidence),
          );
          markSourceIncomplete(value.outcome);
        } else claimed.set(claim.id, { sourceId: source.id, evidence: claim.evidence });
      }
    }
    const result = providerStageSync(
      services.telemetry,
      'validation',
      () =>
        gateLegacyProviders({
          registry: pfefferbergRegistry,
          ...request,
          startedAt: sources[0]!.startedAt,
          finishedAt: services.clock(),
          sources,
        })[0]!,
    );
    if (conflicts)
      result.reasons.push(issue('cross-calendar-native-occurrence-conflict', conflictEvidence));
    return result;
  },
};
