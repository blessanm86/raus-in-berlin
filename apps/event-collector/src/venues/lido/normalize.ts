import { germanMonths, sha256 as hash } from '../../parsing/primitives.js';
import {
  resolveLegacyBerlinTime,
  EventTimeSchema,
  LocalDateSchema,
  SourceOccurrenceSchema,
  type EventTime,
  type EvidenceRef,
  type SourceOccurrence,
  type SourceLabel,
  type LocationId,
} from '@raus-in-berlin/events';
import { factsWithoutNoticeEvidence } from '../../events/facts-projection.js';
import { deriveSourceIdentity } from '../../events/identity.js';
import { HOME, SOURCE, LOCATION, OFFSITE } from './definition.js';
import {
  attr,
  tag,
  cls,
  document,
  find,
  one,
  clean,
  fail,
  detailURL,
  selectorURL,
  ticketURL,
  eventimPerformance,
  type Node,
} from './html.js';
export { hash };
const months = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
].map((month, index) => [month, germanMonths[index]!]);
const longWeekdays = [
    ['Sun', 'So'],
    ['Mon', 'Mo'],
    ['Tue', 'Di'],
    ['Wed', 'Mi'],
    ['Thu', 'Do'],
    ['Fri', 'Fr'],
    ['Sat', 'Sa'],
  ],
  shortWeekdays = [['Su', 'So'], ['Mo'], ['Tu', 'Di'], ['We', 'Mi'], ['Th', 'Do'], ['Fr'], ['Sa']];
export function berlinTime(date: string, time: string | null, rawText: string): EventTime {
  if (!LocalDateSchema.safeParse(date).success) fail('invalid-civil-date');
  const base = {
    localDate: date,
    localTime: time,
    timezone: 'Europe/Berlin' as const,
    rawText,
    interpretation:
      'Lido selected visible civil date and labelled clock; structured UTC suffix and URL slug are not schedule authority',
  };
  if (time === null)
    return EventTimeSchema.parse({ ...base, resolution: 'date_only', instant: null, offset: null });
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) fail('invalid-civil-time');
  return EventTimeSchema.parse({ ...base, ...resolveLegacyBerlinTime(date, time) });
}
const get = (n: Node, c: string) =>
  one(n, (x) => cls(x, c), 'missing-or-ambiguous-' + c.replaceAll('_', '-'));
const optional = (n: Node, c: string) => {
  const values = find(n, (x) => cls(x, c));
  if (values.length > 1) fail('ambiguous-selected-field');
  return values[0] ? clean(values[0]) : null;
};
function clock(n: Node, kind: 'Doors' | 'Start') {
  const role: Record<string, 'Doors' | 'Start'> = {
    Doors: 'Doors',
    Einlass: 'Doors',
    Start: 'Start',
  };
  const values = find(n, (x) => cls(x, 'event-ticket__meta__times__time'));
  const rows = values.filter(
    (x) => role[clean(get(x, 'event-ticket__meta__times__time__label'))] === kind,
  );
  for (const row of values)
    if (!Object.hasOwn(role, clean(get(row, 'event-ticket__meta__times__time__label'))))
      fail('unknown-clock-label');
  if (rows.length > 1) fail('ambiguous-selected-clock');
  if (!rows.length) return null;
  const value = clean(get(rows[0]!, 'event-ticket__meta__times__time__value'));
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) fail('invalid-selected-clock');
  return { value, raw: clean(rows[0]!) };
}
export interface Card {
  url: string;
  title: string;
  subtitle: string | null;
  date: string | null;
  rawDate: string;
  show: string | null;
  doors: string | null;
  status: string | null;
  statusText: string | null;
  type: string | null;
  showRaw: string | null;
  doorsRaw: string | null;
  location: LocationId;
  notice: string | null;
  unresolved: boolean;
  evidence: EvidenceRef[];
}
// Recognize known meanings without requiring a badge or catalogue of every wording.
const statusForms = new Map([
  ['sold out', 'sold out'],
  ['ausverkauft', 'sold out'],
  ['new venue', 'new venue'],
  ['verlegt', 'new venue'],
  ['relocated', 'new venue'],
  ['abgesagt', 'cancelled'],
  ['cancelled', 'cancelled'],
  ['canceled', 'cancelled'],
  ['verschoben', 'postponed'],
  ['postponed', 'postponed'],
]);
export const cardFacts = (r: Card, loose = false) =>
  JSON.stringify([
    r.title,
    r.date,
    r.show,
    r.doors,
    r.type === 'Konzert' ? 'Concert' : r.type,
    loose ? null : r.location,
  ]);
