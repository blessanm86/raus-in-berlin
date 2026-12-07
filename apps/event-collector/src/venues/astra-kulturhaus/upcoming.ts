import {
  LocalDateSchema,
  SourceOccurrenceSchema,
  type CollectionScope,
  type SourceDefinition,
  type RunId,
  type EvidenceRef,
  type SourceOccurrence,
} from '@raus-in-berlin/events';
import type { ParsedPage, DiscoveryLink } from '../../sources/coverage.js';
import type { SourceResult } from '../../sources/transport.js';
import { droppedRow } from '../../parsing/event-rows.js';
import { startedDuringDetail } from '../../sources/legacy-detail.js';
import { HOME, BUILDING } from './definition.js';
import { document, one, nodes, cls, tag, attr, clean, official, civilTime, fail } from './html.js';
import {
  parseCard,
  compatible,
  readRequiredDetail,
  hash,
  payload,
  type Card,
} from './normalize.js';
import { changes, type OwnAnnouncement } from './changes.js';
export const berlinDay = (timestamp: string) =>
  new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(timestamp));
export const upcomingScope = (scope: CollectionScope, timestamp: string) =>
  scope.kind === 'date-bounded' && scope.from !== null && scope.from >= berlinDay(timestamp);
const inScope = (date: string, scope: CollectionScope) =>
  scope.kind === 'all-published' ||
  ((scope.from === null || date >= scope.from) && (scope.to === null || date <= scope.to));
