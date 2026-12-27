import { sha256 as hash } from '../../parsing/primitives.js';
import {
  resolveLegacyBerlinTime,
  EventTimeSchema,
  SourceOccurrenceSchema,
  type EventTime,
  type EventFacts,
  type SourceOccurrence,
  type EvidenceRef,
  type LocationId,
  type Diagnostic,
} from '@raus-in-berlin/events';
import { droppedRow } from '../../parsing/event-rows.js';
import { classifyNotice } from '../../parsing/notices.js';
import { officialUrl } from '../../parsing/official-url.js';
import {
  findNodes as rawFind,
  attr,
  tag,
  cls,
  parseHtmlBytes,
  createHtmlReaders,
  type HtmlNode,
} from '../../parsing/html.js';
import { factsWithoutNoticeEvidence } from '../../events/facts-projection.js';
import { SourceError } from '../../sources/transport.js';
import { HOME, SOURCE, LOCATION, BOX1, BOX2, HUXLEYS } from './definition.js';
export function fail(code: string): never {
  throw new SourceError('policy', code);
}
const hidden = (n: HtmlNode): boolean => {
  for (let p: HtmlNode | null = n; p; p = p.parent) {
    if (
      ['script', 'style', 'template', 'noscript'].some((t) => tag(p!, t)) ||
      attr(p, 'hidden') !== undefined ||
      attr(p, 'aria-hidden')?.toLowerCase() === 'true' ||
      /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!important)?\s*(?:;|$)/i.test(
        attr(p, 'style') ?? '',
      )
    )
      return true;
  }
  return false;
};
const { find, one, clean, text } = createHtmlReaders({
  hidden,
  isBlock: (n) => 'name' in n && /^(p|div|section|article|li|ul|ol|h[1-6])$/.test(n.name),
  fail,
});
function noticeLines(node: HtmlNode): string[] {
  const render = (n: HtmlNode): string => {
    if (hidden(n)) return '';
    if (tag(n, 'br')) return '\n';
    const value = 'children' in n ? n.children.map(render).join('') : text(n);
    return tag(n, 'p') || tag(n, 'div') ? `\n${value}\n` : value;
  };
  return render(node)
    .split(/\n+/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}
export function civilTime(date: string, time: string | null, rawText: string): EventTime {
  const d = new Date(date + 'T12:00:00Z');
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(d.getTime()) ||
    d.toISOString().slice(0, 10) !== date
  )
    fail('invalid-civil-date');
  const base = {
    localDate: date,
    localTime: time,
    timezone: 'Europe/Berlin' as const,
    rawText,
    interpretation:
      'Gretchen selected full-year visible date and labelled Berlin clocks; calendar plugin doors/default end are not show/end authority',
  };
  if (time === null)
    return EventTimeSchema.parse({ ...base, resolution: 'date_only', instant: null, offset: null });
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) fail('invalid-civil-time');
  return EventTimeSchema.parse({ ...base, ...resolveLegacyBerlinTime(date, time) });
}
function detail(input: string): { id: string; url: string } {
  const u = officialUrl(input, HOME);
  if (
    u.pathname !== '/detail.php' ||
    [...u.searchParams.keys()].join(',') !== 'id' ||
    !/^[1-9]\d*$/.test(u.searchParams.get('id') ?? '')
  )
    fail('unsupported-detail-identity');
  return { id: u.searchParams.get('id')!, url: u.href };
}
export interface Row {
  id: string | null;
  url: string;
  date: string;
  show: string | null;
  doors: string | null;
  rawDate: string;
  title: string;
  labels: string | null;
  lineups: string[];
  rooms: string[];
  locations: LocationId[];
  notices: EventFacts['notices'];
  availability: EventFacts['availability'];
  lifecycle: EventFacts['lifecycle'];
  evidence: EvidenceRef[];
  warnings: Diagnostic[];
}
export function parseProgramme(
  body: Uint8Array,
  url: string,
  evidence: EvidenceRef,
  onDrop: (diagnostic: Diagnostic, date: string | null) => void = () => {},
): Row[] {
  if (officialUrl(url, HOME).href !== HOME) fail('unexpected-programme-url');
  const source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body),
    doc = parseHtmlBytes(body);
  if (!/<\/body>\s*<\/html>\s*$/i.test(source)) fail('truncated-programme-document');
  one(doc, (n) => attr(n, 'id') === 'footer', 'programme-footer-cardinality');
  const main = one(doc, (n) => attr(n, 'id') === 'main', 'programme-main-cardinality'),
    dates = one(main, (n) => cls(n, 'dates'), 'programme-dates-cardinality');
  const direct = (n: HtmlNode) => ('children' in n ? n.children.filter((c) => 'name' in c) : []);
  if (direct(main).length !== 1 || direct(main)[0] !== dates) fail('unsupported-main-node');
  const cards = direct(dates);
  if (!cards.length) fail('empty-programme-unproven');
  if (cards.some((n) => !tag(n, 'div') || attr(n, 'class') !== 'gig' || hidden(n)))
    fail('unsupported-programme-node');
  if (rawFind(doc, (n) => cls(n, 'gig')).length !== cards.length) fail('programme-card-closure');
  if (
    find(
      doc,
      (n) =>
        attr(n, 'rel')?.split(/\s+/).includes('next') === true ||
        /pagination|load-more|loadmore|next-page/i.test(attr(n, 'class') ?? '') ||
        attr(n, 'data-next') !== undefined ||
        attr(n, 'data-next-page') !== undefined,
    ).length
  )
    fail('unsupported-programme-continuation');
  for (const a of find(doc, (n) => tag(n, 'a'))) {
    const href = attr(a, 'href');
    if (!href) continue;
    let u: URL;
    try {
      u = new URL(href, HOME);
    } catch {
      continue;
    }
    if (
      u.origin === new URL(HOME).origin &&
      ([...u.searchParams.keys()].some((k) =>
        /^(page|paged|offset|cursor|month|monat)$/i.test(k),
      ) ||
        /^\/(page|events)\/\d+\/?$/.test(u.pathname))
    )
      fail('unsupported-programme-continuation');
  }
  const seen = new Set<string>(),
    rows = cards.flatMap((card, index) => {
      if (
        rawFind(card, (n) =>
          ['date', 'title', 'box', 'lineup', 'rotated', 'promoter'].some((c) => cls(n, c)),
        ).some(hidden)
      )
        fail('hidden-selected-fields');
      const allowedChildren = (node: HtmlNode, allowed: (n: HtmlNode) => boolean) => {
        if (
          'children' in node &&
          node.children.some(
            (n) =>
              !hidden(n) &&
              (('name' in n && !allowed(n)) || (n.type === 'text' && clean(n) !== '')),
          )
        )
          fail('unsupported-selected-structure');
      };
      allowedChildren(
        card,
        (n) =>
          (tag(n, 'div') && (cls(n, 'gig_top') || cls(n, 'gig_main'))) ||
          (tag(n, 'p') && cls(n, 'footer')) ||
          (tag(n, 'a') && cls(n, 'info')) ||
          tag(n, 'script'),
      );
      const header = one(card, (n) => cls(n, 'gig_top'), 'selected-header-cardinality'),
        content = one(card, (n) => cls(n, 'gig_main'), 'selected-content-cardinality'),
        titleNode = one(content, (n) => cls(n, 'title'), 'selected-title-cardinality'),
        h2 = one(titleNode, (n) => tag(n, 'h2'), 'selected-title-cardinality');
      const anchors = find(h2, (n) => tag(n, 'a'));
      if (anchors.length > 1) fail('selected-identity-cardinality');
      const title = clean(h2),
        href = anchors[0] ? attr(anchors[0], 'href')?.trim() : null;
      let identity = href ? detail(href) : null;
      // Inspect every detail link, including absolute variants, so a new competing ID cannot hide in a different presentation.
      const detailLinks = find(card, (n) => tag(n, 'a')).flatMap((link) => {
        const href = attr(link, 'href');
        if (!href) return [];
        let u: URL;
        try {
          u = new URL(href, HOME);
        } catch {
          return [];
        }
        return u.pathname === '/detail.php' ? [{ link, claim: detail(u.href) }] : [];
      });
      identity ??= detailLinks.find(({ link }) => cls(link, 'info'))?.claim ?? null;
      if (detailLinks.some(({ claim }) => claim.id !== identity?.id))
        fail('selected-detail-identity-conflict');
      if (identity) {
        if (seen.has(identity.id)) fail('duplicate-native-performance');
        seen.add(identity.id);
      }
      const dates = find(header, (n) => cls(n, 'date'));
      if (dates.length > 1) fail('selected-date-cardinality');
      const rawDate = dates[0] ? clean(dates[0]) : '',
        match = /^(So\.|Mo\.|Di\.|Mi\.|Do\.|Fr\.|Sa\.) (\d{2})\.(\d{2})\.(\d{4})(?=\s|$)/.exec(
          rawDate,
        );
      const date = match ? `${match[4]}-${match[3]}-${match[2]}` : null;
      if (date) {
        civilTime(date, null, rawDate);
        if (
          match![1] !==
          ['So.', 'Mo.', 'Di.', 'Mi.', 'Do.', 'Fr.', 'Sa.'][
            new Date(date + 'T12:00:00Z').getUTCDay()
          ]
        )
          fail('selected-weekday-conflict');
      }
      const optionalClock = (label: string) => {
        const claims = [...rawDate.matchAll(new RegExp(`(?:^|\\s)${label}:\\s*(\\S+)`, 'g'))];
        const clock = claims[0]?.[1];
        return claims.length === 1 && clock && /^(?:[01]\d|2[0-3])\.[0-5]\d$/.test(clock)
          ? clock.replace('.', ':')
          : null;
      };
      const doors = optionalClock('Doors'),
        show = optionalClock('Show');
      const block = one(
        content,
        (n) => cls(n, 'text') && cls(n, 'nano-content'),
        'selected-text-cardinality',
      );
      if (direct(block).some((n) => !['title', 'box', 'lineup'].some((c) => cls(n, c))))
        fail('unsupported-selected-content');
      allowedChildren(
        header,
        (n) =>
          (tag(n, 'span') && ['back', 'date', 'links', 'img'].some((c) => cls(n, c))) ||
          (tag(n, 'br') && cls(n, 'clear')),
      );
      const scroll = one(
        content,
        (n) => cls(n, 'scroll') && cls(n, 'nano'),
        'selected-scroll-cardinality',
      );
      allowedChildren(content, (n) => n === scroll);
      allowedChildren(scroll, (n) => n === block || (tag(n, 'p') && cls(n, 'info')));
      const labels =
        'children' in titleNode
          ? titleNode.children
              .filter((n) => n !== h2)
              .map(text)
              .join('')
              .replace(/\s+/g, ' ')
              .trim()
          : '';
      const lineupNodes = find(content, (n) => cls(n, 'lineup')),
        lineupLines = lineupNodes.flatMap(noticeLines),
        lineups = lineupNodes.map(clean).filter(Boolean),
        roomImages = find(content, (n) => cls(n, 'box')).flatMap((n) =>
          find(n, (c) => tag(c, 'img')),
        ),
        rooms = roomImages.map((n) => attr(n, 'alt') ?? '');
      const knownRooms = [
        ...new Set(
          rooms.filter(
            (room, i) =>
              ['BOX1', 'BOX2'].includes(room) &&
              attr(roomImages[i]!, 'src') === `/css/images/${room.toLowerCase()}.svg`,
          ),
        ),
      ];
      let locations: LocationId[] = knownRooms.length
        ? knownRooms.map((r) => (r === 'BOX1' ? BOX1 : BOX2))
        : [LOCATION];
      const selected = {
          ...evidence,
          locator: identity
            ? `#main .dates > .gig h2 a[href="detail.php?id=${identity.id}"] + selected date/lineup/room/badge/promoter`
            : `row:${index + 1}`,
        },
        notices: EventFacts['notices'] = [],
        badges = find(header, (n) => cls(n, 'rotated')).map(clean);
      if (badges.length > 1 || badges[0] === '') fail('unsupported-selected-badge');
      const classification = badges[0]
        ? classifyNotice(
            badges[0],
            (text) => (['Ausverkauft', 'Abgesagt', 'Verschoben'].includes(text) ? text : undefined),
            selected,
          )
        : null;
      const fallback = classification && 'notice' in classification ? classification : null;
      if (fallback) notices.push(fallback.notice);
      let lifecycle: EventFacts['lifecycle'] = 'unknown',
        availability: EventFacts['availability'] = 'unknown';
      const badge =
        classification && 'recognized' in classification ? classification.recognized : null;
      const postponedTitle =
        badge === 'Verschoben' ? / \/\/ (Postponed to (\d{2}\.\d{2}\.\d{4}))$/.exec(title) : null;
      const datedPostponement = postponedTitle
        ? `Das Konzert wird auf den ${postponedTitle[2]} verschoben. Tickets behalten Gültigkeit oder können da zurückgegeben werden, wo sie gekauft wurden.`
        : null;
      const postponements =
        badge === 'Verschoben'
          ? lineups.filter(
              (s) =>
                s === datedPostponement ||
                /^Leider muss .+ die bevorstehenden Termine aus gesundheitlichen Gründen verschieben\. Wir entschuldigen uns für etwaige Unannehmlichkeiten\. Der neue Termin in Berlin ist der \d{1,2}\. \p{L}+ \d{4}\. Tickets behalten ihre Gültigkeit oder können zurückgegeben werden, wo sie gekauft wurden\.$/u.test(
                  s,
                ),
            )
          : [];
      if (badge === 'Verschoben') {
        if (postponements.length > 1) fail('unsupported-combined-notice');
        if (postponedTitle && postponements[0] === datedPostponement) {
          const target = postponedTitle[2]!.split('.').reverse().join('-');
          civilTime(target, null, postponements[0]);
          if (date && target <= date) fail('reschedule-date-conflict');
        }
        // This card still describes the old slot. Only the separately published replacement card supplies its schedule and ID.
        lifecycle = 'postponed';
        notices.push({
          kind: 'postponement',
          text: postponements[0] ?? postponedTitle?.[1] ?? badge,
          priorSchedule: date
            ? {
                show: civilTime(date, show, rawDate),
                doors: doors ? civilTime(date, doors, `Doors: ${doors}`) : null,
                end: null,
                rawDateText: rawDate,
              }
            : null,
          priorLocationIds: [],
          replacementOccurrenceId: null,
          evidence: [selected],
        });
      }
      const refund = 'Tickets können da zurückgegeben werden, wo sie gekauft wurden.';
      const cancellation = lineupLines.filter(
        (s) =>
          s === refund ||
          s === `Das Konzert wurde leider abgesagt. ${refund}` ||
          s === `Leider entfällt das Konzert. ${refund}`,
      );
      // Refund copy alone does not name the change; bind it to the badged native occurrence.
      const refundOnly = cancellation[0] === refund;
      if (cancellation.length) {
        if (cancellation.length !== 1 || badge !== 'Abgesagt' || (refundOnly && !identity))
          fail('cancellation-context-conflict');
        lifecycle = 'cancelled';
        notices.push({
          kind: 'cancellation',
          text: cancellation[0]!,
          priorSchedule: null,
          priorLocationIds: [],
          replacementOccurrenceId: null,
          evidence: [selected],
        });
      }
      if (badge === 'Abgesagt' && !cancellation.length) fail('unsupported-cancellation-notice');
      const sold = lineupLines.filter((s) => /^Ausverkauft\s*[-–]\s*keine Abendkasse$/.test(s));
      if (sold.length) {
        if (sold.length !== 1 || badge !== 'Ausverkauft') fail('availability-context-conflict');
        availability = 'sold_out';
      } else if (badge === 'Ausverkauft') fail('availability-context-conflict');
      const replacements = lineupLines.filter((s) => s.startsWith('Ersatztermin vom '));
      if (replacements.length) {
        if (replacements.length !== 1 || lifecycle !== 'unknown')
          fail('unsupported-combined-notice');
        const m = /^Ersatztermin vom (\d{2})\.(\d{2})\.(\d{4})$/.exec(replacements[0]!);
        if (!m) fail('unsupported-reschedule-notice');
        const note = m[0].trim(),
          prior = civilTime(`${m[3]}-${m[2]}-${m[1]}`, null, note);
        if (date && prior.localDate >= date) fail('reschedule-date-conflict');
        lifecycle = 'rescheduled';
        notices.push({
          kind: 'reschedule',
          text: note,
          priorSchedule: { show: prior, doors: null, end: null, rawDateText: note },
          priorLocationIds: [],
          replacementOccurrenceId: null,
          evidence: [selected],
        });
      }
      const offsite = 'Das Konzert findet im Huxleys am Hermannplatz statt.',
        moved = lineupLines.filter((s) => s === offsite),
        promoter = clean(one(card, (n) => cls(n, 'promoter'), 'selected-promoter-cardinality'));
      if (moved.length) {
        if (
          moved.length !== 1 ||
          !title.endsWith('@ HUXLEYS') ||
          promoter !== 'Veranstalter*in: Gretchen @ Huxleys' ||
          lifecycle !== 'unknown'
        )
          fail('offsite-context-conflict');
        locations = [HUXLEYS];
        notices.push({
          kind: 'other',
          text: offsite,
          priorSchedule: null,
          priorLocationIds: [],
          replacementOccurrenceId: null,
          evidence: [selected],
        });
      } else if (/huxleys|@|verlegt/i.test(promoter) || /@ HUXLEYS/i.test(title))
        fail('offsite-context-conflict');
      if (
        (moved.length || replacements.length || badge === 'Verschoben' || refundOnly) &&
        lineupLines.some((s) =>
          /^(?:nicht|nein|kein(?:e[rmns]?)?|doch nicht|not|never|false|falsch)\b|\b(?:ist falsch|nicht korrekt|does not|is not|not taking place)\b/i.test(
            s,
          ),
        )
      )
        fail('contradictory-selected-notice');
      // Recognized operational clauses are removed before screening for additional/negated change facts.
      const remainder = [
        postponedTitle ? title.slice(0, postponedTitle.index) : title,
        labels,
        ...lineups.filter((s) => s !== postponements[0]),
      ]
        .join(' ')
        .replace(/ \/\/ CANCELLED$/, '')
        .replace(' // CANCELLED ', ' ')
        .replace(cancellation[0] ?? '\u0000', '')
        .replace(sold[0] ?? '\u0000', '')
        .replace(notices.find((n) => n.kind === 'reschedule')?.text ?? '\u0000', '')
        .replace(offsite, '')
        .replaceAll('@ HUXLEYS', '');
      if (
        /abgesagt|entfällt|cancelled|canceled|ausverkauft|sold\s*out|verschoben|verschieb(?:en|ung)|postponed|verlegt|ersatztermin|huxleys|findet.{0,60}statt/i.test(
          remainder,
        )
      )
        fail('unsupported-selected-change');
      if (title.endsWith(' // CANCELLED') && !cancellation.length)
        fail('cancellation-context-conflict');
      if (!title || !date) {
        onDrop(droppedRow(!title ? 'missing-title' : 'missing-date', evidence, index + 1), date);
        for (const notice of notices)
          onDrop(
            { code: 'dropped-row-status-notice', message: notice.text, evidence: notice.evidence },
            date,
          );
        return [];
      }
      const warnings: Diagnostic[] = fallback ? [fallback.diagnostic] : [];
      if (!knownRooms.length && !moved.length)
        warnings.push({
          code: 'room-fallback',
          message: 'No recognized room; using the main venue location',
          evidence: [selected],
        });
      if (!show)
        warnings.push({
          code: 'optional-show-time-missing',
          message: 'Show time not published',
          evidence: [selected],
        });
      if (!doors)
        warnings.push({
          code: 'optional-doors-time-missing',
          message: 'No usable labelled doors time',
          evidence: [selected],
        });
      if (!identity)
        warnings.push({
          code: 'programme-url-fallback',
          message: 'No own event URL; using the official programme',
          evidence: [selected],
        });
      return [
        {
          id: identity?.id ?? null,
          url: identity?.url ?? officialUrl(HOME, HOME).href,
          date,
          show,
          doors,
          rawDate,
          title,
          labels: labels || null,
          lineups,
          rooms: knownRooms,
          locations,
          notices,
          availability: fallback ? 'unknown' : availability,
          lifecycle: fallback ? 'unknown' : lifecycle,
          evidence: [selected],
          warnings,
        } satisfies Row,
      ];
    });
  for (const a of find(doc, (n) => tag(n, 'a') && cls(n, 'info'))) {
    if (!seen.has(detail(attr(a, 'href') ?? '').id)) fail('programme-link-closure');
  }
  for (const slide of find(doc, (n) => cls(n, 'slide-header'))) {
    const parent = slide.parent;
    if (!parent || !tag(parent, 'a') || !seen.has(detail(attr(parent, 'href') ?? '').id))
      fail('featured-programme-closure');
  }
  return rows;
}
export function normalize(row: Row, timestamp: string): SourceOccurrence {
  const facts: EventFacts = {
    kind: 'performance',
    title: row.title,
    description: null,
    schedule: {
      show: civilTime(row.date, row.show, row.rawDate),
      doors: row.doors ? civilTime(row.date, row.doors, `Doors: ${row.doors}`) : null,
      end: null,
      rawDateText: row.rawDate,
    },
    locationIds: row.locations,
    lifecycle: row.lifecycle,
    availability: row.availability,
    sourceLabels: [
      ...(row.labels ? [{ field: 'programme_label', value: row.labels }] : []),
      ...row.rooms.map((value) => ({ field: 'programme_room', value })),
      ...row.lineups.map((value) => ({ field: 'programme_lineup', value })),
    ],
    notices: row.notices,
  };
  const key = row.id ?? `programme-${hash(JSON.stringify([row.url, row.date, row.title]))}`;
  return SourceOccurrenceSchema.parse({
    schemaVersion: 1,
    id: `observation:gretchen-${hash(key)}`,
    identity: {
      sourceId: SOURCE,
      occurrenceKey: `gretchen:${key}`,
      keyStrength: row.id ? 'native_performance_id' : 'fallback',
      nativePerformanceId: row.id,
      productionId: null,
      aliases: [],
    },
    eventUrl: row.url,
    detailUrl: null,
    ticketUrls: [],
    facts,
    evidence: row.evidence,
    payloadHash: hash(JSON.stringify({ facts: factsWithoutNoticeEvidence(facts) })),
    firstSeenAt: timestamp,
    lastSeenAt: timestamp,
    lastConfirmedAt: timestamp,
    lastConfirmedRunId: row.evidence[0]!.runId,
  });
}
