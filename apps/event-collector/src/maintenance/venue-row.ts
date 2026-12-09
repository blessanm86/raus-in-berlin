import type {
  CollectionScope,
  Diagnostic,
  EventFacts,
  EvidenceRef,
  Location,
  SourceDefinition,
  SourceOccurrence,
} from '@raus-in-berlin/events';
import { officialUrl } from '../parsing/official-url.js';
import type { VenueHelpers } from '../parsing/venue-helpers.js';
import { classifyNotice, droppedRow, type RowDropReason } from '../sources/field-diagnostics.js';

const rowFields = new Set([
  'title',
  'description',
  'availability',
  'locator',
  'rawDateText',
  'show',
  'doors',
  'end',
  'room',
  'noticeText',
  'nativeId',
  'eventUrl',
  'detailUrl',
  'ticketUrls',
  'occurrenceUrl',
  'occurrenceKey',
]);
const clockFields = new Set(['date', 'time', 'rawTimeText']);
const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value : null);

function recognizeNotice(
  value: string,
): 'cancellation' | 'postponement' | 'relocation' | undefined {
  const label = value.trim();
  if (/^(?:abgesagt|cancelled|canceled)\b/i.test(label)) return 'cancellation';
  if (
    /^(?:verschoben|postponed)\b/i.test(label) ||
    /\bauf den \d{1,2}\.\d{1,2}\.\d{2,4} verschoben\b/i.test(label)
  )
    return 'postponement';
  if (/^(?:verlegt|relocated)\b/i.test(label)) return 'relocation';
}

