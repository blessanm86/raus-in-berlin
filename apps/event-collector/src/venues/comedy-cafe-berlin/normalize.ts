import { sha256 as hash } from '../../parsing/primitives.js';
import { findNodes, rawNodeText as scriptText } from '../../parsing/html.js';
import { z } from 'zod';
import {
  LocalDateSchema,
  SourceOccurrenceSchema,
  type SourceOccurrence,
  type EvidenceRef,
  type EventTime,
  type Diagnostic,
} from '@raus-in-berlin/events';
import { HOME, MAIN, STUDIOS, SOURCE } from './definition.js';
import { document, clean, find, one, cls, tag, attr, fail, type Node } from './html.js';
import { berlinTime } from './time.js';
export { hash };
export const decode = (s: string) => clean(document(new TextEncoder().encode(s)));
const venueSchema = z.object({
  id: z.number().int().positive(),
  venue: z.string().min(1),
  address: z.string().min(1),
  city: z.literal('Berlin'),
  zip: z.string(),
  url: z.string(),
});
export const eventSchema = z.object({
  id: z.number().int().positive(),
  global_id: z.string(),
  global_id_lineage: z.array(z.string()).min(1),
  url: z.string(),
  title: z.string().default(''),
  status: z.literal('publish'),
  all_day: z.literal(false),
  start_date: z
    .string()
    .nullish()
    .transform((v) => v ?? ''),
  end_date: z
    .string()
    .nullish()
    .transform((v) => v ?? ''),
  utc_start_date: z
    .string()
    .nullish()
    .transform((v) => v ?? ''),
  utc_end_date: z
    .string()
    .nullish()
    .transform((v) => v ?? ''),
  timezone: z.literal('Europe/Berlin'),
  cost: z.string(),
  website: z.string().optional(),
  hide_from_listings: z.literal(false),
  categories: z.array(z.object({ id: z.number().int().positive(), name: z.string().min(1) })),
  tags: z.array(z.object({ name: z.string().min(1) })),
  venue: venueSchema,
  is_virtual: z.literal(false),
  description: z.string().optional(),
  custom_fields: z.union([z.array(z.unknown()), z.record(z.string(), z.unknown())]).optional(),
});
export type EventRow = z.infer<typeof eventSchema>;
export function eventURL(raw: string) {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return fail('invalid-event-url');
  }
  if (
    u.origin !== new URL(HOME).origin ||
    !/^\/event\/[^/]+\/$/.test(u.pathname) ||
    u.search ||
    u.hash ||
    u.username ||
    u.password
  )
    fail('unexpected-event-url');
  return u.href;
}
export function civil(raw: string) {
  const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}):00$/.exec(raw);
  if (!m) return fail('unsupported-api-civil-time');
  return berlinTime(m[1]!, m[2]!, raw);
}
export function location(e: EventRow) {
  const v = e.venue;
  if (
    v.id === 47 &&
    v.venue === 'Comedy Café Berlin' &&
    v.address === 'Roseggerstr. 17' &&
    v.zip === '12059' &&
    v.url === HOME + 'venue/comedy-cafe-berlin/'
  )
    return MAIN;
  if (
    v.id === 148072 &&
    v.venue === 'CCB Studios' &&
    v.address === 'Hasenheide 12' &&
    v.zip === '10967' &&
    v.url === HOME + 'venue/ccb-studios/'
  )
    return STUDIOS;
  return fail('unresolved-source-venue');
}
const dateOnly = (raw: unknown) => {
  const date =
    typeof raw === 'string' ? /^(\d{4}-\d{2}-\d{2})(?:$|[ T])/.exec(raw)?.[1] : undefined;
  return date && LocalDateSchema.safeParse(date).success ? date : null;
};
export const apiDate = (e: EventRow) => dateOnly(e.start_date);
function apiTime(raw: string, utc: string) {
  if (
    !dateOnly(raw) ||
    !/^\d{4}-\d{2}-\d{2} (?:[01]\d|2[0-3]):[0-5]\d:00$/.test(raw) ||
    !/^\d{4}-\d{2}-\d{2} (?:[01]\d|2[0-3]):[0-5]\d:00$/.test(utc)
  )
    return null;
  const local = civil(raw),
    parsed = new Date(utc.replace(' ', 'T') + 'Z');
  return local.instant && Number.isFinite(parsed.getTime())
    ? { local, utc: parsed.toISOString() }
    : null;
}
export function validateEvent(e: EventRow) {
  eventURL(e.url);
  if (
    e.global_id !== `www.comedycafeberlin.com?id=${e.id}` ||
    !e.global_id_lineage.includes(e.global_id)
  )
    fail('native-global-id-conflict');
  const start = apiTime(e.start_date, e.utc_start_date);
  if (start && start.local.instant !== start.utc) fail('api-local-utc-conflict');
  location(e);
}
const rawFind = (n: Node, test: (n: Node) => boolean) =>
  findNodes(n, test, (n) => tag(n, 'template') || tag(n, 'noscript'));
