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
  'kind',
  'title',
  'description',
  'availability',
  'lifecycle',
  'sourceLabels',
  'notices',
  'locator',
  'corroboratingUrls',
  'rawDateText',
  'show',
  'unusableShowTime',
  'doors',
  'end',
  'room',
  'fallbackRoom',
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
const lifecycles = ['scheduled', 'cancelled', 'postponed', 'rescheduled', 'unknown'] as const;
const noticeKinds = ['cancellation', 'postponement', 'reschedule', 'relocation', 'other'] as const;

function rowRecord(value: unknown, fields: string[]): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !fields.includes(key))
  )
    throw Error('transition-row-invalid');
  return value as Record<string, unknown>;
}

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
    capturedEvidence: ReadonlyMap<string, EvidenceRef | null>;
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
  const evidenceFrom = (references: unknown, includeCurrent: boolean) => {
    if (references === undefined) return [ref];
    if (!Array.isArray(references) || !references.length)
      throw Error('transition-evidence-reference');
    const refs = new Map<string, EvidenceRef>();
    if (includeCurrent) refs.set(ref.url, ref);
    for (const url of references) {
      const captured =
        typeof url === 'string' && (url === ref.url ? ref : context.capturedEvidence.get(url));
      if (!captured) throw Error('transition-evidence-reference');
      refs.set(captured.url, captured);
    }
    return [...refs.values()];
  };
  const rowEvidence = evidenceFrom(row.corroboratingUrls, true);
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
  const clock = (
    value: unknown,
    field: 'show' | 'doors' | 'end',
    prior = false,
  ): EventFacts['schedule']['show'] => {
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
      if (prior || field !== 'show') return null;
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

  const explicitLifecycle = lifecycles.find((value) => value === row.lifecycle);
  if (row.lifecycle != null && explicitLifecycle === undefined)
    throw Error('transition-row-invalid');
  const kind = row.kind;
  if (kind != null && kind !== 'performance' && kind !== 'notice')
    throw Error('transition-row-invalid');
  const sourceLabels: EventFacts['sourceLabels'] = [];
  if (row.sourceLabels != null) {
    if (!Array.isArray(row.sourceLabels)) throw Error('transition-row-invalid');
    for (const label of row.sourceLabels) {
      const { field, value } = rowRecord(label, ['field', 'value']);
      const name = text(field);
      const literal = text(value);
      if (!name || !literal) throw Error('transition-row-invalid');
      sourceLabels.push({ field: name, value: literal });
    }
  }
  const notices: EventFacts['notices'] = [];
  if (row.notices != null) {
    if (!Array.isArray(row.notices) || row.noticeText != null)
      throw Error('transition-row-invalid');
    for (const entry of row.notices) {
      const notice = rowRecord(entry, [
        'kind',
        'text',
        'priorSchedule',
        'priorLocationIds',
        'evidenceUrls',
        'programmeBadgeLocator',
      ]);
      const noticeKind = noticeKinds.find((value) => value === notice.kind);
      const literal = text(notice.text);
      if (!noticeKind || !literal) throw Error('transition-row-invalid');
      let priorSchedule: EventFacts['schedule'] | null = null;
      if (notice.priorSchedule != null) {
        const prior = rowRecord(notice.priorSchedule, ['show', 'doors', 'end', 'rawDateText']);
        const priorClock = (field: 'show' | 'doors' | 'end') => {
          const time = clock(prior[field], field, true);
          if (prior[field] != null && !time) throw Error('transition-row-invalid');
          return time;
        };
        priorSchedule = {
          show: priorClock('show'),
          doors: priorClock('doors'),
          end: priorClock('end'),
          rawDateText: optionalText(prior.rawDateText, 'prior-raw-date-text'),
        };
      }
      const priorLocationIds: EventFacts['locationIds'] = [];
      if (notice.priorLocationIds != null) {
        if (!Array.isArray(notice.priorLocationIds)) throw Error('transition-row-invalid');
        for (const id of notice.priorLocationIds) {
          const location = locations.find((location) => location.id === id);
          if (!location || priorLocationIds.includes(location.id))
            throw Error('transition-row-invalid');
          priorLocationIds.push(location.id);
        }
      }
      const noticeEvidence = evidenceFrom(notice.evidenceUrls, false);
      if (notice.programmeBadgeLocator !== undefined) {
        const badgeLocator = text(notice.programmeBadgeLocator);
        const [programme] = noticeEvidence;
        if (
          noticeKind !== 'other' ||
          !badgeLocator ||
          noticeEvidence.length !== 1 ||
          !programme ||
          programme.url === ref.url ||
          !source.entryUrls.includes(programme.url)
        )
          throw Error('transition-programme-badge');
        const badge = classifyNotice(literal, recognizeNotice, {
          ...programme,
          locator: badgeLocator,
        });
        if (!('diagnostic' in badge)) throw Error('transition-programme-badge');
        rowWarnings.push(badge.diagnostic);
      }
      notices.push({
        kind: noticeKind,
        text: literal,
        priorSchedule,
        priorLocationIds,
        replacementOccurrenceId: null,
        evidence: noticeEvidence,
      });
    }
  }
  const notice = optionalText(row.noticeText, 'status-notice');
  if (kind === 'notice' && !notices.length && !notice) throw Error('transition-row-invalid');
  const show = clock(row.show, 'show');
  // An explicitly undated notice is not a performance with a broken date.
  if (!show && (row.show != null || kind === 'performance' || (!notice && !notices.length)))
    return drop('missing-date');
  if (row.unusableShowTime !== undefined) {
    if (
      row.unusableShowTime !== true ||
      show?.resolution !== 'date_only' ||
      rowWarnings.some(({ code }) => code === 'invalid-show-time')
    )
      throw Error('transition-row-invalid');
    warn(
      'unusable-show-time',
      'Optional show clock was not corroborated; retaining the Berlin date',
    );
  }
  const date = show?.localDate;
  let overlappingEnd: EventFacts['schedule']['end'] = null;
  if (show && scope.kind === 'date-bounded') {
    if (scope.to && show.localDate > scope.to) throw Error('transition-row-out-of-scope');
    if (scope.from && show.localDate < scope.from) {
      // Date-only continuous runs remain in scope through their final civil day.
      if (
        kind !== 'notice' &&
        show.resolution === 'date_only' &&
        row.unusableShowTime !== true &&
        !rowWarnings.some(({ code }) => code === 'invalid-show-time')
      )
        overlappingEnd = clock(row.end, 'end');
      if (overlappingEnd?.resolution !== 'date_only' || overlappingEnd.localDate < scope.from)
        throw Error('transition-row-out-of-scope');
    }
  }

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
  const fallbackRoom = source.servedLocationIds.find((id) => id === row.fallbackRoom);
  if (row.fallbackRoom !== undefined && !fallbackRoom) throw Error('transition-fallback-room');
  const mainRoom =
    locations.find((loc) => source.servedLocationIds.includes(loc.id) && !loc.parentLocationId)
      ?.id ?? source.servedLocationIds[0];
  // No registered destination on a relocation is not evidence that it is at the main room.
  const room =
    statedRoom ??
    (notices.some((n) => n.kind === 'relocation') ? undefined : (fallbackRoom ?? mainRoom));
  if (!statedRoom && room)
    warn('room-fallback', 'No recognized room; using the main venue location');
  const schedule = {
    show,
    doors: clock(row.doors, 'doors'),
    end: overlappingEnd ?? clock(row.end, 'end'),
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
    kind: kind ?? (show ? 'performance' : 'notice'),
    title,
    description: optionalText(row.description, 'description'),
    schedule,
    locationIds: room ? [room] : [],
    lifecycle: explicitLifecycle ?? lifecycle,
    availability,
    sourceLabels,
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
    evidence: rowEvidence,
    payloadHash,
    firstSeenAt: firstSeen && firstSeen <= referenceTime ? firstSeen : referenceTime,
    lastSeenAt: referenceTime,
    lastConfirmedAt: referenceTime,
    lastConfirmedRunId: evidence.runId,
  };
}
