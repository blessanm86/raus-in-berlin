import {
  PublicSnapshotSchema,
  EVENT_TYPES,
  MUSIC_GENRES,
  type PublicOccurrence,
} from '@raus-in-berlin/events';
import type { EventCatalogue, EventPreview } from './events.ts';

import { snapshotIsStale } from './freshness.ts';
export { STALE_AFTER_MS } from './freshness.ts';
export function berlinDate(instant: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(instant));
  const part = (type: string) => parts.find((p) => p.type === type)!.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}
const dateLabel = (date: string) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Berlin',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(new Date(`${date}T12:00:00Z`));
const labels = new Map<string, string>([
  ...EVENT_TYPES.map((t) => [`type:${t.id}`, t.label] as const),
  ...MUSIC_GENRES.map((t) => [`genre:${t.id}`, t.label] as const),
  ['unclassified', 'Unclassified'],
]);

/** Pure build-time boundary: validate the public contract, never inspect a master or fetch sources. */
export function snapshotToCatalogue(input: unknown, referenceTime: string): EventCatalogue {
  if (!Number.isFinite(Date.parse(referenceTime)))
    throw new Error('Invalid frontend reference time');
  const checked = PublicSnapshotSchema.safeParse(input);
  if (!checked.success)
    throw new Error(
      `Invalid public event snapshot: ${checked.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
    );
  const snapshot = checked.data;
  const today = berlinDate(referenceTime);
  const now = Date.parse(referenceTime);
  const locations = new Map(snapshot.locations.map((l) => [l.id, l]));
  const venues = new Map(snapshot.venues.map((v) => [v.id, v.name]));
  const venue = (event: PublicOccurrence) =>
    [
      ...new Set(
        event.locationIds.map((id) => {
          const location = locations.get(id)!;
          const name = location.venueId ? venues.get(location.venueId) : undefined;
          const venueKey = name?.toLocaleLowerCase('de');
          const locationKey = location.name.toLocaleLowerCase('de');
          const includesVenue =
            venueKey &&
            locationKey.startsWith(venueKey) &&
            (locationKey.length === venueKey.length ||
              /^[\s—–:/,(\-]/u.test(locationKey.slice(venueKey.length)));
          return name && !includesVenue ? `${name} — ${location.name}` : location.name;
        }),
      ),
    ].join(' / ') || 'Venue N/A';
  const links = (event: PublicOccurrence) =>
    event.sourceLinks.map((s, i) => ({
      url: s.url,
      label: i === 0 ? 'Venue source' : `Venue source ${i + 1}`,
    }));
  const upcoming = (event: PublicOccurrence) => {
    const show = event.schedule.show!;
    const end = event.schedule.end;
    const finalDay = end && end.localDate >= show.localDate ? end.localDate : show.localDate;
    return finalDay >= today;
  };
  const events: EventPreview[] = snapshot.events
    .filter(upcoming)
    .map((event) => {
      const show = event.schedule.show!;
      const end = event.schedule.end;
      // Public tags contain supported rules and validated model output, never pending model proposals.
      const tags =
        event.classification.state === 'invalid'
          ? []
          : [
              ...event.classification.eventTypes.map((t) => `type:${t}`),
              ...event.classification.musicGenres.map((t) => `genre:${t}`),
            ];
      if (!tags.length) tags.push('unclassified');
      const statusLabels: string[] = [];
      if (event.lifecycle === 'cancelled') statusLabels.push('Cancelled');
      if (event.lifecycle === 'postponed') statusLabels.push('Postponed');
      if (event.lifecycle === 'rescheduled') statusLabels.push('Rescheduled');
      if (event.availability === 'sold_out') statusLabels.push('Sold out');
      if (event.notices.some((n) => n.kind === 'relocation')) statusLabels.push('Venue changed');
      const rangeEnd =
        show.resolution === 'date_only' &&
        end?.resolution === 'date_only' &&
        end.localDate >= show.localDate
          ? end.localDate
          : null;
      const timeLabel = rangeEnd
        ? `Until ${dateLabel(rangeEnd)}`
        : show.resolution === 'date_only'
          ? 'N/A'
          : show.resolution === 'resolved'
            ? show.localTime!.slice(0, 5)
            : `${show.localTime!.slice(0, 5)} · ${show.resolution === 'ambiguous' ? 'DST ambiguous' : show.resolution === 'nonexistent' ? 'clock change' : 'unconfirmed'}`;
      const until =
        end && !rangeEnd
          ? `Until ${dateLabel(end.localDate)}${end.localTime ? `, ${end.localTime.slice(0, 5)} Berlin` : ''}`
          : '';
      const doors = event.schedule.doors;
      const doorsText = doors?.localTime
        ? `Doors ${doors.localTime.slice(0, 5)}${doors.resolution !== 'resolved' ? ' (unconfirmed)' : ''}`
        : '';
      return {
        id: event.id,
        name: event.title,
        venue: venue(event),
        startsAt: show.instant ?? show.localDate,
        day: show.localDate,
        endDay: end && end.localDate >= show.localDate ? end.localDate : show.localDate,
        venueIds: [...new Set(event.locationIds.flatMap((id) => locations.get(id)?.venueId ?? []))],
        genre: tags
          .filter((t) => t !== 'unclassified')
          .map((t) => labels.get(t)!)
          .join(' · '),
        tags,
        timeLabel,
        timeDateTime: rangeEnd ?? (show.resolution === 'resolved' ? show.instant : null),
        sourceLinks: links(event),
        ticketUrls: event.ticketUrls,
        statusLabels,
        notices: event.notices.map((n) => n.text),
        scheduleNote: [doorsText, until].filter(Boolean).join(' · '),
        ...(end?.resolution === 'resolved' && end.instant
          ? { expiresAt: end.instant }
          : end?.resolution === 'date_only' && end.localDate >= show.localDate
            ? { expiresOn: end.localDate }
            : show.instant
              ? { expiresAt: show.instant }
              : { expiresOn: show.localDate }),
      };
    })
    .sort(
      (a, b) =>
        a.day!.localeCompare(b.day!) ||
        (/^\d/.test(a.timeLabel!) ? a.timeLabel!.slice(0, 5) : '99:99').localeCompare(
          /^\d/.test(b.timeLabel!) ? b.timeLabel!.slice(0, 5) : '99:99',
        ) ||
        String(a.id).localeCompare(String(b.id)),
    );
  const selected = snapshot.coverage.filter((p) => p.selected);
  const coverage = selected.map((p) => {
    const complete =
      p.state === 'enabled' &&
      p.health === 'healthy' &&
      p.sources.length > 0 &&
      p.sources.every(
        (s) =>
          s.status === 'success' &&
          s.scopeComplete &&
          s.partitions.length > 0 &&
          s.partitions.every(
            (part) =>
              part.complete &&
              part.detailFailureCount === 0 &&
              ['source-end', 'explicit-empty'].includes(part.termination),
          ),
      );
    return {
      venue: venues.get(p.venueId)!,
      status: complete
        ? 'Complete in saved collection'
        : p.health === 'not-collected'
          ? 'Not collected'
          : p.health === 'failed'
            ? 'Source check failed'
            : p.state !== 'enabled' || p.health === 'blocked'
              ? 'Blocked'
              : 'Incomplete coverage',
      complete,
      lastAttemptAt: p.lastAttemptAt,
      lastAcceptedAt: p.lastAcceptedAt,
    };
  });
  const present = new Set(events.flatMap((e) => e.tags!));
  return {
    referenceDate: today,
    events,
    filterOptions: [...labels]
      .filter(([value]) => present.has(value))
      .map(([value, label]) => ({ value, label })),
    notices: snapshot.notices
      .map((e) => ({
        id: e.id,
        name: e.title,
        venue: venue(e),
        text: e.notices.map((n) => n.text),
        links: links(e),
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    publication: {
      generatedAt: snapshot.generatedAt,
      renderedAt: referenceTime,
      stale: snapshotIsStale(snapshot.generatedAt, now),
      futureDated: Date.parse(snapshot.generatedAt) > now,
      covered: coverage.filter((p) => p.complete).length,
      total: selected.length,
      coverage: coverage.map(({ venue, status, lastAttemptAt, lastAcceptedAt }) => ({
        venue,
        status,
        lastAttemptAt,
        lastAcceptedAt,
      })),
      taggingIncomplete: snapshot.events.some(
        (e) =>
          e.classification.state !== 'validated' || e.classification.unresolvedHeads.length > 0,
      ),
    },
  };
}