export interface Programme {
  records: Map<
    string,
    {
      event: Record<string, unknown>;
      evidence: EvidenceRef;
      title: string;
      index: number;
      show: EventTime | null;
      end: EventTime | null;
      warnings: Diagnostic[];
    }
  >;
  next: string | null;
}
export function parseProgramme(
  body: Uint8Array,
  evidence: EvidenceRef,
  api: Map<string, EventRow>,
): Programme {
  const doc = document(body),
    module = one(doc, (n) => cls(n, 'tribe-events-view--photo'), 'missing-programme-module');
  if (find(module, (n) => /load.?more|infinite/i.test(attr(n, 'class') ?? '')).length)
    fail('unsupported-programme-continuation');
  const scripts = rawFind(
    module,
    (n) => tag(n, 'script') && attr(n, 'type') === 'application/ld+json',
  );
  if (!scripts.length) fail('missing-selected-event-data');
  const machine: Record<string, unknown>[] = [];
  for (const s of scripts) {
    let raw: unknown;
    try {
      raw = JSON.parse(scriptText(s));
    } catch {
      return fail('malformed-selected-event-json');
    }
    for (const value of Array.isArray(raw) ? raw : [raw]) {
      if (
        !value ||
        typeof value !== 'object' ||
        Array.isArray(value) ||
        (value as Record<string, unknown>)['@type'] !== 'Event'
      )
        fail('unexpected-selected-structured-type');
      machine.push(value as Record<string, unknown>);
    }
  }
  const cards = find(module, (n) => tag(n, 'article') && cls(n, 'tribe-events-pro-photo__event'));
  if (!cards.length) fail('unexplained-empty-programme');
  if (
    cards.length !== machine.length ||
    find(module, (n) => tag(n, 'a') && cls(n, 'tribe-events-pro-photo__event-title-link'))
      .length !== cards.length
  )
    fail('programme-machine-inventory-conflict');
  const records: Programme['records'] = new Map();
  for (const [index, card] of cards.entries()) {
    const a = one(
        card,
        (n) => tag(n, 'a') && cls(n, 'tribe-events-pro-photo__event-title-link'),
        'missing-event-title-link',
      ),
      url = eventURL(attr(a, 'href') ?? ''),
      e = api.get(url);
    if (!e) fail('programme-event-outside-api');
    if (records.has(url)) fail('repeated-programme-performance');
    const dateNodes = find(card, (n) => cls(n, 'tribe-events-pro-photo__event-date-tag-datetime')),
      clockNodes = find(card, (n) => cls(n, 'tribe-events-pro-photo__event-datetime'));
    if (dateNodes.length > 1 || clockNodes.length > 1) fail('ambiguous-visible-schedule');
    const date = dateNodes[0] ? attr(dateNodes[0], 'datetime') : undefined,
      clock = clockNodes[0]
        ? find(clockNodes[0], (n) => tag(n, 'time')).map((n) => attr(n, 'datetime'))
        : [];
    const matches = machine.filter((x) => x.url === url);
    if (matches.length !== 1) fail('ambiguous-selected-event-data');
    const m = matches[0]!;
    if (m.name !== undefined && typeof m.name !== 'string') fail('invalid-selected-event-fields');
    const titles = [
      clean(a),
      decode(e!.title),
      typeof m.name === 'string' ? decode(m.name) : '',
    ].filter(Boolean);
    if (new Set(titles).size > 1) fail('visible-api-fields-conflict');
    const dates = [apiDate(e!), dateOnly(date), dateOnly(m.startDate)].filter((d) => d !== null);
    if (new Set(dates).size > 1) fail('visible-api-fields-conflict');
    const day = dates[0],
      ref = { ...evidence, locator: 'programme-performance/' + e!.id },
      warnings: Diagnostic[] = [];
    const corroborate = (
      api: ReturnType<typeof apiTime>,
      structured: unknown,
      visible: string | undefined,
    ) =>
      api &&
      api.local.instant === api.utc &&
      api.local.localTime === visible &&
      typeof structured === 'string' &&
      /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:00[+-]0[12]:00$/.test(structured) &&
      structured.slice(0, 16) === `${api.local.localDate}T${api.local.localTime}` &&
      Date.parse(structured) === Date.parse(api.utc)
        ? api.local
        : null;
    const start = corroborate(apiTime(e!.start_date, e!.utc_start_date), m.startDate, clock[0]);
    const show = day ? (start ?? berlinTime(day, null, date || day)) : null;
    const endCandidate = corroborate(apiTime(e!.end_date, e!.utc_end_date), m.endDate, clock[1]);
    const end =
      start?.instant &&
      endCandidate?.instant &&
      endCandidate.localDate === start.localDate &&
      endCandidate.instant > start.instant
        ? endCandidate
        : null;
    if (show && !start && (clock[0] || e!.start_date || m.startDate))
      warnings.push({
        code: 'unusable-show-time',
        message: 'Optional show clock could not be corroborated',
        evidence: [ref],
      });
    if (!end && (clock[1] || e!.end_date || m.endDate))
      warnings.push({
        code: 'unusable-end-time',
        message: 'Optional end clock could not be corroborated',
        evidence: [ref],
      });
    const place = m.location as
      | {
          name?: unknown;
          address?: { streetAddress?: unknown; postalCode?: unknown; addressLocality?: unknown };
        }
      | undefined;
    if (
      place?.name !== e!.venue.venue ||
      place.address?.streetAddress !== e!.venue.address ||
      place.address?.postalCode !== e!.venue.zip ||
      place.address?.addressLocality !== 'Berlin'
    )
      fail('structured-api-venue-conflict');
    if (m.eventStatus !== 'https://schema.org/EventScheduled')
      fail('unsupported-selected-lifecycle');
    const offer = m.offers as { availability?: unknown } | undefined;
    if (
      offer?.availability !== undefined &&
      !['inStock', 'soldOut'].includes(String(offer.availability))
    )
      warnings.push({
        code: 'unrecognized-availability',
        message: 'Unrecognized optional availability',
        evidence: [ref],
      });
    if (
      find(card, (n) =>
        /status-label|cancelled|canceled|rescheduled|postponed/i.test(attr(n, 'class') ?? ''),
      ).length
    )
      fail('unsupported-selected-change-notice');
    records.set(url, {
      event: m,
      evidence: ref,
      title: titles[0] ?? '',
      index: index + 1,
      show,
      end,
      warnings,
    });
  }
  const next = find(
    module,
    (n) => tag(n, 'a') && (attr(n, 'rel') ?? '').split(/\s+/).includes('next'),
  );
  if (next.length > 1) fail('ambiguous-programme-next');
  const controls = find(
    module,
    (n) =>
      tag(n, 'a') &&
      (cls(n, 'tribe-events-c-nav__next') || cls(n, 'tribe-events-c-top-bar__nav-link--next')),
  );
  if (controls.some((n) => !next[0] || attr(n, 'href') !== attr(next[0], 'href')))
    fail('contradictory-programme-next-controls');
  return { records, next: next[0] ? (attr(next[0], 'href') ?? null) : null };
}
export function normalize(
  e: EventRow,
  title: string,
  m: Record<string, unknown>,
  show: EventTime,
  end: EventTime | null,
  evidence: EvidenceRef[],
  timestamp: string,
): SourceOccurrence {
  const offer = m.offers as { availability?: unknown } | undefined,
    availability =
      offer?.availability === 'inStock'
        ? 'available'
        : offer?.availability === 'soldOut'
          ? 'sold_out'
          : 'unknown';
  const description = e.description ? decode(e.description) || null : null;
  // Source category/price/language labels are literal inputs; classifier decisions stay separate.
  const sourceLabels = [
    ...e.categories.map((c) => ({ field: 'category', value: decode(c.name) })),
    ...e.tags.map((t) => ({ field: 'tag', value: decode(t.name) })),
    ...(e.cost ? [{ field: 'price', value: decode(e.cost) }] : []),
    { field: 'source_event_status', value: String(m.eventStatus) },
    ...(offer?.availability
      ? [{ field: 'source_availability', value: String(offer.availability) }]
      : []),
  ];
  const facts: SourceOccurrence['facts'] = {
    kind: 'performance',
    title,
    description,
    schedule: {
      show,
      doors: null,
      end,
      rawDateText: [e.start_date || show.rawText, e.end_date].filter(Boolean).join(' – '),
    },
    locationIds: [location(e)],
    lifecycle: 'scheduled',
    availability,
    sourceLabels,
    notices: [],
  };
  return SourceOccurrenceSchema.parse({
    schemaVersion: 1,
    id: 'observation:comedy-cafe-' + hash(SOURCE + ':' + e.id),
    identity: {
      sourceId: SOURCE,
      occurrenceKey: String(e.id),
      keyStrength: 'native_performance_id',
      nativePerformanceId: String(e.id),
      productionId: null,
      aliases: [],
    },
    eventUrl: e.url,
    detailUrl: null,
    ticketUrls: [],
    facts,
    evidence,
    payloadHash: hash(JSON.stringify({ facts, ticketUrls: [] })),
    firstSeenAt: timestamp,
    lastSeenAt: timestamp,
    lastConfirmedAt: null,
    lastConfirmedRunId: null,
  });
}
