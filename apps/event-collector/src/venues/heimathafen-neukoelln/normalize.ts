import { sha256 as hash } from '../../parsing/primitives.js';
import { classifyNotice } from '../../parsing/notices.js';
import { droppedRow } from '../../parsing/event-rows.js';
import { officialUrl } from '../../parsing/official-url.js';
import { createHtmlReaders, parseHtml, tag } from '../../parsing/html.js';
import { z } from 'zod';
import {
  resolveLegacyBerlinTime,
  EventTimeSchema,
  SourceOccurrenceSchema,
  type EventTime,
  type EvidenceRef,
  type SourceOccurrence,
  type RunId,
  type Diagnostic,
} from '@raus-in-berlin/events';
import { deriveSourceIdentity } from '../../events/identity.js';
import { SourceError } from '../../sources/transport.js';
import { HOME, SOURCE, location } from './definition.js';

const sourceText = z.unknown().transform((v) => (typeof v === 'string' ? v.trim() : ''));
export const RowSchema = z.object({
  performance_date_time: sourceText,
  performance_ticket: sourceText,
  performance_status: sourceText,
  performance_description: sourceText,
  performance_custom_status_text: sourceText,
});
export const PostSchema = z.object({
  id: z.number().int().positive(),
  link: z
    .union([z.url(), z.literal('')])
    .nullish()
    .transform((v) => v ?? ''),
  title: z.object({ rendered: z.string().optional() }).optional(),
  events_cat: z.array(z.number().int()),
  events_tag: z.array(z.number().int()),
  content: z.object({ rendered: z.string() }).optional(),
  acf: z.object({
    event_performances: z.union([z.array(RowSchema), z.literal(false)]),
    event_note: z.union([z.string(), z.literal(false)]),
    event_text_fields: z.union([z.array(z.object({ event_text: z.string() })), z.literal(false)]),
  }),
});
export type Post = z.infer<typeof PostSchema>;
const { clean } = createHtmlReaders({
  hidden: (node) => ['script', 'style', 'template', 'noscript'].some((name) => tag(node, name)),
  isBlock: (node) =>
    'name' in node && /^(p|div|section|article|li|ul|ol|h[1-6]|blockquote|tr|td)$/.test(node.name),
});
export const plain = (html: string) => clean(parseHtml(html));
export { hash };
/** Only documented US ACF date syntax, never WP publication dates. */
export function acfTime(raw: string): EventTime {
  const match = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{1,2}):(\d{2}) ([ap])\.m\.$/i.exec(raw);
  if (!match || +match[4]! < 1 || +match[4]! > 12)
    throw new SourceError('policy', 'invalid-performance-date');
  const hour = (+match[4]! % 12) + (match[6]!.toLowerCase() === 'p' ? 12 : 0);
  return berlinTime(
    `${match[3]}-${match[1]}-${match[2]}`,
    `${String(hour).padStart(2, '0')}:${match[5]}`,
    raw,
  );
}
export function berlinTime(date: string, time: string | null, raw: string): EventTime {
  const base = {
    localDate: date,
    localTime: time,
    timezone: 'Europe/Berlin' as const,
    rawText: raw,
    interpretation: 'Literal official source date/time, Europe/Berlin; DST ambiguity retained',
  };
  if (time === null)
    return EventTimeSchema.parse({ ...base, resolution: 'date_only', instant: null, offset: null });
  return EventTimeSchema.parse({ ...base, ...resolveLegacyBerlinTime(date, time) });
}
function performanceTime(raw: string): EventTime | null {
  try {
    return acfTime(raw);
  } catch {
    const date = /^(\d{2})\/(\d{2})\/(\d{4})(?: (?:\d{1,2}:\d{2}(?: [ap]\.m\.)?|tbd))?$/i.exec(raw);
    if (!date) return null;
    try {
      return berlinTime(`${date[3]}-${date[1]}-${date[2]}`, null, raw);
    } catch {
      return null;
    }
  }
}
const movedRooms: [RegExp, string][] = [
  [/rbb\s+Sendesaal/i, 'rbb'],
  [/Pfefferberg/i, 'pfefferberg'],
  [/\bLido\b/i, 'lido'],
  [/\bAstra\b/i, 'astra'],
  [/Privatclub/i, 'privatclub'],
  [/Gretchen/i, 'gretchen'],
  [/Festsaal\s+Kreuzberg/i, 'festsaal'],
  [/Huxley/i, 'huxleys'],
  [/Hair Sweet Hair/i, 'hair-sweet-hair'],
  [/M-Chantal/i, 'm-chantal'],
];
export function resolveRooms(description: string, productionText: string): string[] {
  for (const [pattern, key] of movedRooms) if (pattern.test(description)) return [location(key)];
  // A per-performance relocation with no named target cannot borrow the production's original room.
  if (
    /\b(?:ins?|in den|in das)\b.+\bverlegt\b|\bverlegt\s+(?:ins?|in den|in das)\b/i.test(
      description,
    )
  )
    return [];
  const resolve = (text: string) => {
    if (/gesamte[sn]?\s+Haus/i.test(text)) return [location('building')];
    if (/oberen und unteren Foyer/i.test(text))
      return [location('foyer-upper'), location('foyer-lower')];
    if (/\bFoyer\b/i.test(text)) return [location('foyer')];
    return [
      ['hinterhof', /\bHinterhof\b/i],
      ['hof', /\bHof\b/i],
      ['rix', /\bRIX\b/i],
      ['studio', /\bStudio\b/i],
      ['saal', /\bSaal\b/i],
    ].flatMap(([key, pattern]) =>
      (pattern as RegExp).test(text) ? [location(key as string)] : [],
    );
  };
  const explicit = resolve(description);
  if (explicit.length) return explicit;
  // Production text is ancillary evidence, not a keyword bag: only room markers tied to event seating/location.
  const markers = productionText.split(' / ').flatMap((segment) => {
    const literalRoom = /^(?:im|in dem)\s+(?:Saal|Studio|RIX|Hof|Hinterhof|Foyer)\.?$/i.test(
      segment,
    )
      ? [segment]
      : [];
    // Seating annotations `(Saal)` are source-specific event-location markers; biography prose is excluded.
    const seating = /^(?:Bestuhlt|Unbestuhlt|Teilbestuhlt|Freie Platzwahl)/i.test(segment)
      ? [...segment.matchAll(/\(([^)]+)\)/g)].map((match) => match[1]!)
      : [];
    const explicit = /^(?:Spielort|Veranstaltungsort|Location):\s*(.+)$/i.exec(segment)?.[1];
    return [...literalRoom, ...seating, ...(explicit ? [explicit] : [])];
  });
  return [...new Set(markers.flatMap(resolve))];
}
/** Authority-scoped, positively performance-specific ticket identifiers. Never product/slugs or row indexes. */
export function ticketPerformanceId(input: string): string | null {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
  if (/(^|\.)reservix\.de$/.test(url.hostname)) {
    const id = /(?:\/e|\/p\/reservix\/event\/)(\d+)\/?$/.exec(url.pathname)?.[1];
    if (id) return `reservix.de:${id}`;
  }
  if (url.hostname === 'www.eventim.de' || url.hostname === 'eventim.de') {
    const id = /^\/(?:noapp\/)?event\/[^/]+-(\d+)\/?$/.exec(url.pathname)?.[1];
    if (id) return `eventim.de:${id}`;
  }
  return null;
}
const safeTicket = (input: string): string | null => {
  if (!input) return null;
  try {
    const u = new URL(input);
    if (
      !['http:', 'https:'].includes(u.protocol) ||
      u.username ||
      u.password ||
      [...u.searchParams.keys()].some((k) =>
        /token|secret|password|signature|api.?key|authorization|cookie/i.test(k),
      )
    )
      return null;
    return u.href;
  } catch {
    return null;
  }
};
function performanceIdentity(
  url: string,
  title: string,
  productionId: string | null,
  original: EventTime,
  locations: string[],
  nativePerformanceId: string | null,
) {
  const identity = deriveSourceIdentity({
    sourceId: SOURCE,
    nativePerformanceId,
    productionId,
    fallback: {
      url,
      localDate: original.localDate,
      localTime: original.localTime,
      locationIds: locations,
    },
  });
  // The programme is shared across productions. Do not merge unrelated titles scheduled in the same slot.
  if (url === HOME && identity.keyStrength === 'fallback')
    identity.occurrenceKey = `fallback:${hash(JSON.stringify([identity.occurrenceKey, title]))}`;
  return identity;
}
export interface NormalizedInventory {
  observations: SourceOccurrence[];
  contexts: { postId: number; evidence: EvidenceRef[]; reason: string }[];
  offsiteUpcoming: number;
  identityReviews: { historical: boolean; performanceId: string; evidence: EvidenceRef[] }[];
  warnings: Diagnostic[];
}
const statuses = new Set([
  'default',
  'ausverkauft',
  'freier_eintritt',
  'restkarten',
  'premiere',
  'custom',
  'verlegt',
  'entfallt',
  'diskussion',
  'nktag',
]);
export function normalizePosts(input: {
  posts: { post: Post; evidence: EvidenceRef }[];
  terms: Map<string, string>;
  runId: RunId;
  timestamp: string;
  completion: EvidenceRef;
}): NormalizedInventory {
  const claims: {
    performanceId: string;
    observation: SourceOccurrence;
    original: EventTime;
    locations: string[];
  }[] = [];
  const observations: SourceOccurrence[] = [];
  const contexts: NormalizedInventory['contexts'] = [];
  const warnings: Diagnostic[] = [];
  const today = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(input.timestamp));
  const rowNumbers = new Map<string, number>(),
    droppedKeys = new Set<string>();
  let offsiteUpcoming = 0;
  for (const { post, evidence } of input.posts) {
    const rowEvidence = (index: number) => ({
      ...evidence,
      locator: `${evidence.locator}/acf/event_performances/${index}`,
      excerpt: null,
    });
    const rows = post.acf.event_performances || [];
    const title = plain(post.title?.rendered ?? '');
    if (!rows.length)
      contexts.push({
        postId: post.id,
        evidence: [evidence],
        reason: 'production-context-without-performance-rows',
      });
    const productionText = (post.acf.event_text_fields || [])
      .map((item) => plain(item.event_text))
      .join(' / ');
    const labels = (['events_cat', 'events_tag'] as const).flatMap((field) =>
      post[field].map((id) => {
        const value = input.terms.get(`${field}:${id}`);
        if (!value) throw new Error('unresolved-custom-taxonomy');
        return { field: 'category', value };
      }),
    );
    for (const [index, row] of rows.entries()) {
      const number = (rowNumbers.get(evidence.captureHash) ?? 0) + 1;
      rowNumbers.set(evidence.captureHash, number);
      const original = performanceTime(row.performance_date_time);
      let show: EventTime | null = original;
      const description = plain(row.performance_description),
        custom = plain(row.performance_custom_status_text);
      const locations = resolveRooms(description, productionText);
      const evidenceRefs = [rowEvidence(index), input.completion];
      const notices: SourceOccurrence['facts']['notices'] = [];
      const originalSchedule = {
        show: original,
        doors: null,
        end: null,
        rawDateText: row.performance_date_time,
      };
      const warn = (code: string, message: string) =>
        warnings.push({ code, message, evidence: [rowEvidence(index)] });
      const addNotice = (
        kind: SourceOccurrence['facts']['notices'][number]['kind'],
        text: string,
        prior = false,
      ) =>
        notices.push({
          kind,
          text,
          priorSchedule: prior ? originalSchedule : null,
          priorLocationIds: [],
          replacementOccurrenceId: null,
          evidence: [rowEvidence(index)],
        });
      const status = row.performance_status
        ? classifyNotice(
            row.performance_status,
            (text) => (statuses.has(text) ? text : undefined),
            { ...rowEvidence(index), locator: rowEvidence(index).locator + '/performance_status' },
          )
        : null;
      if (!status) warn('missing-status', 'No usable status in the published performance row');
      else if ('notice' in status) {
        notices.push(status.notice);
        warnings.push(status.diagnostic);
      }
      let lifecycle: SourceOccurrence['facts']['lifecycle'] =
        !status || 'notice' in status
          ? 'unknown'
          : status.recognized === 'entfallt'
            ? 'cancelled'
            : 'scheduled';
      if (lifecycle === 'cancelled')
        addNotice('cancellation', [description, custom].filter(Boolean).join(' / ') || 'Entfällt');
      if (row.performance_status === 'verlegt') {
        if (
          /verschoben.*(?:tba|unbekannt)|termin.*(?:folgt|bekannt)/i.test(
            `${description} ${custom}`,
          )
        ) {
          lifecycle = 'postponed';
          show = null;
          addNotice('postponement', `${description} ${custom}`.trim(), true);
        } else {
          const target = /auf den\s+(\d{1,2})\.(\d{1,2})\.(\d{4})/i.exec(description);
          if (target) {
            lifecycle = 'rescheduled';
            show = berlinTime(
              `${target[3]}-${target[2]!.padStart(2, '0')}-${target[1]!.padStart(2, '0')}`,
              null,
              target[0],
            );
            addNotice('reschedule', description, true);
          }
        }
        addNotice(
          movedRooms.some(([pattern]) => pattern.test(description))
            ? 'relocation'
            : lifecycle === 'scheduled'
              ? 'other'
              : 'other',
          `${description} ${custom}`.trim() || 'Verlegt; Ziel nicht eindeutig veröffentlicht',
        );
      }
      for (const note of [plain(post.acf.event_note || ''), custom])
        if (note && !notices.some((n) => n.text.includes(note))) addNotice('other', note);
      if (!original) {
        warnings.push(droppedRow('missing-date', evidence, number));
        for (const n of notices)
          warnings.push({
            code: 'dropped-row-status-notice',
            message: n.text,
            evidence: n.evidence,
          });
        continue;
      }
      const eventUrl = post.link || officialUrl(HOME, HOME).href;
      if (!post.link)
        warn('programme-url-fallback', 'No own event URL; using the official programme');
      if (!original.localTime)
        warn('missing-show-time', 'Published performance date has no usable Berlin clock time');
      const optionalTime = (field: string, match: RegExpExecArray | null) => {
        if (!match || !show || show !== original) return null;
        try {
          return berlinTime(show.localDate, `${match[1]!.padStart(2, '0')}:${match[2]}`, match[0]);
        } catch {
          warn(
            `unparseable-${field}`,
            `Unusable optional ${field} clock in the published performance row`,
          );
          return null;
        }
      };
      const doorsMatch = /Einlass\s+(?:ab\s+)?(\d{1,2})[:.](\d{2})\s*(?:Uhr|h)?/i.exec(description);
      const doors = !/Einlass\s+(?:ab\s+)?ca\.?/i.test(description)
        ? optionalTime('doors', doorsMatch)
        : null;
      const endMatch = /\bEnde\s*(\d{1,2})[:.](\d{2})\s*(?:Uhr|h)?/i.exec(description);
      const end = optionalTime('end', endMatch);
      // No made-up overnight rollover: explicit end earlier than start remains textual evidence only.
      const finalEnd =
        end?.localTime && show?.localTime && end.localTime < show.localTime ? null : end;
      const ticketContext = /\bTAGESTICKET\b|\bFestivalpass\b/i.test(description);
      const ticket = safeTicket(row.performance_ticket);
      if (row.performance_ticket && !ticket)
        warn('unparseable-ticket', 'Unusable optional ticket URL in the published performance row');
      const identity = performanceIdentity(
        eventUrl,
        title,
        String(post.id),
        original,
        locations,
        ticket && !ticketContext ? ticketPerformanceId(ticket) : null,
      );
      if (ticketContext) addNotice('other', description);
      if (!title) {
        if (droppedKeys.has(identity.occurrenceKey))
          throw new SourceError('policy', 'duplicate-untitled-performance');
        droppedKeys.add(identity.occurrenceKey);
        warnings.push(droppedRow('missing-title', evidence, number));
        for (const n of notices)
          warnings.push({
            code: 'dropped-row-status-notice',
            message: n.text,
            evidence: n.evidence,
          });
        continue;
      }
      if (!locations.length)
        warnings.push({
          code: 'room-fallback',
          message: 'No recognized room; using the main venue location',
          evidence: [rowEvidence(index)],
        });
      // Keep the existing literal identity even when the display location falls back.
      const facts = {
        kind: show && !ticketContext ? 'performance' : 'notice',
        title,
        description:
          [plain(post.content?.rendered ?? ''), productionText, description]
            .filter(Boolean)
            .join(' / ') || null,
        schedule: { show, doors, end: finalEnd, rawDateText: row.performance_date_time },
        locationIds: locations.length ? locations : [location('building')],
        lifecycle,
        availability:
          row.performance_status === 'ausverkauft'
            ? 'sold_out'
            : ['freier_eintritt', 'restkarten'].includes(row.performance_status)
              ? 'available'
              : 'unknown',
        sourceLabels: labels,
        notices,
      };
      // Notice evidence belongs to this run; retain it on observations, outside the semantic fingerprint.
      const observation = SourceOccurrenceSchema.parse({
        schemaVersion: 1,
        id: `observation:heimathafen-${hash(identity.occurrenceKey)}`,
        identity,
        eventUrl,
        detailUrl: post.link || null,
        ticketUrls: ticket ? [ticket] : [],
        facts,
        evidence: evidenceRefs,
        payloadHash: hash(
          JSON.stringify({
            facts: {
              ...facts,
              notices: notices.map(({ evidence: _evidence, ...notice }) => notice),
            },
            ticket,
          }),
        ),
        firstSeenAt: input.timestamp,
        lastSeenAt: input.timestamp,
        lastConfirmedAt: null,
        lastConfirmedRunId: null,
      });
      observations.push(observation);
      const observedTicketId = ticket ? ticketPerformanceId(ticket) : null;
      if (observedTicketId)
        claims.push({ performanceId: observedTicketId, observation, original, locations });
      if (
        locations.some(
          (id) =>
            ![
              'building',
              'saal',
              'studio',
              'rix',
              'hof',
              'hinterhof',
              'foyer',
              'foyer-upper',
              'foyer-lower',
            ]
              .map(location)
              .includes(id),
        ) &&
        (show?.localDate ?? original.localDate) >= today
      )
        offsiteUpcoming++;
    }
  }
  if (observations.some((o) => droppedKeys.has(o.identity.occurrenceKey)))
    throw new SourceError('policy', 'duplicate-untitled-performance');
  const identityReviews: NormalizedInventory['identityReviews'] = [];
  const grouped = new Map<string, typeof claims>();
  for (const claim of claims) {
    const key = claim.performanceId;
    grouped.set(key, [...(grouped.get(key) ?? []), claim]);
  }
  for (const [performanceId, group] of grouped) {
    const distinct = new Set(
      group.map((c) =>
        JSON.stringify([c.original.localDate, c.original.localTime, [...c.locations].sort()]),
      ),
    );
    if (distinct.size < 2) continue;
    // Dataset-wide evidence disproves uniqueness of this ticket reference. Downgrade every claimant equally.
    for (const { observation, original, locations } of group) {
      observation.identity = performanceIdentity(
        observation.eventUrl,
        observation.facts.title,
        observation.identity.productionId,
        original,
        locations,
        null,
      );
      observation.id = SourceOccurrenceSchema.shape.id.parse(
        `observation:heimathafen-${hash(observation.identity.occurrenceKey)}`,
      );
    }
    identityReviews.push({
      performanceId,
      historical: group.every(
        (c) =>
          c.original.localDate < today &&
          c.observation.facts.schedule.show !== null &&
          c.observation.facts.schedule.show.localDate < today,
      ),
      evidence: group.map((c) => c.observation.evidence[0]!),
    });
  }
  return { observations, contexts, offsiteUpcoming, identityReviews, warnings };
}
