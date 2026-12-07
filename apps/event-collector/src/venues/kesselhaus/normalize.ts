import { sha256 as hash } from '../../parsing/primitives.js';
import { attr, createHtmlReaders, parseHtml, tag } from '../../parsing/html.js';
import {
  berlinTimeAt,
  resolveBerlinCivilTime,
  EventTimeSchema,
  LocalDateSchema,
  SourceOccurrenceSchema,
  PublicUrlSchema,
  type Diagnostic,
  type EvidenceRef,
  type EventTime,
  type SourceOccurrence,
  type LocationId,
} from '@raus-in-berlin/events';
import { z } from 'zod';
import { droppedRow } from '../../parsing/event-rows.js';
import { CALENDAR, location, SOURCE } from './definition.js';
import { fail, term, type NativeOccurrence } from './state.js';
export { hash };
const { clean } = createHtmlReaders({
  hidden: (node) =>
    attr(node, 'hidden') !== undefined ||
    attr(node, 'aria-hidden') === 'true' ||
    /display\s*:\s*none|visibility\s*:\s*hidden/i.test(attr(node, 'style') ?? '') ||
    ['script', 'style', 'template', 'noscript'].some((name) => tag(node, name)),
  isBlock: (node) =>
    'name' in node && /^(p|div|li|ul|ol|h[1-6]|section|blockquote)$/.test(node.name),
});
export const plain = (html: string) => clean(parseHtml(html));
const BaseSchema = z.object({
  start: z.iso.datetime().nullish(),
  venue: z.string().optional(),
  type: z.string().optional(),
  notes: z.array(z.string()).optional(),
  topics: z.array(z.string()).optional(),
  active: z.boolean(),
  tickets: z
    .array(
      z
        .object({
          url: z.string().optional(),
          label: z.object({ title: z.string().optional() }).optional(),
        })
        .passthrough(),
    )
    .optional(),
});
const LocalizedSchema = z.object({
  title: z.string().nullish(),
  pretitle: z.string().optional(),
  subtitle: z.string().optional(),
});
export const roomLocations = (native?: string): LocationId[] =>
  native === '/venues//kesselhaus-maschinenhaus'
    ? [location('kesselhaus'), location('maschinenhaus')]
    : native === '/venues//-NYrK265a-JZpiQIPNiP'
      ? [location('club23')]
      : [
            'kesselhaus',
            'maschinenhaus',
            'soda-biergarten',
            'soda-beach-garden',
            'kulturbrauerei',
          ].some((key) => native === '/venues//' + key)
        ? [location(native!.split('/').at(-1)!)]
        : [];
