import { dateFromParts, germanMonths, sha256 as hash } from '../../parsing/primitives.js';
import { cleanText } from '../../parsing/html.js';
import { officialUrl } from '../../parsing/official-url.js';
import { factsWithoutNoticeEvidence as semanticFacts } from '../../events/facts-projection.js';
import {
  resolveLegacyBerlinTime,
  EventTimeSchema,
  SourceOccurrenceSchema,
  type Diagnostic,
  type EventTime,
  type EvidenceRef,
  type SourceDefinition,
  type SourceOccurrence,
} from '@raus-in-berlin/events';
import {
  attr,
  cls,
  find,
  one,
  tag,
  clean,
  detailURL,
  official,
  safeTicket,
  visibleFlags,
  fail,
  type Node,
} from './html.js';
import { BUILDING, GARDEN, GARDEN_LOCATION } from './definition.js';
export { hash };
const stable = (value: unknown): string => JSON.stringify(value);
export function berlinTime(date: string, localTime: string | null, rawText: string): EventTime {
  const base = {
    localDate: date,
    localTime,
    timezone: 'Europe/Berlin' as const,
    rawText,
    interpretation:
      'Literal Cassiopeia civil date and labelled time; Europe/Berlin, DST uncertainty preserved',
  };
  if (localTime === null)
    return EventTimeSchema.parse({ ...base, resolution: 'date_only', instant: null, offset: null });
  return EventTimeSchema.parse({ ...base, ...resolveLegacyBerlinTime(date, localTime) });
}
export interface Card {
  url: string;
  title: string;
  date: string | null;
  show: string | null;
  doors: string | null;
  category: string | null;
  genre: string | null;
  flags: string[];
  evidence: EvidenceRef[];
}
const sameText = (value: string) => cleanText(value.normalize('NFKC'));
const monthNames = germanMonths.map((month) => month.toLowerCase());
function timeValue(
  values: string[],
  field: string,
  evidence: EvidenceRef,
  warnings: Diagnostic[],
): string | null {
  const clocks = [...new Set(values.filter(Boolean))];
  if (clocks.length === 1 && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(clocks[0]!)) return clocks[0]!;
  if (clocks.some((value) => !/^(?:TBA|TBC|noch offen|unbekannt|k\.A\.)$/i.test(value)))
    warnings.push({
      code: `unusable-${field}-time`,
      message: `No unambiguous ${field} clock`,
      evidence: [evidence],
    });
  return null;
}
export function parseCard(node: Node, evidence: EvidenceRef, warnings: Diagnostic[]): Card {
  const links = find(node, (n) => cls(n, 'event-wrapper') && tag(n, 'a'));
  if (links.length > 1) fail('ambiguous-card-link');
  const href = links[0] && attr(links[0], 'href');
  const url = href?.trim() ? detailURL(href, evidence.url) : '';
  const titleNodes = find(node, (n) => attr(n, 'fs-cmsfilter-field') === 'title');
  if (titleNodes.length > 1) fail('ambiguous-card-title');
  const title = titleNodes[0] ? clean(titleNodes[0]) : '';
  const dateNodes = find(node, (n) => cls(n, 'event-date-wrapper'));
  if (dateNodes.length > 1) fail('ambiguous-card-date');
  const rawDate = dateNodes[0] ? clean(dateNodes[0]) : '';
  let date: string | null = null;
  if (rawDate) {
    const match = /^(\d{1,2})\s*\.\s*(\d{1,2})\s*\.\s*([\p{L}]+)\s+(\d{4})$/u.exec(rawDate);
    if (!match) return fail('invalid-card-full-date');
    const month = monthNames.indexOf(match[3]!.toLowerCase()) + 1;
    if (month !== Number(match[2])) fail('card-month-label-mismatch');
    date = dateFromParts(match[1]!, String(month), match[4]!);
    berlinTime(date, null, rawDate);
  }
  const field = (name: string) => {
    const values = find(node, (n) => attr(n, 'fs-cmsfilter-field') === name).map(clean);
    if (values.length > 1)
      warnings.push({
        code: `unusable-${name}`,
        message: `No unambiguous ${name}`,
        evidence: [evidence],
      });
    return values.length === 1 ? values[0] || null : null;
  };
  const category = field('category');
  const genre = field('genre');
  const clock = (kind: string, css: string) =>
    timeValue(
      find(node, (n) => cls(n, 'event-details') && cls(n, css)).map(clean),
      kind,
      evidence,
      warnings,
    );
  const show = clock('show', '_8'),
    doors = clock('doors', '_5');
  return {
    url,
    title,
    date,
    show,
    doors,
    category,
    genre,
    flags: visibleFlags(node),
    evidence: [evidence],
  };
}
export interface Claim {
  observation: SourceOccurrence;
  detailConfirmsStart?: boolean;
  canonical: string;
  date: string;
  show: string | null;
  doors: string | null;
  venue: string;
  ticketRef: string | null;
  paragraphs: string[];
  outward: boolean;
}
export function ticketPerformance(url: string): string | null {
  const value = new URL(url);
  if (
    !['eventim.de', 'www.eventim.de'].includes(value.hostname) ||
    [...value.searchParams.keys()].some((key) => !/^utm_/i.test(key) && key !== 'affiliate')
  )
    return null;
  const match = /^\/noapp\/event\/[^/]+-(\d+)\/?$/.exec(value.pathname);
  return match ? `eventim:${match[1]}` : null;
}
export const fallbackKey = (
  sourceId: string,
  url: string,
  date: string,
  show: string | null,
  locations: string[],
) => `fallback:${hash(stable([sourceId, url, date, show, [...locations].sort()]))}`;
export { semanticFacts };
export function payload(observation: SourceOccurrence) {
  return hash(
    stable({
      facts: semanticFacts(observation.facts),
      tickets: [...observation.ticketUrls].sort(),
    }),
  );
}
function observation(
  source: SourceDefinition,
  key: string,
  eventUrl: string,
  detailUrl: string | null,
  ticketUrls: string[],
  facts: SourceOccurrence['facts'],
  evidence: EvidenceRef[],
  timestamp: string,
  aliases: string[] = [],
) {
  const result = SourceOccurrenceSchema.parse({
    schemaVersion: 1,
    id: `observation:cassiopeia-${hash(source.id + key)}`,
    identity: {
      sourceId: source.id,
      occurrenceKey: key,
      keyStrength: 'fallback',
      nativePerformanceId: null,
      productionId: null,
      aliases,
    },
    eventUrl,
    detailUrl,
    ticketUrls,
    facts,
    evidence,
    payloadHash: hash('pending'),
    firstSeenAt: timestamp,
    lastSeenAt: timestamp,
    lastConfirmedAt: null,
    lastConfirmedRunId: null,
  });
  result.payloadHash = payload(result);
  return result;
}
export function listingObservation(card: Card, source: SourceDefinition, timestamp: string) {
  if (!card.title || !card.date) return null;
  const programme = source.entryUrls[0]!,
    url = officialUrl(programme, source.venuePageUrl).href;
  const { date, title, show, doors, category, genre, flags, evidence } = card,
    locations = source.servedLocationIds;
  const schedule = {
    show: berlinTime(date, show, `Beginn ${show ?? 'unbekannt'}`),
    doors: doors ? berlinTime(date, doors, `Einlass ${doors}`) : null,
    end: null,
    rawDateText: date,
  };
  const cancelled = flags.includes('Cancelled');
  const facts: SourceOccurrence['facts'] = {
    kind: 'performance',
    title,
    description: null,
    schedule,
    locationIds: locations,
    lifecycle: cancelled ? 'cancelled' : 'unknown',
    availability: flags.includes('Sold-Out') ? 'sold_out' : 'unknown',
    sourceLabels: [
      ...(category ? [{ field: 'category', value: category }] : []),
      ...(genre ? [{ field: 'genre', value: genre }] : []),
    ],
    notices: cancelled
      ? [
          {
            kind: 'cancellation',
            text: 'Cancelled',
            priorSchedule: null,
            priorLocationIds: [],
            replacementOccurrenceId: null,
            evidence,
          },
        ]
      : [],
  };
  const key = `fallback:${hash(stable([source.id, url, date, sameText(title), show]))}`;
  return observation(source, key, url, null, [], facts, evidence, timestamp);
}
export function parseDetail(
  doc: Node,
  url: string,
  card: Card,
  source: SourceDefinition,
  evidence: EvidenceRef,
  timestamp: string,
  warnings: Diagnostic[] = [],
):
  | Claim
  | {
      reason: 'missing-title' | 'missing-date';
      notices: SourceOccurrence['facts']['notices'];
      ticketRef: string | null;
      unresolvedLocation: boolean;
    } {
  const titles = find(doc, (n) => tag(n, 'h1') && cls(n, 'event-date'));
  const selectedTitle = titles.length === 1 ? clean(titles[0]!) : '';
  const unusableTitle =
    titles.length > 1 ||
    (selectedTitle && card.title && sameText(selectedTitle) !== sameText(card.title));
  const title = selectedTitle || card.title;
  const canonicalNode = one(
    doc,
    (n) => tag(n, 'link') && attr(n, 'rel') === 'canonical',
    'missing-canonical-url',
  );
  const canonical = detailURL(attr(canonicalNode, 'href') ?? '', url);
  const current = official(url),
    declared = official(canonical);
  if (current.pathname !== declared.pathname || current.search !== declared.search)
    fail('canonical-identity-mismatch');
  const wrappers = find(doc, (n) => cls(n, 'date-wrapper'));
  const fullDates = wrappers
    .map(clean)
    .map((value) => /^(\d{1,2})\s*\.\s*(\d{1,2})\s*\.\s*(\d{4})$/.exec(value))
    .filter((value) => value !== null);
  const dates = [
    ...new Set(fullDates.map((m) => `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`)),
  ];
  if (dates.length > 1 || (dates[0] && card.date && dates[0] !== card.date))
    fail('listing-detail-date-mismatch');
  const date = dates[0] ?? card.date;
  const clock = (label: string, field: 'show' | 'doors') => {
    const texts = wrappers
      .map(clean)
      .filter((v) => v.startsWith(label))
      .map((v) => v.slice(label.length).trim());
    if (!texts.length) return card[field];
    const selected = timeValue(texts, field, evidence, warnings);
    if (selected && card[field] && selected !== card[field]) {
      warnings.push({
        code: `unusable-${field}-time`,
        message: `Listing and detail disagree on ${field} clock`,
        evidence: [...card.evidence, evidence],
      });
      return null;
    }
    return selected;
  };
  const show = clock('Beginn', 'show'),
    doors = clock('Einlass', 'doors');
  if (date)
    for (const wrapper of wrappers) {
      const partial = /^(\d{1,2})\s*\.\s*(\d{1,2})\s*\.$/.exec(clean(wrapper));
      if (
        partial &&
        (Number(partial[1]) !== Number(date.slice(8)) ||
          Number(partial[2]) !== Number(date.slice(5, 7)))
      )
        fail('conflicting-mobile-date');
    }
  const dateNodes = wrappers.filter((n) => /^\d{1,2}\s*\.\s*\d{1,2}\s*\.\s*\d{4}$/.test(clean(n)));
  const venues = dateNodes.flatMap((n) =>
    n.parent && 'children' in n.parent
      ? n.parent.children.filter((child) => cls(child, 'subheading')).map(clean)
      : [],
  );
  if (venues.length > 1) fail('ambiguous-detail-venue');
  const venue = venues[0] ?? '';
  const blocks = find(doc, (n) => cls(n, 'text-block-wrapper') && cls(n, 'events'));
  const labels = blocks
    .filter((n) => find(n, (node) => cls(node, 'gap')).length === 1)
    .map((n) => {
      const children = 'children' in n ? n.children.filter((child) => 'name' in child) : [];
      return children.map(clean);
    });
  const selectedLabels = labels.length === 1 && labels[0]!.length === 2 ? labels[0]! : null;
  const label = (name: 'category' | 'genre', index: number) => {
    const value = selectedLabels?.[index] || null;
    if (!value || !card[name] || value === card[name]) return value ?? card[name];
    warnings.push({
      code: `unusable-${name}`,
      message: `Listing and detail disagree on ${name}`,
      evidence: [...card.evidence, evidence],
    });
    return null;
  };
  const category = label('category', 0),
    genre = label('genre', 1);
  const flags = visibleFlags(doc);
  if (stable(flags) !== stable(card.flags)) fail('listing-detail-status-mismatch');
  const descriptionNodes = find(doc, (n) => cls(n, 'paragraph') && cls(n, 'events'));
  const paragraphs = descriptionNodes.map(clean).filter(Boolean);
  const ticketNodes = find(
    doc,
    (n) =>
      tag(n, 'a') &&
      cls(n, 'faq-link-wrapper') &&
      find(n, (node) => cls(node, 'subheading') && clean(node) === 'Tickets').length > 0,
  );
  const tickets = [
    ...new Set(
      ticketNodes.flatMap((n) => {
        try {
          return [safeTicket(attr(n, 'href') ?? '')];
        } catch {
          warnings.push({
            code: 'unusable-ticket-url',
            message: 'Unusable optional ticket link omitted',
            evidence: [evidence],
          });
          return [];
        }
      }),
    ),
  ].sort();
  const refs = [
    ...new Set(tickets.map(ticketPerformance).filter((id): id is string => id !== null)),
  ];
  if (refs.length > 1) fail('conflicting-performance-ticket-links');
  const normalVenue = /^cassiopeia(?: berlin)?$/i.test(venue);
  const gardenVenue = /^(?:cassiopeia )?sommergarten$/i.test(venue);
  let locations = !venue
    ? [...source.servedLocationIds]
    : source.id === GARDEN
      ? normalVenue || gardenVenue
        ? [GARDEN_LOCATION]
        : []
      : normalVenue
        ? [BUILDING]
        : [];
  if (!venue && date && title)
    warnings.push({
      code: 'room-fallback',
      message: 'No published room; using the proved programme location',
      evidence: [evidence],
    });
  const original = date
    ? {
        show: berlinTime(date, show, `Beginn ${show ?? 'unbekannt'}`),
        doors: doors ? berlinTime(date, doors, `Einlass ${doors}`) : null,
        end: null,
        rawDateText: date,
      }
    : null;
  const evidenceRefs = [...card.evidence, evidence];
  const notices: SourceOccurrence['facts']['notices'] = [];
  const add = (
    kind: SourceOccurrence['facts']['notices'][number]['kind'],
    value: string,
    prior = false,
  ) =>
    notices.push({
      kind,
      text: value,
      priorSchedule: prior ? original : null,
      priorLocationIds: [],
      replacementOccurrenceId: null,
      evidence: [evidence],
    });
  let lifecycle: SourceOccurrence['facts']['lifecycle'] = flags.includes('Cancelled')
    ? 'cancelled'
    : 'unknown';
  if (lifecycle === 'cancelled') add('cancellation', 'Cancelled');
  let outward = false;
  for (const paragraph of paragraphs) {
    if (/^Verlegt von\b.+\bins?\s+(?:das\s+)?cassiopeia\b/i.test(paragraph)) {
      add('relocation', paragraph);
      continue;
    }
    if (
      /^Verlegt\s+(?:ins?|in den|in das|nach|zum|zur)\s+\S/i.test(paragraph) ||
      /^(?:Das Konzert|Die Veranstaltung)\s+(?:wurde|wird|ist)\b.+\bverlegt\s+(?:ins?|in den|in das|nach|zum|zur)\s+\S/i.test(
        paragraph,
      )
    ) {
      outward = true;
      locations = [];
      add('relocation', paragraph, true);
      notices.at(-1)!.priorLocationIds = [source.servedLocationIds[0]!];
    } else if (
      /^(?:(?:Dieses Konzert|Diese Veranstaltung|Das heutige Konzert)\s+(?:wird|wurde|ist)\b.*\bverschoben\b|Verschoben\s+(?:auf|wegen)\b)/i.test(
        paragraph,
      )
    ) {
      lifecycle = 'postponed';
      add('postponement', paragraph, true);
    } else if (
      /^(?:Dieses Konzert|Diese Veranstaltung|Das heutige Konzert)\s+(?:ist|wurde)\s+abgesagt\b/i.test(
        paragraph,
      )
    ) {
      lifecycle = 'cancelled';
      add('cancellation', paragraph);
    }
  }
  if (!locations.length && !outward)
    add('other', venue ? `Unresolved published venue: ${venue}` : 'Published venue is empty');
  if (unusableTitle || !title || !date || !original)
    return {
      reason: !unusableTitle && title ? 'missing-date' : 'missing-title',
      notices,
      ticketRef: refs[0] ?? null,
      unresolvedLocation: !locations.length,
    };
  const facts: SourceOccurrence['facts'] = {
    kind: lifecycle === 'postponed' ? 'notice' : 'performance',
    title,
    description: paragraphs.join(' / ') || null,
    schedule: {
      ...original,
      show: lifecycle === 'postponed' ? null : original.show,
      doors: lifecycle === 'postponed' ? null : original.doors,
    },
    locationIds: locations,
    lifecycle,
    availability: flags.includes('Sold-Out') ? 'sold_out' : 'unknown',
    sourceLabels: [
      ...(category ? [{ field: 'category', value: category }] : []),
      ...(genre ? [{ field: 'genre', value: genre }] : []),
    ],
    notices,
  };
  const key = fallbackKey(source.id, card.url, date, show, locations);
  const canonicalKey = fallbackKey(source.id, canonical, date, show, locations);
  return {
    detailConfirmsStart: Boolean(
      dates[0] && show && wrappers.some((n) => clean(n).startsWith('Beginn')),
    ),
    observation: observation(
      source,
      key,
      card.url,
      canonical,
      tickets,
      facts,
      evidenceRefs,
      timestamp,
      canonicalKey === key ? [] : [canonicalKey],
    ),
    canonical,
    date,
    show,
    doors,
    venue,
    ticketRef: refs[0] ?? null,
    paragraphs,
    outward,
  };
}
/** Corroboration is inventory-wide, so every claimant is treated symmetrically. */
export function normalizeClaims(claims: Claim[]): {
  observations: SourceOccurrence[];
  conflicts: Claim[][];
  duplicates: number;
} {
  const grouped = new Map<string, Claim[]>();
  for (const claim of claims) {
    const key = claim.ticketRef ?? claim.observation.identity.occurrenceKey;
    grouped.set(key, [...(grouped.get(key) ?? []), claim]);
  }
  const observations: SourceOccurrence[] = [];
  const conflicts: Claim[][] = [];
  let duplicates = 0;
  for (const group of grouped.values()) {
    if (group.length === 1 && !group[0]!.ticketRef) {
      observations.push(group[0]!.observation);
      continue;
    }
    const identity = (c: Claim) =>
      stable([
        c.observation.facts.kind,
        sameText(c.observation.facts.title),
        c.date,
        c.show,
        c.doors,
        sameText(c.venue),
        [...c.observation.facts.locationIds].sort(),
      ]);
    if (!group[0]!.ticketRef || new Set(group.map(identity)).size !== 1) {
      conflicts.push(group);
      observations.push(...group.map((c) => c.observation));
      continue;
    }
    const sorted = [...group].sort((a, b) =>
      a.observation.eventUrl.localeCompare(b.observation.eventUrl, 'en'),
    );
    const result = structuredClone(sorted[0]!.observation);
    const key = `native:${sorted[0]!.ticketRef}`;
    result.id = SourceOccurrenceSchema.shape.id.parse(
      `observation:cassiopeia-${hash(result.identity.sourceId + key)}`,
    );
    result.identity = {
      ...result.identity,
      occurrenceKey: key,
      keyStrength: 'native_performance_id',
      nativePerformanceId: sorted[0]!.ticketRef,
      aliases: [
        ...new Set(
          sorted.flatMap((c) => [
            c.observation.identity.occurrenceKey,
            ...c.observation.identity.aliases,
          ]),
        ),
      ].sort(),
    };
    result.evidence = [
      ...new Map(sorted.flatMap((c) => c.observation.evidence).map((e) => [stable(e), e])).values(),
    ];
    result.ticketUrls = [...new Set(sorted.flatMap((c) => c.observation.ticketUrls))].sort();
    result.facts.description =
      [...new Set(sorted.flatMap((c) => c.paragraphs))].join(' / ') || null;
    result.facts.sourceLabels = [
      ...new Map(
        sorted
          .flatMap((c) => c.observation.facts.sourceLabels)
          .map((label) => [stable(label), label]),
      ).values(),
    ].sort((a, b) => stable(a).localeCompare(stable(b), 'en'));
    const states = [
      ...new Set(sorted.map((c) => c.observation.facts.lifecycle).filter((s) => s !== 'unknown')),
    ];
    if (states.length > 1) {
      conflicts.push(group);
      observations.push(...group.map((c) => c.observation));
      continue;
    }
    result.facts.lifecycle = states[0] ?? 'unknown';
    result.facts.availability = sorted.some((c) => c.observation.facts.availability === 'sold_out')
      ? 'sold_out'
      : 'unknown';
    result.facts.notices = sorted.flatMap((c) => c.observation.facts.notices);
    result.payloadHash = payload(result);
    observations.push(SourceOccurrenceSchema.parse(result));
    duplicates += group.length - 1;
  }
  return { observations, conflicts, duplicates };
}
