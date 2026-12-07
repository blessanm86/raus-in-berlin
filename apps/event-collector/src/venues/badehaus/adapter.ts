import { markSourceIncomplete } from '../../sources/incomplete.js';
import { bindSourceTransport } from '../../sources/bind-transport.js';
import {
  SourceOutcomeSchema,
  type SourceOutcome,
  type SourceDefinition,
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
import { badehausRegistry, CALENDARS, CATEGORIES, HOME, VERSION } from './definition.js';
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
  dateLiteral,
  titleComparable,
  hash,
  type Card,
  type DetailClaim,
} from './normalize.js';
export interface BadehausServices {
  transport: Pick<SourceTransport, 'get'>;
  clock: () => string;
  referenceTime?: string;
  signal?: AbortSignal;
  telemetry?: ProviderSignals;
  previousSources?: ReadonlyMap<string, SourceOutcome>;
}
interface CategoryState {
  page: number;
  total: number;
  complete: boolean;
  urls: Set<string>;
  fingerprints: Set<string>;
  lastRow: { url: string; text: string } | null;
}
const sameSet = (a: Set<string>, b: Set<string>) =>
  a.size === b.size && [...a].every((v) => b.has(v));
const calendarPath = (name: string) => `/${name}/`;
const categoryPath = (name: string) => `/events/categories/${name}/`;
export function createBadehausParser(
  source: SourceDefinition,
  runId: RunId,
  timestamp: string,
  scope: CollectionScope = { kind: 'all-published' },
) {
  const cards = new Map<string, Card>(),
    claims = new Map<string, DetailClaim>(),
    nativeClaims = new Map<string, string>();
  const calendars = new Map<string, Set<string>>(),
    categories = new Map<string, CategoryState>(),
    declaredCategories = new Set<string>(),
    queuedCategories = new Set<string>();
  const pending = new Map<string, { doc: Node; evidence: EvidenceRef }>(),
    categoryDates = new Map<string, { date: string; time: string; evidence: EvidenceRef }>();
  const pageProofs: EvidenceRef[] = [];
  let duplicateCards = 0;
  const dropWarnings = (claim: Extract<DetailClaim, { reason: unknown }>, evidence: EvidenceRef) =>
    claim.date === null ||
    scope.kind === 'all-published' ||
    ((scope.from === null || claim.date >= scope.from) &&
      (scope.to === null || claim.date <= scope.to))
      ? [
          droppedRow(claim.reason, evidence, 1),
          ...claim.droppedNotices.map((n) => ({
            code: 'dropped-row-status-notice',
            message: n.text,
            evidence: n.evidence,
          })),
        ]
      : [];
  function categoryUrl(input: string, base = HOME) {
    const u = official(input, base);
    const name = /^\/events\/categories\/([^/]+)\/$/.exec(u.pathname)?.[1];
    if (!name || !CATEGORIES.includes(name as (typeof CATEGORIES)[number]))
      fail('unknown-programme-category');
    if (u.searchParams.size > 1 || [...u.searchParams.keys()].some((k) => k !== 'pno'))
      fail('unexpected-category-query');
    const value = u.searchParams.get('pno');
    if (
      value !== null &&
      (!/^[2-9]\d*$|^1\d+$/.test(value) || !Number.isSafeInteger(Number(value)))
    )
      fail('invalid-category-page');
    return { url: u.href, path: u.pathname, page: value === null ? 1 : Number(value) };
  }
  function contentResult(
    links: ParsedPage['links'],
    locator: string,
    termination: ParsedPage['termination'] = 'source-end',
    emptyEvidence = false,
  ): ParsedPage {
    return {
      observations: [],
      links,
      termination,
      emptyEvidence,
      hydrationMatched: true,
      scopeProven: termination !== null,
      locationIds: source.servedLocationIds,
      evidenceLocator: locator,
    };
  }
  function compare(card: Card) {
    const before = cards.get(card.url);
    if (!before) return fail('category-event-outside-all');
    if (
      (before.date && card.date && before.date !== card.date) ||
      (before.time && card.time && before.time !== card.time) ||
      titleComparable(before.title) !== titleComparable(card.title) ||
      JSON.stringify(before.flags) !== JSON.stringify(card.flags)
    )
      fail('contradictory-calendar-card');
    if (!before.date && card.date) {
      before.date = card.date;
      before.time = card.time;
      before.raw = card.raw;
      before.evidence.push(...card.evidence);
    }
    duplicateCards++;
  }
  return {
    get pageProofs() {
      return pageProofs;
    },
    get claims() {
      return [...claims.values()];
    },
    get duplicateCards() {
      return duplicateCards;
    },
    resolvePending() {
      return [...pending].map(([url, { doc, evidence }]) => {
        const fallback = categoryDates.get(url),
          card = cards.get(url)!;
        const claim =
          card.date || fallback
            ? parseDetail(
                doc,
                card.date
                  ? card
                  : {
                      ...card,
                      date: fallback!.date,
                      time: fallback!.time,
                      evidence: [...card.evidence, fallback!.evidence],
                    },
                source,
                evidence,
                timestamp,
              )
            : claims.get(url)!;
        claims.set(url, claim);
        return 'reason' in claim
          ? { warnings: dropWarnings(claim, evidence) }
          : { observation: claim.observation };
      });
    },
    closure() {
      if (
        !CALENDARS.every((c) => calendars.has(calendarPath(c))) ||
        claims.size !== cards.size ||
        ![...cards.keys()].every((u) => claims.has(u))
      )
        return false;
      if (![...declaredCategories].every((p) => categories.get(p)?.complete)) return false;
      for (const [path, state] of categories) {
        if (!state.complete || [...state.urls].some((u) => !cards.has(u))) return false;
        if (path === categoryPath('concert') && !sameSet(state.urls, calendars.get('/concerts/')!))
          return false;
        if (path === categoryPath('party') && !sameSet(state.urls, calendars.get('/parties/')!))
          return false;
      }
      return true;
    },
    parse(page: SourceResult, observedAt = timestamp): ParsedPage {
      if (page.status !== 200 || !page.contentType?.includes('text/html'))
        fail('non-html-source-response');
      const doc = document(page.body),
        u = official(page.url);
      const evidence: EvidenceRef = {
        sourceId: source.id,
        runId,
        url: page.url,
        captureHash: page.capture.sha256,
        locator: 'response',
        excerpt: null,
      };
      if (/^\/events\/[^/]+\/$/.test(u.pathname) && u.pathname !== '/events/categories/') {
        if (u.search) fail('unexpected-detail-query');
        const card = cards.get(page.url);
        if (!card) fail('unlinked-event-detail');
        if (claims.has(page.url)) fail('repeated-detail-response');
        const claim = parseDetail(
          doc,
          card!,
          source,
          { ...evidence, locator: 'native-event-fields' },
          timestamp,
        );
        const native = claim.native;
        if (nativeClaims.has(native)) fail('conflicting-native-event-claim');
        nativeClaims.set(native, page.url);
        claims.set(page.url, claim);
        const links: ParsedPage['links'] = [];
        for (const value of claim.categories) {
          const category = categoryUrl(value, page.url);
          if (category.page !== 1) fail('detail-category-not-root');
          declaredCategories.add(category.path);
          if (!queuedCategories.has(category.path)) {
            queuedCategories.add(category.path);
            links.push({ url: category.url, kind: 'page' });
          }
        }
        if ('reason' in claim) {
          if (claim.date === null) {
            pending.set(page.url, { doc, evidence });
            return contentResult(links, 'verified-native-detail-date-pending');
          }
          return {
            ...contentResult(links, 'verified-native-detail-' + claim.reason),
            warnings: dropWarnings(claim, evidence),
          };
        }
        const started =
          claim.detailConfirmsStart &&
          startedDuringDetail(claim.observation, scope, timestamp, observedAt);
        return {
          ...contentResult(links, 'native-event-fields', 'source-end', started),
          observations: started ? [] : [claim.observation],
        };
      }
      if (CALENDARS.some((c) => u.pathname === calendarPath(c))) {
        if (u.search || calendars.has(u.pathname)) fail('unexpected-programme-page');
        one(
          doc,
          (n) => tag(n, 'h1') && clean(n).toLowerCase() === u.pathname.slice(1, -1),
          'missing-calendar-heading',
        );
        const nav = find(doc, (n) => tag(n, 'a') && cls(n, 'button_slide'));
        const navUrls = new Set(nav.map((n) => official(attr(n, 'href') ?? '', page.url).href));
        if (!sameSet(navUrls, new Set(CALENDARS.map((c) => HOME + c + '/'))))
          fail('changed-calendar-navigation');
        const collection = one(
          doc,
          (n) => cls(n, 'em-list') && cls(n, 'em-events-list'),
          'missing-programme-list',
        );
        if (
          find(
            collection,
            (n) =>
              tag(n, 'form') ||
              tag(n, 'select') ||
              cls(n, 'em-pagination') ||
              /load.?more|pagination|next/i.test(attr(n, 'class') ?? ''),
          ).length
        )
          fail('unexpected-calendar-continuation');
        const containers = find(collection, (n) => tag(n, 'p') && cls(n, 'eventinfo'))
          .map((n) => n.parent?.parent)
          .filter((n): n is NonNullable<typeof n> => Boolean(n));
        const parsed = containers.map((n) => parseCard(n, evidence));
        const urls = new Set(parsed.map((c) => c.url));
        if (urls.size !== parsed.length) fail('duplicate-calendar-card');
        const linksInList = new Set(
          find(
            collection,
            (n) =>
              tag(n, 'a') &&
              /^https:\/\/badehaus-berlin\.com\/events\/[^/?#]+\/$/.test(attr(n, 'href') ?? ''),
          ).map((n) => detailURL(attr(n, 'href')!, page.url)),
        );
        if (!sameSet(urls, linksInList)) fail('unparsed-programme-detail-link');
        const explicitEmpty = /^Keine\s+Veranstaltungen$/.test(clean(collection));
        if (!parsed.length && (!explicitEmpty || u.pathname === '/events/'))
          fail('unproven-empty-calendar');
        if (parsed.length && /Keine\s+Veranstaltungen/.test(clean(collection)))
          fail('contradictory-empty-calendar');
        const links: ParsedPage['links'] = [];
        if (u.pathname === '/events/')
          for (const card of parsed) {
            cards.set(card.url, card);
            links.push({ url: card.url, kind: 'page' });
          }
        else for (const card of parsed) compare(card);
        calendars.set(u.pathname, urls);
        pageProofs.push({
          ...evidence,
          locator: explicitEmpty ? 'explicit-empty-calendar' : 'complete-flat-calendar',
        });
        return contentResult(links, pageProofs.at(-1)!.locator, 'source-end', explicitEmpty);
      }
      const category = categoryUrl(page.url);
      if (!declaredCategories.has(category.path)) fail('unlinked-category-response');
      const collection = one(
        doc,
        (n) => cls(n, 'em-category-single'),
        'missing-category-programme',
      );
      one(
        collection,
        (n) => tag(n, 'h3') && clean(n) === 'Kommende Veranstaltungen',
        'missing-category-heading',
      );
      const state = categories.get(category.path) ?? {
        page: 0,
        total: 1,
        complete: false,
        urls: new Set<string>(),
        fingerprints: new Set<string>(),
        lastRow: null,
      };
      if (state.complete || category.page !== state.page + 1) fail('nonsequential-category-page');
      const lists = find(collection, (n) => tag(n, 'ul'));
      if (lists.length !== 1) fail('missing-category-event-list');
      const items = find(lists[0]!, (n) => tag(n, 'li'));
      const urls: string[] = [];
      let lastRow: CategoryState['lastRow'] = null;
      for (const item of items) {
        const a = one(item, (n) => tag(n, 'a'), 'missing-category-event-link');
        const url = detailURL(attr(a, 'href') ?? '', page.url);
        const card = cards.get(url);
        if (!card) fail('category-event-outside-all');
        const text = clean(item),
          value = text.slice(clean(a).length);
        const m =
          /^\s*-\s*(\d{2}\.\d{2}\.\d{4})\s*-\s*(?:(\d{2}\.\d{2}\.\d{4})\s*-\s*)?(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})$/.exec(
            value,
          );
        if (!m || titleComparable(clean(a)) !== titleComparable(card!.title))
          fail('conflicting-category-schedule');
        const date = dateLiteral(m![1]!),
          time = m![3]!.padStart(5, '0'),
          selected = claims.get(url),
          before = categoryDates.get(url),
          known = selected?.date ? selected : card!;
        if (
          (known.date && date !== known.date) ||
          (known.time && time !== known.time) ||
          (before && (before.date !== date || before.time !== time))
        )
          fail('conflicting-category-schedule');
        // A page boundary may repeat the preceding page's final row, not a second performance.
        if (item === items[0] && state.lastRow?.url === url && state.lastRow.text === text)
          continue;
        categoryDates.set(url, { date, time, evidence });
        if (state.urls.has(url) || urls.includes(url)) fail('repeated-category-event');
        urls.push(url);
        lastRow = { url, text };
      }
      if (items.length && !lastRow) fail('repeated-category-page');
      const paginations = find(collection, (n) => cls(n, 'em-pagination'));
      if (paginations.length > 1) fail('ambiguous-category-pagination');
      const pagination = paginations[0];
      let next: string | null = null;
      if (pagination) {
        const current = one(
          pagination,
          (n) => cls(n, 'page-numbers') && cls(n, 'current'),
          'missing-current-category-page',
        );
        if (clean(current) !== String(category.page)) fail('category-current-page-mismatch');
        const anchors = find(pagination, (n) => tag(n, 'a'));
        let nextCount = 0,
          prevCount = 0;
        const numbers = [category.page];
        for (const a of anchors) {
          const target = categoryUrl(attr(a, 'href') ?? '', page.url);
          if (target.path !== category.path) fail('cross-category-pagination');
          numbers.push(target.page);
          if (cls(a, 'next')) {
            nextCount++;
            if (target.page !== category.page + 1) fail('nonsequential-next-category');
            next = target.url;
          } else if (cls(a, 'prev')) {
            prevCount++;
            if (target.page !== category.page - 1) fail('nonsequential-previous-category');
          } else if (clean(a) !== String(target.page) || target.page === category.page)
            fail('invalid-category-page-label');
        }
        const total = Math.max(...numbers);
        if (
          nextCount > 1 ||
          prevCount > 1 ||
          (category.page === 1 ? prevCount !== 0 : prevCount !== 1) ||
          Boolean(next) !== category.page < total ||
          (state.page && state.total !== total)
        )
          fail('inconsistent-category-pagination');
        state.total = total;
      } else if (category.page !== 1) fail('missing-category-pagination');
      if (
        !items.length &&
        (!/^Kommende Veranstaltungen\s+Keine\s+Veranstaltungen$/.test(clean(collection)) || next)
      )
        fail('unproven-empty-category');
      const fingerprint = hash(JSON.stringify(urls));
      if (state.fingerprints.has(fingerprint)) fail('repeated-category-page');
      state.fingerprints.add(fingerprint);
      for (const url of urls) state.urls.add(url);
      state.page = category.page;
      state.lastRow = lastRow;
      state.complete = next === null;
      categories.set(category.path, state);
      pageProofs.push({
        ...evidence,
        locator: `category-${category.path.split('/').at(-2)}-page-${category.page}`,
      });
      return contentResult(
        next ? [{ url: next, kind: 'page' }] : [],
        pageProofs.at(-1)!.locator,
        state.complete ? 'source-end' : null,
        !items.length,
      );
    },
  };
}
const diagnostic = (code: string, evidence: EvidenceRef[] = []): Diagnostic => ({
  code,
  message: code.replaceAll('-', ' '),
  evidence,
});
export async function collectBadehausSource(
  request: { runId: RunId; scope: CollectionScope },
  source: SourceDefinition,
  services: BadehausServices,
  limits: { maxRequests?: number; maxDurationMs?: number } = {},
): Promise<SourceOutcome> {
  const startedAt = services.clock(),
    parser = createBadehausParser(
      source,
      request.runId,
      services.referenceTime ?? startedAt,
      request.scope,
    ),
    diagnostics: Diagnostic[] = [];
  const previous = services.previousSources?.get(source.id);
  const outcome = await crawlSource(
    {
      ...request,
      source: { ...source, ...limits },
      fixture: {
        adapterVersion: VERSION,
        passed: true,
        reference: 'badehaus/manifest.json + badehaus-adapter.test.ts',
      },
      ...(previous && request.scope.kind === 'all-published' ? { previous } : {}),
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
            diagnostic(code, [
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
  if (parser.closure()) {
    try {
      for (const resolved of parser.resolvePending()) {
        if (resolved.observation) outcome.observations.push(resolved.observation);
        if (resolved.warnings) outcome.diagnostics.push(...resolved.warnings);
      }
    } catch (error) {
      if (!(error instanceof SourceError)) throw error;
      markSourceIncomplete(outcome);
      outcome.diagnostics.push(diagnostic(error.message, parser.pageProofs.slice(-1)));
    }
  }
  if (!parser.closure()) {
    outcome.diagnostics.push(
      diagnostic('calendar-detail-closure-incomplete', parser.pageProofs.slice(-1)),
    );
    markSourceIncomplete(outcome);
  }
  const conflicts = parser.claims.filter((c) => c.dateConflict);
  if (conflicts.length)
    outcome.diagnostics.push(
      diagnostic(
        'published-schedule-conflict-retained',
        conflicts.flatMap((c) =>
          'droppedNotices' in c
            ? c.droppedNotices.flatMap((n) => n.evidence.slice(-1))
            : c.observation.evidence.slice(-1),
        ),
      ),
    );
  // Filter only after complete unfiltered discovery; a filtered empty range is positive proof from that graph.
  outcome.observations = outcome.observations.filter((o) => {
    const date = o.facts.schedule.show!.localDate;
    return (
      request.scope.kind === 'all-published' ||
      ((request.scope.from === null || date >= request.scope.from) &&
        (request.scope.to === null || date <= request.scope.to))
    );
  });
  if (previous && request.scope.kind === 'date-bounded') {
    if (
      previous.sourceId !== source.id ||
      previous.adapterVersion !== VERSION ||
      previous.status !== 'success' ||
      JSON.stringify(previous.requestedScope) !== JSON.stringify(request.scope)
    ) {
      outcome.diagnostics.push(diagnostic('baseline-scope-mismatch'));
      markSourceIncomplete(outcome);
    } else {
      const before = SourceOutcomeSchema.parse(previous),
        after = new Map(outcome.observations.map((o) => [o.identity.occurrenceKey, o]));
      for (const old of before.observations) {
        const current = after.get(old.identity.occurrenceKey);
        if (!current) continue;
        const a = old.facts,
          b = current.facts;
        const lost =
          (a.locationIds.length > 0 && !b.locationIds.length) ||
          a.notices.some((n) => !b.notices.some((m) => m.kind === n.kind));
        if (lost) {
          outcome.diagnostics.push(diagnostic('critical-field-loss-review', current.evidence));
          markSourceIncomplete(outcome);
        }
        outcome.diagnostics.push(...optionalFieldLoss(old, current));
      }
      if (before.observations.length >= 10) {
        if (outcome.observations.length < before.observations.length * 0.7) {
          outcome.diagnostics.push(diagnostic('count-drop-review'));
          markSourceIncomplete(outcome);
        }
      }
    }
  }
  for (const o of outcome.observations)
    o.evidence = [
      ...new Map([...o.evidence, ...parser.pageProofs].map((e) => [JSON.stringify(e), e])).values(),
    ];
  for (const p of outcome.partitions) {
    p.recordCount = outcome.observations.length;
    p.duplicateCount += parser.duplicateCards;
    const dates = outcome.observations.map((o) => o.facts.schedule.show!.localDate).sort();
    p.publishedDateExtrema = { from: dates[0] ?? null, to: dates.at(-1) ?? null };
    if (p.complete && !outcome.observations.length) p.emptyEvidence = [...parser.pageProofs];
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
export const badehausAdapter: ProviderAdapter<BadehausServices> = {
  definition: badehausRegistry.providers[0]!,
  async collect(request, services) {
    const source = await collectBadehausSource(request, badehausRegistry.sources[0]!, services);
    return providerStageSync(
      services.telemetry,
      'validation',
      () =>
        gateLegacyProviders({
          registry: badehausRegistry,
          ...request,
          startedAt: source.startedAt,
          finishedAt: services.clock(),
          sources: [source],
        })[0]!,
    );
  },
};
