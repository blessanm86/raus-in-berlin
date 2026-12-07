import { factsWithoutNoticeEvidence as semanticFacts } from '../../events/facts-projection.js';
import { classifyNotice } from '../../parsing/notices.js';
import { z } from 'zod';
import {
  EventTimeSchema,
  SourceOccurrenceSchema,
  type SourceDefinition,
  type SourceOccurrence,
  type EvidenceRef,
  type Diagnostic,
} from '@raus-in-berlin/events';
import { HOME, BUILDING, THEATERSAAL, GLASPALAST, calendars } from './definition.js';
import {
  attr,
  tag,
  cls,
  nodes,
  clean,
  hidden,
  official,
  occurrenceURL,
  ticketURL,
  civilTime,
  hash,
  fail,
  type Node,
} from './html.js';
export interface Card {
  id: string;
  productionId: string;
  url: string | null;
  date: string | null;
  time: string | null;
  title: string;
  labels: SourceOccurrence['facts']['sourceLabels'];
  evidence: EvidenceRef[];
}
export const normalized = (value: string) => value.normalize('NFKC').replace(/\s+/g, ' ').trim();
export const titleText = (value: string) =>
  normalized(value.replace(/\+{3}\s*(?:abgesagt|ausverkauft)\s*\+{3}/gi, ''));
const markers = (value: string) =>
  [...value.matchAll(/\+{3}\s*(Abgesagt|Ausverkauft)\s*\+{3}/gi)].map((m) => m[1]!.toLowerCase());
export function calendarFor(source: SourceDefinition) {
  const value = calendars.find((c) => c.id === source.id);
  if (!value) return fail('unknown-source-definition');
  return value;
}
const clock = (value: string | undefined) =>
  /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value ?? '') ? value! : null;
export function parseCard(
  node: Node,
  source: SourceDefinition,
  evidence: EvidenceRef,
  options: ReadonlyMap<string, string>,
  warnings: Diagnostic[] = [],
): Card {
  const identity = /^event-([1-9]\d*)-([1-9]\d*)-([1-9]\d*)$/.exec(attr(node, 'id') ?? '');
  if (!identity) fail('invalid-card-identity');
  const links = nodes(node, (n) => tag(n, 'a') && Boolean(attr(n, 'href')?.trim()));
  if (links.length > 1) fail('ambiguous-card-link');
  const target = links[0] ? occurrenceURL(attr(links[0], 'href')!, source.entryUrls[0]!) : null;
  if (target && target.id !== identity![3]) fail('card-query-identity-mismatch');
  const tokens = (attr(node, 'class') ?? '').split(/\s+/);
  const field = (prefix: string) => {
    const found = tokens.filter((t) => t.startsWith(prefix));
    if (found.length > 1) return fail('ambiguous-card-date-token');
    return found[0]?.slice(prefix.length);
  };
  if (field('eventid-') !== identity![2] || attr(node, 'data-searchid') !== identity![2])
    fail('card-production-id-mismatch');
  const [year, month, day] = [field('eventyear-'), field('eventmonth-'), field('eventday-')];
  const date =
    year && month && day ? `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}` : null;
  const timeNodes = nodes(node, (n) => cls(n, 'time'));
  const time = timeNodes.length === 1 ? clock(clean(timeNodes[0]!)) : null;
  if (date) civilTime(date, time, `${date} ${time ?? ''}`.trim());
  if (timeNodes.length && !time)
    warnings.push({
      code: 'unusable-show-time',
      message: 'Unusable optional listing clock',
      evidence: [evidence],
    });
  const headings = nodes(node, (n) => tag(n, 'h3'));
  if (headings.length !== 1) fail('missing-card-title');
  const title = clean(headings[0]!);
  const labels: Card['labels'] = [];
  for (const token of tokens.filter((t) => t.startsWith('eventcat-'))) {
    const value = options.get(token.slice('eventcat-'.length));
    if (!value) fail('unmapped-literal-source-label');
    labels.push({
      field: token.startsWith('eventcat-kategorie-')
        ? 'category'
        : token.startsWith('eventcat-ensemble-')
          ? 'ensemble'
          : 'source-extra-label',
      value: value!,
    });
  }
  return {
    id: identity![3]!,
    productionId: identity![2]!,
    url: target?.url ?? null,
    date,
    time,
    title,
    labels: [...new Map(labels.map((l) => [JSON.stringify(l), l])).values()],
    evidence: [{ ...evidence, locator: `#${attr(node, 'id')} eventdate_id=${identity![3]}` }],
  };
}
const JsonEventSchema = z.object({
  '@type': z.literal('Event'),
  name: z.string(),
  startDate: z.string().optional(),
  eventStatus: z.string().optional(),
  location: z
    .object({
      name: z.string().min(1),
      address: z
        .object({
          streetAddress: z.string().optional(),
          addressLocality: z.string().optional(),
          postalCode: z.string().optional(),
        })
        .optional(),
    })
    .optional(),
  offers: z.object({ url: z.string().optional(), availability: z.string().optional() }).optional(),
});
const selectedDate = (value: string) => {
  const m = /^[A-Za-zÄÖÜäöü]{2},\s*(\d{2})\.(\d{2})\.(\d{4})(?:\s+(.*?)\s+Uhr)?$/.exec(value);
  if (!m) return fail('invalid-selected-detail-date');
  return { date: `${m[3]}-${m[2]}-${m[1]}`, time: m[4] };
};
export { semanticFacts };
function detailContext(doc: Node, pageURL: string, card: Card, source: SourceDefinition) {
  const requested = occurrenceURL(pageURL, source.entryUrls[0]!);
  if (requested.id !== card.id || requested.url !== card.url)
    fail('detail-query-response-mismatch');
  const canonical = nodes(doc, (n) => tag(n, 'link') && attr(n, 'rel') === 'canonical');
  if (canonical.length !== 1) fail('missing-production-canonical');
  const canonicalURL = official(attr(canonical[0]!, 'href') ?? '', HOME);
  if (canonicalURL.pathname !== new URL(requested.url).pathname || canonicalURL.search)
    fail('unexpected-production-canonical');
  const wrappers = nodes(doc, (n) => cls(n, 'event-detail'));
  if (!wrappers.length) fail('missing-detail-layout');
  const headings = wrappers.map((w) => nodes(w, (n) => tag(n, 'h4'))[0]);
  if (headings.some((h) => !h)) fail('missing-visible-title');
  const titles = headings.map((n) => clean(n!));
  if (titles.some((t) => titleText(t) !== titleText(card.title)))
    fail('listing-detail-title-mismatch');
  return { wrappers, headings, titles, canonicalURL };
}
export function canRetireSelectedSlot(card: Card, timestamp: string): boolean {
  if (!card.date || !card.time || markers(card.title).length) return false;
  const show = civilTime(card.date, card.time, `${card.date} ${card.time}`);
  return show.instant !== null && Date.parse(show.instant) < Date.parse(timestamp);
}