function selector(input: string, scope: CollectionScope) {
  const u = official(input),
    keys = [...u.searchParams.keys()].sort();
  if (u.pathname !== '/') fail('unexpected-upcoming-selector');
  if (
    keys.join(',') === 'month,year' &&
    u.searchParams.getAll('month').length === 1 &&
    u.searchParams.getAll('year').length === 1 &&
    /^(?:[1-9]|1[0-2])$/.test(u.searchParams.get('month')!) &&
    /^\d{4}$/.test(u.searchParams.get('year')!)
  ) {
    const start = `${u.searchParams.get('year')}-${u.searchParams.get('month')!.padStart(2, '0')}-01`,
      next = new Date(start + 'T00:00:00Z');
    next.setUTCMonth(next.getUTCMonth() + 1);
    const end = new Date(next.getTime() - 86400000).toISOString().slice(0, 10);
    return {
      url: u.href,
      relevant:
        scope.kind === 'all-published' ||
        ((scope.from === null || end >= scope.from) && (scope.to === null || start <= scope.to)),
      tail: false,
    };
  }
  if (
    keys.join(',') === 'coming' &&
    u.searchParams.getAll('coming').length === 1 &&
    LocalDateSchema.safeParse(u.searchParams.get('coming')).success
  )
    return {
      url: u.href,
      relevant:
        scope.kind === 'all-published' ||
        scope.to === null ||
        u.searchParams.get('coming')! <= scope.to,
      tail: true,
    };
  return fail('invalid-upcoming-selector');
}
/** Listing fidelity: optional prose/tickets are not fetched or asserted absent. */
export function listingObservation(
  card: Card,
  source: SourceDefinition,
  evidence: EvidenceRef,
  timestamp: string,
  announcement?: OwnAnnouncement,
) {
  if (card.date === null) fail('missing-required-listing-date');
  const date = card.date!,
    rawDate = card.rawDateText ?? date,
    schedule = {
      show: civilTime(date, card.show, card.rawShowText ?? card.show ?? rawDate),
      doors: card.doors ? civilTime(date, card.doors, card.rawDoorsText ?? card.doors) : null,
      end: null,
      rawDateText: rawDate,
    },
    change = changes(card, date, schedule, evidence, announcement);
  const facts: SourceOccurrence['facts'] = {
    kind: change.kind,
    title: card.title,
    description: card.subtitle || null,
    schedule: change.oldSlot
      ? { show: civilTime(date, null, rawDate), doors: null, end: null, rawDateText: rawDate }
      : schedule,
    locationIds: change.locationIds,
    lifecycle: change.lifecycle,
    availability: change.availability,
    sourceLabels: [...new Set(card.labels)].sort().map((value) => ({ field: 'category', value })),
    notices: change.notices,
  };
  const observation = SourceOccurrenceSchema.parse({
    schemaVersion: 1,
    id: `observation:astra-${hash(source.id + card.url)}`,
    identity: {
      sourceId: source.id,
      occurrenceKey: card.url,
      keyStrength: 'occurrence_url',
      nativePerformanceId: null,
      productionId: null,
      aliases: [],
    },
    eventUrl: card.url,
    detailUrl: card.url,
    ticketUrls: [],
    facts,
    evidence: card.evidence,
    payloadHash: '0'.repeat(64),
    firstSeenAt: timestamp,
    lastSeenAt: timestamp,
    lastConfirmedAt: null,
    lastConfirmedRunId: null,
  });
  observation.payloadHash = payload(observation);
  return { observation, change };
}
export interface RequiredDetailTrigger {
  url: string;
  reasons: string[];
  state: 'required' | 'resolved-in-scope' | 'resolved-outside-scope' | 'dropped-required-field';
  publishedDate: string | null;
}
/** Upcoming discovery closure is the actual listing graph plus only required fact resolutions. */
export function createUpcomingAstraParser(
  source: SourceDefinition,
  runId: RunId,
  timestamp: string,
  scope: CollectionScope,
) {
  const cards = new Map<string, Card>(),
    emitted = new Map<string, SourceOccurrence>(),
    required = new Map<string, RequiredDetailTrigger>(),
    visited = new Set<string>(),
    selectors = new Set<string>(),
    proofs: EvidenceRef[] = [];
  let home = false,
    duplicates = 0;
  const listed = new Map<string, { evidence: EvidenceRef; index: number }>();
  const listingsComplete = () => home && [...selectors].every((u) => visited.has(u));
  const closure = () =>
    listingsComplete() && [...required.values()].every((t) => t.state !== 'required');
  const result = (
    observations: SourceOccurrence[],
    links: DiscoveryLink[],
    evidence: EvidenceRef,
  ): ParsedPage => ({
    observations,
    links,
    termination: listingsComplete() || evidence.url !== HOME ? 'source-end' : null,
    emptyEvidence: closure() && emitted.size === 0,
    hydrationMatched: true,
    scopeProven: listingsComplete() || evidence.url !== HOME,
    locationIds: source.servedLocationIds,
    evidenceLocator: evidence.locator,
  });
  return {
    get cards() {
      return cards;
    },
    get duplicates() {
      return duplicates;
    },
    get proofs() {
      return proofs;
    },
    get detailTriggers() {
      return [...required.values()];
    },
    closure,
    get drops() {
      return listingsComplete()
        ? [...listed].flatMap(([url, { evidence, index }]) => {
            const card = cards.get(url)!;
            const detailDropped = required.get(url)?.state === 'dropped-required-field';
            if (
              card.date === null
                ? !detailDropped
                : !inScope(card.date, scope) || (card.title && !detailDropped)
            )
              return [];
            const diagnostic = droppedRow(
              card.title ? 'missing-date' : 'missing-title',
              evidence,
              index,
            );
            const literal = [
              card.statusText,
              /\b(?:ABGESAGT|CANCELLED|CANCELED|\w*VERLEGT|VERSCHOBEN|POSTPONED|MOVED|RELOCATED)\b/i.test(
                card.subtitle,
              )
                ? card.subtitle
                : null,
            ];
            return [
              diagnostic,
              ...[...new Set(literal)].flatMap((text) =>
                text
                  ? [
                      {
                        code: 'dropped-row-status-notice',
                        message: text,
                        evidence: diagnostic.evidence,
                      },
                    ]
                  : [],
              ),
            ];
          })
        : [];
    },
    parse(page: SourceResult, observedAt = timestamp): ParsedPage {
      if (page.status !== 200 || !page.contentType?.includes('text/html'))
        fail('non-html-source-response');
      const doc = document(page.body),
        u = official(page.url),
        main = one(doc, (n) => tag(n, 'main') && cls(n, 'page-content'), 'missing-programme-main'),
        evidence: EvidenceRef = {
          sourceId: source.id,
          runId,
          url: u.href,
          captureHash: page.capture.sha256,
          locator: 'upcoming-listing-fields',
          excerpt: null,
        };
      if (u.pathname.startsWith('/events/')) {
        const trigger = required.get(u.href),
          card = cards.get(u.href);
        if (!listingsComplete() || !trigger || trigger.state !== 'required' || !card)
          fail('unrequired-upcoming-detail');
        const ev = { ...evidence, locator: 'required-date-identity-or-own-notice-resolution' },
          detail = readRequiredDetail(
            main,
            u.href,
            card!,
            ev,
            timestamp,
            trigger!.reasons.includes('missing-independent-full-date') && !card!.statusText,
          );
        if (detail.card.date === null || !detail.card.title) {
          trigger!.state = 'dropped-required-field';
          proofs.push(ev);
          cards.set(u.href, detail.card);
          if (detail.unusableDate) listed.set(u.href, { evidence: ev, index: 1 });
          return { ...result([], [], ev), emptyEvidence: false };
        }
        const candidate = listingObservation(
            detail.card,
            source,
            ev,
            timestamp,
            detail.announcement,
          ),
          eligible = inScope(detail.card.date, scope);
        if (eligible && candidate.change.unresolved) fail('required-upcoming-facts-unresolved');
        const started =
          eligible &&
          detail.detailConfirmsStart &&
          !detail.unusableDate &&
          startedDuringDetail(candidate.observation, scope, timestamp, observedAt);
        trigger!.state = detail.unusableDate
          ? 'dropped-required-field'
          : eligible && !started
            ? 'resolved-in-scope'
            : 'resolved-outside-scope';
        trigger!.publishedDate = detail.card.date;
        proofs.push(ev);
        cards.set(u.href, detail.card);
        if (detail.unusableDate) {
          listed.set(u.href, { evidence: ev, index: 1 });
          return { ...result([], [], ev), emptyEvidence: false };
        }
        if (started) return result([], [], { ...ev, locator: 'verified-start-during-crawl' });
        if (eligible) emitted.set(u.href, candidate.observation);
        return result([candidate.observation], [], ev);
      }
      if (u.pathname !== '/') fail('archive-not-in-upcoming-scope');
      if (
        nodes(main, (n) => cls(n, 'pagination')).length ||
        nodes(main, (n) => tag(n, 'a') && (attr(n, 'rel') ?? '').split(/\s+/).includes('next'))
          .length
      )
        fail('unreviewed-upcoming-pagination');
      const filter = one(main, (n) => cls(n, 'month-filter__list'), 'missing-home-month-selectors'),
        urls = nodes(filter, (n) => tag(n, 'a')).map(
          (n) => official(attr(n, 'href') ?? '', u.href).href,
        );
      if (!urls.includes(HOME)) fail('missing-home-unfiltered-selector');
      const advertised = urls.filter((v) => v !== HOME).map((v) => selector(v, scope)),
        wanted = new Set(advertised.filter((s) => s.relevant).map((s) => s.url));
      if (!advertised.some((s) => s.tail)) fail('missing-open-ended-coming-selector');
      const links: DiscoveryLink[] = [],
        observations: SourceOccurrence[] = [];
      if (u.href === HOME) {
        if (home) fail('repeated-upcoming-home');
        home = true;
        for (const s of wanted) {
          selectors.add(s);
          links.push({ url: s, kind: 'month' });
        }
      } else {
        if (!selectors.has(u.href) || visited.has(u.href))
          fail('unlinked-or-repeated-upcoming-selector');
        visited.add(u.href);
      }
      if (wanted.size !== selectors.size || [...wanted].some((v) => !selectors.has(v)))
        fail('changed-upcoming-selector-set');
      const elements = nodes(
        main,
        (n) => cls(n, 'event') && (cls(n, 'event--preview') || cls(n, 'event--teaser')),
      );
      if (!elements.length) fail('unproven-empty-upcoming-listing');
      for (const [index, n] of elements.entries()) {
        let card = parseCard(n, evidence, timestamp, true);
        if (!listed.has(card.url)) listed.set(card.url, { evidence, index: index + 1 });
        const before = cards.get(card.url);
        if (before) {
          if (
            !compatible(
              { ...before, title: before.title || card.title },
              { ...card, title: card.title || before.title },
            )
          )
            fail('contradictory-upcoming-card');
          before.title ||= card.title;
          if (before.date === null) before.date = card.date;
          before.rawDateText ??= card.rawDateText;
          before.labels = [...new Set([...before.labels, ...card.labels])];
          before.evidence.push(evidence);
          duplicates++;
          card = before;
          if (emitted.has(card.url)) continue;
        } else cards.set(card.url, card);
        if (card.date !== null && !inScope(card.date, scope)) {
          required.delete(card.url);
          continue;
        }
        if (!card.title && card.date !== null) {
          required.delete(card.url);
          continue;
        }
        let reasons: string[] = [];
        if (card.date === null) reasons = ['missing-independent-full-date'];
        else {
          const c = listingObservation(card, source, evidence, timestamp);
          if (c.change.unresolved) reasons = ['ambiguous-own-change-or-status'];
          else if (c.observation.facts.locationIds.length === 0)
            reasons = ['unresolved-current-location'];
          else {
            emitted.set(card.url, c.observation);
            required.delete(card.url);
            observations.push(c.observation);
          }
        }
        if (reasons.length)
          required.set(card.url, {
            url: card.url,
            reasons,
            state: 'required',
            publishedDate: card.date,
          });
      }
      proofs.push({
        ...evidence,
        locator:
          u.href === HOME
            ? 'complete-unfiltered-upcoming-inventory'
            : 'advertised-intersecting-upcoming-selector',
      });
      // An undated card can resolve to a verified row drop; its fetch is still mandatory for closure.
      if (listingsComplete())
        for (const t of required.values())
          if (t.state === 'required')
            links.push({
              url: t.url,
              kind: t.reasons.includes('missing-independent-full-date') ? 'page' : 'detail',
            });
      return result(observations, links, evidence);
    },
  };
}
