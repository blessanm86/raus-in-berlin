import { PublicSnapshotSchema } from '../../packages/events/dist/index.js';

// BLE-490: suppress the retired venue without migrating registry or history.
export const retiredVenueIds = new Set(['venue:comedy-cafe-berlin']);

export const complete = (p) =>
  p.state === 'enabled' &&
  p.health === 'healthy' &&
  p.sources.length > 0 &&
  p.sources.every(
    (s) =>
      s.status === 'success' &&
      s.scopeComplete &&
      s.partitions.length > 0 &&
      s.partitions.every(
        (p) =>
          p.complete &&
          p.detailFailureCount === 0 &&
          ['source-end', 'explicit-empty'].includes(p.termination),
      ),
  );
const berlinDate = (now) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(now));
function upcoming(e, now) {
  const show = e.schedule.show,
    end = e.schedule.end;
  if (!show) return e.kind === 'notice';
  if (end?.instant) return Date.parse(end.instant) >= Date.parse(now);
  if (end?.resolution === 'date_only' && end.localDate >= show.localDate)
    return end.localDate >= berlinDate(now);
  return show.instant
    ? Date.parse(show.instant) >= Date.parse(now)
    : show.localDate >= berlinDate(now);
}
/** Failed checks never establish event absence. Preserve original facts and
 * confirmation times; attempted-at belongs to that venue, not the overall run. */
export function composePublication({ fresh, previous, collectedAt, now }) {
  const current = PublicSnapshotSchema.parse(fresh);
  const prior = PublicSnapshotSchema.parse(previous);
  if (!Number.isFinite(Date.parse(collectedAt)) || Date.parse(collectedAt) > Date.parse(now))
    throw new Error('Invalid actual collection time');
  const unhealthy = new Map(
    current.coverage.filter((p) => p.selected && !complete(p)).map((p) => [p.venueId, p]),
  );
  const locations = new Map(current.locations.map((l) => [l.id, l]));
  const scope = new Set(current.scope.locationIds);
  const affected = (e) =>
    [...new Set(e.locationIds.map((id) => locations.get(id)?.venueId))]
      .map((id) => unhealthy.get(id))
      .filter(Boolean);
  const mark = (e) => {
    const failed = affected(e);
    if (!failed.length) return e;
    const attempts = failed
      .map((p) => p.lastAttemptAt)
      .filter(Boolean)
      .sort();
    return {
      ...e,
      freshness: {
        ...e.freshness,
        state: e.freshness.state === 'missing' ? 'missing' : 'stale',
        lastAttemptAt: attempts.at(-1) ?? e.freshness.lastAttemptAt,
        warnings: [...new Set([...e.freshness.warnings, 'stale', 'source-degraded'])].sort(),
      },
    };
  };
  const represented = new Set(
    [...current.events, ...current.notices].flatMap((e) => [e.id, ...e.aliases]),
  );
  let retained = 0;
  function combine(currentEvents, oldEvents) {
    const byId = new Map(currentEvents.filter((e) => upcoming(e, now)).map((e) => [e.id, mark(e)]));
    for (const e of oldEvents) {
      if (
        represented.has(e.id) ||
        byId.has(e.id) ||
        !upcoming(e, now) ||
        !e.locationIds.length ||
        !e.locationIds.every((id) => scope.has(id) && locations.has(id)) ||
        !affected(e).length
      )
        continue;
      byId.set(e.id, mark(e));
      retained++;
    }
    return [...byId.values()].sort(
      (a, b) =>
        (a.schedule.show?.localDate ?? '').localeCompare(b.schedule.show?.localDate ?? '') ||
        (a.schedule.show?.localTime ?? '').localeCompare(b.schedule.show?.localTime ?? '') ||
        a.id.localeCompare(b.id),
    );
  }
  const events = combine(current.events, prior.events);
  const notices = combine(current.notices, prior.notices);
  const coverage = current.coverage.map((p) => ({
    ...p,
    lastAcceptedAt:
      p.lastAcceptedAt ??
      prior.coverage.find((old) => old.providerId === p.providerId)?.lastAcceptedAt ??
      null,
  }));
  const snapshot = PublicSnapshotSchema.parse({
    ...current,
    generatedAt: collectedAt,
    events,
    notices,
    coverage,
  });
  return { snapshot, retained };
}
