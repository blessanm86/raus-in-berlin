import { sha256 as hash, germanMonths, germanShortMonths } from '../../parsing/primitives.js';
import { classifyNotice } from '../../parsing/notices.js';
import { droppedRow } from '../../parsing/event-rows.js';
import { officialUrl } from '../../parsing/official-url.js';
import { z } from 'zod';
import {
  resolveLegacyBerlinTime,
  EventTimeSchema,
  SourceOccurrenceSchema,
  type EventTime,
  type EventFacts,
  type SourceOccurrence,
  type EvidenceRef,
  type Diagnostic,
} from '@raus-in-berlin/events';
import {
  findNodes as rawFind,
  attr,
  tag,
  cls,
  parseHtml,
  parseHtmlBytes,
  createHtmlReaders,
  type HtmlNode,
} from '../../parsing/html.js';
import { factsWithoutNoticeEvidence } from '../../events/facts-projection.js';
import { SourceError } from '../../sources/transport.js';
import { HOME, SOURCE, LOCATION, METROPOL, HOLE44, FRANNZ, LIDO } from './definition.js';
export function fail(code: string): never {
  throw new SourceError('policy', code);
}
const { find, one, clean } = createHtmlReaders({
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
const knownAdvocacyStyle = (n: HtmlNode) =>
  tag(n, 'style') &&
  'children' in n &&
  n.children
    .map((c) => ('data' in c ? c.data : ''))
    .join('')
    .replace(/\s+/g, ' ')
    .trim() ===
    '.boycott-item .item-support-row{ text-wrap: balance; } .boycott-item .item-image-container:before, .boycott-item .item-image-container:after { display: none!important; } @media screen and (max-width: 410px) { .boycott-item .item-support-row{ font-size: 13px; } } @media screen and (hover: hover) { a.boycott-item:hover .item-backdrop, a.boycott-item:hover .item-image-container { background: #eaeaea !important; } }';
const plain = (s: string) => clean(parseHtml(s));
const days = ['So.', 'Mo.', 'Di.', 'Mi.', 'Do.', 'Fr.', 'Sa.'],
  months = germanShortMonths;
export function civilTime(date: string, time: string | null, rawText: string): EventTime {
  const d = new Date(date + 'T12:00:00Z');
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(d.getTime()) ||
    d.toISOString().slice(0, 10) !== date
  )
    fail('invalid-civil-date');
  const base = {
    localDate: date,
    localTime: time,
    timezone: 'Europe/Berlin' as const,
    rawText,
    interpretation:
      'Columbia Theater canonical full-date prefix corroborated by selected visible date/weekday; labelled Berlin clocks; DST uncertainty preserved',
  };
  if (time === null)
    return EventTimeSchema.parse({ ...base, resolution: 'date_only', instant: null, offset: null });
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) fail('invalid-civil-time');
  return EventTimeSchema.parse({ ...base, ...resolveLegacyBerlinTime(date, time) });
}
const bit = z.union([z.literal(0), z.literal(1)]);
const Projection = z.strictObject({
  id: z.union([z.number().int().positive(), z.string().regex(/^X[1-9]\d*$/)]),
  status: z.strictObject({
    p: bit,
    pp: bit,
    m: bit,
    c: bit,
    s: bit,
    info: z.union([z.literal(false), z.string()]),
  }),
  headerDate: z.string(),
  headerDatePrev: z.string().optional(),
  new_venue: z.string().optional(),
  new_link: z.string().optional(),
  new_link_label: z.string().optional(),
  promoters: z.unknown().optional(),
  chars: z.unknown().optional(),
  tsize: z.unknown().optional(),
  artists: z.unknown().optional(),
  image: z.unknown().optional(),
});
type Projection = z.infer<typeof Projection>;
export interface Row {
  id: string;
  url: string;
  date: string | null;
  show: string | null;
  doors: string | null;
  rawDate: string;
  title: string;
  subtitle: string | null;
  support: string | null;
  location: typeof LOCATION | null;
  notices: EventFacts['notices'];
  availability: EventFacts['availability'];
  lifecycle: EventFacts['lifecycle'];
  evidence: EvidenceRef[];
  projection: Projection;
  placeholder: boolean;
  warnings: Diagnostic[];
}
function official(input: string): string {
  const u = officialUrl(input, HOME);
  if (u.search) fail('unsafe-official-url');
  return u.href;
}
function dateParts(s: string) {
  const m = /^(\d{2})\.(\d{2})\.(\d{2}|\d{4})?$/.exec(s);
  if (!m) fail('unsupported-date-text');
  return { day: m[1]!, month: m[2]!, year: m[3] ? (m[3].length === 2 ? '20' + m[3] : m[3]) : null };
}
export function parseProgramme(body: Uint8Array, url: string, evidence: EvidenceRef): Row[] {
  if (official(url) !== HOME) fail('unexpected-programme-url');
  const source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body),
    doc = parseHtmlBytes(body);
  const end = /<\/body>\s*<\/html>/i.exec(source);
  if (!end || !/^\s*(?:<!--[\s\S]*?-->\s*)*$/.test(source.slice(end.index + end[0].length)))
    fail('truncated-programme-document');
  const canonical = one(
    doc,
    (n) => tag(n, 'link') && attr(n, 'rel') === 'canonical',
    'programme-canonical-cardinality',
  );
  if (official(attr(canonical, 'href') ?? '') !== HOME) fail('programme-canonical-conflict');
  one(doc, (n) => tag(n, 'footer') && cls(n, 'site-footer'), 'programme-footer-cardinality');
  const section = one(
    doc,
    (n) => tag(n, 'section') && cls(n, 'events'),
    'programme-section-cardinality',
  );
  if (
    find(
      doc,
      (n) =>
        attr(n, 'rel')?.split(/\s+/).includes('next') === true ||
        /pagination|load-more|loadmore|next-page/i.test(attr(n, 'class') ?? '') ||
        attr(n, 'data-next') !== undefined ||
        attr(n, 'data-next-page') !== undefined,
    ).length
  )
    fail('unsupported-programme-continuation');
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
      ([...u.searchParams.keys()].some((k) => /^(page|paged|offset|cursor)$/i.test(k)) ||
        /^\/(page|events)\/\d+\/?$/.test(u.pathname))
    )
      fail('unsupported-programme-continuation');
  }
  const scripts = rawFind(doc, (n) => tag(n, 'script')).filter(
    (n) =>
      'children' in n && n.children.some((c) => 'data' in c && /^\s*const events\s*=/.test(c.data)),
  );
  if (scripts.length !== 1) fail('programme-projection-cardinality');
  const raw =
    'children' in scripts[0]!
      ? scripts[0]!.children.map((c) => ('data' in c ? c.data : '')).join('')
      : '';
  const json = /^\s*const events = (\[[\s\S]*\]);\s*$/.exec(raw);
  if (!json) fail('invalid-programme-projection');
  let records: Projection[];
  try {
    records = z.array(Projection).nonempty().parse(JSON.parse(json[1]!));
  } catch {
    return fail('invalid-programme-projection');
  }
  const byId = new Map(records.map((r) => [String(r.id), r]));
  if (byId.size !== records.length) fail('duplicate-projection-id');
  const links = find(section, (n) => tag(n, 'a')),
    cards = links.filter((n) => cls(n, 'item') && attr(n, 'data-id') !== undefined);
  if (
    'children' in section &&
    section.children.some((n) => 'name' in n && !links.includes(n) && !knownAdvocacyStyle(n))
  )
    fail('unsupported-programme-node');
  if (
    find(
      section,
      (n) =>
        (cls(n, 'item') && !links.includes(n)) ||
        (attr(n, 'data-id') !== undefined && !cards.includes(n)),
    ).length
  )
    fail('unsupported-programme-node');
  for (const link of links) {
    if (cards.includes(link)) continue;
    if (
      !cls(link, 'boycott-item') ||
      attr(link, 'href') !== 'https://www.columbiahalle.berlin/aufruf.html' ||
      attr(link, 'data-id') !== undefined ||
      find(link, (n) => cls(n, 'item-date')).length ||
      clean(one(link, (n) => cls(n, 'item-title'), 'non-event-banner-title')) !== 'US-Waren Boykott'
    )
      fail('unsupported-programme-link');
  }
  if (!cards.length || cards.length !== records.length) fail('programme-card-projection-closure');
  const seen = new Set<string>();
  const rows = cards.map((card, index) => {
    const rawId = attr(card, 'data-id') ?? '',
      p = byId.get(rawId);
    if (!p || seen.has(rawId)) fail('programme-native-id-closure');
    seen.add(rawId);
    const placeholder = rawId.startsWith('X'),
      id = placeholder ? rawId.slice(1) : rawId;
    if (placeholder !== (p.status.pp === 1) || p.status.pp > p.status.p)
      fail('invalid-reschedule-placeholder');
    for (const k of ['p', 'pp', 'm', 'c'] as const)
      if (attr(card, 'data-' + k) !== String(p.status[k]))
        fail('selected-status-attribute-conflict');
    const combined = p.status.p === 1 && p.status.m === 1 && p.status.c === 0;
    if (p.status.p + p.status.m + p.status.c > 1 && !combined) fail('unsupported-combined-status');
    const href = attr(card, 'href')?.trim(),
      eventUrl = official(href || HOME),
      path = new URL(eventUrl).pathname;
    if (href && !/^\/event\/[^/]+\/$/.test(path)) fail('unexpected-event-route');
    const header = plain(p.headerDate),
      match =
        /^(So\.|Mo\.|Di\.|Mi\.|Do\.|Fr\.|Sa\.) (\d{2})\.(\d{2})\.(\d{4}|\d{2})?(?:\s+(.*))?$/.exec(
          header,
        );
    if (header && !match) fail('selected-full-date-conflict');
    const year = match?.[4] ? (match[4].length === 2 ? '20' + match[4] : match[4]) : null;
    const years = find(card, (n) => cls(n, 'item-date-year'));
    if (years.length > 1) fail('card-explicit-year-conflict');
    const cardYear = !placeholder && years[0] ? clean(years[0]) : '';
    const ymd =
      /^\/event\/(\d{4})(\d{2})(\d{2})-[^/]+\/$/.exec(path) ??
      (match && (year || /^\d{4}$/.test(cardYear))
        ? [null, year ?? cardYear, match[3], match[2]]
        : null);
    const tail = match?.[5] ?? '',
      clocks = /^um (.*?)\s*\/\s*Einlass\s*(.*)$/.exec(tail);
    const validClock = (value: string | undefined) =>
      /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value ?? '') ? value! : null;
    const show = validClock(clocks?.[1]),
      doors = validClock(clocks?.[2]);
    if (
      (tail && (tail === '/ Verlegt') !== (p.status.m === 1)) ||
      (tail === '/ Abgesagt' && !p.status.c)
    )
      fail('selected-clock-status-conflict');
    const titles = rawFind(card, (n) => cls(n, 'item-title'));
    const title = titles.length
      ? clean(one(card, (n) => cls(n, 'item-title'), 'selected-title-cardinality'))
      : '';
    const subtitleNodes = find(card, (n) => cls(n, 'item-tour-text')),
      supportNodes = find(card, (n) => cls(n, 'item-support'));
    if (subtitleNodes.length > 1 || supportNodes.length > 1) fail('selected-label-cardinality');
    const subtitle = subtitleNodes[0] ? clean(subtitleNodes[0]) : null,
      support = supportNodes[0] ? clean(supportNodes[0]) : null;
    const selected = {
        ...evidence,
        locator: `section.events a.item[data-id="${rawId}"] + const events id=${rawId}`,
      },
      notices: EventFacts['notices'] = [],
      warnings: Diagnostic[] = [];
    let location: Row['location'] = LOCATION;
    if (!ymd) {
      const drop = droppedRow('missing-date', evidence, index + 1);
      const literals = new Set(
        [
          p.status.info === false ? '' : plain(p.status.info),
          ...find(card, (n) => cls(n, 'item-status') || cls(n, 'item-sold-out')).map(clean),
        ].filter(Boolean),
      );
      return {
        id,
        url: eventUrl,
        date: null,
        show,
        doors,
        rawDate: header,
        title,
        subtitle,
        support,
        location,
        notices,
        availability: 'unknown',
        lifecycle: 'unknown',
        evidence: [selected],
        projection: p,
        placeholder,
        warnings: placeholder
          ? []
          : [
              drop,
              ...[...literals].map((message) => ({
                code: 'dropped-row-status-notice',
                message,
                evidence: [selected],
              })),
            ],
      } satisfies Row;
    }
    const date = `${ymd[1]}-${ymd[2]}-${ymd[3]}`,
      dt = new Date(date + 'T12:00:00Z');
    civilTime(date, null, date);
    if (
      match &&
      (match[1] !== days[dt.getUTCDay()] ||
        match[2] !== ymd[3] ||
        match[3] !== ymd[2] ||
        (year && year !== ymd[1]))
    )
      fail('selected-full-date-conflict');
    const previous = p.headerDatePrev ? plain(p.headerDatePrev) : null;
    if (p.status.p && combined) {
      const pm =
          previous && /^(So\.|Mo\.|Di\.|Mi\.|Do\.|Fr\.|Sa\.) (\d{2})\.(\d{2})\.$/.exec(previous),
        note = p.status.info ? plain(p.status.info) : '';
      const m = /^Verschoben und verlegt ins Hole44 auf den (\d{2})\.(\d{2})\.(\d{4})$/.exec(note);
      if (!pm || !m) fail('unsupported-combined-status');
      // A leap-year anchor validates a yearless month/day without assigning a prior year.
      civilTime(`2000-${pm[3]}-${pm[2]}`, null, previous!);
      if (m[1] !== ymd[3] || m[2] !== ymd[2] || m[3] !== ymd[1])
        fail('reschedule-selected-date-conflict');
      if (p.new_venue !== '' || p.new_link !== '' || p.new_link_label !== 'Neues Event')
        fail('unsupported-relocation');
      notices.push({
        kind: 'reschedule',
        text: note,
        priorSchedule: { show: null, doors: null, end: null, rawDateText: previous! },
        priorLocationIds: [LOCATION],
        replacementOccurrenceId: null,
        evidence: [selected],
      });
      location = HOLE44;
    } else if (p.status.p) {
      const pm =
          previous &&
          /^(So\.|Mo\.|Di\.|Mi\.|Do\.|Fr\.|Sa\.) (\d{2}\.\d{2}\.(?:\d{2}|\d{4})?)$/.exec(previous),
        note = p.status.info ? plain(p.status.info) : '';
      const m =
        /^Verschoben vom (\d{2}\.\d{2}\.(?:\d{2}|\d{4})?) auf den (\d{2}\.\d{2}\.(?:\d{2}|\d{4})?) \/ Tickets behalten ihre Gültigkeit\.$/.exec(
          note,
        );
      if (!pm || !m) fail('unsupported-reschedule-notice');
      const old = dateParts(m[1]!),
        oldHeader = dateParts(pm[2]!),
        target = dateParts(m[2]!);
      if (
        old.day !== oldHeader.day ||
        old.month !== oldHeader.month ||
        (old.year && oldHeader.year && old.year !== oldHeader.year) ||
        target.day !== ymd[3] ||
        target.month !== ymd[2] ||
        (target.year && target.year !== ymd[1])
      )
        fail('reschedule-selected-date-conflict');
      const year = old.year ?? oldHeader.year,
        prior = year ? civilTime(`${year}-${old.month}-${old.day}`, null, previous!) : null;
      if (prior && days[new Date(prior.localDate + 'T12:00:00Z').getUTCDay()] !== pm[1])
        fail('previous-weekday-conflict');
      notices.push({
        kind: 'reschedule',
        text: note,
        priorSchedule: { show: prior, doors: null, end: null, rawDateText: previous! },
        priorLocationIds: [],
        replacementOccurrenceId: null,
        evidence: [selected],
      });
    } else if (previous) fail('unexpected-previous-date');
    if (p.status.m && !combined) {
      const info = p.status.info ? plain(p.status.info) : '';
      const metropol =
        info === 'Das Konzert wurde ins METROPOL verlegt.' &&
        p.new_venue === 'https://metropol-berlin.de' &&
        /^https:\/\/metropol-berlin\.de\/event\/(\d{4}-\d{2}-\d{2})-[a-z0-9-]+$/.test(
          p.new_link ?? '',
        ) &&
        /^https:\/\/metropol-berlin\.de\/event\/(\d{4}-\d{2}-\d{2})-/.exec(
          p.new_link ?? '',
        )?.[1] === date &&
        p.new_link_label === 'https://metropol-berlin.de Website';
      const noDestinationLink =
        p.new_venue === '' && p.new_link === '' && p.new_link_label === 'Neues Event';
      if (metropol) location = METROPOL;
      else if (noDestinationLink && info === 'Das Konzert wurde in den Frannz Club verlegt.')
        location = FRANNZ;
      else if (
        (noDestinationLink && info === 'Das Konzert wurde ins Lido verlegt.') ||
        (info === 'Das Konzert wurde verlegt.' &&
          p.new_venue === 'Lido' &&
          p.new_link_label === 'Lido Website' &&
          /^https:\/\/www\.lido-berlin\.de\/events\/(\d{4}-\d{2}-\d{2})-[a-z0-9-]+\/?$/.exec(
            p.new_link ?? '',
          )?.[1] === date)
      )
        location = LIDO;
      else location = null;
      notices.push({
        kind: 'relocation',
        text: info || 'Verlegt / Relocated',
        priorSchedule: null,
        priorLocationIds: [LOCATION],
        replacementOccurrenceId: null,
        evidence: [selected],
      });
    } else if (!combined && (p.new_venue || p.new_link || p.new_link_label))
      fail('unexpected-relocation-fields');
    if (p.status.c) {
      const info = p.status.info === false ? null : plain(p.status.info);
      if (info !== null) {
        if (
          info !== 'Das Konzert wurde verschoben. Neues Datum tba' ||
          p.status.p ||
          p.status.m ||
          placeholder
        )
          fail('unaudited-cancellation-notice');
        notices.push({
          kind: 'postponement',
          text: info,
          priorSchedule: null,
          priorLocationIds: [],
          replacementOccurrenceId: null,
          evidence: [selected],
        });
      } else {
        const note = 'Abgesagt / Canceled';
        notices.push({
          kind: 'cancellation',
          text: note,
          priorSchedule: null,
          priorLocationIds: [],
          replacementOccurrenceId: null,
          evidence: [selected],
        });
      }
    }
    const visibleStatus = find(card, (n) => cls(n, 'item-status'));
    if (visibleStatus.length > 1) fail('selected-status-cardinality');
    const expected =
      placeholder && !combined
        ? 'Verschoben / Rescheduled'
        : p.status.m
          ? 'Verlegt / Relocated'
          : p.status.c
            ? 'Abgesagt / Canceled'
            : null;
    const badge = visibleStatus[0] ? clean(visibleStatus[0]) : null;
    if ((expected && badge !== expected) || badge === '') fail('selected-status-label-conflict');
    const info =
      !p.status.p && !p.status.m && !p.status.c && p.status.info !== false
        ? plain(p.status.info)
        : null;
    if (info === '' || (!expected && badge && info && badge !== info))
      fail('selected-status-label-conflict');
    for (const text of new Set([info, expected ? null : badge]))
      if (text) {
        const result = classifyNotice(
          text,
          (value) =>
            [
              'Verschoben / Rescheduled',
              'Verlegt / Relocated',
              'Abgesagt / Canceled',
              'Sold Out',
            ].includes(value)
              ? value
              : undefined,
          selected,
        );
        if ('recognized' in result) fail('selected-status-label-conflict');
        notices.push(result.notice);
        warnings.push(result.diagnostic);
      }
    const sold = find(card, (n) => cls(n, 'item-sold-out'));
    if (sold.length !== (p.status.s ? 1 : 0) || (sold[0] && clean(sold[0]) !== 'Sold Out'))
      fail('selected-availability-conflict');
    const displayed = placeholder
      ? dateParts(/^\S+ (.*)$/.exec(previous!)?.[1] ?? '')
      : { day: ymd[3]!, month: ymd[2]!, year: ymd[1]! };
    if (
      clean(one(card, (n) => cls(n, 'item-date-day'), 'card-day-cardinality')) !== displayed.day ||
      clean(one(card, (n) => cls(n, 'item-date-month'), 'card-month-cardinality')) !==
        months[Number(displayed.month) - 1]
    )
      fail('card-selected-date-conflict');
    if (years[0] && clean(years[0]) !== (displayed.year ?? '')) fail('card-explicit-year-conflict');
    const update = find(card, (n) => cls(n, 'item-status-update-content'));
    if (placeholder) {
      const full = `${ymd[3]}. ${germanMonths[Number(ymd[2]) - 1]} ${ymd[1]}`;
      if (update.length !== 1 || clean(update[0]!) !== full)
        fail('placeholder-target-year-conflict');
    } else if (p.status.m && !combined) {
      if (
        (location === FRANNZ && update.length !== 0) ||
        (location === LIDO &&
          (p.new_link
            ? update.length !== 1 || clean(update[0]!) !== 'Lido'
            : update.length !== 0)) ||
        (location === METROPOL &&
          (update.length !== 1 || clean(update[0]!) !== p.new_link_label?.replace(' Website', '')))
      )
        location = null;
    } else if (update.length) fail('unexpected-card-update');
    const unknownStatus = warnings.length > 0;
    if (!href)
      warnings.push({
        code: 'programme-url-fallback',
        message: 'No own event link; using the official programme',
        evidence: [selected],
      });
    if (tail && !tail.startsWith('/') && (!show || !doors))
      warnings.push({
        code: 'unusable-event-clock',
        message: 'Unusable optional show or doors clock omitted',
        evidence: [selected],
      });
    return {
      id,
      url: eventUrl,
      date,
      show,
      doors,
      rawDate: header || date,
      title,
      subtitle,
      support,
      location,
      notices,
      availability: !unknownStatus && p.status.s ? 'sold_out' : 'unknown',
      lifecycle: unknownStatus
        ? 'unknown'
        : p.status.c
          ? 'cancelled'
          : p.status.p
            ? 'rescheduled'
            : 'unknown',
      evidence: [selected],
      projection: p,
      placeholder,
      warnings:
        (!location || !title) && !placeholder
          ? [
              ...warnings,
              droppedRow(location ? 'missing-title' : 'unresolved-relocation', evidence, index + 1),
              ...notices.map((n) => ({
                code: 'dropped-row-status-notice',
                message: n.text,
                evidence: n.evidence,
              })),
            ]
          : warnings,
    } satisfies Row;
  });
  const ordinary = rows.filter((r) => !r.placeholder),
    byNative = new Map(ordinary.map((r) => [r.id, r])),
    ownUrls = ordinary.filter((r) => r.url !== HOME).map((r) => r.url);
  if (byNative.size !== ordinary.length || new Set(ownUrls).size !== ownUrls.length)
    fail('duplicate-native-performance');
  // The current card and its notice prove the new slot; an old-slot copy, if published, must still agree.
  for (const r of rows.filter((r) => r.placeholder)) {
    const current = byNative.get(r.id);
    if (
      !current ||
      r.url !== current.url ||
      r.title !== current.title ||
      r.subtitle !== current.subtitle ||
      r.support !== current.support ||
      r.projection.headerDate !== current.projection.headerDate ||
      r.projection.headerDatePrev !== current.projection.headerDatePrev ||
      JSON.stringify({ ...r.projection.status, pp: 0 }) !==
        JSON.stringify(current.projection.status)
    )
      fail('unproven-reschedule-copy');
    current.evidence.push(...r.evidence);
    for (const n of current.notices) n.evidence.push(...r.evidence);
  }
  if (!ordinary.length) fail('empty-programme-unproven');
  const dated = ordinary.flatMap((r) => (r.date ? [r.date] : []));
  for (let i = 1; i < dated.length; i++)
    if (dated[i]! < dated[i - 1]!) fail('programme-order-conflict');
  return ordinary;
}
export function normalize(row: Row, timestamp: string): SourceOccurrence {
  if (!row.date) return fail('missing-date');
  if (!row.location) return fail('offsite-relocation');
  const facts: EventFacts = {
    kind: 'performance',
    title: row.title,
    description: null,
    schedule: {
      show: civilTime(row.date, row.show, row.rawDate),
      doors: row.doors ? civilTime(row.date, row.doors, `Einlass ${row.doors}`) : null,
      end: null,
      rawDateText: row.rawDate,
    },
    locationIds: [row.location],
    lifecycle: row.lifecycle,
    availability: row.availability,
    sourceLabels: [
      ...(row.subtitle ? [{ field: 'programme_subtitle', value: row.subtitle }] : []),
      ...(row.support ? [{ field: 'support', value: row.support }] : []),
    ],
    notices: row.notices,
  };
  return SourceOccurrenceSchema.parse({
    schemaVersion: 1,
    id: `observation:columbia-theater-${hash(row.id)}`,
    identity: {
      sourceId: SOURCE,
      occurrenceKey: `columbia-theater:${row.id}`,
      keyStrength: 'native_performance_id',
      nativePerformanceId: row.id,
      productionId: null,
      aliases: [],
    },
    eventUrl: row.url,
    detailUrl: null,
    ticketUrls: [],
    facts,
    evidence: row.evidence,
    payloadHash: hash(JSON.stringify({ facts: factsWithoutNoticeEvidence(facts) })),
    firstSeenAt: timestamp,
    lastSeenAt: timestamp,
    lastConfirmedAt: timestamp,
    lastConfirmedRunId: row.evidence[0]!.runId,
  });
}
