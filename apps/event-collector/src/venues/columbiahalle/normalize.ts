import { sha256 as hash, germanMonths } from '../../parsing/primitives.js';
import { classifyNotice } from '../../parsing/notices.js';
import { officialUrl } from '../../parsing/official-url.js';
import {
  SourceOccurrenceSchema,
  type SourceOccurrence,
  type EvidenceRef,
  type Diagnostic,
} from '@raus-in-berlin/events';
import { DE, EN, LOCATION, SOURCE } from './definition.js';
import { document, find, one, cls, tag, attr, clean, fail, official, type Node } from './html.js';
import { berlinTime } from './time.js';
export { hash };
const months = {
  de: germanMonths,
  en: [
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
  ],
};
const weekdays = {
  de: ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'],
  en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
};
const huxleysRelocation = [
  'Das Konzert wurde vom Huxleys in die Columbiahalle verlegt! Alle bisher erworbenen Tickets behalten ihre Gültigkeit.',
  'The concert has been moved from Huxleys to Columbiahalle! All previously purchased tickets remain valid.',
];
const ufoRelocation =
  'Hinweis: Das Konzert wurde vom UFO in die Columbiahalle verlegt! Alle bisher erworbenen Tickets behalten ihre Gültigkeit.';
export interface Row {
  id: string;
  listingIndex: number;
  title: string;
  date: string;
  doors: string | null;
  show: string | null;
  clock: string;
  calendar: string;
  badge: string | null;
  meaning: string | null;
  history: string[];
  changes: { from: string; to: string; priorLocationName: string | null; text: string }[];
  relocation: { priorLocationName: string; text: string } | null;
  labels: SourceOccurrence['facts']['sourceLabels'];
  eventUrl: string;
  evidence: EvidenceRef;
  unknownBadges: SourceOccurrence['facts']['notices'];
  warnings: Diagnostic[];
}
const childTags = (n: Node) =>
  'children' in n ? n.children.filter((n) => 'type' in n && n.type === 'tag') : [];