/** Exact selected native-subtitle notices observed in the November refresh. */
export function selectedRelocationRooms(subtitle: string): LocationId[] | null {
  if (/^Hinweis:\s*Das Konzert wurde vom Kesselhaus ins MODUS verlegt!$/i.test(subtitle))
    return [location('modus')];
  if (/^Die Show wird aus dem Kesselhaus in das Astra HOCHVERLEGT!$/i.test(subtitle))
    return [location('astra')];
  if (/\b(?:MODUS|Astra)\b/i.test(subtitle)) return [];
  return null;
}
export function utcTime(raw: string): EventTime {
  if (!z.iso.datetime().safeParse(raw).success) fail('invalid-native-start');
  const instant = new Date(raw);
  if (!Number.isFinite(instant.getTime())) fail('invalid-native-start');
  const { date, time, offset } = berlinTimeAt(instant);
  return EventTimeSchema.parse({
    localDate: date,
    localTime: time,
    timezone: 'Europe/Berlin',
    resolution: 'resolved',
    instant: instant.toISOString(),
    offset,
    rawText: raw,
    interpretation: 'Literal native UTC start converted through Europe/Berlin',
  });
}
export function paragraphs(body: unknown): string[] {
  const result: string[] = [];
  function walk(value: unknown): void {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      value.forEach(walk);
      return;
    }
    const item = value as Record<string, unknown>;
    const active =
      item.data && typeof item.data === 'object'
        ? (item.data as Record<string, unknown>).active
        : undefined;
    if (active === 'off' || (Array.isArray(active) && active.includes('off'))) return;
    // Only source-owned text blocks; image captions, code/embed/link metadata are not prose evidence.
    if (
      item.type === 'text' &&
      item.data &&
      typeof item.data === 'object' &&
      typeof (item.data as Record<string, unknown>).desc === 'string'
    ) {
      const text = plain((item.data as Record<string, string>).desc!);
      if (text) result.push(text);
    }
    if (
      item.type === 'text' ||
      ['image', 'embed', 'script', 'code', 'link'].includes(String(item.type))
    )
      return;
    for (const child of Object.values(item)) walk(child);
  }
  walk(body);
  return result;
}
export function requiredDetail(row: NativeOccurrence): boolean {
  const base = BaseSchema.parse(row.base),
    rooms = roomLocations(base.venue);
  return (
    !rooms.length ||
    rooms.includes(location('kesselhaus')) ||
    !!base.notes?.includes('/categories//event-notes//subs//relocated')
  );
}
/** Reviewed opening sentence only; prose after it remains description, not inferred status evidence. */
function explicitShowDateChange(
  blocks: string[],
  nativeDate: string,
  otherNotice: string,
): string | null {
  if (
    otherNotice ||
    blocks.reduce((n, text) => n + [...text.matchAll(/\bDie Show wird vom\b/gi)].length, 0) !== 1
  )
    return null;
  const match =
    /^Die Show wird vom (\d{2}\.\d{2}\.(?:\d{4}|\d{2})) auf den (\d{2}\.\d{2}\.(?:\d{4}|\d{2})) verschoben\.(?=\s|$)/i.exec(
      blocks[0] ?? '',
    );
  if (!match) return null;
  const date = (literal: string) => {
    const [day, month, year] = literal.split('.');
    const parsed = LocalDateSchema.safeParse(
      `${year!.length === 2 ? nativeDate.slice(0, 2) + year : year}-${month}-${day}`,
    );
    return parsed.success ? parsed.data : null;
  };
  const from = date(match[1]!),
    to = date(match[2]!);
  return from === nativeDate && to !== null && to !== from ? match[0] : null;
}
export function normalize(
  row: NativeOccurrence,
  evidence: EvidenceRef[],
  timestamp: string,
): SourceOccurrence;
export function normalize(
  row: NativeOccurrence,
  evidence: EvidenceRef[],
  timestamp: string,
  report: { diagnostics: Diagnostic[]; rowIndex?: number; detailEvidence?: EvidenceRef },
): SourceOccurrence | null;
export function normalize(
  row: NativeOccurrence,
  evidence: EvidenceRef[],
  timestamp: string,
  report?: { diagnostics: Diagnostic[]; rowIndex?: number; detailEvidence?: EvidenceRef },
): SourceOccurrence | null {
  const origin = evidence.at(-1),
    metadataOrigin =
      evidence.findLast((e) => new URL(e.url).hostname === 'www.kesselhaus.net') ?? origin;
  if (metadataOrigin)
    evidence = [
      ...evidence,
      {
        ...metadataOrigin,
        locator: `native-language:${row.language};metadata:${row.metadataPath}`,
      },
    ];
  if (origin && row.bodyPath && row.body)
    evidence = [
      ...evidence,
      { ...origin, locator: `native-body:${row.language};body:${row.bodyPath}` },
    ];
  const base = BaseSchema.parse(row.base),
    localized = LocalizedSchema.parse(row.localized);
  if (!base.active) fail('inactive-published-occurrence');
  const nativeNotes = base.notes ?? [];
  const labels = nativeNotes.map((id) => term(row.state, id)).filter((s): s is string => !!s);
  const subtitle = plain(localized.subtitle ?? '');
  const text = paragraphs(row.body);
  const noticeText = text.filter((t) =>
    /^(?:Verschiebung\b|Verlegt\b|Die Veranstaltung (?:wird|wurde|ist)\b|Das Konzert (?:wird|wurde|ist)\b|Die Show wird vom\b|Nachholtermin\b|Abgesagt\b|Ausverkauft\b)/i.test(
      t,
    ),
  );
  if (!base.start) {
    if (report?.rowIndex === undefined) return fail('invalid-native-start');
    if (report.detailEvidence && nativeNotes.includes('/categories//event-notes//subs//relocated'))
      return fail('unresolved-detail-relocation');
    const drop = droppedRow(
      'missing-date',
      report.detailEvidence ?? evidence[0]!,
      report.detailEvidence ? 1 : report.rowIndex,
    );
    report.diagnostics.push(
      drop,
      ...[...new Set([subtitle, ...labels, ...noticeText].filter(Boolean))].map((message) => ({
        code: 'dropped-row-status-notice',
        message,
        evidence: drop.evidence,
      })),
    );
    return null;
  }
  const show = utcTime(base.start);
  const otherNotice = [subtitle, ...noticeText.filter((t) => !/^Die Show wird vom\b/i.test(t))]
    .filter(Boolean)
    .join(' / ');
  const showDateChange = explicitShowDateChange(text, show.localDate, otherNotice);
  const literalNotice = [otherNotice, showDateChange].filter(Boolean).join(' / ');
  const schedule: SourceOccurrence['facts']['schedule'] = {
    show,
    doors: null as EventTime | null,
    end: null,
    rawDateText: base.start,
  };
  const doors = text.flatMap((t) => {
    const match = /^Einlass\s*:?\s*(?:ab\s*)?(\d{1,2}):(\d{2})\s*(?:Uhr)?(?:\s|$)/i.exec(t);
    return match ? [match] : [];
  });
  const times = new Set(doors.map((m) => `${m[1]!.padStart(2, '0')}:${m[2]!}:00`));
  const time = [...times][0];
  if (times.size === 1 && time && /^(?:[01]\d|2[0-3]):[0-5]\d:00$/.test(time)) {
    // The event-local date is explicit; preserve ambiguous/nonexistent clock times instead of choosing an offset.
    const resolution = resolveBerlinCivilTime(show.localDate, time, ['+01:00', '+02:00']);
    schedule.doors = EventTimeSchema.parse({
      localDate: show.localDate,
      localTime: time,
      timezone: 'Europe/Berlin',
      ...resolution,
      rawText: doors[0]![0],
      interpretation:
        'Explicit labelled doors on source event-local date; DST uncertainty retained',
    });
  } else if (text.some((t) => /^Einlass\b/i.test(t)))
    report?.diagnostics.push({
      code: 'unusable-doors-time',
      message: 'No unambiguous labelled doors clock',
      evidence: evidence.slice(-1),
    });
  let rooms = roomLocations(base.venue);
  let lifecycle: SourceOccurrence['facts']['lifecycle'] = 'scheduled';
  let kind: SourceOccurrence['facts']['kind'] = 'performance';
  const notices: SourceOccurrence['facts']['notices'] = [];
  const add = (noticeKind: SourceOccurrence['facts']['notices'][number]['kind'], value: string) =>
    notices.push({
      kind: noticeKind,
      text: value,
      priorSchedule: structuredClone(schedule),
      priorLocationIds: roomLocations(base.venue),
      replacementOccurrenceId: null,
      evidence,
    });
  if (nativeNotes.includes('/categories//event-notes//subs//cancelled')) {
    lifecycle = 'cancelled';
    add('cancellation', ['Abgesagt', literalNotice].filter(Boolean).join(' / '));
  } else if (nativeNotes.includes('/categories//event-notes//subs//relocated')) {
    if (
      /\b(?:verlegt|verschoben|Verschiebung)\b.*(?:tba|unbekannt|Termin folgt)/i.test(literalNotice)
    ) {
      lifecycle = 'postponed';
      kind = 'notice';
      add('postponement', literalNotice);
      schedule.show = null;
      schedule.doors = null;
    } else if (
      showDateChange !== null ||
      /\b(?:verlegt|Verschiebung)\b.*(?:auf\s+(?:den\s+)?\d{1,2}\.\d{1,2}\.\d{2,4})/i.test(
        literalNotice,
      )
    ) {
      lifecycle = 'rescheduled';
      kind = 'notice';
      add('reschedule', literalNotice);
    } else {
      lifecycle = 'unknown';
      rooms =
        selectedRelocationRooms(subtitle) ??
        (/\bHole\s*44\b/i.test(literalNotice)
          ? [location('hole44')]
          : /\bHuxleys\b/i.test(literalNotice)
            ? [location('huxleys')]
            : []);
      add('relocation', literalNotice || 'Verlegt; destination unresolved');
    }
  }
  if (nativeNotes.includes('/categories//event-notes//subs//catch-up'))
    add('other', ['Nachholtermin', literalNotice].filter(Boolean).join(' / '));
  for (const label of labels.filter(
    (s) => !['Abgesagt', 'Verlegt', 'Nachholtermin', 'Ausverkauft'].includes(s),
  ))
    add('other', label);
  const title = plain(localized.title ?? '');
  if (!title && report?.rowIndex !== undefined) {
    if (report.detailEvidence && !rooms.length && notices.some((n) => n.kind === 'relocation'))
      return fail('unresolved-detail-relocation');
    const drop = droppedRow(
      'missing-title',
      report.detailEvidence ?? evidence[0]!,
      report.detailEvidence ? 1 : report.rowIndex,
    );
    report.diagnostics.push(
      drop,
      ...notices.map((n) => ({
        code: 'dropped-row-status-notice',
        message: n.text,
        evidence: drop.evidence,
      })),
    );
    return null;
  }
  if (!rooms.length && !notices.some((n) => n.kind === 'relocation')) {
    rooms = [location('kesselhaus')];
    report?.diagnostics.push({
      code: 'room-fallback',
      message: 'No recognized room; using Kesselhaus',
      evidence: [metadataOrigin!],
    });
  }
  const sourceLabels: SourceOccurrence['facts']['sourceLabels'] = [];
  if (base.type) {
    const label = term(row.state, base.type);
    if (label) sourceLabels.push({ field: 'event_type', value: plain(label) });
  }
  for (const id of base.topics ?? []) {
    const label = term(row.state, id);
    if (label) sourceLabels.push({ field: 'category', value: plain(label) });
  }
  const ticketUrls = [
    ...new Set(
      (base.tickets ?? []).flatMap((t) => {
        if (!t.url) return [];
        let url: URL;
        try {
          url = new URL(t.url);
        } catch {
          return [];
        }
        return PublicUrlSchema.safeParse(url.href).success ? [url.href] : [];
      }),
    ),
  ];
  const facts = {
    kind,
    title,
    description:
      [plain(localized.pretitle ?? ''), subtitle, ...text].filter(Boolean).join(' / ') || null,
    schedule,
    locationIds: rooms,
    lifecycle,
    availability: nativeNotes.includes('/categories//event-notes//subs//sold-out')
      ? 'sold_out'
      : 'unknown',
    sourceLabels,
    notices,
  };
  const key = `native:${row.id}`;
  return SourceOccurrenceSchema.parse({
    schemaVersion: 1,
    id: `observation:kesselhaus-${hash(key)}`,
    identity: {
      sourceId: SOURCE,
      occurrenceKey: key,
      keyStrength: 'native_performance_id',
      nativePerformanceId: row.id,
      productionId: null,
      aliases: [],
    },
    eventUrl: `${CALENDAR}/${row.id}`,
    detailUrl: `${CALENDAR}/${row.id}`,
    ticketUrls,
    facts,
    evidence,
    payloadHash: hash(
      JSON.stringify({
        facts: { ...facts, notices: notices.map(({ evidence: _, ...n }) => n) },
        ticketUrls,
      }),
    ),
    firstSeenAt: timestamp,
    lastSeenAt: timestamp,
    lastConfirmedAt: null,
    lastConfirmedRunId: null,
  });
}