export const slot = (r: Card) =>
  JSON.stringify([
    r.title.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim(),
    r.date,
    r.show,
  ]);
export function parseCard(n: Node, evidence: EvidenceRef): Card {
  const desktop = get(n, 'event-ticket__meta--desktop'),
    dateNode = get(desktop, 'event-ticket__meta__date');
  const day = clean(get(dateNode, 'event-ticket__meta__date__day')),
    month = clean(get(dateNode, 'event-ticket__meta__date__month')),
    year = clean(get(dateNode, 'event-ticket__meta__date__year'));
  if (
    (day && !/^\d{2}$/.test(day)) ||
    (month && !months.some((values) => values.includes(month))) ||
    (year && !/^\d{4}$/.test(year))
  )
    fail('invalid-visible-date');
  const monthNumber = month
    ? String(months.findIndex((values) => values.includes(month)) + 1).padStart(2, '0')
    : '';
  let date = year && monthNumber && day ? `${year}-${monthNumber}-${day}` : null;
  if (date && !LocalDateSchema.safeParse(date).success) fail('invalid-civil-date');
  const showClock = clock(desktop, 'Start'),
    doorsClock = clock(desktop, 'Doors'),
    show = showClock?.value ?? null,
    doors = doorsClock?.value ?? null,
    sorting = attr(n, 'data-realdate');
  const mobile = get(n, 'event-ticket__meta--mobile'),
    md = get(mobile, 'event-ticket__meta__date');
  const mobileDate = clean(get(md, 'event-ticket__meta__date__day-month')),
    sortDate = sorting?.slice(0, 10);
  const dayMonth = (d: string) => `${d.slice(8)}.${d.slice(5, 7)}.`;
  if (
    !date &&
    sortDate &&
    LocalDateSchema.safeParse(sortDate).success &&
    mobileDate === dayMonth(sortDate)
  ) {
    if (
      (year && year !== sortDate.slice(0, 4)) ||
      (monthNumber && monthNumber !== sortDate.slice(5, 7)) ||
      (day && day !== sortDate.slice(8))
    )
      fail('sorting-visible-date-or-doors-conflict');
    date = sortDate;
  }
  if (date) {
    const weekday = new Date(date + 'T12:00:00Z').getUTCDay(),
      desktopWeekday = clean(get(desktop, 'event-ticket__meta__day')),
      mobileWeekday = clean(get(md, 'event-ticket__meta__date__day'));
    if (desktopWeekday && !shortWeekdays[weekday]!.includes(desktopWeekday))
      fail('visible-weekday-mismatch');
    if (
      (mobileWeekday && !longWeekdays[weekday]!.includes(mobileWeekday)) ||
      (mobileDate && mobileDate !== dayMonth(date))
    )
      fail('responsive-schedule-conflict');
  }
  if (
    sorting &&
    (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} [+-]\d{4}$/.test(sorting) ||
      (date !== null && sorting.slice(0, 10) !== date) ||
      (doors !== null && sorting.slice(11, 16) !== doors))
  )
    fail('sorting-visible-date-or-doors-conflict');
  if (
    (clock(mobile, 'Start')?.value ?? null) !== show ||
    (clock(mobile, 'Doors')?.value ?? null) !== doors
  )
    fail('responsive-schedule-conflict');
  const titleNode = get(n, 'event-ticket__content__title'),
    anchor = one(titleNode, (x) => tag(x, 'a'), 'missing-title-link'),
    title = clean(anchor);
  const url = detailURL(attr(anchor, 'href') ?? ''),
    subtitle = optional(n, 'event-ticket__content__subtitle'),
    badges = find(n, (x) => cls(x, 'event-ticket__content__status__label'))
      .map(clean)
      .filter(Boolean),
    statusText = [...new Set(badges)].join(' · ') || null,
    type = optional(n, 'event-ticket__type__label');
  const meanings = badges.map((badge) => statusForms.get(badge.toLowerCase()));
  const status = meanings.includes('new venue') ? 'new venue' : (meanings[0] ?? null);
  let location: LocationId = LOCATION,
    notice: string | null = null,
    unresolved = false;
  if (status === 'new venue' || /^(?:hochverlegt|verlegt|relocated)\b/i.test(subtitle ?? '')) {
    if (subtitle === null) unresolved = true;
    else {
      const announcement = subtitle;
      const patterns: [RegExp, keyof typeof OFFSITE][] = [
        [/HOCHVERLEGT INS KESSELHAUS\./i, 'KESSELHAUS'],
        [/HOCHVERLEGT INS COLUMBIA THEATER\./i, 'COLUMBIA THEATER'],
        [
          /Aufgrund der großen Nachfrage hochverlegt in den Festsaal Kreuzberg\./i,
          'FESTSAAL KREUZBERG',
        ],
      ];
      const matches = patterns.filter(([pattern]) => pattern.test(announcement));
      if (
        matches.length === 0 &&
        !/\b(?:hochverlegt|verlegt|relocated|new venue|verschoben|abgesagt|cancell?ed|postponed|rescheduled)\b/i.test(
          announcement,
        )
      ) {
        // A promotional subtitle cannot settle the move indicated by the badge.
        unresolved = true;
      } else {
        if (matches.length !== 1 || /\b(?:nicht|vielleicht|wenn|eventuell)\b/i.test(announcement))
          fail('unsupported-relocation-notice');
        location = OFFSITE[matches[0]![1]];
        notice = subtitle;
      }
    }
    if (meanings.includes('cancelled') || meanings.includes('postponed'))
      fail('unsupported-relocation-notice');
  } else if (subtitle && /\b(?:verschoben|abgesagt|cancelled|canceled|postponed)\b/i.test(subtitle))
    notice = subtitle;
  return {
    url,
    title,
    subtitle,
    date,
    rawDate: clean(dateNode) || date || '',
    show,
    doors,
    showRaw: showClock?.raw ?? null,
    doorsRaw: doorsClock?.raw ?? null,
    status,
    statusText,
    type,
    location,
    notice,
    unresolved,
    evidence: [
      { ...evidence, locator: 'article.event-ticket selected desktop/mobile fields: ' + url },
    ],
  };
}
export interface Inventory {
  cards: Card[];
  selectors: string[];
  teasers: { url: string; title: string; clock: string; label: string }[];
}
export function parseInventory(body: Uint8Array, evidence: EvidenceRef): Inventory {
  const doc = document(body);
  if (
    find(
      doc,
      (n) =>
        (tag(n, 'a') && attr(n, 'rel')?.split(/\s+/).includes('next')) ||
        /\b(?:pagination|load-more|infinite-scroll)\b/.test(attr(n, 'class') ?? '') ||
        attr(n, 'data-next-page') !== undefined,
    ).length
  )
    fail('unknown-programme-continuation');
  const menu = get(doc, 'filter__month__list'),
    links = find(menu, (n) => tag(n, 'a') && cls(n, 'filter__month__list__item'));
  if (!links.length) fail('missing-programme-selectors');
  const selectors = links.map((n) => selectorURL(attr(n, 'href') ?? ''));
  if (
    new Set(selectors).size !== selectors.length ||
    !selectors.includes(HOME) ||
    !selectors.some((u) => new URL(u).searchParams.has('coming'))
  )
    fail('incomplete-selector-shape');
  const monthValues = selectors
      .filter((u) => new URL(u).searchParams.has('month'))
      .map((u) => {
        const p = new URL(u).searchParams;
        return Number(p.get('year')) * 12 + Number(p.get('month')) - 1;
      })
      .sort((a, b) => a - b),
    tails = selectors.filter((u) => new URL(u).searchParams.has('coming'));
  if (
    selectors.length !== 8 ||
    monthValues.length !== 6 ||
    tails.length !== 1 ||
    monthValues.some((v, i) => v !== monthValues[0]! + i)
  )
    fail('unsupported-selector-coverage-shape');
  const next = monthValues[0]! + 6,
    tail = `${Math.floor(next / 12)}-${String((next % 12) + 1).padStart(2, '0')}-01`;
  if (new URL(tails[0]!).searchParams.get('coming') !== tail) fail('open-tail-gap');
  for (const anchor of find(doc, (n) => tag(n, 'a') && attr(n, 'href') !== undefined)) {
    const input = attr(anchor, 'href')!;
    let linked: URL;
    try {
      linked = new URL(input, HOME);
    } catch {
      continue;
    }
    if (
      linked.origin === new URL(HOME).origin &&
      linked.pathname === '/' &&
      linked.search &&
      !selectors.includes(selectorURL(input))
    )
      fail('unadvertised-programme-selector');
  }
  const active = links.filter((n) => cls(n, 'filter__month__list__item--current'));
  if (active.length !== 1 || selectorURL(attr(active[0]!, 'href') ?? '') !== evidence.url)
    fail('selected-inventory-route-mismatch');
  const cards = find(doc, (n) => tag(n, 'article') && cls(n, 'event-ticket')).map((n) =>
    parseCard(n, evidence),
  );
  if (!cards.length) fail('unproved-empty-programme');
  const teasers = find(doc, (n) => cls(n, 'teaser__next-events__wrapper__event')).map((n) => {
    const title = get(n, 'teaser__next-events__wrapper__event__title'),
      anchor = one(title, (x) => tag(x, 'a'), 'missing-teaser-link'),
      lines = find(anchor, (x) => cls(x, 'boad-line'));
    if (!lines.length) fail('missing-teaser-title');
    const time = clean(get(n, 'teaser__next-events__wrapper__event__date__time'));
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) fail('invalid-teaser-clock');
    return {
      url: detailURL(attr(anchor, 'href') ?? ''),
      title: clean(lines[0]!),
      clock: time,
      label: clean(get(n, 'teaser__next-events__wrapper__event__date__label')),
    };
  });
  return { cards, selectors, teasers };
}
export interface Detail {
  card: Card;
  tickets: string[];
  eventim: string | null;
  dateChange: { monthDay: string; text: string; evidence: EvidenceRef } | null;
  bodyHasChange: boolean;
}
export function parseDetail(body: Uint8Array, evidence: EvidenceRef, listingMove = false): Detail {
  const doc = document(body),
    card = parseCard(
      one(doc, (n) => tag(n, 'header') && cls(n, 'event-ticket'), 'missing-detail-selected-card'),
      evidence,
    );
  if (card.url !== evidence.url) fail('detail-selected-identity-mismatch');
  const descriptions = find(doc, (n) => cls(n, 'event-description__text')).map(clean);
  const changeWords =
    /\b(?:hochverlegt|verlegt|relocated|verschoben|abgesagt|cancell?ed|postponed|rescheduled)\b/i;
  const bodyHasChange = descriptions.some(
    (text) =>
      changeWords.test(text) ||
      /\b(?:new venue|venue change|umgezogen|verlegung|entfällt|findet nicht statt)\b/i.test(text),
  );
  let dateChange: Detail['dateChange'] = null;
  // A badge without a destination can only use a directional claim in this event's detail.
  if (card.unresolved || listingMove) {
    const hasDestination = card.location !== LOCATION;
    if (
      card.status === 'cancelled' ||
      card.status === 'postponed' ||
      (!hasDestination && card.notice)
    )
      fail('unsupported-relocation-notice');
    card.unresolved = !hasDestination;
    const blocks = descriptions.map((text) => text.split(/(?<=[.!?])\s+/));
    const changes = blocks.flatMap((block) =>
      block.filter((line) => changeWords.test(line)).map((line) => ({ line, block })),
    );
    if (
      (hasDestination && changes.length) ||
      changes.some(({ line }) => /\b(?:hochverlegt|verlegt|relocated)\b/i.test(line))
    ) {
      const destinations = changes.map(({ line }) => {
        const match =
          /^(?:Das Konzert|Die Show) wurde (?:vom Lido )?(?:ins|in den) (.+) (?:hoch)?verlegt[.!]$/i.exec(
            line,
          );
        const name = match?.[1]?.toUpperCase();
        if (!name || !Object.hasOwn(OFFSITE, name)) return fail('unsupported-relocation-notice');
        return OFFSITE[name as keyof typeof OFFSITE];
      });
      const destination = destinations[0]!;
      if (
        destinations.some((value) => value !== destination) ||
        (hasDestination && card.location !== destination) ||
        !card.title ||
        !card.date
      )
        fail('unsupported-relocation-notice');
      card.location = destination;
      card.notice = changes[0]!.block.join(' ');
      card.unresolved = false;
      card.evidence = [
        ...card.evidence,
        { ...evidence, locator: 'event-description relocation sentence: ' + card.url },
      ];
    } else if (card.unresolved && descriptions.length === 1) {
      const text = descriptions[0]!;
      const dates =
        /^(?:Hinweis: )?Das Konzert wurde vom (\d{2})\.(\d{2})\. auf den (\d{2})\.(\d{2})\. verschoben! Alle bisher erworbenen Tickets behalten ihre Gültigkeit oder können dort zurückgegeben werden, wo sie gekauft wurden\.$/.exec(
          text,
        );
      if (dates && card.date?.slice(5) === `${dates[2]}-${dates[1]}`) {
        dateChange = {
          monthDay: `${dates[4]}-${dates[3]}`,
          text,
          evidence: { ...evidence, locator: 'event-description date-change notice: ' + card.url },
        };
      }
    }
  }
  const purchases = find(doc, (n) => cls(n, 'event-purchase'));
  if (purchases.length !== 1) fail('missing-detail-purchase-region');
  const tickets = [
    ...new Set(
      find(purchases[0]!, (n) => tag(n, 'a') && cls(n, 'purchase-option__button')).map((n) =>
        ticketURL(attr(n, 'href') ?? ''),
      ),
    ),
  ];
  const ids = [...new Set(tickets.map(eventimPerformance).filter((v): v is string => v !== null))];
  if (ids.length > 1) fail('ambiguous-ticket-performance');
  return { card, tickets, eventim: ids[0] ?? null, dateChange, bodyHasChange };
}
export type Reschedule = { before: Card; text: string; evidence: EvidenceRef[] };
export function normalize(
  card: Card,
  timestamp: string,
  proofs: EvidenceRef[],
  options: {
    key?: string;
    aliases?: string[];
    tickets?: string[];
    detail?: boolean;
    reschedule?: Reschedule;
  } = {},
): SourceOccurrence {
  if (card.unresolved) fail('relocation-destination-unresolved');
  const date = card.date;
  if (date === null) return fail('missing-required-selected-date');
  const key = options.key ?? card.url,
    identity = deriveSourceIdentity({
      sourceId: SOURCE,
      occurrenceUrl: key,
      fallback: {
        url: card.url,
        localDate: date,
        localTime: card.show,
        locationIds: [card.location],
      },
    });
  identity.aliases = options.aliases ?? [];
  const sourceLabels: SourceLabel[] = [
    ...(card.type ? [{ field: 'event_type', value: card.type }] : []),
    ...(card.subtitle ? [{ field: 'programme_subtitle', value: card.subtitle }] : []),
    ...(card.statusText ? [{ field: 'status', value: card.statusText }] : []),
  ];
  const changeText =
    card.location !== LOCATION || card.status === null || card.status === 'sold out'
      ? (card.notice ?? card.statusText)
      : card.statusText;
  const noticeKind =
    card.location !== LOCATION
      ? 'relocation'
      : card.status === 'cancelled' || /^(?:abgesagt|cancell?ed)\b/i.test(changeText ?? '')
        ? 'cancellation'
        : card.status === 'postponed' || /^(?:verschoben|postponed)\b/i.test(changeText ?? '')
          ? 'postponement'
          : card.notice || card.status === null
            ? 'other'
            : null;
  const facts: SourceOccurrence['facts'] = {
    kind: 'performance',
    title: card.title,
    description: null,
    schedule: {
      show: berlinTime(date, card.show, card.showRaw ?? card.rawDate),
      doors: card.doors
        ? berlinTime(date, card.doors, card.doorsRaw ?? `${card.doors} Doors`)
        : null,
      end: null,
      rawDateText: card.rawDate,
    },
    locationIds: [card.location],
    lifecycle:
      noticeKind === 'cancellation'
        ? 'cancelled'
        : noticeKind === 'postponement'
          ? 'postponed'
          : 'unknown',
    availability: card.status === 'sold out' ? 'sold_out' : 'unknown',
    sourceLabels,
    notices:
      changeText && noticeKind
        ? [
            {
              kind: noticeKind,
              text: changeText,
              priorSchedule: null,
              priorLocationIds: noticeKind === 'relocation' ? [LOCATION] : [],
              replacementOccurrenceId: null,
              evidence: card.evidence,
            },
          ]
        : [],
  };
  if (options.reschedule) {
    const { before, text, evidence } = options.reschedule;
    facts.lifecycle = 'rescheduled';
    facts.notices.push({
      kind: 'reschedule',
      text,
      priorSchedule: {
        show: berlinTime(before.date!, before.show, before.showRaw ?? before.rawDate),
        doors: before.doors
          ? berlinTime(before.date!, before.doors, before.doorsRaw ?? before.rawDate)
          : null,
        end: null,
        rawDateText: before.rawDate,
      },
      priorLocationIds: [],
      replacementOccurrenceId: null,
      evidence,
    });
  }
  const ticketUrls = [...(options.tickets ?? [])].sort(),
    evidence = [
      ...new Map([...card.evidence, ...proofs].map((e) => [JSON.stringify(e), e])).values(),
    ];
  return SourceOccurrenceSchema.parse({
    schemaVersion: 1,
    id: 'observation:lido-' + hash(key),
    identity,
    eventUrl: card.url,
    detailUrl: options.detail ? card.url : null,
    ticketUrls,
    facts,
    evidence,
    payloadHash: hash(JSON.stringify({ facts: factsWithoutNoticeEvidence(facts), ticketUrls })),
    firstSeenAt: timestamp,
    lastSeenAt: timestamp,
    lastConfirmedAt: null,
    lastConfirmedRunId: null,
  });
}
