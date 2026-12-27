import { dateFromParts, sha256 as hash } from '../../parsing/primitives.js';
import { factsWithoutNoticeEvidence as semanticFacts } from '../../events/facts-projection.js';
import {
  resolveLegacyBerlinTime,
  EventTimeSchema,
  SourceOccurrenceSchema,
  type EventTime,
  type EvidenceRef,
  type SourceDefinition,
  type SourceOccurrence,
} from '@raus-in-berlin/events';
import { LOCATION, BINUU } from './definition.js';
import {
  attr,
  cls,
  find,
  one,
  tag,
  clean,
  text,
  hidden,
  detailURL,
  safeTicket,
  fail,
  type Node,
} from './html.js';
export { hash };
export const titleComparable = (value: string) =>
  value
    .normalize('NFC')
    .replace(/\s+[–—-]\s+/g, ' - ')
    .replace(/\s+/g, ' ')
    .trim();
export function berlinTime(date: string, time: string | null, rawText: string): EventTime {
  const parsed = new Date(date + 'T12:00:00Z');
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== date
  )
    fail('invalid-civil-date');
  const base = {
    localDate: date,
    localTime: time,
    timezone: 'Europe/Berlin' as const,
    rawText,
    interpretation:
      'Badehaus explicit civil date and labelled time; untyped heading time remains unknown; DST ambiguity preserved',
  };
  if (time === null)
    return EventTimeSchema.parse({ ...base, resolution: 'date_only', instant: null, offset: null });
  if (!/^\d{2}:\d{2}$/.test(time) || Number(time.slice(0, 2)) > 23 || Number(time.slice(3)) > 59)
    fail('invalid-civil-time');
  return EventTimeSchema.parse({ ...base, ...resolveLegacyBerlinTime(date, time) });
}
export function dateLiteral(raw: string): string {
  const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})$/.exec(raw);
  if (!m) fail('invalid-literal-date');
  const date = dateFromParts(m![1]!, m![2]!, `${m![3]!.length === 2 ? '20' : ''}${m![3]}`);
  berlinTime(date, null, raw);
  return date;
}
export function heading(raw: string): { date: string; time: string } {
  const m = /^(So|Mo|Di|Mi|Do|Fr|Sa)\.\s+(\d{2}\.\d{2}\.\d{4})\s*\|\s*(\d{2}:\d{2})\s+UHR$/.exec(
    raw,
  );
  if (!m) fail('invalid-schedule-heading');
  const date = dateLiteral(m![2]!);
  berlinTime(date, m![3]!, raw);
  if (
    ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'][new Date(date + 'T12:00:00Z').getUTCDay()] !== m![1]
  )
    fail('schedule-weekday-mismatch');
  return { date, time: m![3]! };
}
export interface Card {
  url: string;
  title: string;
  date: string | null;
  time: string | null;
  raw: string;
  blurb: string | null;
  tickets: string[];
  flags: string[];
  evidence: EvidenceRef[];
}
export function flags(node: Node): string[] {
  const relevant = find(node, (n) =>
    ['ABGESAGT', 'AUSVERKAUFT', 'VERSCHOBEN', 'VERLEGT'].some((c) => cls(n, c)),
  );
  if (relevant.some((n) => cls(n, 'VERSCHOBEN'))) fail('unsupported-event-change-flag');
  return [
    ...new Set(
      relevant.flatMap((n) => ['ABGESAGT', 'AUSVERKAUFT', 'VERLEGT'].filter((c) => cls(n, c))),
    ),
  ].sort();
}
export function parseCard(node: Node, evidence: EvidenceRef): Card {
  const h2 = one(node, (n) => tag(n, 'h2'), 'missing-card-title');
  const a = one(h2, (n) => tag(n, 'a'), 'missing-card-detail');
  const url = detailURL(attr(a, 'href') ?? '', evidence.url);
  const title = clean(a);
  const info = one(node, (n) => cls(n, 'eventinfo'), 'missing-card-schedule');
  const raw = text(info)
    .replace(/(?:^|\|\s*)TICKETS\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  const timing = raw ? heading(raw) : { date: null, time: null };
  const tickets = find(info, (n) => tag(n, 'a')).map((n) => safeTicket(attr(n, 'href') ?? ''));
  const paragraphs = find(node, (n) => tag(n, 'p') && !cls(n, 'eventinfo'))
    .map(clean)
    .filter((v) => v && !/^MORE\b/.test(v));
  return {
    url,
    title,
    ...timing,
    raw,
    blurb: paragraphs.join(' / ') || null,
    tickets: [...new Set(tickets)].sort(),
    flags: flags(node),
    evidence: [evidence],
  };
}
/** Breaks preserve schedule line starts so biography and admission prose cannot masquerade as fields. */
export function lines(n: Node): string {
  if (hidden(n)) return '';
  if (tag(n, 'br')) return '\n';
  if (['script', 'style', 'iframe', 'template', 'noscript'].some((t) => tag(n, t))) return '';
  if ('children' in n) {
    const s = n.children.map(lines).join('');
    return tag(n, 'p') ? s + '\n' : s;
  }
  return text(n);
}
function timeLiteral(
  hour: string,
  minute: string | undefined,
  meridiem: string | undefined,
): string {
  let h = Number(hour),
    m = Number(minute ?? '0');
  if (m > 59 || h > 23 || (meridiem && (h < 1 || h > 12))) fail('invalid-labelled-time');
  if (meridiem) h = (h % 12) + (meridiem.toLowerCase() === 'pm' ? 12 : 0);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}
export interface ScheduleFields {
  show: string | null;
  doors: string | null;
  showRaw: string | null;
  doorsRaw: string | null;
  conflicts: string[];
}
export function scheduleFields(paragraphs: Node[], date: string): ScheduleFields {
  const shows = new Set<string>(),
    doors = new Set<string>(),
    conflicts: string[] = [];
  let showRaw: string | null = null,
    doorsRaw: string | null = null;
  // Published schedule blocks precede biographies. Never inspect later ticket/VIP admission conditions.
  for (const p of paragraphs.slice(0, 6)) {
    const raw = lines(p).trim();
    if (raw.length > 450) break;
    const parts = raw
      .split(/\n/)
      .map((v) => v.replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    let labelled = false;
    for (const line of parts) {
      const fieldLine = line.replace(/^(?:\d{1,2}\.\d{1,2}\.\d{2,4})\s*\|\s*/, '');
      // A standalone minimum age belongs to the description, not the doors clock.
      if (/^Einlass ab \d{1,2} Jahren[.!]?$/i.test(fieldLine)) continue;
      if (!/^(?:Einlass|Doors|Beginn|Start|Quiz starts)\b/i.test(fieldLine)) continue;
      const regex =
        /(?:^|\s*(?:\/\/|\/|\|)\s*|(?<=\bUhr)\s+|(?<=\d)\s+)(Einlass|Doors|Beginn|Start|Quiz starts)\s*:?\s*(\d{1,2})(?::(\d{2}))?\s*(Uhr|[ap]m)?(?=\s|$|\/|\|)/gi;
      const hits = [...fieldLine.matchAll(regex)];
      if (!hits.length) fail('invalid-labelled-schedule');
      for (const m of hits) {
        if (m[3] === undefined && m[4] === undefined) fail('unqualified-labelled-hour');
        const value = timeLiteral(m[2]!, m[3], m[4] && /^[ap]m$/i.test(m[4]) ? m[4] : undefined);
        if (/^(Einlass|Doors)$/i.test(m[1]!)) {
          doors.add(value);
          doorsRaw ??= fieldLine;
        } else {
          shows.add(value);
          showRaw ??= fieldLine;
        }
        labelled = true;
      }
    }
    if (labelled) {
      for (const line of parts) {
        const m = /^(?:(?:Mo|Di|Mi|Do|Fr|Sa|So)\.,?\s*)?(\d{1,2}\.\d{1,2}\.\d{2,4})(?=\s|$)/.exec(
          line,
        );
        if (m && dateLiteral(m[1]!) !== date) conflicts.push(parts.join(' / '));
      }
    }
  }
  if (shows.size > 1 || doors.size > 1) fail('conflicting-labelled-times');
  return {
    show: conflicts.length ? null : ([...shows][0] ?? null),
    doors: conflicts.length ? null : ([...doors][0] ?? null),
    showRaw: conflicts.length ? null : showRaw,
    doorsRaw: conflicts.length ? null : doorsRaw,
    conflicts: [...new Set(conflicts)],
  };
}
export { semanticFacts };
export function payload(observation: SourceOccurrence) {
  return hash(
    JSON.stringify({
      facts: semanticFacts(observation.facts),
      tickets: [...observation.ticketUrls].sort(),
    }),
  );
}
export type DetailClaim = {
  native: string;
  categories: string[];
  dateConflict: boolean;
  date: string | null;
  time: string | null;
} & (
  | { observation: SourceOccurrence; detailConfirmsStart: boolean }
  | {
      observation?: never;
      reason: 'missing-title' | 'missing-date' | 'unresolved-relocation';
      droppedNotices: SourceOccurrence['facts']['notices'];
    }
);
export function parseDetail(
  doc: Node,
  card: Card,
  source: SourceDefinition,
  evidence: EvidenceRef,
  timestamp: string,
): DetailClaim {
  const canonical = detailURL(
    attr(
      one(doc, (n) => tag(n, 'link') && attr(n, 'rel') === 'canonical', 'missing-detail-canonical'),
      'href',
    ) ?? '',
    evidence.url,
  );
  // RFC3986 6.2.2.1: percent-escape hex digits are case-insensitive.
  // Both URLs have already passed official/detail validation. Compare only; keep original hrefs.
  const percentCase = (url: string) =>
    url.replace(/%[0-9a-f]{2}/gi, (escape) => escape.toUpperCase());
  if (percentCase(canonical) !== percentCase(card.url)) fail('conflicting-detail-canonical');
  const content = one(
    doc,
    (n) => cls(n, 'em-event-single') && cls(n, 'em-item-single'),
    'missing-native-event-wrapper',
  );
  const ids = (attr(content, 'class') ?? '').split(/\s+/).filter((c) => /^em-event-\d+$/.test(c));
  if (ids.length !== 1) fail('missing-native-event-id');
  const native = ids[0]!.slice('em-event-'.length);
  const titles = find(content, (n) => tag(n, 'h1'));
  const title = titles.length === 1 ? clean(titles[0]!) : '';
  const usableTitle = title && titleComparable(title) === titleComparable(card.title);
  const raw = clean(one(content, (n) => tag(n, 'h3'), 'missing-detail-schedule')),
    timing = raw ? heading(raw) : null;
  if (
    timing &&
    ((card.date && timing.date !== card.date) || (card.time && timing.time !== card.time))
  )
    fail('conflicting-detail-schedule');
  const date = timing?.date ?? card.date,
    time = timing?.time ?? card.time;
  const paragraphs = find(content, (n) => tag(n, 'p'));
  const texts = paragraphs.map(clean).filter(Boolean);
  const schedule = date ? scheduleFields(paragraphs, date) : null;
  const opening = paragraphs
    .slice(0, 6)
    .flatMap((p) => lines(p).split(/\n/))
    .map((v) => v.trim())
    .filter(Boolean);
  const relocationLines = opening.filter((line) => /^!!\s*Verlegt ins BiNuu\s*!!$/i.test(line));
  const state = [...new Set([...card.flags, ...flags(content)])];
  if (state.includes('VERSCHOBEN')) fail('unsupported-event-change-flag');
  const relocated = relocationLines.length === 1;
  const unresolvedRelocations: string[] = [];
  for (const line of opening) {
    if (relocated && line === relocationLines[0]) continue;
    if (
      /^(?:Hinweis:\s*)?(?:(?:Das|Dieses)\s+(?:Konzert|Event)|(?:Die|Diese)\s+(?:Veranstaltung|Show))\s+(?:wird|wurde|ist)\b.{0,160}\bverlegt\b/i.test(
        line,
      ) ||
      /^(?:!!\s*)?(?:Verlegt|Moved|Relocated)\s+(?:ins?|nach|to|auf|wegen|due)\b/i.test(line)
    ) {
      unresolvedRelocations.push(line);
      continue;
    }
    if (
      /^(?:(?:Das|Dieses)\s+(?:Konzert|Event)|(?:Die|Diese)\s+(?:Veranstaltung|Show))\s+(?:wird|wurde|ist)\b.{0,160}\b(?:verschoben|abgesagt)\b/i.test(
        line,
      ) ||
      /^(?:!!\s*)?(?:Verschoben|Postponed|Cancelled)\s+(?:ins?|nach|to|auf|wegen|due)\b/i.test(line)
    )
      fail('unsupported-occurrence-change-notice');
    const venue = /^(?:Ort|Location|Venue)\s*:\s*(.+)$/i.exec(line);
    if (venue && !/^Badehaus(?: Berlin)?$/i.test(venue[1]!)) fail('unresolved-published-location');
  }
  const evidenceRefs = [...card.evidence, evidence];
  const notices: SourceOccurrence['facts']['notices'] = [];
  const notice = (kind: SourceOccurrence['facts']['notices'][number]['kind'], value: string) =>
    notices.push({
      kind,
      text: value,
      priorSchedule: null,
      priorLocationIds: [],
      replacementOccurrenceId: null,
      evidence: evidenceRefs,
    });
  for (const conflict of schedule?.conflicts ?? [])
    notice(
      'other',
      `Published schedule conflict: card/detail date ${date}; description schedule ${conflict}`,
    );
  if (relocated) notice('relocation', relocationLines[0]!);
  if (state.includes('VERLEGT') && !relocated && !unresolvedRelocations.length)
    unresolvedRelocations.push('VERLEGT');
  for (const value of unresolvedRelocations) notice('relocation', value);
  const lifecycle = state.includes('ABGESAGT') ? 'cancelled' : 'unknown';
  if (lifecycle === 'cancelled') notice('cancellation', 'ABGESAGT');
  // The current dated performance remains current; tour-history prose gives no old occurrence identity/date.
  for (const value of texts)
    if (
      /\b(?:Debüttour|Tour|Termine)\b/i.test(value) &&
      /\bverschoben\b/i.test(value) &&
      value.length <= 700
    )
      notice('other', value);
  const categories = find(
    doc,
    (n) => tag(n, 'a') && (attr(n, 'rel') ?? '').split(/\s+/).includes('category'),
  ).map((n) => ({ url: attr(n, 'href') ?? '', label: clean(n) }));
  const labels = [
    ...categories.map((c) => ({ field: 'category', value: c.label })),
    ...(card.blurb ? [{ field: 'programme_blurb', value: card.blurb }] : []),
    ...(card.raw ? [{ field: 'unlabelled_programme_time', value: card.raw }] : []),
  ];
  if (categories.some((c) => !c.label)) fail('empty-category-label');
  const tickets = [
    ...new Set([
      ...card.tickets,
      ...find(content, (n) => tag(n, 'a') && cls(n, 'ticketbtn')).map((n) =>
        safeTicket(attr(n, 'href') ?? ''),
      ),
    ]),
  ].sort();
  const claim = {
    native,
    categories: categories.map((c) => c.url),
    dateConflict: Boolean(schedule?.conflicts.length),
    date,
    time,
  };
  if (unresolvedRelocations.length || !usableTitle || !date || !schedule)
    return {
      ...claim,
      reason: unresolvedRelocations.length
        ? 'unresolved-relocation'
        : usableTitle
          ? 'missing-date'
          : 'missing-title',
      droppedNotices: notices,
    };
  const key = `native:badehaus-event:${native}`;
  const observation = SourceOccurrenceSchema.parse({
    schemaVersion: 1,
    id: `observation:badehaus-${hash(source.id + key)}`,
    identity: {
      sourceId: source.id,
      occurrenceKey: key,
      keyStrength: 'native_performance_id',
      nativePerformanceId: native,
      productionId: null,
      aliases: [],
    },
    eventUrl: card.url,
    detailUrl: canonical,
    ticketUrls: tickets,
    facts: {
      kind: 'performance',
      title,
      description: texts.join(' / ') || card.blurb,
      schedule: {
        show: berlinTime(date, schedule.show, schedule.showRaw || card.raw || raw || date),
        doors: schedule.doors ? berlinTime(date, schedule.doors, schedule.doorsRaw!) : null,
        end: null,
        rawDateText: raw || card.raw || date,
      },
      locationIds: [relocated ? BINUU : LOCATION],
      lifecycle,
      availability: state.includes('AUSVERKAUFT') ? 'sold_out' : 'unknown',
      sourceLabels: labels,
      notices,
    },
    evidence: evidenceRefs,
    payloadHash: hash('pending'),
    firstSeenAt: timestamp,
    lastSeenAt: timestamp,
    lastConfirmedAt: null,
    lastConfirmedRunId: null,
  });
  observation.payloadHash = payload(observation);
  return { ...claim, observation, detailConfirmsStart: Boolean(timing && schedule.show) };
}
