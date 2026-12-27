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
import { crawlSource, type ParsedPage, type DiscoveryLink } from '../../sources/coverage.js';
import { SourceError, type SourceTransport, type SourceResult } from '../../sources/transport.js';
import { bindSourceTransport } from '../../sources/bind-transport.js';
import { droppedRow, gateLegacyProviders, optionalFieldLoss } from '../../parsing/event-rows.js';
import { startedDuringDetail } from '../../sources/legacy-detail.js';
import { markSourceIncomplete } from '../../sources/incomplete.js';
import { providerStageSync, type ProviderSignals } from '../../observability/signals.js';
import { HOME, SOURCE, VERSION, LOCATION, lidoRegistry } from './definition.js';
import {
  parseInventory,
  parseDetail,
  cardFacts,
  slot,
  normalize,
  type Card,
  type Inventory,
  type Detail,
  type Reschedule,
} from './normalize.js';
import { fail } from './html.js';
export interface LidoServices {
  transport: Pick<SourceTransport, 'get'>;
  clock: () => string;
  referenceTime?: string;
  signal?: AbortSignal;
  telemetry?: ProviderSignals;
  previousSources?: ReadonlyMap<string, SourceOutcome>;
}
const inScope = (card: Card, scope: CollectionScope) =>
  card.date !== null &&
  scope.kind === 'date-bounded' &&
  (scope.from === null || card.date >= scope.from) &&
  (scope.to === null || card.date <= scope.to);
const same = (a: string, b: string) =>
  a.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase() ===
  b.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
const strictPublisherPerformance =
  /^https:\/\/loveyourartist\.com\/de\/profiles\/[A-Za-z0-9_-]+\/events\/[A-Za-z0-9_-]+$/;
const promoterPerformance =
  /^https:\/\/landstreicher-konzerte\.de\/konzerte\/[a-z0-9]+(?:-[a-z0-9]+)+\/?$/;
