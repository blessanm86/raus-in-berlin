import {
  PublicSnapshotSchema,
  PublicUrlSchema,
  InstantSchema,
  LocationIdSchema,
  type PublicSnapshot,
  type PublicOccurrence,
  type EventSchedule,
  type EventTime,
  type EvidenceRef,
  type SourceOccurrence,
} from '@raus-in-berlin/events';
import { MasterSchema, type Master } from '../storage/master.js';
import { venueDefaultEventTypes } from './venue-default-event-types.js';
const unique = <T>(values: T[]) => [...new Map(values.map((v) => [JSON.stringify(v), v])).values()];
const safeUrl = (value: string) => PublicUrlSchema.safeParse(value).success;
const evidence = (refs: Pick<EvidenceRef, 'sourceId' | 'url'>[]) =>
  unique(
    refs.filter((e) => safeUrl(e.url)).map((e) => ({ sourceId: e.sourceId, url: e.url })),
  ).sort((a, b) => a.sourceId.localeCompare(b.sourceId) || a.url.localeCompare(b.url));
const time = (value: EventTime | null) =>
  value === null
    ? null
    : {
        localDate: value.localDate,
        localTime: value.localTime,
        timezone: value.timezone,
        resolution: value.resolution,
        instant: value.instant,
        offset: value.offset,
        rawText: value.rawText,
      };
const schedule = (value: EventSchedule) => ({
  show: time(value.show),
  doors: time(value.doors),
  end: time(value.end),
  rawDateText: value.rawDateText,
});
const newest = (values: (string | null | undefined)[]) =>
  values.filter((v): v is string => v != null).sort((a, b) => Date.parse(b) - Date.parse(a))[0] ??
  null;

const bilingualSoldOut = String.raw`ausverkauft\s*[-–—]\s*sold\s+out`;
const notice = String.raw`(?:${bilingualSoldOut}|ausverkauft|sold[\s-]+out|abgesagt|fällt\s+aus|cancel(?:led|ed|d)|verlegt|verschoben|postponed)`;
// Require a delimited label, not just a word at the start or end of a real title.
const titleNotice = new RegExp(
  String.raw`\s*(?:\(\s*(${notice})[!.]*\s*\)|\[\s*(${notice})[!.]*\s*\])\s*` +
    String.raw`|^(${bilingualSoldOut})\s+|^(${notice})[!.]*(?:\s*[–—:]|\s+-|-(?=\s|$)|!(?=\s|$))\s*` +
    String.raw`|\s*[-–—:]\s*(${notice})[!.]*\s*(?:[-–—]*$|(?=[–—]|-\s))`,
  'giu',
);
function publicTitleStatus({
  title,
  lifecycle,
  availability,
}: Pick<PublicOccurrence, 'title' | 'lifecycle' | 'availability'>) {
  const original = title;
  let changed = false;
  do {
    changed = false;
    title = title.replace(titleNotice, (_match, round, square, bilingual, prefix, dash) => {
      const label: string = round ?? square ?? bilingual ?? prefix ?? dash;
      changed = true;
      if (/^(?:abgesagt|fällt|cancel)/iu.test(label)) lifecycle = 'cancelled';
      else if (/^(?:ausverkauft|sold)/iu.test(label)) availability = 'sold_out';
      else if (lifecycle === 'scheduled' || lifecycle === 'unknown') lifecycle = 'postponed';
      return ' ';
    });
    if (changed) title = title.replace(/^[\s–—:-]+|[\s–—:-]+$/gu, '');
  } while (changed);
  return { title: title || original, lifecycle, availability };
}

export function berlinDate(now: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(InstantSchema.parse(now)));
  const value = (type: string) => parts.find((part) => part.type === type)!.value;
  return `${value('year')}-${value('month')}-${value('day')}`;
}
/** An archived reviewed predecessor qualifies same-source continuity; retain the newest accepted facts.
 * Later failure/absence or a returning native ticket must not revive superseded fields. Other sources stay visible. */
