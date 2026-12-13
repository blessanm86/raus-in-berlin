import { isDeepStrictEqual } from 'node:util';
import type {
  CollectionScope,
  Diagnostic,
  EvidenceRef,
  SourceDefinition,
  SourceOutcome,
} from '@raus-in-berlin/events';
import { attr, cls, findNodes, parseHtmlBytes, tag, type HtmlNode } from '../parsing/html.js';

const hidden = (node: HtmlNode) =>
  ['script', 'style', 'template', 'noscript'].some((name) => tag(node, name)) ||
  attr(node, 'hidden') !== undefined ||
  attr(node, 'aria-hidden')?.toLowerCase() === 'true' ||
  cls(node, 'hide') ||
  cls(node, 'd-none') ||
  /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!important)?\s*(?:;|$)/i.test(
    attr(node, 'style') ?? '',
  );

/** Inspect just the calendar's native claims and dated links, without executing venue code. */
export function pfefferbergRoutes(source: SourceDefinition, scope: CollectionScope) {
  const entry = new URL(source.entryUrls[0]!);
  const routes = new Set([entry.href]);
  const claims = new Map<string, { url: string | null; evidence: EvidenceRef[] }>();
  let receivedRoot = false;
  let inspected = false;
  return {
    claims,
    allows(url: URL, requested = url) {
      return (
        url.href === requested.href &&
        routes.has(url.href) &&
        !(receivedRoot && url.href === entry.href)
      );
    },
    visit(url: URL, body: Uint8Array, receipt: EvidenceRef) {
      if (url.href !== entry.href) return;
      receivedRoot = true;
      const mains = findNodes(parseHtmlBytes(body), (node) => tag(node, 'main'), hidden);
      if (mains.length !== 1) return;
      const isCard = (node: HtmlNode) => cls(node, 'event') && attr(node, 'id') !== undefined;
      const cards = findNodes(mains[0]!, isCard, hidden);
      if (!cards.length || cards.length !== findNodes(mains[0]!, isCard).length) return;
      const inventory = new Map<string, { url: string | null; evidence: EvidenceRef[] }>();
      const required = new Set<string>();
      for (const card of cards) {
        const cardId = attr(card, 'id')!;
        const match = /^event-[1-9]\d*-([1-9]\d*)-([1-9]\d*)$/.exec(cardId);
        if (!match) return;
        const production = match[1]!,
          id = match[2]!;
        const classes = (attr(card, 'class') ?? '').split(/\s+/);
        if (
          !classes.includes(`eventid-${production}`) ||
          attr(card, 'data-searchid') !== production
        )
          return;
        const links = findNodes(
          card,
          (node) => tag(node, 'a') && !!attr(node, 'href')?.trim(),
          hidden,
        );
        if (links.length > 1) return;
        const detail = links[0] ? URL.parse(attr(links[0], 'href')!, entry.href) : null;
        if (
          links[0] &&
          (!detail ||
            detail.protocol !== 'https:' ||
            !source.allowedHosts.includes(detail.hostname) ||
            detail.username ||
            detail.password ||
            detail.port ||
            detail.href.includes('#') ||
            !detail.pathname.startsWith(entry.pathname) ||
            !/^[^/]+\/$/.test(detail.pathname.slice(entry.pathname.length)) ||
            detail.searchParams.size !== 1 ||
            detail.searchParams.get('eventdate_id') !== id)
        )
          return;
        const evidence = { ...receipt, locator: `#${cardId} eventdate_id=${id}` };
        const prior = inventory.get(id);
        if (prior) {
          if (
            prior.url !== (detail?.href ?? null) ||
            prior.evidence[0]!.locator !== evidence.locator
          )
            return;
          prior.evidence.push({ ...receipt, locator: 'entire-unfiltered-calendar-card-DOM' });
        } else inventory.set(id, { url: detail?.href ?? null, evidence: [evidence] });

        const fields = ['year', 'month', 'day'].map((part) =>
          classes
            .filter((name) => name.startsWith(`event${part}-`))
            .map((name) => name.slice(part.length + 6)),
        );
        if (fields.some((values) => values.length > 1)) return;
        const date = fields.every(([value]) => value)
          ? fields.map(([value]) => value!.padStart(2, '0')).join('-')
          : null;
        if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
        if (
          detail &&
          (scope.kind === 'all-published' ||
            !date ||
            ((!scope.from || date >= scope.from) && (!scope.to || date <= scope.to)))
        )
          required.add(detail.href);
      }
      for (const [id, claim] of inventory) claims.set(id, claim);
      for (const detail of required) routes.add(detail);
      inspected = true;
    },
    complete(visited: ReadonlySet<string>) {
      return inspected && [...routes].every((url) => visited.has(url));
    },
    supports(row: SourceOutcome['observations'][number]) {
      const nativeId = /^eventdate:([1-9]\d*)$/.exec(row.identity.nativePerformanceId ?? '')?.[1];
      const claim = nativeId && claims.get(nativeId);
      return (
        !!claim &&
        row.eventUrl === (claim.url ?? entry.href) &&
        row.detailUrl === claim.url &&
        (!claim.url ||
          (routes.has(claim.url) &&
            row.evidence.some(
              (ref) => ref.url === claim.url && ref.runId === claim.evidence[0]!.runId,
            ))) &&
        row.evidence.some((ref) => isDeepStrictEqual(ref, claim.evidence[0]))
      );
    },
  };
}

const conflictCode = 'cross-calendar-native-occurrence-conflict';
const conflict = (evidence: EvidenceRef[]): Diagnostic => ({
  code: conflictCode,
  message: 'cross calendar native occurrence conflict',
  evidence,
});

/** Match the public diagnostic order: registry calendars, then native card order in each root. */
export function pfefferbergConflict(
  sources: SourceOutcome[],
  inventories: ReadonlyMap<string, ReturnType<typeof pfefferbergRoutes>>,
): Diagnostic | null {
  const seen = new Map<string, EvidenceRef[]>();
  const evidence: EvidenceRef[] = [];
  for (const source of sources) {
    const expected: Diagnostic[] = [];
    for (const [id, claim] of inventories.get(source.sourceId)!.claims) {
      const first = seen.get(id);
      if (first) {
        evidence.push(...first, ...claim.evidence);
        expected.push(conflict(claim.evidence));
      } else seen.set(id, claim.evidence);
    }
    if (
      (expected.length > 0 && source.status === 'success') ||
      !isDeepStrictEqual(
        source.diagnostics.filter((d) => d.code === conflictCode),
        expected,
      )
    )
      throw new Error('Unverified calendar conflict outcome');
  }
  return evidence.length ? conflict(evidence) : null;
}

/** Pfefferberg treats notice kinds as required on the same native performance. */
export function pfefferbergNoticeLoss(before: SourceOutcome, after: SourceOutcome) {
  const prior = new Map(
    before.observations.map((row) => [row.identity.nativePerformanceId, row.facts.notices]),
  );
  return after.observations.some(({ identity, facts }) => {
    const id = identity.nativePerformanceId;
    return (
      id !== null &&
      prior.get(id)?.some((notice) => !facts.notices.some((n) => n.kind === notice.kind))
    );
  });
}