export function literalDate(raw: string) {
  const m = /^(\d{2})\.(\d{2})\.(\d{2}|\d{4})$/.exec(raw);
  if (!m) return fail('unsupported-notice-date');
  const date = `${m[3]!.length === 2 ? '20' : ''}${m[3]}-${m[2]}-${m[1]}`;
  berlinTime(date, null, raw);
  return date;
}
export function parseProgramme(
  body: Uint8Array,
  language: 'de' | 'en',
  evidence: EvidenceRef,
): Row[] {
  const doc = document(body),
    module = one(
      doc,
      (n) => cls(n, 'mod_eventlist') && !cls(n, 'slider-wrapper'),
      'missing-authoritative-programme',
    );
  if (
    find(
      doc,
      (n) =>
        (tag(n, 'a') && (attr(n, 'rel') ?? '').split(/\s+/).includes('next')) ||
        /pagination|load.?more|infinite/i.test(attr(n, 'class') ?? ''),
    ).length ||
    find(module, (n) => tag(n, 'form') || tag(n, 'select')).length
  )
    fail('unsupported-programme-continuation');
  let month: { year: string; number: number } | null = null;
  const rows: Row[] = [];
  for (const n of childTags(module)) {
    if (cls(n, 'eventlist_monat')) {
      const label = clean(one(n, (x) => tag(x, 'h1'), 'missing-month-heading')),
        m = /^(\S+) (\d{4})$/.exec(label);
      if (!m) return fail('unsupported-month-heading');
      const number = months[language].indexOf(m[1]!) + 1;
      if (!number) fail('unknown-month');
      month = { year: m[2]!, number };
      continue;
    }
    if (!cls(n, 'eventlist_event') || !month) fail('unknown-programme-row');
    const content = one(n, (x) => cls(x, 'event_inhalt'), 'missing-native-event'),
      anchor = attr(content, 'id') ?? '',
      nativeId = /^event_(\d+)$/.exec(anchor)?.[1];
    if (anchor && !nativeId) fail('missing-native-event-id');
    const header = one(n, (x) => cls(x, 'event_kopf'), 'missing-event-header'),
      days = find(n, (x) => cls(x, 'event_datum_tag')),
      weekdaysClaim = find(n, (x) => cls(x, 'event_datum_wochentag'));
    if (days.length > 1 || weekdaysClaim.length > 1) fail('ambiguous-event-date');
    const day = days[0] ? clean(days[0]) : '',
      weekday = weekdaysClaim[0] ? clean(weekdaysClaim[0]) : '';
    if (day && !/^\d{1,2}$/.test(day)) fail('invalid-event-day');
    const date = day
      ? `${month!.year}-${String(month!.number).padStart(2, '0')}-${day.padStart(2, '0')}`
      : '';
    if (date) {
      berlinTime(date, null, date);
      if (weekday && weekday !== weekdays[language][new Date(date + 'T12:00:00Z').getUTCDay()])
        fail('weekday-date-conflict');
    }
    const headings = find(header, (x) => tag(x, 'h2'));
    if (headings.length > 1) fail('ambiguous-title');
    const title = headings[0] ? clean(headings[0]) : '';
    const clocks = find(n, (x) => cls(x, 'event_info_spalte') && cls(x, 'zeit'));
    const clock = clocks.length === 1 ? clean(clocks[0]!) : '';
    const readClock = (label: string) => {
      const claims = [...clock.matchAll(new RegExp(`(?:^|\\s)${label}:\\s*(\\S+)`, 'g'))];
      const value = claims[0]?.[1];
      return claims.length === 1 && value && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)
        ? value
        : null;
    };
    const doors = readClock(language === 'de' ? 'Einlass' : 'Doors'),
      show = readClock(language === 'de' ? 'Beginn' : 'Start');
    const calendarNode = one(
        one(n, (x) => cls(x, 'event_info_spalte') && cls(x, 'calendar'), 'missing-calendar-field'),
        (x) => tag(x, 'a'),
        'missing-calendar-link',
      ),
      calendar = official(attr(calendarNode, 'href') ?? '');
    if (!/^\/veranstaltung\/[^/]+\.html$/.test(calendar.pathname) || calendar.search)
      fail('unexpected-calendar-link');
    const programme = language === 'de' ? DE : EN,
      id = nativeId ?? `fallback:${hash(calendar.href)}`;
    const selected = {
        ...evidence,
        locator: nativeId ? '#event_' + nativeId : `row:${rows.length + 1}`,
      },
      unknownBadges: Row['unknownBadges'] = [],
      warnings: Diagnostic[] = [];
    for (const [field, value] of [
      ['doors', doors],
      ['show', show],
    ])
      if (!value)
        warnings.push({
          code: `missing-${field}-time`,
          message: `No usable labelled ${field} time`,
          evidence: [selected],
        });
    const badges = find(n, (x) => cls(x, 'stoerer'));
    if (badges.length > 1) fail('ambiguous-status-badge');
    let badge: string | null = null,
      meaning: string | null = null;
    if (badges[0]) {
      badge = clean(badges[0]);
      if (!badge || badge !== attr(badges[0], 'title')) fail('status-text-title-conflict');
      const result = classifyNotice(
        badge,
        (text) => {
          if (/^(?:ausverkauft|sold out)$/i.test(text)) return 'sold_out';
          const m =
            /^(?:auf dem (\d{2}\.\d{2}\.\d{2}) verlegt|rescheduled to (\d{2}\.\d{2}\.\d{2}))$/i.exec(
              text,
            );
          if (!m) return;
          const target = literalDate((m[1] ?? m[2])!);
          if (date && target <= date) fail('invalid-reschedule-order');
          return 'rescheduled:' + target;
        },
        { ...selected, locator: selected.locator + ' .stoerer' },
      );
      if ('recognized' in result) meaning = result.recognized;
      else {
        unknownBadges.push(result.notice);
        warnings.push(result.diagnostic);
      }
    }
    const history: string[] = [],
      changes: Row['changes'] = [],
      headerLabels: Row['labels'] = [];
    let relocation: Row['relocation'] = null;
    for (const note of find(header, (x) => tag(x, 'p') && !cls(x, 'veranstalter'))
      .map(clean)
      .filter(Boolean)) {
      if (
        /^(?:Diese Show wurde vom \d{2}\.\d{2}\.\d{4} verlegt\.|This show has been rescheduled from \d{2}\.\d{2}\.\d{4}\.)$/.test(
          note,
        )
      ) {
        history.push(note);
        continue;
      }
      const changed =
        /^Hinweis: Das Konzert wurde (?:von der (Max-Schmeling-Halle) in die (Columbiahalle) verlegt und wurde )?vom (\d{2}\.\d{2}\.\d{2}) auf den (\d{2}\.\d{2}\.\d{2}) verschoben! Alle bisher erworbenen Tickets behalten ihre Gültigkeit oder können dort zurück ?gegeben werden, wo sie gekauft wurden\.$/.exec(
          note,
        );
      if (changed) {
        const from = literalDate(changed[3]!),
          to = literalDate(changed[4]!);
        if ((date && to !== date) || from >= to) fail('current-replacement-date-conflict');
        changes.push({ from, to, priorLocationName: changed[1] ?? null, text: note });
        continue;
      }
      const priorLocationName = huxleysRelocation.includes(note)
        ? 'Huxleys'
        : note === ufoRelocation
          ? 'UFO'
          : null;
      if (priorLocationName) {
        if (relocation && relocation.priorLocationName !== priorLocationName)
          fail('conflicting-relocation-notices');
        relocation = { priorLocationName, text: note };
        continue;
      }
      if (
        /\b(?:abgesagt|cancelled|canceled|verschoben|verlegt|postponed|rescheduled|relocated)\b|^The concert has been moved\b/i.test(
          note,
        )
      )
        fail('unsupported-selected-change-notice');
      headerLabels.push({ field: 'header_note', value: note });
    }
    const labels = [
      ...headerLabels,
      ...find(header, (x) => tag(x, 'h3')).map((x) => ({ field: 'subtitle', value: clean(x) })),
      ...find(n, (x) => cls(x, 'event_info_spalte') && cls(x, 'preis')).map((x) => ({
        field: 'price',
        value: clean(x),
      })),
      ...(badge ? [{ field: 'source_status', value: badge }] : []),
    ].filter((x) => x.value);
    if (
      labels.some(
        (l) =>
          l.field === 'subtitle' &&
          /\b(?:abgesagt|cancelled|canceled|verschoben|verlegt|postponed|rescheduled|relocated)\b/i.test(
            l.value,
          ),
      )
    )
      fail('unsupported-subtitle-change');
    rows.push({
      id,
      listingIndex: rows.length + 1,
      title,
      date,
      doors,
      show,
      clock,
      calendar: calendar.href,
      badge,
      meaning,
      history,
      changes,
      relocation,
      labels,
      eventUrl: nativeId
        ? `${programme}#event_${nativeId}`
        : officialUrl(programme, programme).href,
      evidence: selected,
      unknownBadges,
      warnings,
    });
  }
  if (!rows.length) fail('unexplained-empty-programme');
  if (
    new Set(rows.map((r) => r.id)).size !== rows.length ||
    new Set(rows.map((r) => r.calendar)).size !== rows.length
  )
    fail('duplicate-native-performance');
  const calendars = find(
    doc,
    (n) =>
      tag(n, 'a') &&
      /^(?:https:\/\/www\.columbiahalle\.berlin\/)?veranstaltung\//.test(attr(n, 'href') ?? ''),
  );
  if (calendars.length !== rows.length) fail('unparsed-primary-calendar-link');
  const ids = new Set(rows.map((r) => r.id));
  for (const a of find(doc, (n) => tag(n, 'a') && /#event_\d+$/.test(attr(n, 'href') ?? ''))) {
    if (!ids.has(/#event_(\d+)$/.exec(attr(a, 'href')!)![1]!))
      fail('unresolved-slider-performance');
  }
  return rows;
}
export function normalize(row: Row, evidence: EvidenceRef[], timestamp: string): SourceOccurrence {
  const schedule = {
    show: berlinTime(row.date, row.show, row.clock || row.date),
    doors: row.doors ? berlinTime(row.date, row.doors, row.clock) : null,
    end: null,
    rawDateText: row.date + ' ' + row.clock,
  };
  const moved = row.meaning?.startsWith('rescheduled:') ?? false;
  const notices: SourceOccurrence['facts']['notices'] = [
    ...row.unknownBadges,
    ...(moved
      ? [
          {
            kind: 'reschedule' as const,
            text: row.badge!,
            priorSchedule: structuredClone(schedule),
            priorLocationIds: [LOCATION],
            replacementOccurrenceId: null,
            evidence,
          },
        ]
      : []),
    ...row.history.map((text) => ({
      kind: 'other' as const,
      text,
      priorSchedule: null,
      priorLocationIds: [],
      replacementOccurrenceId: null,
      evidence,
    })),
  ];
  for (const change of row.changes) {
    notices.push({
      kind: 'reschedule',
      text: change.text,
      priorSchedule: {
        show: berlinTime(change.from, null, change.text),
        doors: null,
        end: null,
        rawDateText: change.text,
      },
      priorLocationIds: [],
      replacementOccurrenceId: null,
      evidence,
    });
    if (change.priorLocationName)
      notices.push({
        kind: 'relocation',
        text: change.text,
        priorSchedule: null,
        priorLocationIds: [],
        replacementOccurrenceId: null,
        evidence,
      });
  }
  if (row.relocation)
    notices.push({
      kind: 'relocation',
      text: row.relocation.text,
      priorSchedule: null,
      priorLocationIds: [],
      replacementOccurrenceId: null,
      evidence,
    });
  const facts: SourceOccurrence['facts'] = {
    kind: moved ? 'notice' : 'performance',
    title: row.title,
    description: null,
    schedule,
    locationIds: [LOCATION],
    lifecycle: moved ? 'rescheduled' : 'unknown',
    availability: row.meaning === 'sold_out' ? 'sold_out' : 'unknown',
    sourceLabels: row.labels,
    notices,
  };
  const payloadHash = hash(
    JSON.stringify({
      facts: { ...facts, notices: notices.map(({ evidence, ...n }) => n) },
      ticketUrls: [],
    }),
  );
  const native = !row.id.startsWith('fallback:');
  const key = native
    ? row.id
    : `fallback:${hash(JSON.stringify([row.eventUrl, row.date, row.title]))}`;
  return SourceOccurrenceSchema.parse({
    schemaVersion: 1,
    id: 'observation:columbiahalle-' + hash(SOURCE + ':' + key),
    identity: {
      sourceId: SOURCE,
      occurrenceKey: key,
      keyStrength: native ? 'native_performance_id' : 'fallback',
      nativePerformanceId: native ? row.id : null,
      productionId: null,
      aliases: [],
    },
    eventUrl: row.eventUrl,
    detailUrl: null,
    ticketUrls: [],
    facts,
    evidence,
    payloadHash,
    firstSeenAt: timestamp,
    lastSeenAt: timestamp,
    lastConfirmedAt: null,
    lastConfirmedRunId: null,
  });
}
