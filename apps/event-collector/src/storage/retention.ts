import {
  type CanonicalOccurrence,
  type EvidenceRef,
  type EventFacts,
} from '@raus-in-berlin/events';
import { MasterSchema, stableJson, type Master } from './master.js';

const DAY = 86_400_000;
export const RETENTION_DAYS = 14;
export const RETAINED_REVISIONS_PER_EVENT = 64;
const berlinDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Berlin',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
export function berlinRetentionDate(now: string): string {
  const instant = Date.parse(now);
  if (!Number.isFinite(instant)) throw new Error('Retention requires a valid reference instant');
  const parts = berlinDateFormatter.formatToParts(new Date(instant));
  const part = (kind: string) => parts.find((p) => p.type === kind)!.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

/** A show time is a start, never an inferred finish. Unknown dates are retained. */
export function isFinishedEvent(facts: EventFacts, now: string): boolean {
  const today = berlinRetentionDate(now);
  const { show, end } = facts.schedule;
  if (
    !show ||
    (facts.lifecycle === 'postponed' &&
      !facts.notices.some((n) => n.replacementOccurrenceId !== null))
  )
    return false;
  // Contradictory dates do not license destructive retention.
  if (
    end &&
    (end.localDate < show.localDate ||
      (end.instant !== null &&
        show.instant !== null &&
        Date.parse(end.instant) < Date.parse(show.instant)))
  )
    return false;
  if (end?.resolution === 'resolved' && end.instant !== null)
    return Date.parse(end.instant) <= Date.parse(now);
  return (end?.localDate ?? show.localDate) < today;
}

type RetentionSummary = {
  referenceTime: string;
  berlinDate: string;
  recoveryDays: number;
  removed: {
    occurrenceIds: string[];
    archivedOccurrenceIds: string[];
    observationIds: string[];
    runIds: string[];
  };
  retainedUnknownOccurrenceIds: string[];
  retainedExpiredDependencyIds: string[];
  compactedRevisionCount: number;
};
export type RetentionPlan = {
  master: Master;
  summary: RetentionSummary;
  dependencies: {
    runIds: string[];
    requiredReportRunIds: string[];
    baselineRunIds: string[];
    recentRunIds: string[];
    captureHashes: string[];
  };
};
const noticeRefs = (facts: EventFacts) => facts.notices.flatMap((n) => n.evidence);
const canonicalRefs = (event: CanonicalOccurrence) => [
  ...event.provenance.flatMap((p) => p.evidence),
  ...noticeRefs(event.facts),
];
const sorted = (values: Iterable<string>) => [...new Set(values)].sort();

/**
 * Pure, validated retention projection. The caller commits a new master revision.
 * Past events are removed as complete identity/history units. Current proof and
 * future/undated identities retain an explicit checkpoint and contiguous recent suffix.
 * Financial ledgers and repository regression fixtures are outside this policy.
 */
export function pruneMaster(
  input: Master,
  now: string,
  options: { recoveryDays?: number } = {},
): RetentionPlan {
  const recoveryDays = options.recoveryDays ?? RETENTION_DAYS;
  if (!Number.isSafeInteger(recoveryDays) || recoveryDays < 1 || recoveryDays > 30)
    throw new Error('Retention window must be between 1 and 30 days');
  const today = berlinRetentionDate(now);
  const cutoff = Date.parse(now) - recoveryDays * DAY;
  const master = MasterSchema.parse(input);
  const active = new Map(master.occurrences.map((o) => [o.id as string, o]));
  const archived = new Map(master.lifecycle.archive.map((a) => [a.occurrence.id as string, a]));
  const observations = new Map(master.sourceOccurrences.map((o) => [o.id as string, o]));
  const canonicalOwner = new Map(
    master.occurrences.flatMap((o) =>
      [o.id, ...o.aliases].map((id) => [id as string, o.id as string] as const),
    ),
  );
  const activeIds = new Set<string>();
  const archivedIds = new Set<string>();
  const observationIds = new Set<string>();
  const retainedExpiredDependencyIds = new Set<string>();
  const keepCanonical = (id: string) => {
    const owner = canonicalOwner.get(id);
    if (owner) activeIds.add(owner);
    if (archived.has(id)) archivedIds.add(id);
  };
  for (const event of master.occurrences) {
    // Prefer preservation if an accepted linked source still describes a future,
    // ongoing or undated event; retention must not adjudicate conflicting facts.
    if (
      !isFinishedEvent(event.facts, now) ||
      event.sourceOccurrenceIds.some((id) => !isFinishedEvent(observations.get(id)!.facts, now))
    )
      activeIds.add(event.id);
  }
  for (const source of master.sourceOccurrences)
    if (!isFinishedEvent(source.facts, now)) observationIds.add(source.id);
  // An archive participates only while its active alias/redirect target survives.
  // No blanket age rule resurrects an otherwise finished canonical identity.
  const overrideGroups = new Map<string, Master['identity']['overrides']>();
  for (const override of master.identity.overrides)
    overrideGroups.set(override.id, [...(overrideGroups.get(override.id) ?? []), override]);
  const retainedOverrideGroups = new Set<string>();
  const hasCanonical = (id: string) =>
    activeIds.has(canonicalOwner.get(id) ?? id) || archivedIds.has(id);
  const keepReplacement = (facts: EventFacts) => {
    for (const notice of facts.notices)
      if (notice.replacementOccurrenceId) keepCanonical(notice.replacementOccurrenceId);
  };
  let previous = '';
  for (;;) {
    const signature = JSON.stringify([
      sorted(activeIds),
      sorted(archivedIds),
      sorted(observationIds),
      sorted(retainedOverrideGroups),
    ]);
    if (signature === previous) break;
    previous = signature;
    for (const id of activeIds) {
      const event = active.get(id)!;
      event.sourceOccurrenceIds.forEach((id) => observationIds.add(id));
      keepReplacement(event.facts);
      // Preserve reviewed predecessor links used in current public provenance.
      for (const alias of event.aliases) if (archived.has(alias)) archivedIds.add(alias);
    }
    for (const id of archivedIds) {
      const event = archived.get(id)!.occurrence;
      event.sourceOccurrenceIds.forEach((id) => observationIds.add(id));
      keepReplacement(event.facts);
      for (const redirect of master.identity.redirects)
        if (redirect.from === id) keepCanonical(redirect.to);
    }
    for (const id of observationIds) keepReplacement(observations.get(id)!.facts);
    for (const [id, versions] of overrideGroups) {
      const relevant = versions.some((o) =>
        o.kind === 'alias'
          ? observationIds.has(o.observationId)
          : o.kind === 'split'
            ? hasCanonical(o.target) || o.observationIds.some((id) => observationIds.has(id))
            : hasCanonical(o.target) || o.canonicalIds.some(hasCanonical),
      );
      if (!relevant) continue;
      retainedOverrideGroups.add(id);
      // A decision's versions remain contiguous; all its referenced identities
      // form a conservative dependency closure instead of dangling references.
      for (const o of versions) {
        if (o.kind === 'alias') observationIds.add(o.observationId);
        else if (o.kind === 'split') {
          keepCanonical(o.target);
          o.observationIds.forEach((id) => observationIds.add(id));
        } else {
          keepCanonical(o.target);
          o.canonicalIds.forEach(keepCanonical);
        }
      }
    }
  }
  master.occurrences = master.occurrences.filter((o) => activeIds.has(o.id));
  master.lifecycle.archive = master.lifecycle.archive.filter((a) =>
    archivedIds.has(a.occurrence.id),
  );
  master.sourceOccurrences = master.sourceOccurrences.filter((o) => observationIds.has(o.id));
  const revisionsByEvent = new Map<string, Master['revisions']>();
  for (const revision of master.revisions) {
    if (!activeIds.has(revision.occurrenceId)) continue;
    const revisions = revisionsByEvent.get(revision.occurrenceId);
    if (revisions) revisions.push(revision);
    else revisionsByEvent.set(revision.occurrenceId, [revision]);
  }
  master.lifecycle.observations = master.lifecycle.observations.filter((o) =>
    observationIds.has(o.observationId),
  );
  master.identity.assignments = master.identity.assignments.filter(
    (a) => activeIds.has(a.canonicalId) && observationIds.has(a.observationId),
  );
  master.identity.redirects = master.identity.redirects.filter((r) => activeIds.has(r.to));
  master.identity.overrides = master.identity.overrides.filter((o) =>
    retainedOverrideGroups.has(o.id),
  );
  master.identity.claims = [
    ...new Map(
      master.identity.claims
        .filter((c) => observationIds.has(c.observationId))
        .map((c) => [stableJson([c.observationId, c.authority, c.performanceId]), c]),
    ).values(),
  ];

  for (const observation of master.sourceOccurrences) {
    if (observation.currentTicketUrls !== undefined)
      observation.ticketUrls = [
        ...new Set([
          ...observation.currentTicketUrls,
          ...master.identity.claims
            .filter((c) => c.observationId === observation.id)
            .map((c) => c.ticketUrl),
        ]),
      ];
    const latest =
      observation.lastConfirmedRunId === null
        ? []
        : observation.evidence.filter((e) => e.runId === observation.lastConfirmedRunId);
    if (latest.length) {
      const mandatory = [
        ...master.identity.claims
          .filter((c) => c.observationId === observation.id)
          .map((c) => c.evidence),
        ...noticeRefs(observation.facts),
      ];
      observation.evidence = [
        ...new Map([...latest, ...mandatory].map((e) => [stableJson(e), e])).values(),
      ];
    }
  }
  let compactedRevisionCount = 0;
  function compactRevisions(event: CanonicalOccurrence, revisions: Master['revisions']) {
    const ordered = [...revisions].sort((a, b) => a.revision - b.revision);
    const firstRecent = ordered.findIndex((r) => Date.parse(r.recordedAt) >= cutoff);
    const first = Math.max(
      firstRecent < 0 ? ordered.length : firstRecent,
      ordered.length - RETAINED_REVISIONS_PER_EVENT,
    );
    if (first === 0) return ordered;
    const boundary = ordered[first - 1]!.revision;
    event.revisionBase = boundary;
    compactedRevisionCount += first;
    return ordered.slice(first);
  }
  master.revisions = master.occurrences.flatMap((event) =>
    compactRevisions(event, revisionsByEvent.get(event.id) ?? []),
  );
  for (const archived of master.lifecycle.archive)
    archived.revisions = compactRevisions(archived.occurrence, archived.revisions);

  const evidence: EvidenceRef[] = [
    ...master.occurrences.flatMap(canonicalRefs),
    ...master.sourceOccurrences.flatMap((o) => [...o.evidence, ...noticeRefs(o.facts)]),
    ...master.revisions.flatMap((r) => r.changes.flatMap((c) => c.evidence)),
    ...master.lifecycle.archive.flatMap((a) => [
      ...canonicalRefs(a.occurrence),
      ...a.revisions.flatMap((r) => r.changes.flatMap((c) => c.evidence)),
    ]),
    ...master.identity.overrides.flatMap((o) => o.evidence),
    ...master.identity.claims.map((c) => c.evidence),
  ];
  const runIds = new Set(evidence.map((e) => e.runId as string));
  master.sourceOccurrences.forEach((o) => {
    if (o.lastConfirmedRunId) runIds.add(o.lastConfirmedRunId);
  });
  master.revisions.forEach((r) => runIds.add(r.runId));
  master.lifecycle.archive.forEach((a) => {
    runIds.add(a.runId);
    a.revisions.forEach((r) => runIds.add(r.runId));
  });
  // One latest accepted baseline per provider/source/adapter and scope kind.
  // Dates in an upcoming scope change daily and must not pin every old run.
  const baselineKeys = new Set<string>();
  const baselineRunIds = new Set<string>();
  for (const run of [...master.runs].reverse())
    for (const provider of run.results)
      if (
        provider.disposition === 'accepted' &&
        master.registry.providers.some((p) => p.id === provider.providerId && p.state === 'enabled')
      ) {
        for (const source of provider.sources) {
          if (
            !master.registry.sources.some(
              (s) => s.id === source.sourceId && s.adapterVersion === source.adapterVersion,
            )
          )
            continue;
          const key = stableJson([
            provider.providerId,
            source.sourceId,
            source.adapterVersion,
            source.requestedScope.kind,
          ]);
          if (!baselineKeys.has(key)) {
            baselineKeys.add(key);
            baselineRunIds.add(run.runId);
          }
        }
      }
  const recentRuns = master.runs.filter((r) => Date.parse(r.finishedAt) >= cutoff);
  const recentRunIds = recentRuns.filter((r) => r.results.length > 0).map((r) => r.runId);
  const requiredReportRunIds = new Set<string>([...baselineRunIds, ...recentRunIds]);
  const latestCollection = [...master.runs].reverse().find((r) => r.results.length > 0);
  if (latestCollection) {
    requiredReportRunIds.add(latestCollection.runId);
    // Critical-loss diagnostics compare the exact requested scope. A newer
    // accepted run of another date scope must not replace that older baseline.
    for (const provider of latestCollection.results.filter((p) => p.disposition !== 'accepted'))
      for (const source of provider.sources) {
        if (!source.diagnostics.some((d) => d.code === 'critical-field-loss-review')) continue;
        const prior = [...master.runs]
          .reverse()
          .find(
            (r) =>
              r.runId !== latestCollection.runId &&
              r.results.some(
                (p) =>
                  p.providerId === provider.providerId &&
                  p.disposition === 'accepted' &&
                  p.sources.some(
                    (s) =>
                      s.sourceId === source.sourceId &&
                      stableJson(s.requestedScope) === stableJson(source.requestedScope),
                  ),
              ),
          );
        if (prior) requiredReportRunIds.add(prior.runId);
      }
  }
  requiredReportRunIds.forEach((id) => runIds.add(id));
  recentRuns.forEach((run) => runIds.add(run.runId));
  if (master.runs.at(-1)) runIds.add(master.runs.at(-1)!.runId);
  master.runs = master.runs.filter((r) => runIds.has(r.runId));
  // Summary evidence is small and remains verifiable even when its detailed
  // candidate report is not needed by a routine operation.
  function collectHashes(value: unknown, hashes: Set<string>) {
    if (Array.isArray(value)) value.forEach((v) => collectHashes(v, hashes));
    else if (value && typeof value === 'object')
      for (const [key, v] of Object.entries(value)) {
        if (key === 'captureHash' && typeof v === 'string' && /^[a-f0-9]{64}$/.test(v))
          hashes.add(v);
        else collectHashes(v, hashes);
      }
  }
  const captureHashes = new Set(evidence.map((e) => e.captureHash as string));
  collectHashes(master.runs, captureHashes);
  for (const event of [...master.occurrences, ...master.lifecycle.archive.map((a) => a.occurrence)])
    if (isFinishedEvent(event.facts, now)) retainedExpiredDependencyIds.add(event.id);
  const validated = MasterSchema.parse(master);
  return {
    master: validated,
    summary: {
      referenceTime: now,
      berlinDate: today,
      recoveryDays,
      removed: {
        occurrenceIds: input.occurrences.filter((o) => !activeIds.has(o.id)).map((o) => o.id),
        archivedOccurrenceIds: input.lifecycle.archive
          .filter((a) => !archivedIds.has(a.occurrence.id))
          .map((a) => a.occurrence.id),
        observationIds: input.sourceOccurrences
          .filter((o) => !observationIds.has(o.id))
          .map((o) => o.id),
        runIds: input.runs.filter((r) => !runIds.has(r.runId)).map((r) => r.runId),
      },
      retainedUnknownOccurrenceIds: validated.occurrences
        .filter(
          (o) =>
            o.facts.schedule.show === null ||
            (o.facts.lifecycle === 'postponed' &&
              !o.facts.notices.some((n) => n.replacementOccurrenceId !== null)),
        )
        .map((o) => o.id),
      retainedExpiredDependencyIds: sorted(retainedExpiredDependencyIds),
      compactedRevisionCount,
    },
    dependencies: {
      runIds: sorted(runIds),
      requiredReportRunIds: sorted(requiredReportRunIds),
      baselineRunIds: sorted(baselineRunIds),
      recentRunIds: sorted(recentRunIds),
      captureHashes: sorted(captureHashes),
    },
  };
}