/** Trusted host projection, also staged in the isolated graph replay. */
export function buildVenueObservation(
  row: Record<string, unknown>,
  context: {
    source: SourceDefinition;
    scope: CollectionScope;
    evidence: EvidenceRef;
    referenceTime: string;
    previous: ReadonlyMap<string, SourceOccurrence>;
    locations: readonly Location[];
    index: number;
    warnings: Diagnostic[];
  },
  resolveTime: VenueHelpers['resolveBerlinCivilTime'],
  hash: (text: string) => string,
  stable: (value: unknown) => string,
) {
  const { source, scope, evidence, referenceTime, previous, locations, index, warnings } = context;
  if (
    !row ||
    typeof row !== 'object' ||
    Array.isArray(row) ||
    Object.keys(row).some((key) => !rowFields.has(key))
  )
    throw Error('transition-row-invalid');
  const locator = text(row.locator);
  if (!locator) throw Error('transition-row-invalid');
  const ref = { ...evidence, locator };
  const url = (value: unknown) => {
    const input = text(value);
    if (!input || !URL.canParse(input, evidence.url)) return null;
    const parsed = new URL(input, evidence.url);
    return ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password
      ? parsed.href
      : null;
  };
  const occurrenceUrl = url(row.occurrenceUrl);
  const explicitKey = text(row.occurrenceKey);
  if (row.occurrenceKey != null && explicitKey === null) throw Error('transition-row-invalid');
  const nativeId = explicitKey === null ? text(row.nativeId) : null;
  const stableKey = explicitKey ?? (nativeId === null ? occurrenceUrl : `native:${nativeId}`);
  const known = stableKey === null ? undefined : previous.get(stableKey);
  const drop = (reason: RowDropReason) => {
    warnings.push(droppedRow(reason, evidence, index));
    if (
      known?.facts.schedule.show &&
      (reason === 'missing-title' ||
        (reason === 'missing-date' && recognizeNotice(text(row.noticeText) ?? '') !== 'relocation'))
    ) {
      warnings.push({
        code: 'known-event-required-field-lost',
        message: reason.replaceAll('-', ' '),
        evidence: [ref],
      });
    }
    return null;
  };
  const title = text(row.title);
  if (!title) return drop('missing-title');

  const rowWarnings: Diagnostic[] = [];
  const warn = (code: string, message: string) =>
    rowWarnings.push({ code, message, evidence: [ref] });
  const optionalText = (value: unknown, field: string) => {
    const result = text(value);
    if (value != null && !result) warn(`invalid-${field}`, `Unparseable ${field}`);
    return result;
  };
  const clock = (value: unknown, field: 'show' | 'doors' | 'end') => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    if (Object.keys(value).some((key) => !clockFields.has(key)))
      throw Error('transition-row-invalid');
    const { date, time, rawTimeText } = value as Record<string, unknown>;
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
    const utc = new Date(date);
    if (!Number.isFinite(utc.getTime()) || utc.toISOString().slice(0, 10) !== date) return null;
    const localTime =
      typeof time === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(time)
        ? time
        : null;
    if (time != null && localTime === null) {
      if (field !== 'show') return null;
      warn('invalid-show-time', 'Unparseable show time; retaining the Berlin date');
    }
    return {
      localDate: date,
      localTime,
      timezone: 'Europe/Berlin',
      ...resolveTime(date, localTime),
      rawText: optionalText(rawTimeText, `${field}-raw-time-text`),
      interpretation: localTime === null ? 'source-date-only' : 'source-berlin-clock',
    };
  };

  const notice = optionalText(row.noticeText, 'status-notice');
  const show = clock(row.show, 'show');
  // An explicitly undated notice is not a performance with a broken date.
  if (!show && (row.show != null || !notice)) return drop('missing-date');
  const date = show?.localDate;
  if (
    date &&
    scope.kind === 'date-bounded' &&
    ((scope.from && date < scope.from) || (scope.to && date > scope.to))
  )
    throw Error('transition-row-out-of-scope');

  if (row.occurrenceUrl != null && !occurrenceUrl)
    warn('invalid-occurrence-url', 'Unparseable occurrence URL');
  const eventUrlMissing =
    row.eventUrl == null || (typeof row.eventUrl === 'string' && !row.eventUrl.trim());
  let eventUrl = eventUrlMissing ? occurrenceUrl : url(row.eventUrl);
  if (!eventUrl) {
    if (!eventUrlMissing) return drop('missing-event-url');
    try {
      eventUrl = officialUrl(source.venuePageUrl, source.venuePageUrl).href;
    } catch {
      return drop('missing-event-url');
    }
    warn('event-url-fallback', 'No event URL; using the official programme URL');
  }

  const notices: EventFacts['notices'] = [];
  let lifecycle: EventFacts['lifecycle'] = 'unknown';
  if (notice) {
    const status = classifyNotice(notice, recognizeNotice, ref);
    if ('notice' in status) {
      notices.push(status.notice);
      rowWarnings.push(status.diagnostic);
    } else {
      if (status.recognized === 'cancellation') lifecycle = 'cancelled';
      if (status.recognized === 'postponement') lifecycle = 'postponed';
      notices.push({
        kind: status.recognized,
        text: notice,
        priorSchedule: null,
        priorLocationIds: [],
        replacementOccurrenceId: null,
        evidence: [ref],
      });
    }
  }
  const statedRoom = source.servedLocationIds.find((id) => id === row.room);
  const mainRoom =
    locations.find((loc) => source.servedLocationIds.includes(loc.id) && !loc.parentLocationId)
      ?.id ?? source.servedLocationIds[0];
  // No registered destination on a relocation is not evidence that it is at the main room.
  const room = statedRoom ?? (notices[0]?.kind === 'relocation' ? undefined : mainRoom);
  if (!statedRoom && room)
    warn('room-fallback', 'No recognized room; using the main venue location');
  const schedule = {
    show,
    doors: clock(row.doors, 'doors'),
    end: clock(row.end, 'end'),
    rawDateText: optionalText(row.rawDateText, 'raw-date-text'),
  };
  if (row.doors != null && !schedule.doors) warn('invalid-doors', 'Unparseable doors');
  if (row.end != null && !schedule.end) warn('invalid-end', 'Unparseable end');
  const nativePerformanceId = explicitKey === null ? optionalText(row.nativeId, 'native-id') : null;
  // Keep accepted identity stable across projection upgrades and fallbacks.
  const occurrenceKey =
    stableKey ??
    `fallback:${hash(stable([title, date ?? null, show?.localTime ?? null, statedRoom ?? null]))}`;
  const identity = {
    sourceId: source.id,
    occurrenceKey,
    nativePerformanceId,
    productionId: null,
    aliases: [],
    keyStrength:
      nativePerformanceId !== null
        ? 'native_performance_id'
        : explicitKey === null && occurrenceUrl
          ? 'occurrence_url'
          : 'fallback',
  };
  const availability =
    row.availability === 'available' || row.availability === 'sold_out'
      ? row.availability
      : 'unknown';
  if (row.availability != null && row.availability !== availability)
    warn('invalid-availability', 'Unparseable availability');
  const attributes = {
    kind: show ? 'performance' : 'notice',
    title,
    description: optionalText(row.description, 'description'),
    schedule,
    locationIds: room ? [room] : [],
    lifecycle,
    availability,
    sourceLabels: [],
  };
  const detailUrl = url(row.detailUrl);
  if (row.detailUrl != null && !detailUrl) warn('invalid-detail-url', 'Unparseable detail URL');
  const tickets = Array.isArray(row.ticketUrls) ? row.ticketUrls.map(url) : [];
  if ((row.ticketUrls != null && !Array.isArray(row.ticketUrls)) || tickets.includes(null))
    warn('invalid-ticket-url', 'Unparseable ticket URL');
  const ticketUrls = [...new Set(tickets.filter((value) => value !== null))].sort();
  const noticeFacts = notices.map(({ evidence: _evidence, ...value }) => value);
  const payloadHash = hash(
    stable({ ...attributes, eventUrl, detailUrl, ticketUrls, notices: noticeFacts }),
  );
  const firstSeen = previous.get(occurrenceKey)?.firstSeenAt;
  warnings.push(...rowWarnings);
  return {
    schemaVersion: 1,
    id: `observation:${hash(stable([source.id, occurrenceKey]))}`,
    identity,
    eventUrl,
    detailUrl,
    ticketUrls,
    facts: { ...attributes, notices },
    evidence: [ref],
    payloadHash,
    firstSeenAt: firstSeen && firstSeen <= referenceTime ? firstSeen : referenceTime,
    lastSeenAt: referenceTime,
    lastConfirmedAt: referenceTime,
    lastConfirmedRunId: evidence.runId,
  };
}