/** A retired selected slot is evidence of inactive context, never a new fact or
 * cancellation. Future/uncertain clocks and contradictory copies stay strict. */
export function retiredSelectedSlot(
  doc: Node,
  pageURL: string,
  card: Card,
  source: SourceDefinition,
  timestamp: string,
): boolean {
  if (!canRetireSelectedSlot(card, timestamp)) return false;
  const { wrappers } = detailContext(doc, pageURL, card, source);
  if (wrappers.length !== 2) return false;
  for (const wrapper of wrappers) {
    const slots = nodes(
      wrapper,
      (n) => tag(n, 'p') && /color\s*:\s*#e5213a/i.test(attr(n, 'style') ?? ''),
    );
    if (
      slots.length !== 1 ||
      clean(slots[0]!) !== '' ||
      nodes(wrapper, (n) => tag(n, 'p') && clean(n) === 'Gerade keine Termine').length !== 1
    )
      return false;
    if (
      nodes(
        wrapper,
        (n) => tag(n, 'h3') && /abgesagt|ausverkauft|verlegt|verschoben/i.test(clean(n)),
      ).length
    )
      return false;
  }
  // Invalid JSON is not repaired or used for facts. A recognizable conflicting
  // timestamp is only a negative guard against a different selected occurrence.
  for (const script of nodes(
    doc,
    (n) => tag(n, 'script') && attr(n, 'type') === 'application/ld+json',
    true,
  )) {
    const raw =
      'children' in script ? script.children.map((n) => ('data' in n ? n.data : '')).join('') : '';
    for (const date of raw.matchAll(/"startDate"\s*:\s*"(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/g))
      if (date[1] !== card.date || date[2] !== card.time) return false;
  }
  return true;
}
export function parseDetail(
  doc: Node,
  pageURL: string,
  card: Card,
  source: SourceDefinition,
  evidence: EvidenceRef,
  timestamp: string,
): { diagnostics: Diagnostic[]; warnings: Diagnostic[]; unresolved: boolean } & (
  | { observation: SourceOccurrence; detailConfirmsStart: boolean }
  | {
      reason: 'missing-date' | 'missing-title';
      droppedNotices: SourceOccurrence['facts']['notices'];
    }
) {
  const { wrappers, headings, titles, canonicalURL } = detailContext(doc, pageURL, card, source);
  const selected = wrappers.map((w) =>
    nodes(
      w,
      (n) =>
        tag(n, 'p') &&
        /color\s*:\s*#e5213a/i.test(attr(n, 'style') ?? '') &&
        nodes(n, (c) => tag(c, 'strong')).length > 0,
    ),
  );
  if (
    selected.some((v) => v.length > 1) ||
    (selected.every((v) => !v.length) &&
      wrappers.some(
        (w) => nodes(w, (n) => tag(n, 'p') && clean(n) === 'Gerade keine Termine').length,
      ))
  )
    fail('ambiguous-selected-detail-date');
  const selectedTexts = selected.flatMap((v) => v.map(clean)).filter(Boolean),
    dates = selectedTexts.map(selectedDate);
  const diagnostics: Diagnostic[] = [];
  const diagnostic = (code: string) =>
    diagnostics.push({
      code,
      message: code.replaceAll('-', ' '),
      evidence: [{ ...evidence, locator: 'script[type=application/ld+json]' }],
    });
  const scripts = nodes(
    doc,
    (n) => tag(n, 'script') && attr(n, 'type') === 'application/ld+json',
    true,
  ).filter((n) => n.parent && !hidden(n.parent));
  if (scripts.length !== 1) fail('ambiguous-jsonld-block');
  const raw =
    'children' in scripts[0]!
      ? scripts[0]!.children.map((n) => ('data' in n ? n.data : '')).join('')
      : '';
  let json: z.infer<typeof JsonEventSchema> | null = null;
  let unsupported = false;
  try {
    const parsed: unknown = JSON.parse(raw);
    const valid = JsonEventSchema.safeParse(parsed);
    if (valid.success) json = valid.data;
    else {
      unsupported = true;
      diagnostic('unsupported-jsonld-candidate-only');
    }
  } catch {
    diagnostic('malformed-jsonld-html-fallback');
  }
  const beforeTitle = (n: Node, w: Node) => {
    const children = nodes(w, () => true);
    return children.indexOf(n) < children.indexOf(headings[wrappers.indexOf(w)]!);
  };
  const copyStatuses = wrappers.map((w) =>
    nodes(w, (n) => tag(n, 'h3') && beforeTitle(n, w))
      .map(clean)
      .filter(Boolean),
  );
  const headingKey = (value: string) => {
    const known = /^\+{3}\s*(Abgesagt|Ausverkauft)\s*\+{3}$/i.exec(value);
    return known
      ? known[1]!.toLowerCase()
      : normalized(value.replace(/^\+{3}\s*|\s*\+{3}$/g, '')).toLowerCase();
  };
  const normalizedStatuses = copyStatuses.map((values) =>
    JSON.stringify([...new Set(values.map(headingKey))].sort()),
  );
  if (new Set(normalizedStatuses).size !== 1) fail('responsive-status-conflict');
  const statusTexts = copyStatuses[0]!;
  const visible = [...new Set([card.title, ...statusTexts].flatMap(markers))];
  const change = statusTexts.find((t) => /^\+{3}\s*(?:Verlegt|Verschoben)\b/i.test(t));
  let location = calendarFor(source).location;
  let unresolved = Boolean(change) || unsupported;
  const iso = json?.startDate
    ? /^(\d{4}-\d{2}-\d{2})(?:T([^+-]+?)(?::00)?([+-]\d{2}:\d{2}))?$/.exec(json.startDate)
    : null;
  if (json?.startDate && !iso) fail('jsonld-selected-date-mismatch');
  const visibleDates = [...new Set([card.date, ...dates.map((d) => d.date)].filter(Boolean))];
  if (visibleDates.length > 1) fail('listing-detail-date-mismatch');
  if (iso && visibleDates.length && iso[1] !== visibleDates[0])
    fail('jsonld-selected-date-mismatch');
  const claimedDates = visibleDates.length ? visibleDates : iso ? [iso[1]] : [];
  const date = claimedDates[0];
  const clocks = new Set(
    [card.time, ...dates.map((d) => d.time), iso?.[2]]
      .filter(Boolean)
      .map((v) => clock(v ?? undefined)),
  );
  const time = clocks.size === 1 ? ([...clocks][0] ?? null) : null;
  const rawDate = selectedTexts[0] ?? date ?? '';
  let show = date ? civilTime(date, time, rawDate) : null;
  if (json) {
    const jsonName = titleText(json.name.replaceAll('&amp;', '&')),
      expected = titleText(card.title);
    if (
      jsonName !== expected &&
      jsonName !== expected + ' -' &&
      !jsonName.startsWith(expected + ' - ')
    )
      fail('jsonld-title-mismatch');
    if (show && time && iso?.[3])
      try {
        show = EventTimeSchema.parse({
          ...show,
          resolution: 'resolved',
          instant: new Date(json.startDate!).toISOString(),
          offset: iso[3],
        });
      } catch {
        fail('jsonld-berlin-offset-mismatch');
      }
    const name = normalized(json.location?.name ?? '');
    const known =
      !name || /^Pfefferberg Theater$/i.test(name)
        ? location
        : /^(?:Pfefferberg Theater[ ,–—-]*)?Theatersaal$/i.test(name)
          ? THEATERSAAL
          : /^(?:Pfefferberg Theater[ ,–—-]*)?Glaspalast$/i.test(name)
            ? GLASPALAST
            : null;
    if (known === null || known !== location) unresolved = true;
    const address = json.location?.address;
    if (
      address &&
      ((address.addressLocality && !/^Berlin$/i.test(address.addressLocality)) ||
        (address.postalCode && address.postalCode !== '10119') ||
        (address.streetAddress &&
          !/^Schönhauser Allee\s+176$/i.test(normalized(address.streetAddress))))
    )
      unresolved = true;
  }
  const notices: SourceOccurrence['facts']['notices'] = [],
    warnings: Diagnostic[] = [];
  const add = (kind: SourceOccurrence['facts']['notices'][number]['kind'], value: string) =>
    notices.push({
      kind,
      text: value,
      priorSchedule: null,
      priorLocationIds: [],
      replacementOccurrenceId: null,
      evidence: [evidence],
    });
  const keepUnknown = (text: string, recognize: (text: string) => boolean, locator: string) => {
    const result = classifyNotice(text, (value) => (recognize(value) ? true : undefined), {
      ...evidence,
      locator,
    });
    if ('notice' in result) {
      notices.push(result.notice);
      warnings.push(result.diagnostic);
    }
  };
  for (const text of new Set(statusTexts))
    keepUnknown(
      text,
      (value) =>
        /^\+{3}\s*(?:Abgesagt|Ausverkauft)\s*\+{3}$/i.test(value) ||
        /^\+{3}\s*(?:Verlegt|Verschoben)\b/i.test(value),
      `eventdate_id=${card.id} .event-detail h3`,
    );
  let lifecycle: SourceOccurrence['facts']['lifecycle'] = 'unknown';
  let availability: SourceOccurrence['facts']['availability'] = 'unknown';
  if (json?.eventStatus === 'https://schema.org/EventScheduled') lifecycle = 'scheduled';
  else if (json?.eventStatus === 'https://schema.org/EventCancelled') {
    lifecycle = 'cancelled';
    add('cancellation', json.eventStatus);
  } else if (json?.eventStatus)
    keepUnknown(
      json.eventStatus,
      () => false,
      `eventdate_id=${card.id} application/ld+json eventStatus`,
    );
  if (json?.offers?.availability === 'https://schema.org/InStock' && lifecycle !== 'cancelled')
    availability = 'available';
  else if (json?.offers?.availability === 'https://schema.org/SoldOut') availability = 'sold_out';
  if (visible.includes('abgesagt')) {
    lifecycle = 'cancelled';
    if (availability === 'available') availability = 'unknown';
    add('cancellation', '+++ Abgesagt +++');
  }
  if (visible.includes('ausverkauft')) availability = 'sold_out';
  if (change) add(/^\+{3}\s*Verlegt/i.test(change) ? 'relocation' : 'postponement', change);
  if (unresolved)
    add(
      'other',
      change ?? 'Published detail location/status is outside the reviewed calendar context',
    );
  const warn = (code: string, message: string) =>
    warnings.push({ code, message, evidence: [evidence] });
  const perCopy = wrappers.map((w) =>
    nodes(w, (n) => tag(n, 'a') && cls(n, 'button') && /^(?:Tickets|Karten kaufen)$/.test(clean(n)))
      .flatMap((n) => {
        try {
          return [ticketURL(attr(n, 'href') ?? '')];
        } catch {
          warn('unusable-ticket-url', 'Unusable optional ticket link omitted');
          return [];
        }
      })
      .sort(),
  );
  let tickets = [...new Set(perCopy.flat())].sort();
  if (tickets.length > 1 || new Set(perCopy.map((v) => JSON.stringify(v))).size !== 1) {
    tickets = [];
    warn('unusable-ticket-url', 'Responsive ticket links disagree');
  }
  const paragraphs = wrappers.flatMap((w) =>
    nodes(w, (n) => tag(n, 'p'))
      .filter(
        (n) =>
          !nodes(n, (c) => tag(c, 'a') && cls(c, 'button')).length &&
          !nodes(n, (c) => tag(c, 'strong') && /Uhr/.test(clean(c))).length,
      )
      .map(clean)
      .filter(Boolean),
  );
  const description = [...new Set(paragraphs)].join(' / ') || null,
    title = titleText(titles[0]!);
  if (!title || !show)
    return {
      diagnostics,
      warnings,
      unresolved,
      reason: title ? 'missing-date' : 'missing-title',
      droppedNotices: notices,
    };
  const unknownStatus = warnings.some((w) => w.code === 'unrecognized-status-notice');
  if (clocks.size && !time) warn('unusable-show-time', 'Unusable optional show clock omitted');
  const facts: SourceOccurrence['facts'] = {
    kind: 'performance',
    title,
    description,
    schedule: { show, doors: null, end: null, rawDateText: rawDate },
    locationIds: unresolved ? [] : [location],
    lifecycle: unknownStatus ? 'unknown' : lifecycle,
    availability: unknownStatus ? 'unknown' : availability,
    sourceLabels: card.labels,
    notices,
  };
  const identity = {
    sourceId: source.id,
    occurrenceKey: `native:eventdate:${card.id}`,
    keyStrength: 'native_performance_id' as const,
    nativePerformanceId: `eventdate:${card.id}`,
    productionId: card.productionId,
    aliases: [],
  };
  return {
    detailConfirmsStart: Boolean(
      time && (dates.some((slot) => slot.date === date && slot.time === time) || iso?.[2] === time),
    ),
    observation: SourceOccurrenceSchema.parse({
      schemaVersion: 1,
      id: `observation:pfefferberg-${hash(source.id + '|' + card.id)}`,
      identity,
      eventUrl: pageURL,
      detailUrl: pageURL,
      ticketUrls: tickets,
      facts,
      evidence: [
        ...card.evidence,
        evidence,
        {
          ...evidence,
          locator: 'link[rel=canonical] (production reference only)',
          excerpt: canonicalURL.href,
        },
      ],
      payloadHash: hash(JSON.stringify({ facts: semanticFacts(facts), tickets })),
      firstSeenAt: timestamp,
      lastSeenAt: timestamp,
      lastConfirmedAt: null,
      lastConfirmedRunId: null,
    }),
    diagnostics,
    warnings,
    unresolved,
  };
}
export function listingObservation(card: Card, source: SourceDefinition, timestamp: string) {
  const title = titleText(card.title),
    date = card.date;
  if (!title || !date) return null;
  const url = official(source.entryUrls[0]!, source.venuePageUrl).href,
    flags = markers(card.title),
    cancelled = flags.includes('abgesagt');
  const facts: SourceOccurrence['facts'] = {
    kind: 'performance',
    title,
    description: null,
    schedule: { show: civilTime(date, card.time, date), doors: null, end: null, rawDateText: date },
    locationIds: [calendarFor(source).location],
    lifecycle: cancelled ? 'cancelled' : 'unknown',
    availability: flags.includes('ausverkauft') ? 'sold_out' : 'unknown',
    sourceLabels: card.labels,
    notices: cancelled
      ? [
          {
            kind: 'cancellation',
            text: '+++ Abgesagt +++',
            priorSchedule: null,
            priorLocationIds: [],
            replacementOccurrenceId: null,
            evidence: card.evidence,
          },
        ]
      : [],
  };
  const identity = {
    sourceId: source.id,
    occurrenceKey: `native:eventdate:${card.id}`,
    keyStrength: 'native_performance_id' as const,
    nativePerformanceId: `eventdate:${card.id}`,
    productionId: card.productionId,
    aliases: [],
  };
  return SourceOccurrenceSchema.parse({
    schemaVersion: 1,
    id: `observation:pfefferberg-${hash(source.id + '|' + card.id)}`,
    identity,
    eventUrl: url,
    detailUrl: null,
    ticketUrls: [],
    facts,
    evidence: card.evidence,
    payloadHash: hash(JSON.stringify({ facts: semanticFacts(facts), tickets: [] })),
    firstSeenAt: timestamp,
    lastSeenAt: timestamp,
    lastConfirmedAt: null,
    lastConfirmedRunId: null,
  });
}
