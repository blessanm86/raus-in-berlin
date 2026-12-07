import { sha256 as hash } from '../../parsing/primitives.js';
import { droppedRow } from '../../parsing/event-rows.js';
import { officialUrl } from '../../parsing/official-url.js';
import {
  attr,
  tag as named,
  cls as hasClass,
  createHtmlReaders,
  type HtmlNode as Node,
  parseHtml,
} from '../../parsing/html.js';
import {
  resolveLegacyBerlinTime,
  EventTimeSchema,
  SourceOccurrenceSchema,
  type Diagnostic,
  type EventTime,
  type EvidenceRef,
  type SourceOccurrence,
} from '@raus-in-berlin/events';
import { z } from 'zod';
import { SourceError } from '../../sources/transport.js';
import { LOCATION, HOME, SOURCE } from './definition.js';
export { hash };
const hidden = (node: Node) =>
  ['script', 'style', 'template', 'noscript'].some((n) => named(node, n)) ||
  attr(node, 'hidden') !== undefined ||
  attr(node, 'aria-hidden') === 'true' ||
  hasClass(node, 'd-none') ||
  /display\s*:\s*none|visibility\s*:\s*hidden/i.test(attr(node, 'style') ?? '');
export { attr, named, hasClass, type Node };
export const {
  find: nodes,
  text,
  clean,
} = createHtmlReaders({
  hidden,
  isBlock: (n) =>
    'name' in n && /^(p|div|section|article|li|ul|ol|h[1-6]|blockquote|tr|td)$/.test(n.name),
  fail: (code) => {
    throw new SourceError('policy', code);
  },
});
export const plain = (s: string) => clean(parseHtml(s));
export const FeedRowSchema = z.object({
  id: z.number().int().positive(),
  date: z
    .string()
    .regex(/^(?:\d{4}-\d{2}-\d{2})?$/)
    .nullish()
    .transform((date) => date ?? ''),
  title: z.string().default(''),
  body: z.string(),
  footer: z.string().nullable(),
  markup: z.string(),
  badge: z.boolean(),
  classname: z.string(),
});
export type FeedRow = z.infer<typeof FeedRowSchema>;
export interface HTMLRow {
  date: string;
  hasOwnAnchor?: boolean;
  title: string;
  category: string | null;
  subtitle: string | null;
  description: string;
  paragraphs: string[];
  time: string;
  ticketUrls: string[];
  evidence: EvidenceRef;
  listingIndex: number;
}
export function time(date: string, localTime: string | null, raw: string): EventTime {
  const base = {
    localDate: date,
    localTime,
    timezone: 'Europe/Berlin' as const,
    rawText: raw,
    interpretation:
      'Literal Schokoladen dated programme and labelled timing; Europe/Berlin, DST ambiguity retained',
  };
  if (localTime === null)
    return EventTimeSchema.parse({ ...base, resolution: 'date_only', instant: null, offset: null });
  return EventTimeSchema.parse({ ...base, ...resolveLegacyBerlinTime(date, localTime) });
}
function labelled(raw: string, kind: 'show' | 'doors'): string | null {
  const labels: Record<string, 'show' | 'doors' | 'dj'> = {
    doors: 'doors',
    einlass: 'doors',
    show: 'show',
    beginn: 'show',
    konzert: 'show',
    lesung: 'show',
    dj: 'dj',
    djs: 'dj',
    'dj-set': 'dj',
  };
  const tokens = [
    ...raw.matchAll(
      /\b(?:dj-set|doors|einlass|show|beginn|konzert|djs?)(?=\s|\d)|\blesung(?=\s|\d|$)|(?<!\d)\d{1,2}(?::\d{2})?\s*(?:h|uhr)?\b/gi,
    ),
  ].map((match) => ({
    value: match[0].trim().toLowerCase(),
    start: match.index,
    end: match.index + match[0].length,
  }));
  const values: string[] = [];
  for (let i = 0; i < tokens.length - 1; i++) {
    const left = tokens[i]!,
      right = tokens[i + 1]!;
    const leftLabel = labels[left.value],
      rightLabel = labels[right.value];
    if (
      Boolean(leftLabel) === Boolean(rightLabel) ||
      !/^\s*(?:after\s+|ab\s+)?$/i.test(raw.slice(left.end, right.start))
    )
      continue;
    const label = leftLabel ?? rightLabel;
    const value = leftLabel ? right.value : left.value;
    const match = /^(\d{1,2})(?::(\d{2}))?\s*(?:h|uhr)?$/i.exec(value);
    if (!match) continue;
    if (label === kind) values.push(`${match[1]!.padStart(2, '0')}:${match[2] ?? '00'}`);
    i++;
  }
  if (kind === 'show') {
    const stage = /\b(\d{1,2})(?::(\d{2}))?\s+[^,;.]+?\s+auf der Bühne\b/i.exec(raw);
    if (stage) values.push(`${stage[1]!.padStart(2, '0')}:${stage[2] ?? '00'}`);
  }
  if (new Set(values).size > 1) throw new SourceError('policy', 'conflicting-labelled-time');
  return values[0] ?? null;
}
export function normalize(
  row: FeedRow,
  html: HTMLRow,
  evidence: EvidenceRef[],
  timestamp: string,
  warn?: (diagnostic: Diagnostic) => void,
): SourceOccurrence | Diagnostic[] {
  const date = row.date || html.date;
  const optionalClock = (field: 'show' | 'doors') => {
    try {
      const value = labelled(html.time, field);
      return value ? time(date, value, html.time) : null;
    } catch {
      warn?.({
        code: `unparseable-${field}`,
        message: `Unusable optional ${field} clock`,
        evidence: [html.evidence],
      });
      return null;
    }
  };
  const originalShow = date ? (optionalClock('show') ?? time(date, null, html.time || date)) : null;
  const prior = originalShow
    ? {
        show: originalShow,
        doors: optionalClock('doors'),
        end: null,
        rawDateText: [date, html.time].filter(Boolean).join(' / '),
      }
    : null;
  const notes: SourceOccurrence['facts']['notices'] = [];
  const add = (
    kind: SourceOccurrence['facts']['notices'][number]['kind'],
    value: string,
    old = false,
  ) =>
    notes.push({
      kind,
      text: value,
      priorSchedule: old ? prior : null,
      priorLocationIds: [],
      replacementOccurrenceId: null,
      evidence: [html.evidence],
    });
  const noteParagraphs = html.paragraphs.filter((p) =>
    /^(?:\[?Verlegt\b|Wird wegen Krankheit verschoben\b|Concert cancelled\b|Konzert fällt\b|Moved to\b|Findet\b|(?:Sold[ -]?out|Ausverkauft)\b)/i.test(
      p,
    ),
  );
  const status = html.title + ' / ' + noteParagraphs.join(' / ');
  let lifecycle: SourceOccurrence['facts']['lifecycle'] =
    /\bCANCELLED\b|Concert cancelled|Konzert fällt/i.test(status)
      ? 'cancelled'
      : /\bverschoben\b/i.test(status)
        ? 'postponed'
        : /\bVerlegt vom\b/i.test(status)
          ? 'rescheduled'
          : 'scheduled';
  if (lifecycle === 'cancelled') add('cancellation', status);
  if (lifecycle === 'postponed') add('postponement', noteParagraphs.join(' / '), true);
  if (lifecycle === 'rescheduled') {
    const target = /auf den\s+(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})\b/i.exec(
      noteParagraphs.join(' / '),
    );
    if (
      target &&
      date &&
      (date.slice(5, 7) !== target[2]!.padStart(2, '0') ||
        date.slice(8) !== target[1]!.padStart(2, '0') ||
        !date.slice(0, 4).endsWith(target[3]!))
    )
      throw new SourceError('policy', 'reschedule-destination-mismatch');
    add('reschedule', noteParagraphs.join(' / '));
  }
  const relocation =
    /\bverlegt\s+(?:ins?|in den|in das|zum|zur)\b|\bmoved to\b|\bfindet\s+.+\s+(?:statt|stattfinden)\b/i.test(
      status,
    );
  if (relocation) {
    add('relocation', status, true);
    notes.at(-1)!.priorLocationIds = [LOCATION];
    lifecycle = 'unknown';
  }
  const pub = html.paragraphs.filter((p) =>
    /Kneipe.*(?:geöffnet|ge&ouml;ffnet)|Kneipenabend ab/i.test(p),
  );
  for (const value of pub) add('other', value);
  if (
    html.time &&
    (/\b(?:DJs?|Dj-Set|KüfA)\b/i.test(html.time) || originalShow?.localTime === null)
  )
    add('other', html.time);
  const footer = row.footer ? plain(row.footer) : '';
  if (footer) add('other', footer);
  if (!html.title || !originalShow)
    return [
      droppedRow(!html.title ? 'missing-title' : 'missing-date', html.evidence, html.listingIndex),
      ...notes.map((n) => ({
        code: 'dropped-row-status-notice',
        message: n.text,
        evidence: n.evidence,
      })),
    ];
  const show = lifecycle === 'postponed' ? null : originalShow;
  const locations = relocation ? [] : [LOCATION];
  const labels: SourceOccurrence['facts']['sourceLabels'] = html.category
    ? [{ field: 'category', value: html.category }]
    : [];
  // Only literal parenthetical source label groups from the heading, never biographies/DJ descriptions.
  for (const match of html.title.matchAll(/\(([^()]+)\)/g))
    labels.push({ field: 'source-heading-label', value: match[1]! });
  const facts = {
    kind: show ? 'performance' : 'notice',
    title: html.title,
    description: [html.description, html.subtitle, footer].filter(Boolean).join(' / ') || null,
    schedule: {
      show,
      doors: show ? prior!.doors : null,
      end: null,
      rawDateText: prior!.rawDateText,
    },
    locationIds: locations,
    lifecycle,
    availability: /\b(?:ausverkauft|sold[ -]?out)\b/i.test(status) ? 'sold_out' : 'unknown',
    sourceLabels: labels,
    notices: notes,
  };
  const key = `fallback:${hash(JSON.stringify([SOURCE, String(row.id), date, originalShow.localTime, [...locations].sort()]))}`;
  const own = html.hasOwnAnchor !== false ? `${HOME}#e${date.replaceAll('-', '')}` : null;
  if (!own)
    warn?.({
      code: 'programme-url-fallback',
      message: 'No own event anchor; using the official programme',
      evidence: [html.evidence],
    });
  return SourceOccurrenceSchema.parse({
    schemaVersion: 1,
    id: `observation:schokoladen-${hash(key)}`,
    identity: {
      sourceId: SOURCE,
      occurrenceKey: key,
      keyStrength: 'fallback',
      nativePerformanceId: null,
      productionId: String(row.id),
      aliases: [],
    },
    eventUrl: own ?? officialUrl(HOME, HOME).href,
    detailUrl: own,
    ticketUrls: html.ticketUrls,
    facts,
    evidence,
    payloadHash: hash(
      JSON.stringify({
        facts: { ...facts, notices: notes.map(({ evidence: _, ...notice }) => notice) },
        tickets: html.ticketUrls,
      }),
    ),
    firstSeenAt: timestamp,
    lastSeenAt: timestamp,
    lastConfirmedAt: null,
    lastConfirmedRunId: null,
  });
}
