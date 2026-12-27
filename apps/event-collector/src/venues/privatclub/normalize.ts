import { sha256 as hash, germanMonths } from '../../parsing/primitives.js';
import { textContent } from 'domutils';
import { z } from 'zod';
import {
  resolveLegacyBerlinTime,
  EventTimeSchema,
  SourceOccurrenceSchema,
  type Diagnostic,
  type EventTime,
  type EvidenceRef,
  type SourceOccurrence,
  type EventFacts,
} from '@raus-in-berlin/events';
import {
  findNodes as rawFind,
  cleanText,
  decodeEntities,
  attr,
  tag,
  cls,
  parseHtmlBytes,
  createHtmlReaders,
  type HtmlNode,
} from '../../parsing/html.js';
import { factsWithoutNoticeEvidence } from '../../events/facts-projection.js';
import { officialUrl } from '../../parsing/official-url.js';
import { SourceError } from '../../sources/transport.js';
import { HOME, LOCATION, SOURCE } from './definition.js';
export function fail(code: string): never {
  throw new SourceError('policy', code);
}
const readers = createHtmlReaders({
  hidden: (n) => {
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
  },
  isBlock: (n) => 'name' in n && /^(p|div|section|article|li|ul|ol|tr|td|th|h[1-6])$/.test(n.name),
  fail,
});
const { find, one, clean } = readers;
const literal = (value: string) => cleanText(decodeEntities(value));
export function civilTime(date: string, time: string | null, rawText: string): EventTime {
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
      'Privatclub literal naive local date/time; visible labelled clocks and selected JSON-LD agreement; DST uncertainty preserved',
  };
  if (time === null)
    return EventTimeSchema.parse({ ...base, resolution: 'date_only', instant: null, offset: null });
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) fail('invalid-civil-time');
  return EventTimeSchema.parse({ ...base, ...resolveLegacyBerlinTime(date, time) });
}
function official(input: string): string {
  if (!input.trim()) fail('missing-official-url');
  let u: URL;
  try {
    u = new URL(input, HOME);
  } catch {
    return fail('invalid-official-url');
  }
  if (u.origin !== new URL(HOME).origin || u.username || u.password || u.hash || u.search)
    fail('unsafe-official-url');
  return u.href;
}
function ticket(input: string): string | null {
  let u: URL;
  try {
    u = new URL(input.trim());
  } catch {
    return fail('invalid-ticket-url');
  }
  if (
    u.protocol === 'https:' &&
    u.hostname === 'emergenza.live' &&
    !u.port &&
    !u.hash &&
    u.searchParams.getAll('expires').length === 1 &&
    u.searchParams.getAll('signature').length === 1 &&
    /^\/checkout\/[A-Z0-9]+$/.test(u.pathname) &&
    !u.username &&
    !u.password &&
    /^\d+$/.test(u.searchParams.get('expires') ?? '') &&
    /^[a-f0-9]+$/.test(u.searchParams.get('signature') ?? '') &&
    [...u.searchParams.keys()].every((k) => ['expires', 'signature'].includes(k))
  )
    return null;
  if (
    !['https:', 'http:'].includes(u.protocol) ||
    u.username ||
    u.password ||
    [...u.searchParams.keys()].some((k) =>
      /^(token|access_token|api.?key|authorization|password|secret|signature)$/i.test(k),
    )
  )
    fail('unsafe-ticket-url');
  u.hash = '';
  return u.href;
}
const jsonEvent = z.object({
  '@type': z.literal('MusicEvent'),
  name: z.string().optional(),
  url: z.string().optional(),
  startDate: z.string().optional(),
  doorTime: z.string().optional(),
  description: z.string().optional(),
  eventStatus: z.string().optional(),
  location: z.object({
    name: z.literal('Privatclub Berlin'),
    address: z.object({
      streetAddress: z.literal('Skalitzer Straße 85-86'),
      addressLocality: z.literal('Berlin'),
      postalCode: z.literal('10997'),
    }),
  }),
  offers: z.array(z.object({ url: z.string() })).optional(),
});
const months = germanMonths;
const weekday = ['So.', 'Mo.', 'Di.', 'Mi.', 'Do.', 'Fr.', 'Sa.'];
export interface Row {
  id: string;
  url: string;
  date: string | null;
  show: string | null;
  doors: string | null;
  title: string;
  type: string | null;
  genre: string | null;
  subtitle: string | null;
  notices: EventFacts['notices'];
  availability: EventFacts['availability'];
  lifecycle: EventFacts['lifecycle'];
  ticketUrls: string[];
  omittedSignedTickets: number;
  oldSlot: boolean;
  evidence: EvidenceRef;
  listingIndex: number;
  warnings: Diagnostic[];
}
export interface Programme {
  rows: Row[];
  next: string | null;
  page: number;
}
export function pageNumber(url: string): number {
  const u = official(url);
  if (u === HOME) return 1;
  const m = /^https:\/\/privatclub-berlin\.de\/events\/([1-9]\d*)\/$/.exec(u);
  if (!m || !Number.isSafeInteger(Number(m[1])) || Number(m[1]) < 2)
    fail('unsupported-programme-route');
  return Number(m[1]);
}
export function parseProgramme(body: Uint8Array, url: string, evidence: EvidenceRef): Programme {
  const page = pageNumber(url),
    doc = parseHtmlBytes(body),
    raw = new TextDecoder('utf-8', { fatal: true }).decode(body);
  if (!/<\/body>\s*<\/html>\s*$/i.test(raw)) fail('incomplete-programme-document');
  const section = one(
    doc,
    (n) => tag(n, 'section') && cls(n, 'programm'),
    'programme-section-cardinality',
  );
  const nav = one(section, (n) => cls(n, 'footer_nav'), 'programme-footer-cardinality');
  const links = find(nav, (n) => tag(n, 'a'));
  let next: string | null = null,
    previous: string | null = null;
  for (const a of links) {
    const text = clean(a),
      href = official(attr(a, 'href') ?? '');
    if (text === 'Nächste Events') {
      if (next !== null || pageNumber(href) !== page + 1) fail('invalid-next-programme-page');
      next = href;
    } else if (text === 'Vorherige Events') {
      if (previous !== null || pageNumber(href) !== page - 1)
        fail('invalid-previous-programme-page');
      previous = href;
    } else fail('unsupported-programme-navigation');
  }
  if ((page === 1 && previous !== null) || (page > 1 && previous === null))
    fail('missing-programme-predecessor');
  // Only the frozen official forward/back programme routes may appear anywhere in this inventory.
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
      /^\/events(?:\/|$)/.test(u.pathname) &&
      !links.includes(a)
    )
      fail('unsupported-programme-continuation');
  }
  const cards = find(
    section,
    (n) => cls(n, 'event_wrapper') && /^id_\d+$/.test(attr(n, 'id') ?? ''),
  );
  const unexpected = find(
    section,
    (n) =>
      cls(n, 'event_wrapper') &&
      find(n, (c) => cls(c, 'event_header')).length > 0 &&
      !/^id_\d+$/.test(attr(n, 'id') ?? ''),
  );
  if (unexpected.length) fail('unidentified-programme-card');
  const scripts = rawFind(
      section,
      (n) => tag(n, 'script') && attr(n, 'type') === 'application/ld+json',
    ),
    byUrl = new Map<string, HtmlNode>(),
    records = new Map<HtmlNode, z.infer<typeof jsonEvent>>();
  for (const s of scripts) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(textContent(s));
    } catch {
      return fail('invalid-event-json');
    }
    if (!Array.isArray(parsed) || parsed.length !== 1) fail('unsupported-event-json');
    const result = jsonEvent.safeParse(parsed[0]);
    if (!result.success) fail('invalid-event-json-fields');
    const u = result.data.url?.trim() ? official(result.data.url) : null;
    if (u) {
      if (byUrl.has(u)) fail('duplicate-event-json');
      byUrl.set(u, s);
    }
    records.set(s, result.data);
  }
  if (!cards.length || cards.length !== records.size) fail('programme-card-json-closure');
  if (cards.length > 100 || (cards.length === 100 && next === null))
    fail('full-terminal-page-unproven');
  const seen = new Set<string>();
  const rows = cards.map((card, index) => {
    const id = attr(card, 'id')!.slice(3),
      header = one(card, (n) => cls(n, 'event_header'), 'event-header-cardinality'),
      href = attr(header, 'href')?.trim(),
      linked = href ? official(href) : null;
    if (seen.has(id)) fail('invalid-performance-identity');
    seen.add(id);
    // Without a shared URL, only the JSON-LD directly attached to this card can corroborate it.
    let adjacent = card.next;
    while (adjacent && adjacent.type === 'text' && !textContent(adjacent).trim())
      adjacent = adjacent.next;
    const script =
      (linked && byUrl.get(linked)) || (adjacent && records.has(adjacent) ? adjacent : null);
    const j = script && records.get(script);
    if (!j || !script) return fail('missing-selected-event-json');
    records.delete(script);
    const declared = j.url?.trim() ? official(j.url) : null;
    if (linked && declared && linked !== declared) fail('missing-selected-event-json');
    const own = linked ?? declared;
    if (own && !/^https:\/\/privatclub-berlin\.de\/event\/[^/?#]+\/$/.test(own))
      fail('invalid-performance-identity');
    const eventUrl = own ?? officialUrl(HOME, url).href;
    const selected = { ...evidence, locator: `#id_${id}:selected-header-schedule-json-office` },
      warnings: Diagnostic[] = [];
    const warn = (code: string, message: string) =>
      warnings.push({ code, message, evidence: [selected] });
    if (!own) warn('programme-url-fallback', 'No own event link; using the official programme');
    const titles = find(header, (n) => cls(n, 'titel'));
    if (titles.length > 1) fail('title-cardinality');
    const visibleTitle = titles.length ? clean(titles[0]!) : '';
    const types = find(header, (n) => cls(n, 'event_typ'));
    if (types.length > 1) fail('type-cardinality');
    const type = types.length ? clean(types[0]!) || null : null;
    const genres = find(header, (n) => cls(n, 'typdesktop'));
    if (genres.length > 1) fail('genre-cardinality');
    const genre = genres.length ? clean(genres[0]!) || null : null;
    const subtitles = find(header, (n) => cls(n, 'untertitel'));
    if (subtitles.length > 1) fail('subtitle-cardinality');
    const subtitle = subtitles.length ? clean(subtitles[0]!) || null : null;
    const statusLabels = find(header, (n) => cls(n, 'label')).map(clean);
    if (statusLabels.length > 1) fail('status-label-cardinality');
    const label = statusLabels[0] ?? '';
    const canceled = label === 'Abgesagt canceled',
      soldOut = label === 'Ausverkauft sold out',
      moved = /^Verschoben\s*rescheduled$/.test(label);
    if (label && !canceled && !soldOut && !moved) fail('unknown-selected-status');
    const suffix = canceled ? ' - ABGESAGT / CANCELED' : moved ? ' - VERSCHOBEN / RESCHEDULED' : '';
    const jsonName = literal(j.name ?? '');
    let jsonTitle = jsonName;
    if (suffix && jsonName) {
      if (jsonName === suffix.trim()) jsonTitle = '';
      else if (jsonName.endsWith(suffix)) jsonTitle = jsonName.slice(0, -suffix.length);
      else fail('selected-title-json-conflict');
    }
    if (visibleTitle && jsonTitle && visibleTitle !== jsonTitle)
      fail('selected-title-json-conflict');
    const title = visibleTitle || jsonTitle;
    if ((j.eventStatus ?? null) !== (canceled || moved ? 'http://schema.org/EventCancelled' : null))
      fail('selected-status-json-conflict');
    const start = j.startDate?.trim()
      ? /^(\d{4}-\d{2}-\d{2})(?:T([^Z+-]*))?$/.exec(j.startDate)
      : null;
    if (j.startDate?.trim() && !start) fail('unsupported-selected-civil-start');
    const days = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
    const description =
      /^(.*?) am (\p{L}+), (\d{1,2})\. (\p{L}+) (\d{4})(?: um (.*?) Uhr)? im Privatclub Berlin$/u.exec(
        literal(j.description ?? ''),
      );
    const month = description ? months.findIndex((m) => m === description[4]) + 1 : 0;
    const descriptionDate =
      description && month
        ? `${description[5]}-${String(month).padStart(2, '0')}-${description[3]!.padStart(2, '0')}`
        : null;
    const date = start?.[1] ?? descriptionDate;
    const part1 = find(header, (n) => cls(n, 'datum_part1')).map(clean),
      part2 = find(header, (n) => cls(n, 'datum_part2')).map(clean);
    if (date) {
      civilTime(date, null, date);
      const dt = new Date(date + 'T12:00:00Z');
      if (
        part1.length > 1 ||
        part2.length > 1 ||
        (part1[0] && part1[0] !== `${weekday[dt.getUTCDay()]} ${dt.getUTCDate()}.`) ||
        (part2[0] && part2[0] !== months[dt.getUTCMonth()])
      )
        fail('selected-visible-date-conflict');
      if (description && (descriptionDate !== date || description[2] !== days[dt.getUTCDay()]))
        fail('selected-description-date-conflict');
    }
    const clock = (raw: string | undefined) =>
      raw && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(raw) ? raw : null;
    const times = find(card, (n) => cls(n, 'zeiten')).map(clean),
      visible = times.length === 1 ? /^(?:Einlass: (\S+) )?Beginn: (\S+)$/.exec(times[0]!) : null;
    if ((canceled || moved) && times.length) fail('canceled-schedule-shape');
    const agreed = (values: (string | undefined)[], label: string) => {
      const supplied = values.filter(Boolean),
        parsed = new Set(supplied.map(clock));
      if (parsed.size > 1 || parsed.has(null)) {
        warn(`unusable-${label}-time`, `No unambiguous ${label} clock`);
        return null;
      }
      return [...parsed][0] ?? null;
    };
    let show = agreed([start?.[2], description?.[6], visible?.[2]], 'show');
    let doors =
      canceled || moved || visible?.[1] ? agreed([visible?.[1], j.doorTime], 'doors') : null;
    if (times.length && !visible)
      warn('unusable-event-clock', 'Unusable optional labelled clocks omitted');
    const headerClock = find(header, (n) => cls(n, 'einlass'))
      .map(clean)
      .filter(Boolean);
    if (
      headerClock.length &&
      (doors ?? show) &&
      (headerClock.length !== 1 || headerClock[0] !== (doors ?? show))
    ) {
      if (doors) {
        doors = null;
        warn('unusable-doors-time', 'Header and labelled doors clocks disagree');
      } else {
        show = null;
        warn('unusable-show-time', 'Header and show clocks disagree');
      }
    }
    const notices: EventFacts['notices'] = [];
    let lifecycle: EventFacts['lifecycle'] = canceled
      ? 'cancelled'
      : moved
        ? 'rescheduled'
        : 'unknown';
    const statusText = find(card, (n) => cls(n, 'statustext')).map(clean);
    if (canceled) {
      if (
        statusText.length !== 1 ||
        !statusText[0]!.startsWith('Veranstaltung wurde abgesagt / Event has been canceled')
      )
        fail('cancellation-notice-conflict');
      notices.push({
        kind: 'cancellation',
        text: statusText[0]!,
        priorSchedule: null,
        priorLocationIds: [],
        replacementOccurrenceId: null,
        evidence: [selected],
      });
    } else if (moved) {
      if (
        statusText.length !== 1 ||
        !statusText[0]!.startsWith('Veranstaltung wurde verschoben / Event has been rescheduled')
      )
        fail('reschedule-notice-conflict');
      notices.push({
        kind: 'reschedule',
        text: statusText[0]!,
        priorSchedule: date
          ? {
              show: civilTime(date, show, show ? `${date} ${show}` : date),
              doors: doors ? civilTime(date, doors, `Einlass: ${doors}`) : null,
              end: null,
              rawDateText: date,
            }
          : null,
        priorLocationIds: [],
        replacementOccurrenceId: null,
        evidence: [selected],
      });
    } else if (statusText.length) fail('unexpected-status-text');
    const english = (d: string) => {
      const [y, m, day] = d.split('-');
      return `${Number(day)} ${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][Number(m) - 1]} ${y}`;
    };
    for (const office of find(card, (n) => cls(n, 'officetext')).map(clean)) {
      if (!office) continue;
      if (!date) {
        notices.push({
          kind: 'other',
          text: office,
          priorSchedule: null,
          priorLocationIds: [],
          replacementOccurrenceId: null,
          evidence: [selected],
        });
        continue;
      }
      const old =
        /^(?:Das Konzert wurde vom (\d{2}\.\d{2}\.\d{4}) auf den (\d{2}\.\d{2}\.\d{4}) verschoben\.|Verschoben vom (\d{2}\.\d{2}\.\d{4}))(?:\s|$)/.exec(
          office,
        );
      let prior: ReturnType<typeof civilTime> | null = null;
      if (old) {
        if (canceled || lifecycle === 'rescheduled') fail('contradictory-change-status');
        const value = old[1] ?? old[3]!,
          parts = value.split('.');
        const priorDate = `${parts[2]}-${parts[1]}-${parts[0]}`;
        prior = civilTime(priorDate, null, value);
        const lead = old[1] ? `Das Konzert wurde vom ${value} auf den ${old[2]} verschoben.` : null;
        const allowed = lead
          ? [
              lead + ' Tickets für den ursprünglichen Termin sind weiterhin gültig.',
              lead +
                ` Gekaufte Tickets für den ${value} behalten Ihre Gültigkeit. The concert has been rescheduled from ${english(priorDate)} to ${english(date)}. Tickets purchased for ${english(priorDate)} remain valid.`,
            ]
          : [`Verschoben vom ${value}`];
        if (!allowed.includes(office)) fail('unsupported-change-notice');
        if (priorDate >= date) fail('invalid-reschedule-history-order');
        if (old[2]) {
          const p = old[2].split('.');
          if (`${p[2]}-${p[1]}-${p[0]}` !== date) fail('reschedule-target-conflict');
        }
        lifecycle = 'rescheduled';
      } else if (/verschoben|verlegt|abgesagt|cancel|postpon|resched|new venue/i.test(office)) {
        const history =
          /^Alle gekauften Tickets für das wegen Krankheit abgesagten Konzertes vom ((\d{2})\.(\d{2})\.(\d{4})) sind auch für dieses Konzert gültig\. All tickets purchased for the concert on (\d{1,2} [A-Za-z]+ \d{4}), which was cancelled due to illness, are also valid for this concert\.$/.exec(
            office,
          );
        const historyDate = history && `${history[4]}-${history[3]}-${history[2]}`;
        if (
          !historyDate ||
          !visibleTitle ||
          !jsonTitle ||
          !part1[0] ||
          !part2[0] ||
          historyDate >= date ||
          history[5] !== english(historyDate)
        )
          fail('unsupported-change-notice');
        // This date belongs to a different concert, not a prior schedule of this occurrence.
        civilTime(historyDate, null, history[1]!);
      }
      notices.push({
        kind: prior ? 'reschedule' : 'other',
        text: office,
        priorSchedule: prior
          ? { show: prior, doors: null, end: null, rawDateText: prior.rawText }
          : null,
        priorLocationIds: [],
        replacementOccurrenceId: null,
        evidence: [selected],
      });
    }
    const links = find(card, (n) => tag(n, 'a') && cls(n, 'ticketlink')).flatMap((n) => {
        try {
          return [ticket(attr(n, 'href') ?? '')];
        } catch {
          warn('unusable-ticket-url', 'Unusable optional ticket link omitted');
          return [];
        }
      }),
      omittedSignedTickets = links.filter((u) => u === null).length,
      tickets = [...new Set(links.filter((u): u is string => u !== null))];
    return {
      id,
      url: eventUrl,
      date,
      show,
      doors,
      title,
      type,
      genre,
      subtitle,
      notices,
      availability: soldOut ? 'sold_out' : 'unknown',
      lifecycle,
      ticketUrls: tickets,
      omittedSignedTickets,
      oldSlot: moved,
      evidence: selected,
      listingIndex: index + 1,
      warnings,
    } satisfies Row;
  });
  const ownUrls = rows.filter((r) => r.url !== HOME).map((r) => r.url);
  if (records.size || new Set(ownUrls).size !== ownUrls.length)
    fail('programme-identity-json-closure');
  const dated = rows.flatMap((r) => (r.date ? [r.date] : []));
  for (let i = 1; i < dated.length; i++)
    if (dated[i]! < dated[i - 1]!) fail('programme-date-order');
  return { rows, next, page };
}
export function normalize(row: Row, timestamp: string): SourceOccurrence {
  if (!row.date) return fail('missing-date');
  const facts: EventFacts = {
    kind: row.oldSlot ? 'notice' : 'performance',
    title: row.title,
    description: row.subtitle,
    schedule: {
      show: row.oldSlot
        ? civilTime(row.date, null, row.date)
        : civilTime(row.date, row.show, row.show ? `${row.date} ${row.show}` : row.date),
      doors:
        row.oldSlot || !row.doors ? null : civilTime(row.date, row.doors, `Einlass: ${row.doors}`),
      end: null,
      rawDateText: row.date,
    },
    locationIds: [LOCATION],
    lifecycle: row.lifecycle,
    availability: row.availability,
    sourceLabels: [
      ...(row.type ? [{ field: 'event_type', value: row.type }] : []),
      ...(row.genre ? [{ field: 'genre', value: row.genre }] : []),
    ],
    notices: row.notices,
  } as EventFacts;
  return SourceOccurrenceSchema.parse({
    schemaVersion: 1,
    id: `observation:privatclub-${hash(row.id)}`,
    identity: {
      sourceId: SOURCE,
      occurrenceKey: `privatclub:${row.id}`,
      keyStrength: 'native_performance_id',
      nativePerformanceId: row.id,
      productionId: null,
      aliases: [],
    },
    eventUrl: row.url,
    detailUrl: null,
    ticketUrls: row.ticketUrls,
    facts,
    evidence: [row.evidence],
    payloadHash: hash(
      JSON.stringify({
        facts: factsWithoutNoticeEvidence(facts),
        tickets: [...row.ticketUrls].sort(),
      }),
    ),
    firstSeenAt: timestamp,
    lastSeenAt: timestamp,
    lastConfirmedAt: timestamp,
    lastConfirmedRunId: row.evidence.runId,
  });
}
