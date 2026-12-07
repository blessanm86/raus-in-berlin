import { sha256 as hash } from '../../parsing/primitives.js';
import {
  berlinTimeAt,
  EventTimeSchema,
  LocalDateSchema,
  SourceOccurrenceSchema,
  type Diagnostic,
  type EventTime,
  type EvidenceRef,
  type SourceOccurrence,
} from '@raus-in-berlin/events';
import {
  findNodes as raw,
  cleanText as space,
  parseHtmlBytes,
  attr,
  tag,
  cls,
  createHtmlReaders,
  type HtmlNode,
} from '../../parsing/html.js';
import { factsWithoutNoticeEvidence } from '../../events/facts-projection.js';
import { literal, fail } from './literal.js';
import { HOME, EN, DE, SOURCE, LOCATION } from './definition.js';
export { fail };
const object = (x: unknown): Record<string, unknown> => {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return fail('invalid-source-object');
  return x as Record<string, unknown>;
};
const str = (x: unknown) => (typeof x === 'string' ? x : fail('invalid-source-string'));
const el = (n: HtmlNode, f: (n: HtmlNode) => boolean) => 'name' in n && f(n);
const hidden = (n: HtmlNode): boolean => {
  for (let p: HtmlNode | null = n; p; p = p.parent)
    if (
      ['script', 'style', 'template', 'noscript'].some((t) => tag(p!, t)) ||
      attr(p, 'hidden') !== undefined ||
      attr(p, 'aria-hidden')?.toLowerCase() === 'true' ||
      /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!important)?\s*(?:;|$)/i.test(
        attr(p, 'style') ?? '',
      )
    )
      return true;
  return false;
};
const { find, clean, one } = createHtmlReaders({
  hidden,
  isBlock: (n) => 'name' in n && /^(p|div|section|article|li|ul|ol|td|th|h[1-6])$/.test(n.name),
  fail,
});
export function official(input: string, base = EN) {
  if (!input) return fail('missing-official-url');
  let u: URL;
  try {
    u = new URL(input, base);
  } catch {
    return fail('invalid-official-url');
  }
  if (u.origin !== HOME || u.username || u.password || u.search || u.hash)
    return fail('unsafe-official-url');
  if (!/^\/(en|de)\/events(?:\/[a-z0-9]{15})?$/.test(u.pathname)) fail('unsupported-official-url');
  return u.href;
}
export function utcTime(value: string): EventTime {
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:00\.000Z$/.test(value)) fail('invalid-utc-schedule');
  const iso = value.replace(' ', 'T'),
    date = new Date(iso);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== iso) fail('invalid-utc-schedule');
  const wall = berlinTimeAt(date);
  return EventTimeSchema.parse({
    localDate: wall.date,
    localTime: wall.time.slice(0, 5),
    timezone: 'Europe/Berlin',
    resolution: 'resolved',
    instant: iso,
    offset: wall.offset,
    rawText: value,
    interpretation:
      'Explicit UTC Z hydration instant independently agrees selected visible Berlin clock; naive JSON-LD drops the offset',
  });
}
function hydrate(doc: HtmlNode, mode: 'events' | 'item') {
  const scripts = raw(doc, (n) => tag(n, 'script')).filter(
    (n) => 'children' in n && n.children.some((c) => 'data' in c && c.data.includes('kit.start')),
  );
  if (scripts.length !== 1) fail('ambiguous-bootstrap');
  const script = scripts[0]!,
    text =
      'children' in script ? script.children.map((n) => ('data' in n ? n.data : '')).join('') : '';
  const markers = [...text.matchAll(/data:\s*(\[null,\{type:"data",data:\{)/g)];
  if (markers.length !== 1) fail('missing-hydration-data');
  const m = markers[0]!,
    start = m.index! + m[0].indexOf('['),
    data = literal(text, start);
  if (!Array.isArray(data) || data.length !== 2 || data[0] !== null)
    fail('invalid-hydration-envelope');
  const slot = object(data[1]);
  if (slot.type !== 'data') fail('invalid-hydration-envelope');
  const value = object(slot.data);
  if (!Object.hasOwn(value, mode)) fail('wrong-hydration-route');
  return value[mode];
}
export interface Row {
  id: string;
  title: string;
  start: string;
  soldout: boolean;
  subtitle: string;
  subtitle2: string;
  url: string;
  evidence: EvidenceRef;
  kind: 'normal' | 'former' | 'current';
  old: string;
  next: string;
}
function row(value: unknown, evidence: EvidenceRef, base: string, detail = false): Row {
  const v = object(value),
    id = str(v.id);
  if (!/^[a-z0-9]{15}$/.test(id) || typeof v.soldout !== 'boolean') fail('invalid-native-identity');
  if (v.locationNew != null && v.locationNew !== '') fail('unsupported-selected-change-shape');
  const start = str(v.start ?? '');
  if (start) utcTime(start);
  let kind: Row['kind'] = 'normal',
    old = '',
    next = '';
  if (v.eventStatus === null && v.startOld === '' && !Object.hasOwn(v, 'startNew')) {
    if (v.dbId !== id) fail('invalid-native-identity');
  } else if (
    start &&
    v.eventStatus === 'p' &&
    !detail &&
    v.dbId === '_' + id &&
    v.startOld === start &&
    typeof v.startNew === 'string'
  ) {
    utcTime(v.startNew);
    if (v.startNew <= start) fail('unsupported-selected-change-shape');
    kind = 'former';
    old = start;
    next = v.startNew;
  } else if (
    start &&
    v.dbId === id &&
    !Object.hasOwn(v, 'startNew') &&
    (detail ? v.eventStatus === 'p' : v.eventStatus === null) &&
    typeof v.startOld === 'string' &&
    v.startOld &&
    v.startOld !== start
  ) {
    utcTime(v.startOld);
    if (v.startOld >= start) fail('unsupported-selected-change-shape');
    kind = 'current';
    old = v.startOld;
  } else fail('unsupported-selected-change-shape');
  const title = space(str(v.title ?? ''));
  return {
    id,
    title,
    start,
    soldout: v.soldout,
    subtitle: space(str(v.subtitle)),
    subtitle2: space(str(v.subtitle_2)),
    url: official(base + '/' + id),
    evidence: { ...evidence, locator: 'native-event:' + id + (kind === 'former' ? ':former' : '') },
    kind,
    old,
    next,
  };
}
function ending(body: Uint8Array) {
  const t = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body);
  if (!/<\/body>\s*<\/html>\s*$/.test(t)) fail('truncated-programme-document');
  return parseHtmlBytes(body);
}
function dateText(time: EventTime, lang: string, full: boolean) {
  const d = new Date(time.localDate + 'T12:00:00Z'),
    days =
      lang === 'en'
        ? ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa']
        : ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
  return `${days[d.getUTCDay()]} ${time.localDate.slice(8)}.${time.localDate.slice(5, 7)}.${full ? time.localDate.slice(2, 4) : ''}`;
}
function visibleDate(value: string, time: EventTime, lang: string, full: boolean) {
  if (space(value) !== dateText(time, lang, full)) fail('visible-date-disagreement');
}
const postponed = (lang: string) => (lang === 'en' ? 'Postponed' : 'Verschoben');
export function parseInventory(body: Uint8Array, url: string, evidence: EvidenceRef) {
  official(url);
  if (url !== EN && url !== DE) fail('unexpected-inventory-url');
  const doc = ending(body);
  for (const node of raw(doc, (n) => tag(n, 'a') || tag(n, 'link'))) {
    const href = attr(node, 'href');
    if (!href) continue;
    let candidate: URL;
    try {
      candidate = new URL(href, url);
    } catch {
      continue;
    }
    if (tag(node, 'link') && /(?:^|\s)next(?:\s|$)/i.test(attr(node, 'rel') ?? ''))
      fail('unknown-programme-continuation');
    if (candidate.origin === HOME && /^\/(?:[a-z]{2}\/)?events(?:\/|$)/.test(candidate.pathname))
      official(candidate.href, url);
  }
  const main = one(
      doc,
      (n) => tag(n, 'main') && attr(n, 'id') === 'mod-page-events',
      'missing-programme-root',
    ),
    container = one(main, (n) => cls(n, 'event-items-program'), 'missing-programme-inventory');
  if (find(main, (n) => tag(n, 'button') || (tag(n, 'a') && !cls(n, 'event-item'))).length)
    fail('unknown-programme-continuation');
  const data = hydrate(doc, 'events');
  if (!Array.isArray(data) || !data.length) fail('unproven-empty-programme');
  const allowed = [
    'id',
    'image',
    'soldout',
    'start',
    'startOld',
    'startNew',
    'subtitle',
    'title',
    'dbId',
    'colors',
    'blurhash',
    'eventStatus',
    'subtitle_2',
  ];
  if (data.some((v) => Object.keys(object(v)).some((k) => !allowed.includes(k))))
    fail('unsupported-inventory-fields');
  const rows = data.map((v) => row(v, evidence, url)),
    articles = find(container, (n) => tag(n, 'article')),
    direct = 'children' in container ? container.children.filter((n) => 'name' in n) : [];
  if (direct.length !== articles.length || direct.some((n) => !tag(n, 'article')))
    fail('unsupported-programme-card');
  for (const article of articles) {
    const anchors = find(article, (n) => tag(n, 'a'));
    if (anchors.length !== 1 || !cls(anchors[0]!, 'event-item')) fail('unsupported-programme-card');
  }
  const cards = articles.map((n) =>
    one(n, (x) => tag(x, 'a') && cls(x, 'event-item'), 'missing-programme-card'),
  );
  if (cards.length !== rows.length) fail('inventory-card-bijection');
  const groups = new Map<string, Row[]>();
  for (const r of rows) groups.set(r.id, [...(groups.get(r.id) ?? []), r]);
  for (const g of groups.values()) {
    if (g.length === 1) {
      if (g[0]!.kind !== 'normal') fail('ambiguous-status-shape');
    } else if (g.length === 2) {
      const f = g.find((r) => r.kind === 'former'),
        c = g.find((r) => r.kind === 'current');
      if (
        !f ||
        !c ||
        f.next !== c.start ||
        c.old !== f.start ||
        (['title', 'soldout', 'subtitle', 'subtitle2'] as const).some((k) => f[k] !== c[k])
      )
        fail('ambiguous-status-shape');
    } else fail('duplicate-native-performance');
  }
  let prior = '';
  const lang = url === EN ? 'en' : 'de';
  for (const [i, card] of cards.entries()) {
    const r = rows[i]!,
      u = official(attr(card, 'href') ?? '', url);
    if (r.url !== u) fail('inventory-card-identity');
    const title = clean(one(card, (n) => cls(n, 'event-title'), 'missing-card-title'));
    if (title !== r.title) fail('inventory-title-disagreement');
    const visible = clean(
      one(card, (n) => tag(n, 'time') && cls(n, 'event-date-time'), 'missing-card-date'),
    );
    if (r.start) {
      if (visible) visibleDate(visible, utcTime(r.start), lang, false);
      if (r.start < prior) fail('programme-date-order');
      prior = r.start;
    }
    const status = attr(card, 'data-status');
    if (r.kind === 'former') {
      if (status !== 'p') fail('status-card-disagreement');
      const box = raw(card, (n) => el(n, (x) => cls(x, 'event-status')));
      if (box.length !== 1) fail('status-card-disagreement');
      const inner = raw(box[0]!, (n) => el(n, (x) => cls(x, 'event-status-inner'))).filter(
        (n) => attr(n, 'aria-hidden') === undefined,
      );
      if (inner.length !== 1) fail('status-card-disagreement');
      const spans = raw(inner[0]!, (n) => el(n, (x) => tag(x, 'span')))
        .filter((n) => attr(n, 'aria-hidden') !== 'true')
        .map((n) => clean(n));
      if (
        spans.length !== 2 ||
        spans[0] !== postponed(lang) ||
        spans[1] !== dateText(utcTime(r.next), lang, false)
      )
        fail('status-card-disagreement');
    } else if (status === 'p') fail('status-card-disagreement');
  }
  return rows.filter((r) => r.kind !== 'former');
}
export function parseDetail(
  body: Uint8Array,
  url: string,
  base: Row,
  evidence: EvidenceRef,
  timestamp: string,
  warnings: Diagnostic[] = [],
):
  | { observation: SourceOccurrence; detailConfirmsStart: boolean }
  | { reason: 'missing-title' | 'missing-date'; notice: string | null } {
  if (official(url) !== base.url) fail('detail-url-mismatch');
  const doc = ending(body),
    value = object(hydrate(doc, 'item')),
    current = row(value, evidence, url.slice(0, url.lastIndexOf('/')), true),
    lang = url.includes('/en/') ? 'en' : 'de',
    cur = base.kind === 'current';
  for (const key of ['id', 'title', 'soldout', 'old', 'kind'] as const)
    if (current[key] !== base[key]) fail('inventory-detail-disagreement');
  if (base.start && current.start && base.start !== current.start)
    fail('inventory-detail-disagreement');
  const head = one(doc, (n) => cls(n, 'single-event-head'), 'missing-detail-header');
  const titleMatches =
    clean(one(head, (n) => tag(n, 'h1'), 'missing-detail-title')) === current.title;
  const dates = raw(head, (n) => el(n, (x) => cls(x, 'single-event-date')));
  if (dates.length !== (cur ? 2 : 1)) fail('detail-date-disagreement');
  if (cur) {
    const former = raw(dates[0]!, (n) => el(n, (x) => tag(x, 'span')))
      .map((n) => clean(n))
      .filter(Boolean);
    if (
      JSON.stringify(former) !==
      JSON.stringify([dateText(utcTime(base.old), lang, true), '>>', postponed(lang), '>'])
    )
      fail('detail-former-date-disagreement');
  }
  const dateLine = clean(dates.at(-1)!),
    start = current.start || base.start;
  let show = start ? utcTime(start) : null;
  const warn = (code: string, message: string) =>
    warnings.push({ code, message, evidence: [current.evidence] });
  const doorRaw = typeof value.doors === 'string' ? value.doors : '';
  let doors: EventTime | null = null;
  if (doorRaw && doorRaw !== start) {
    try {
      doors = utcTime(doorRaw);
    } catch {
      /* Warn below once after checking corroboration. */
    }
  }
  const match =
    /^(.+?) – (?:(?:Doors|Einlass): (\d{2}:\d{2}) \/ )?(?:Start|Beginn): (\d{2}:\d{2})$/.exec(
      dateLine,
    );
  if (show && dateLine) {
    if (!match || match[3] !== show.localTime) fail('visible-clock-disagreement');
    visibleDate(match[1]!, show, lang, true);
  }
  if (match?.[2] !== doors?.localTime || (doorRaw && doorRaw !== start && !doors)) {
    doors = null;
    warn('unusable-doors-time', 'Optional doors clock could not be corroborated');
  }
  const scripts = raw(doc, (n) => tag(n, 'script') && attr(n, 'type') === 'application/ld+json');
  if (scripts.length !== 1) fail('missing-selected-schema');
  let schema: Record<string, unknown>;
  try {
    schema = object(
      JSON.parse(
        'children' in scripts[0]!
          ? scripts[0]!.children.map((n) => ('data' in n ? n.data : '')).join('')
          : '',
      ),
    );
  } catch {
    return fail('invalid-selected-schema');
  }
  if (
    schema['@id'] !== HOME + '/id/events/' + current.id ||
    schema.name !== current.title ||
    (start && schema.startDate && schema.startDate !== start.replace(' ', 'T').slice(0, -8)) ||
    schema.eventStatus !==
      (cur ? 'https://schema.org/EventRescheduled' : 'https://schema.org/EventScheduled') ||
    (cur && schema.previousStartDate !== base.old.replace(' ', 'T').slice(0, -8))
  )
    fail('selected-schema-disagreement');
  if (
    !show &&
    typeof schema.startDate === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(schema.startDate)
  ) {
    const localDate = schema.startDate.slice(0, 10);
    if (LocalDateSchema.safeParse(localDate).success) {
      const day = EventTimeSchema.parse({
        localDate,
        localTime: null,
        timezone: 'Europe/Berlin',
        resolution: 'date_only',
        instant: null,
        offset: null,
        rawText: dateLine,
        interpretation:
          'Selected visible date agrees with the structured calendar date; no clock inferred from naive JSON-LD',
      });
      if ((match?.[1] ?? dateLine) === dateText(day, lang, true)) show = day;
    }
  }
  const expectedDoor = doors ? doorRaw.replace(' ', 'T').slice(0, -8) : undefined;
  if (doors && schema.doorTime !== expectedDoor) {
    doors = null;
    warn('unusable-doors-time', 'Optional doors clock does not match selected structured data');
  }
  if (schema.offers !== undefined) {
    if (
      !Array.isArray(schema.offers) ||
      schema.offers.some(
        (o) =>
          object(o).availability !==
          (current.soldout ? 'https://schema.org/SoldOut' : 'https://schema.org/InStock'),
      )
    )
      fail('selected-offer-availability-disagreement');
  }
  const location = object(schema.location),
    address = object(location.address);
  if (
    location.name !== 'Bi Nuu' ||
    location.sameAs !== HOME ||
    address.streetAddress !== 'U-Bahnhof Schlesisches Tor' ||
    address.addressLocality !== 'Berlin' ||
    address.postalCode !== '10997' ||
    address.addressCountry !== 'DE'
  )
    fail('unsupported-selected-location');
  let notice: string | null = null;
  if (cur) {
    const found = find(doc, (n) => tag(n, 'p'))
      .map((n) => clean(n))
      .filter((t) => /^Die Veranstaltung wurde auf den (\d{2})\.(\d{2})\. verschoben\.$/.test(t));
    if (found.length !== 1) fail('status-notice-disagreement');
    const nm = /(\d{2})\.(\d{2})\./.exec(found[0]!)!;
    if (!show || nm[1] !== show.localDate.slice(8) || nm[2] !== show.localDate.slice(5, 7))
      fail('status-notice-disagreement');
    notice = found[0]!;
  }
  const ticketGroup = find(doc, (n) => cls(n, 'sidebar-group')).find((n) =>
    find(n, (x) => tag(x, 'h2')).some((h) => clean(h) === 'Tickets'),
  );
  const soldMessage = ticketGroup
    ? find(ticketGroup, (n) => tag(n, 'p'))
        .map(clean)
        .find(
          (text) =>
            text === 'The event is sold out!' || text === 'Die Veranstaltung ist ausverkauft!',
        )
    : undefined;
  if (Boolean(soldMessage) !== current.soldout) fail('selected-availability-disagreement');
  const tickets = value.tickets;
  if (tickets != null && !Array.isArray(tickets))
    warn('unusable-ticket-url', 'Unusable optional ticket list');
  const ticketUrls = (Array.isArray(tickets) ? tickets : []).flatMap((t) => {
    try {
      const u = new URL(str(object(t).url));
      if (
        !['http:', 'https:'].includes(u.protocol) ||
        u.username ||
        u.password ||
        u.hash ||
        [...u.searchParams.keys()].some((k) =>
          /^(token|access_token|api.?key|authorization|password|secret|signature)$/i.test(k),
        )
      )
        fail('unsafe-ticket-url');
      return [u.href];
    } catch {
      warn('unusable-ticket-url', 'Unusable optional ticket link omitted');
      return [];
    }
  });
  if (!titleMatches || !current.title || !show)
    return {
      reason: titleMatches && current.title ? 'missing-date' : 'missing-title',
      notice: notice ?? soldMessage ?? null,
    };
  const priorShow = cur ? utcTime(base.old) : null;
  const rescheduleNotices =
    cur && notice && priorShow
      ? [
          {
            kind: 'reschedule' as const,
            text: notice,
            priorSchedule: {
              show: priorShow,
              doors: null,
              end: null,
              rawDateText: dateText(priorShow, lang, true),
            },
            priorLocationIds: [] as (typeof LOCATION)[],
            replacementOccurrenceId: null,
            evidence: [base.evidence, current.evidence],
          },
        ]
      : [];
  const facts = {
    kind: 'performance' as const,
    title: current.title,
    description: null,
    schedule: { show, doors, end: null, rawDateText: dateLine },
    locationIds: [LOCATION],
    lifecycle: (cur ? 'rescheduled' : 'unknown') as 'rescheduled' | 'unknown',
    availability: current.soldout ? ('sold_out' as const) : ('unknown' as const),
    sourceLabels: [
      ...(base.subtitle ? [{ field: 'programme_subtitle', value: base.subtitle }] : []),
      ...(base.subtitle2 ? [{ field: 'programme_support', value: base.subtitle2 }] : []),
      ...(current.subtitle && current.subtitle !== base.subtitle
        ? [{ field: 'detail_programme_subtitle', value: current.subtitle }]
        : []),
      ...(current.subtitle2 && current.subtitle2 !== base.subtitle2
        ? [{ field: 'detail_programme_support', value: current.subtitle2 }]
        : []),
      ...(notice ? [{ field: 'detail_status_notice', value: notice }] : []),
    ],
    notices: rescheduleNotices,
  };
  const key = 'bi-nuu:' + current.id;
  const observation = SourceOccurrenceSchema.parse({
    schemaVersion: 1,
    id: 'observation:bi-nuu-' + hash(current.id),
    identity: {
      sourceId: SOURCE,
      occurrenceKey: key,
      keyStrength: 'native_performance_id',
      nativePerformanceId: current.id,
      productionId: null,
      aliases: [],
    },
    eventUrl: current.url,
    detailUrl: null,
    facts,
    ticketUrls: [...new Set(ticketUrls)].sort(),
    payloadHash: hash(
      JSON.stringify({
        facts: factsWithoutNoticeEvidence(facts),
        ticketUrls: [...new Set(ticketUrls)].sort(),
      }),
    ),
    evidence: [base.evidence, current.evidence],
    firstSeenAt: timestamp,
    lastSeenAt: timestamp,
    lastConfirmedAt: timestamp,
    lastConfirmedRunId: evidence.runId,
  });
  return { observation, detailConfirmsStart: Boolean(current.start || match) };
}