export function reviewedPublicObservations(
  linked: SourceOccurrence[],
  health: ReadonlyMap<string, { health: string }>,
  retired: ReadonlySet<string>,
): SourceOccurrence[] {
  const reviewedSources = new Set(
    linked.filter((o) => retired.has(o.id)).map((o) => o.identity.sourceId),
  );
  return linked.filter(
    (old) =>
      !(
        reviewedSources.has(old.identity.sourceId) &&
        ['missing', 'stale'].includes(health.get(old.id)?.health ?? '') &&
        old.lastConfirmedAt !== null &&
        linked.some(
          (current) =>
            current.identity.sourceId === old.identity.sourceId &&
            current.lastConfirmedAt !== null &&
            Date.parse(current.lastConfirmedAt) > Date.parse(old.lastConfirmedAt!),
        )
      ),
  );
}
/** Pure validated projection: caller supplies a frozen instant; no reads, writes, models or network. */
export function exportPublicSnapshot(
  input: Master,
  options: { now: string; locationIds?: readonly string[]; retiredVenueIds?: ReadonlySet<string> },
): PublicSnapshot {
  const master = MasterSchema.parse(input);
  const now = InstantSchema.parse(options.now);
  const today = berlinDate(now);
  const providers = master.registry.providers.filter(
    (p) => !options.retiredVenueIds?.has(p.venueId),
  );
  const configured =
    options.locationIds ??
    providers.filter((p) => p.state === 'enabled').flatMap((p) => p.locationIds);
  const scoped = [...new Set(configured.map((id) => LocationIdSchema.parse(id)))].sort();
  if (scoped.some((id) => !master.locations.some((l) => l.id === id)))
    throw new Error('Unknown snapshot location scope');
  const defaultEventTypes = new Map(
    master.locations.map(({ id, venueId }) => [
      id,
      venueId ? venueDefaultEventTypes[venueId] : undefined,
    ]),
  );
  const observations = new Map(master.sourceOccurrences.map((o) => [o.id, o]));
  const health = new Map(master.lifecycle.observations.map((o) => [o.observationId, o]));
  const reviewedPredecessors = new Map<string, Set<string>>();
  for (const archived of master.lifecycle.archive) {
    const redirect = master.identity.redirects.find((r) => r.from === archived.occurrence.id);
    if (
      !redirect ||
      !master.identity.overrides.some(
        (o) =>
          o.kind === 'merge' &&
          o.target === redirect.to &&
          o.canonicalIds.includes(archived.occurrence.id),
      )
    )
      continue;
    const ids = reviewedPredecessors.get(redirect.to) ?? new Set<string>();
    for (const id of archived.occurrence.sourceOccurrenceIds) ids.add(id);
    reviewedPredecessors.set(redirect.to, ids);
  }
  const events: PublicOccurrence[] = [];
  const notices: PublicOccurrence[] = [];
  for (const event of master.occurrences) {
    const linked = reviewedPublicObservations(
      event.sourceOccurrenceIds.map((id) => observations.get(id)!),
      health,
      reviewedPredecessors.get(event.id) ?? new Set<string>(),
    );
    const inScope = event.facts.locationIds.some((id) => scoped.includes(id));
    const unknownNotice =
      event.facts.kind === 'notice' &&
      event.facts.schedule.show === null &&
      !event.facts.locationIds.length &&
      linked.some((o) =>
        master.registry.sources
          .find((s) => s.id === o.identity.sourceId)
          ?.servedLocationIds.some((id) => scoped.includes(id)),
      );
    if (!inScope && !unknownNotice) continue;
    const show = event.facts.schedule.show;
    if (show) {
      const end = event.facts.schedule.end;
      if (end?.instant != null) {
        if (Date.parse(end.instant) < Date.parse(now)) continue;
      } else if (end?.resolution === 'date_only' && end.localDate >= show.localDate) {
        // An explicit final civil day establishes date-granularity inclusion, not a clock or instant.
        if (end.localDate < today) continue;
      } else {
        if (show.localDate < today) continue;
        if (show.instant !== null && Date.parse(show.instant) < Date.parse(now)) continue;
      }
    } else if (event.facts.kind !== 'notice') continue;
    const sourceHealth = linked.map((o) => health.get(o.id));
    const classification = event.classification;
    const model = classification?.validationState === 'validated' ? classification.model : null;
    const classificationState = classification?.validationState ?? 'unclassified';
    const eventTypes = [
      ...new Set([
        ...(classification?.ruleTags.eventTypes.map((t) => t.id) ?? []),
        ...(model?.tags.eventTypes.map((t) => t.id) ?? []),
      ]),
    ].sort();
    if (!eventTypes.length) {
      const [first, ...rest] = event.facts.locationIds.map((id) => defaultEventTypes.get(id));
      if (first && rest.every((type) => type === first)) eventTypes.push(first);
    }
    const missingSince =
      sourceHealth
        .map((h) => h?.missingSince ?? null)
        .filter((v): v is string => v !== null)
        .sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null;
    const warnings: PublicOccurrence['freshness']['warnings'] = [];
    if (event.freshness.state === 'missing') warnings.push('missing');
    if (event.freshness.state === 'stale') warnings.push('stale');
    if (event.freshness.state === 'unknown') warnings.push('unverified');
    if (sourceHealth.some((h) => h?.health === 'stale' || h?.health === 'missing'))
      warnings.push('source-degraded');
    if (
      classificationState === 'pending' ||
      classificationState === 'unclassified' ||
      (classification?.unresolvedHeads.length ?? 0) > 0
    )
      warnings.push('classification-pending');
    if (classificationState === 'invalid') warnings.push('classification-invalid');
    if (!event.facts.locationIds.length) warnings.push('location-unknown');
    // Interpret labels only at public export, leaving accepted source and replay facts intact.
    const status = publicTitleStatus(event.facts);
    const provenance = new Map(event.provenance.map((p) => [p.field, p.evidence]));
    const titleEvidence = provenance.get('title');
    if (titleEvidence)
      for (const field of ['lifecycle', 'availability'] as const)
        if (status[field] !== event.facts[field]) provenance.set(field, titleEvidence);
    const output: PublicOccurrence = {
      id: event.id,
      aliases: [...event.aliases].sort(),
      kind: event.facts.kind,
      ...status,
      description: event.facts.description,
      schedule: schedule(event.facts.schedule),
      locationIds: [...event.facts.locationIds].sort(),
      sourceLabels: [...event.facts.sourceLabels].sort(
        (a, b) => a.field.localeCompare(b.field) || a.value.localeCompare(b.value),
      ),
      sourceLinks: evidence(
        linked.flatMap((o) => [
          { sourceId: o.identity.sourceId, url: o.eventUrl },
          ...(o.detailUrl === null ? [] : [{ sourceId: o.identity.sourceId, url: o.detailUrl }]),
        ]),
      ),
      ticketUrls: [...new Set(linked.flatMap((o) => o.ticketUrls).filter(safeUrl))].sort(),
      notices: [...event.facts.notices]
        .sort((a, b) => a.kind.localeCompare(b.kind) || a.text.localeCompare(b.text))
        .map((n) => ({
          kind: n.kind,
          text: n.text,
          priorSchedule: n.priorSchedule === null ? null : schedule(n.priorSchedule),
          priorLocationIds: [...n.priorLocationIds].sort(),
          replacementOccurrenceId: n.replacementOccurrenceId,
          sources: evidence(n.evidence),
        })),
      provenance: [...provenance]
        .map(([field, refs]) => ({ field, sources: evidence(refs) }))
        .sort((a, b) => a.field.localeCompare(b.field)),
      freshness: {
        state: event.freshness.state,
        lastConfirmedAt: event.freshness.lastConfirmedAt,
        lastAttemptAt: event.freshness.lastAttemptAt,
        missingSince,
        lastCheckedAt: newest(sourceHealth.map((h) => h?.lastCheckedAt)),
        warnings,
      },
      classification: {
        state: classificationState,
        eventTypes,
        musicGenres: [
          ...new Set([
            ...(classification?.ruleTags.musicGenres.map((t) => t.id) ?? []),
            ...(model?.tags.musicGenres.map((t) => t.id) ?? []),
          ]),
        ].sort(),
        unresolvedHeads: classification
          ? [...classification.unresolvedHeads].sort()
          : ['eventTypes', 'musicGenres'],
      },
    };
    (show ? events : notices).push(output);
  }
  events.sort(
    (a, b) =>
      a.schedule.show!.localDate.localeCompare(b.schedule.show!.localDate) ||
      (a.schedule.show!.localTime ?? '').localeCompare(b.schedule.show!.localTime ?? '') ||
      a.id.localeCompare(b.id),
  );
  notices.sort((a, b) => a.id.localeCompare(b.id));
  const publicIds = new Set([
    ...scoped,
    ...events.flatMap((e) => e.locationIds),
    ...notices.flatMap((e) => e.locationIds),
    ...[...events, ...notices].flatMap((e) => e.notices.flatMap((n) => n.priorLocationIds)),
  ]);
  const coverage = providers
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((provider) => {
      const attempts = master.runs
        .flatMap((run) => run.results.filter((r) => r.providerId === provider.id))
        .sort(
          (a, b) =>
            Date.parse(b.finishedAt) - Date.parse(a.finishedAt) || b.runId.localeCompare(a.runId),
        );
      const latest = attempts[0];
      return {
        providerId: provider.id,
        venueId: provider.venueId,
        state: provider.state,
        selected: provider.locationIds.some((id) => scoped.includes(id)),
        health:
          provider.state !== 'enabled'
            ? ('blocked' as const)
            : (latest?.health ?? ('not-collected' as const)),
        lastAttemptAt: latest?.finishedAt ?? null,
        lastAcceptedAt: attempts.find((a) => a.disposition === 'accepted')?.finishedAt ?? null,
        sources: [...provider.sourceIds].sort().map((sourceId) => {
          const source = attempts.flatMap((a) =>
            a.sources.filter((s) => s.sourceId === sourceId),
          )[0];
          return {
            sourceId,
            status: source?.status ?? ('not-attempted' as const),
            lastAttemptAt: source?.finishedAt ?? null,
            scopeComplete: source?.scopeComplete ?? false,
            partitions: [...(source?.partitions ?? [])]
              .sort((a, b) => a.id.localeCompare(b.id))
              .filter((p) => p.locationIds.some((id) => scoped.includes(id)))
              .map((p) => ({
                scope: p.scope,
                locationIds: p.locationIds.filter((id) => scoped.includes(id)).sort(),
                complete: p.complete,
                termination: p.termination,
                recordCount: p.recordCount,
                detailFailureCount: p.detailFailureCount,
              })),
          };
        }),
      };
    });
  const locations = master.locations.filter((l) => publicIds.has(l.id));
  const locationVenues = new Set(locations.map((l) => l.venueId));
  return PublicSnapshotSchema.parse({
    schemaVersion: 1,
    generatedAt: new Date(now).toISOString(),
    timezone: 'Europe/Berlin',
    localDate: today,
    scope: { locationIds: scoped },
    venues: master.venues
      .filter((v) => !options.retiredVenueIds?.has(v.id) || locationVenues.has(v.id))
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((v) => ({ id: v.id, name: v.name })),
    locations: locations
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((l) => ({ id: l.id, venueId: l.venueId, name: l.name, address: l.address })),
    events,
    notices,
    coverage,
  });
}