const tourTitle = (s: string) => s.replace(/^[„“”"']|[„“”"']$/g, '').trim();
export function createLidoParser(
  source: SourceDefinition,
  runId: RunId,
  timestamp: string,
  scope: CollectionScope,
) {
  const today = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(timestamp));
  const yesterday = new Date(Date.parse(today + 'T12:00:00Z') - 86400000)
    .toISOString()
    .slice(0, 10);
  const roots = new Map<string, Inventory>(),
    details = new Map<string, Detail>(),
    scheduledDetails = new Set<string>(),
    detailTimes = new Map<string, string>(),
    proofs: EvidenceRef[] = [];
  let expected = new Set<string>([HOME]),
    complete = false,
    candidates: SourceOccurrence[] = [],
    duplicateCards = 0;
  let drops: SourceOutcome['diagnostics'] = [];
  function mergedRows() {
    const rows = new Map<string, Card>();
    for (const inventory of roots.values())
      for (const row of inventory.cards) {
        const old = rows.get(row.url);
        if (old) {
          if (
            cardFacts({ ...old, title: old.title || row.title, date: old.date ?? row.date }) !==
            cardFacts({ ...row, title: row.title || old.title, date: row.date ?? old.date })
          )
            fail('selected-inventory-field-conflict');
          old.title ||= row.title;
          if (!old.date && row.date) {
            old.date = row.date;
            old.rawDate = row.rawDate;
          }
          if (row.unresolved || old.unresolved) {
            if (
              [row, old].some(
                (r) => r.status === 'cancelled' || r.status === 'postponed' || r.notice,
              )
            )
              fail('selected-inventory-field-conflict');
            if (row.unresolved && !old.unresolved) {
              old.unresolved = true;
              old.status = row.status;
              old.statusText = row.statusText;
            }
          }
          old.evidence.push(...row.evidence);
        } else rows.set(row.url, { ...row, evidence: [...row.evidence] });
      }
    for (const row of rows.values()) {
      const d = details.get(row.url)?.card;
      if (d && (!row.date || row.unresolved)) {
        if (row.unresolved && !d.unresolved && d.location !== LOCATION) {
          if (
            !row.title ||
            !row.date ||
            !d.title ||
            !d.date ||
            cardFacts(row, true) !== cardFacts(d, true)
          )
            fail('listing-detail-selected-field-conflict');
          row.location = d.location;
          row.notice = d.notice;
          row.unresolved = false;
        }
        if (!row.date && d.date) {
          row.date = d.date;
          row.rawDate = d.rawDate;
        }
        row.evidence.push(...d.evidence);
      }
    }
    return rows;
  }
  function groups(rows: Map<string, Card>) {
    const bySlot = new Map<string, Card[]>();
    for (const row of rows.values()) {
      if (!row.title || !inScope(row, scope)) continue;
      const key = slot(row);
      bySlot.set(key, [...(bySlot.get(key) ?? []), row]);
    }
    return [...bySlot.values()];
  }
  function compute(final: boolean, paired: Map<string, Reschedule>, retired: Set<string>) {
    const rows = mergedRows(),
      teasers = roots.get(HOME)?.teasers ?? [];
    if (final)
      for (const [url, inventory] of roots) {
        const u = new URL(url),
          month = u.searchParams.get('month'),
          year = u.searchParams.get('year'),
          coming = u.searchParams.get('coming');
        if (
          inventory.cards.some((c) => {
            const date = rows.get(c.url)!.date;
            return (
              date !== null &&
              (month
                ? date.slice(0, 7) !== `${year}-${month.padStart(2, '0')}`
                : coming !== null && date < coming)
            );
          })
        )
          fail('selector-row-outside-advertised-scope');
      }
    for (const teaser of teasers) {
      const detail = details.get(teaser.url),
        selected = rows.get(teaser.url) ?? detail?.card;
      if (!selected) continue;
      if (
        ((selected.title || !detail) && !same(selected.title, teaser.title)) ||
        selected.doors !== teaser.clock
      )
        fail('teaser-selected-detail-conflict');
      if (selected.date === null) {
        if (!rows.has(teaser.url)) rows.set(teaser.url, selected);
        continue;
      }
      if (['Today', 'Heute', 'heute'].includes(teaser.label)) {
        // Lido can keep a 23:59 party in its Today teaser after midnight. Its confirmed date stays out of upcoming scope.
        const priorNightParty =
          selected.date === yesterday &&
          selected.type === 'Party' &&
          selected.doors === '23:59' &&
          selected.show === '23:59';
        if (selected.date !== today && !priorNightParty) fail('teaser-today-date-conflict');
      } else if (['Tomorrow', 'Morgen'].includes(teaser.label)) {
        const next = new Date(Date.parse(today + 'T12:00:00Z') + 86400000)
          .toISOString()
          .slice(0, 10);
        if (selected.date !== next) fail('teaser-tomorrow-date-conflict');
      } else {
        const weekdays = [
            ['Sunday', 'Sonntag'],
            ['Monday', 'Montag'],
            ['Tuesday', 'Dienstag'],
            ['Wednesday', 'Mittwoch'],
            ['Thursday', 'Donnerstag'],
            ['Friday', 'Freitag'],
            ['Saturday', 'Samstag'],
          ],
          day = weekdays.findIndex((names) => names.includes(teaser.label));
        if (day < 0) fail('unknown-teaser-date-label');
        if (new Date(selected.date + 'T12:00:00Z').getUTCDay() !== day)
          fail('teaser-weekday-date-conflict');
      }
      if (!rows.has(teaser.url)) rows.set(teaser.url, selected);
    }
    drops = [];
    if (final)
      for (const row of rows.values()) {
        const detail = details.get(row.url);
        const lostTitle = detail && !detail.card.title;
        if (row.date !== null && ((row.title && !lostTitle) || !inScope(row, scope))) continue;
        const origin = roots.get(row.evidence[0]!.url);
        const drop = droppedRow(
          row.title && !lostTitle ? 'missing-date' : 'missing-title',
          lostTitle ? detail.card.evidence[0]! : row.evidence[0]!,
          !lostTitle && origin ? origin.cards.findIndex((c) => c.url === row.url) + 1 : 1,
        );
        drops.push(drop);
        for (const text of new Set([row.notice, row.statusText]))
          if (text)
            drops.push({
              code: 'dropped-row-status-notice',
              message: text,
              evidence: drop.evidence,
            });
      }
    const values: SourceOccurrence[] = [];
    duplicateCards = 0;
    for (const group of groups(rows)) {
      if (group.length === 1) {
        const row = group[0]!,
          detail = details.get(row.url);
        if (retired.has(row.url)) continue;
        if (row.unresolved) {
          if (final) fail('relocation-destination-unresolved');
          continue;
        }
        if (detail && !detail.card.title) continue;
        values.push(
          normalize(row, timestamp, proofs, {
            ...(detail ? { tickets: detail.tickets, detail: true } : {}),
            ...(paired.has(row.url) ? { reschedule: paired.get(row.url)! } : {}),
          }),
        );
        continue;
      }
      const resolved = group.map((row) => ({ row, detail: details.get(row.url) }));
      if (resolved.some((x) => !x.detail)) {
        if (final) fail('competing-identity-details-incomplete');
        continue;
      }
      if (resolved.some((x) => !x.detail!.card.title)) fail('competing-url-identity-unproved');
      if (resolved.some((x) => x.row.unresolved)) {
        if (final) fail('relocation-destination-unresolved');
        continue;
      }
      // Only an all-authenticated-Eventim group can prove distinct performances. Otherwise every detail must share one exact qualifying publisher URL.
      const allEventim = resolved.every((x) => x.detail!.eventim !== null);
      if (!allEventim) {
        const urls = resolved.map((x) =>
          x.detail!.eventim === null &&
          x.detail!.tickets.length === 1 &&
          strictPublisherPerformance.test(x.detail!.tickets[0]!)
            ? x.detail!.tickets[0]!
            : null,
        );
        if (urls.some((u) => u === null) || new Set(urls).size !== 1)
          fail('competing-url-identity-unproved');
      }
      const byPerformance = new Map<string, typeof resolved>();
      for (const item of resolved) {
        const id = allEventim ? 'eventim:' + item.detail!.eventim! : 'publisher';
        byPerformance.set(id, [...(byPerformance.get(id) ?? []), item]);
      }
      for (const items of byPerformance.values()) {
        if (items.length === 1) {
          const x = items[0]!;
          values.push(
            normalize(x.row, timestamp, proofs, { tickets: x.detail!.tickets, detail: true }),
          );
          continue;
        }
        if (
          new Set(
            items.map((x) => JSON.stringify([x.row.date, x.row.show, x.row.doors, x.row.location])),
          ).size !== 1
        )
          fail('corroborated-performance-field-conflict');
        const types = new Set(items.map((x) => x.row.type).filter(Boolean));
        if (types.size > 1) fail('corroborated-performance-type-conflict');
        // Complementary richer selected fields win; lexical URL ordering breaks equally rich ties deterministically.
        const sorted = [...items].sort(
          (a, b) =>
            Number(Boolean(b.row.type)) +
              Number(Boolean(b.row.subtitle)) -
              Number(Boolean(a.row.type)) -
              Number(Boolean(a.row.subtitle)) || a.row.url.localeCompare(b.row.url),
        );
        const selected = sorted[0]!.row,
          urls = items.map((x) => x.row.url).sort(),
          key = urls[0]!;
        const evidence = items.flatMap((x) => [...x.row.evidence, ...x.detail!.card.evidence]);
        values.push(
          normalize({ ...selected, evidence }, timestamp, proofs, {
            key,
            aliases: urls.filter((u) => u !== key),
            tickets: [...new Set(items.flatMap((x) => x.detail!.tickets))],
            detail: true,
          }),
        );
        duplicateCards += items.length - 1;
      }
    }
    candidates = values
      .filter(
        (o) =>
          ![o.eventUrl, ...o.identity.aliases].some((url) => {
            const observedAt = detailTimes.get(url);
            return observedAt !== undefined && startedDuringDetail(o, scope, timestamp, observedAt);
          }),
      )
      .sort((a, b) => a.identity.occurrenceKey.localeCompare(b.identity.occurrenceKey));
  }
  return {
    get candidates() {
      return candidates;
    },
    get drops() {
      return drops;
    },
    get duplicateCards() {
      return duplicateCards;
    },
    closure: () => complete,
    get proofs() {
      return proofs;
    },
    parse(page: SourceResult, observedAt = timestamp): ParsedPage {
      complete = false;
      if (scope.kind !== 'date-bounded' || scope.from === null || scope.from < today)
        fail('historical-source-scope-unproved');
      if (page.status !== 200 || !page.contentType?.toLowerCase().includes('text/html'))
        fail('non-html-source-response');
      const evidence: EvidenceRef = {
        sourceId: source.id,
        runId,
        url: page.url,
        captureHash: page.capture.sha256,
        locator: 'complete-selected-programme-response',
        excerpt: null,
      };
      proofs.push(evidence);
      const links: DiscoveryLink[] = [];
      if (new URL(page.url).pathname === '/') {
        if (!expected.has(page.url) || roots.has(page.url)) fail('unexpected-programme-response');
        const inventory = parseInventory(page.body, evidence);
        if (page.url === HOME) {
          expected = new Set(inventory.selectors);
          for (const url of expected) if (url !== HOME) links.push({ url, kind: 'month' });
        } else if (
          JSON.stringify([...inventory.selectors].sort()) !== JSON.stringify([...expected].sort())
        )
          fail('selector-navigation-conflict');
        roots.set(page.url, inventory);
      } else {
        if (!scheduledDetails.has(page.url) || details.has(page.url))
          fail('unexpected-detail-response');
        const known = mergedRows().get(page.url),
          detail = parseDetail(page.body, evidence, known?.unresolved);
        if (!detail.card.title && (known?.unresolved || detail.card.unresolved))
          fail('relocation-destination-unresolved');
        if (detail.card.date && detail.card.show) detailTimes.set(page.url, observedAt);
        if (known) {
          if (
            cardFacts({ ...known, date: known.date ?? detail.card.date }, known.unresolved) !==
            cardFacts(
              {
                ...detail.card,
                title: detail.card.title || known.title,
                date: detail.card.date ?? known.date,
              },
              known.unresolved,
            )
          )
            fail('listing-detail-selected-field-conflict');
          if (!detail.card.date && known.date) {
            if (known.unresolved && detail.card.location !== LOCATION)
              fail('listing-detail-selected-field-conflict');
            detail.card.date = known.date;
            detail.card.rawDate = known.rawDate;
          }
        }
        details.set(page.url, detail);
      }
      const rows = mergedRows(),
        required = new Set<string>();
      for (const teaser of roots.get(HOME)?.teasers ?? [])
        if (!rows.has(teaser.url)) required.add(teaser.url);
      for (const group of groups(rows))
        if (group.length > 1) for (const row of group) required.add(row.url);
      for (const row of rows.values())
        if (row.date === null || (row.unresolved && inScope(row, scope))) required.add(row.url);
      const selectorsClosed = roots.size === expected.size;
      const paired = new Map<string, Reschedule>();
      const retired = new Set<string>();
      if (selectorsClosed) {
        for (const before of rows.values()) {
          const old = details.get(before.url),
            change = old?.dateChange;
          if (
            !before.unresolved ||
            !before.date ||
            before.status !== 'new venue' ||
            !inScope(before, scope) ||
            !before.title ||
            !before.subtitle ||
            !old ||
            !change ||
            cardFacts(before) !== cardFacts(old.card) ||
            !old.card.subtitle ||
            !same(tourTitle(before.subtitle), tourTitle(old.card.subtitle)) ||
            old.tickets.length !== 1 ||
            !promoterPerformance.test(old.tickets[0]!)
          )
            continue;
          const siblings = [...rows.values()].filter(
            (r) => r.url !== before.url && same(r.title, before.title),
          );
          if (siblings.some((r) => !r.date || r.date === before.date)) continue;
          const targets = siblings.filter((r) => r.date?.slice(5) === change.monthDay);
          if (targets.length !== 1) continue;
          const after = targets[0]!;
          // The notice omits the year. Do not extrapolate a cross-year move or pick a competing date.
          if (
            !after.date ||
            after.date <= before.date ||
            after.date.slice(0, 4) !== before.date.slice(0, 4) ||
            !inScope(after, scope) ||
            after.unresolved ||
            after.location !== LOCATION ||
            after.statusText ||
            after.notice ||
            !after.subtitle ||
            !same(tourTitle(before.subtitle), tourTitle(after.subtitle)) ||
            [...roots.values()].some((view) =>
              view.cards.some((copy) => copy.url === after.url && (copy.statusText || copy.notice)),
            )
          )
            continue;
          const next = details.get(after.url);
          if (!next) {
            required.add(after.url);
            continue;
          }
          if (
            next.card.unresolved ||
            next.card.statusText ||
            next.card.notice ||
            next.bodyHasChange ||
            // This is recorded only when the selected detail proves its own date and show clock.
            !detailTimes.has(after.url) ||
            cardFacts(after) !== cardFacts(next.card) ||
            !next.card.subtitle ||
            !same(tourTitle(after.subtitle), tourTitle(next.card.subtitle)) ||
            next.tickets.length !== 1 ||
            next.tickets[0] !== old.tickets[0]
          )
            continue;
          if (paired.has(after.url)) fail('competing-reschedule-pairs');
          paired.set(after.url, {
            before,
            text: change.text,
            evidence: [
              ...before.evidence,
              change.evidence,
              ...after.evidence,
              ...next.card.evidence,
            ],
          });
          retired.add(before.url);
        }
      }
      for (const url of required)
        if (!scheduledDetails.has(url)) {
          scheduledDetails.add(url);
          links.push({ url, kind: 'page' });
        }
      const ready = selectorsClosed && [...scheduledDetails].every((url) => details.has(url));
      compute(ready, ready ? paired : new Map(), ready ? retired : new Set());
      complete = ready;
      const rawRows = mergedRows();
      for (const teaser of roots.get(HOME)?.teasers ?? []) {
        const detail = details.get(teaser.url);
        if (detail && !rawRows.has(teaser.url)) rawRows.set(teaser.url, detail.card);
      }
      // Each required detail emits its own selected URL claim. Alias reconciliation happens only after full graph closure.
      const selectedDetail = details.get(page.url);
      const raw = complete
        ? [...rawRows.values()]
            .filter(
              (card) =>
                !retired.has(card.url) &&
                (details.get(card.url)?.card.title ?? card.title) &&
                card.date,
            )
            .map((card) => {
              const detail = details.get(card.url);
              return normalize(
                detail?.card ?? card,
                timestamp,
                proofs,
                detail ? { tickets: detail.tickets, detail: true } : {},
              );
            })
        : selectedDetail?.card.title && selectedDetail.card.date && !selectedDetail.card.unresolved
          ? [
              normalize(selectedDetail.card, timestamp, proofs, {
                tickets: selectedDetail.tickets,
                detail: true,
              }),
            ]
          : [];
      return {
        observations: raw,
        links,
        termination: 'source-end',
        emptyEvidence: false,
        hydrationMatched: true,
        scopeProven: true,
        locationIds: source.servedLocationIds,
        evidenceLocator: evidence.locator,
      };
    },
  };
}
export async function collectLidoSource(
  request: { runId: RunId; scope: CollectionScope },
  source: SourceDefinition,
  services: LidoServices,
  limits: { maxRequests?: number; maxDurationMs?: number } = {},
): Promise<SourceOutcome> {
  const startedAt = services.clock(),
    parser = createLidoParser(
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
      source: { ...source, ...limits },
      fixture: {
        adapterVersion: VERSION,
        passed: true,
        reference: 'lido-audit/manifest.json + lido-adapter.test.ts',
      },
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
                locator: 'rejected-selected-lido-fields',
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
  if (!parser.closure()) {
    markSourceIncomplete(outcome);
    outcome.diagnostics.push({
      code: 'lido-required-graph-incomplete',
      message: 'Every advertised inventory and required selected detail must close',
      evidence: [],
    });
  }
  outcome.observations = parser.candidates;
  if (parser.closure() && !outcome.observations.length)
    for (const partition of outcome.partitions) partition.emptyEvidence = [...parser.proofs];
  for (const partition of outcome.partitions) {
    partition.recordCount = outcome.observations.length;
    partition.duplicateCount += parser.duplicateCards;
    const dates = outcome.observations.map((o) => o.facts.schedule.show!.localDate).sort();
    partition.publishedDateExtrema = { from: dates[0] ?? null, to: dates.at(-1) ?? null };
  }
  if (previous?.status === 'success' && previous.adapterVersion === VERSION) {
    const current = outcome.observations;
    const keys = (n: SourceOccurrence) => [n.identity.occurrenceKey, ...n.identity.aliases];
    const overlap = (a: SourceOccurrence, b: SourceOccurrence) =>
      keys(a).some((k) => keys(b).includes(k));
    if (
      JSON.stringify(previous.requestedScope) === JSON.stringify(request.scope) &&
      previous.observations.length >= 10 &&
      current.length < previous.observations.length * 0.7
    ) {
      markSourceIncomplete(outcome);
      outcome.diagnostics.push({
        code: 'count-drop-review',
        message: 'Selected upcoming occurrence count fell beyond the reviewed threshold',
        evidence: [],
      });
    }
    // Retain accepted source-level alias memory too: the next baseline comes from this detailed source outcome.
    for (const next of current) {
      const old = previous.observations.filter((o) => overlap(o, next));
      if (old.length > 1) {
        markSourceIncomplete(outcome);
        outcome.diagnostics.push({
          code: 'accepted-source-identities-merge-review',
          message:
            'Current corroboration would merge previously distinct accepted source identities',
          evidence: next.evidence,
        });
        continue;
      }
      if (old.length === 1 && current.filter((n) => overlap(old[0]!, n)).length === 1) {
        next.identity.aliases = [
          ...new Set([
            ...old[0]!.identity.aliases,
            old[0]!.identity.occurrenceKey,
            ...next.identity.aliases,
          ]),
        ].filter((k) => k !== next.identity.occurrenceKey);
        next.id = old[0]!.id;
        next.firstSeenAt = old[0]!.firstSeenAt;
      }
    }
    for (const old of previous.observations) {
      const oldDate = old.facts.schedule.show?.localDate;
      if (
        oldDate &&
        request.scope.kind === 'date-bounded' &&
        ((request.scope.from !== null && oldDate < request.scope.from) ||
          (request.scope.to !== null && oldDate > request.scope.to))
      )
        continue;
      const matched = current.filter((n) => overlap(old, n));
      if (matched.length === 1) {
        const after = matched[0]!;
        if (
          old.facts.notices.some((n) => !after.facts.notices.some((next) => next.kind === n.kind))
        ) {
          outcome.diagnostics.push({
            code: 'lido-notice-no-longer-present',
            message: 'A previously observed change notice is absent from the selected card',
            evidence: after.evidence,
          });
        }
        outcome.diagnostics.push(...optionalFieldLoss(old, after));
      }
      if (matched.length > 1) {
        markSourceIncomplete(outcome);
        outcome.diagnostics.push({
          code: 'accepted-alias-split-review',
          message: 'Previously corroborated source aliases now claim distinct performances',
          evidence: matched.flatMap((n) => n.evidence),
        });
      }
      if (!matched.length) {
        const competing = current.filter(
          (n) =>
            same(n.facts.title, old.facts.title) &&
            n.facts.schedule.show?.localDate === old.facts.schedule.show?.localDate &&
            n.facts.schedule.show?.localTime === old.facts.schedule.show?.localTime &&
            JSON.stringify(n.facts.locationIds) === JSON.stringify(old.facts.locationIds),
        );
        if (competing.length) {
          markSourceIncomplete(outcome);
          outcome.diagnostics.push({
            code: 'occurrence-url-continuity-review',
            message:
              'A missing prior source URL has a competing selected slot without proven continuity',
            evidence: competing.flatMap((n) => n.evidence),
          });
        }
      }
    }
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
export const lidoAdapter: ProviderAdapter<LidoServices> = {
  definition: lidoRegistry.providers[0]!,
  async collect(request, services) {
    const source = await collectLidoSource(request, lidoRegistry.sources[0]!, services);
    return providerStageSync(
      services.telemetry,
      'validation',
      () =>
        gateLegacyProviders({
          registry: lidoRegistry,
          ...request,
          startedAt: source.startedAt,
          finishedAt: services.clock(),
          sources: [source],
        })[0]!,
    );
  },
};
