import { randomUUID } from 'node:crypto';
import {
  CollectionReportSchema,
  CanonicalOccurrenceSchema,
  SourceOccurrenceSchema,
  RevisionSchema,
  type CollectionReport,
  type SourceOccurrence,
  type CanonicalOccurrence,
  type EventFacts,
  type EventField,
  type EvidenceRef,
  type Revision,
  type CoveragePartition,
} from '@raus-in-berlin/events';
import { performanceOverlaps } from '../parsing/performance-dates.js';
import { MasterSchema, stableJson, summarizeRun, type Master } from '../storage/master.js';
import {
  reconcileIdentities,
  type IdentityPlan,
  type SharedPerformanceClaim,
  type IdentityOverride,
} from './identity.js';
import { ObservationHealthSchema } from './lifecycle-state.js';

export interface LifecycleRecovery {
  observationId: string;
  adapterVersion: string;
  ruleVersion: string;
  evidence: EvidenceRef[];
}
export interface ReconcilePolicy {
  fieldPriority?: Partial<Record<EventField, string[]>>;
  /** Reviewed adapter-specific affirmative evidence; HTTP/schema success alone is insufficient. */
  lifecycleRecovery?: LifecycleRecovery[];
}
export interface ReconciliationProposal {
  master: Master;
  identity: IdentityPlan;
  retainedCandidates: { observation: SourceOccurrence; reason: 'outside-proven-coverage' }[];
  diagnostics: { canonicalId: string; code: string }[];
}
const semantic = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(semantic)
    : value !== null && typeof value === 'object'
      ? Object.fromEntries(
          Object.entries(value)
            .filter(([key]) => key !== 'evidence')
            .map(([key, item]) => [key, semantic(item)]),
        )
      : value;
const equal = (a: unknown, b: unknown) => stableJson(a) === stableJson(b);
const unique = <T>(values: T[]): T[] => [
  ...new Map(values.map((v) => [stableJson(v), v])).values(),
];
const later = (values: (string | null)[]) =>
  values.filter((v): v is string => v !== null).sort((a, b) => Date.parse(b) - Date.parse(a))[0] ??
  null;
const covered = (observation: SourceOccurrence, partition: CoveragePartition) => {
  if (!partition.complete || !['source-end', 'explicit-empty'].includes(partition.termination))
    return false;
  if (
    !observation.facts.locationIds.length ||
    !observation.facts.locationIds.every((id) => partition.locationIds.includes(id))
  )
    return false;
  if (partition.scope.kind === 'all-published') return true;
  return performanceOverlaps(observation.facts.schedule, partition.scope.from, partition.scope.to);
};

type ReconciliationInput = {
  report: CollectionReport;
  policy?: ReconcilePolicy;
  identity?: {
    claims?: SharedPerformanceClaim[];
    overrides?: IdentityOverride[];
    allocateCanonicalId?: () => string;
    allocateObservationId?: () => string;
  };
  allocateRevisionId?: () => string;
};

/** Reuse one validated input snapshot across attempts; each report and proposal still validates. */
export function prepareReconciliation(master: Master) {
  const previous = MasterSchema.parse(master);
  return (input: ReconciliationInput) => reconcile(previous, input);
}

/** Build one validated atomic master proposal from accepted whole-provider observations. Performs no I/O. */
export function proposeReconciliation(input: ReconciliationInput & { master: Master }) {
  return prepareReconciliation(input.master)(input);
}

function reconcile(previous: Master, input: ReconciliationInput): ReconciliationProposal {
  const report = CollectionReportSchema.parse(input.report);
  if (previous.runs.some((r) => r.runId === report.runId)) throw new Error('Run already committed');
  if (previous.runs.some((r) => Date.parse(r.finishedAt) > Date.parse(report.startedAt)))
    throw new Error('Collection clock precedes durable history');
  if (!equal(previous.registry, report.registry))
    throw new Error(
      'Collection registry differs from loaded master; migrate configuration explicitly',
    );
  const time = report.finishedAt;
  const diagnostics: ReconciliationProposal['diagnostics'] = [];
  const accepted = new Map<
    string,
    {
      partitions: CoveragePartition[];
      observations: SourceOccurrence[];
      adapterVersion: string;
      positiveFingerprints: Set<string>;
    }
  >();
  const attempted = new Set<string>();
  const rejectedRooms = new Map<string, Set<string>>();
  for (const result of report.results) {
    for (const source of result.sources) attempted.add(source.sourceId);
    if (result.disposition !== 'accepted') {
      const definition = report.registry.providers.find((p) => p.id === result.providerId)!;
      for (const id of definition.sourceIds) {
        attempted.add(id);
        rejectedRooms.set(
          id,
          new Set([...(rejectedRooms.get(id) ?? []), ...definition.locationIds]),
        );
      }
      continue;
    }
    for (const source of result.sources) {
      const partitions = source.partitions.filter((p) =>
        result.acceptedPartitions.some(
          (r) => r.sourceId === source.sourceId && r.partitionId === p.id,
        ),
      );
      const current = accepted.get(source.sourceId);
      const provider = report.registry.providers.find((p) => p.id === result.providerId)!;
      // Positive observations have their own authority; complete location partitions still exclusively govern absence.
      const positive =
        provider.acceptanceUnit === 'whole-provider' &&
        source.status === 'success' &&
        source.scopeComplete
          ? source.observations.filter((observation) => {
              const scope = source.requestedScope;
              if (scope.kind === 'all-published') return true;
              return performanceOverlaps(observation.facts.schedule, scope.from, scope.to);
            })
          : [];
      accepted.set(source.sourceId, {
        partitions: unique([...(current?.partitions ?? []), ...partitions]),
        observations: unique([...(current?.observations ?? []), ...source.observations]),
        adapterVersion: source.adapterVersion,
        positiveFingerprints: new Set([
          ...(current?.positiveFingerprints ?? []),
          ...positive.map(stableJson),
        ]),
      });
    }
  }
  const retainedCandidates: ReconciliationProposal['retainedCandidates'] = [
    ...accepted.values(),
  ].flatMap((source) =>
    source.observations
      .filter(
        (o) =>
          !source.positiveFingerprints.has(stableJson(o)) &&
          !source.partitions.some((p) => covered(o, p)),
      )
      .map((observation) => ({ observation, reason: 'outside-proven-coverage' as const })),
  );
  const withheldIds = new Set(
    previous.sourceOccurrences
      .filter((old) =>
        retainedCandidates.some(
          ({ observation }) =>
            old.identity.sourceId === observation.identity.sourceId &&
            ((old.identity.nativePerformanceId !== null &&
              old.identity.nativePerformanceId === observation.identity.nativePerformanceId) ||
              [old.identity.occurrenceKey, ...old.identity.aliases].some((key) =>
                [observation.identity.occurrenceKey, ...observation.identity.aliases].includes(key),
              )),
        ),
      )
      .map((o) => o.id),
  );
  const incoming = [...accepted.values()].flatMap((source) =>
    source.observations
      .filter(
        (o) =>
          source.positiveFingerprints.has(stableJson(o)) ||
          source.partitions.some((p) => covered(o, p)),
      )
      .map((observation) => {
        if (
          !observation.evidence.some(
            (e) => e.runId === report.runId && e.sourceId === observation.identity.sourceId,
          )
        )
          throw new Error('Accepted observation lacks current run evidence');
        return SourceOccurrenceSchema.parse({
          ...observation,
          lastSeenAt: time,
          lastConfirmedAt: time,
          lastConfirmedRunId: report.runId,
        });
      }),
  );
  const identity = reconcileIdentities({
    catalog: {
      schemaVersion: previous.schemaVersion,
      venues: previous.venues,
      locations: previous.locations,
      sourceOccurrences: previous.sourceOccurrences,
      occurrences: previous.occurrences,
      revisions: previous.revisions,
    },
    incoming,
    state: previous.identity,
    ...input.identity,
  });
  const quarantineIds = new Set<string>(identity.quarantined.map((o) => o.id));
  const confirmed = new Set(
    identity.decisions
      .filter((d) => !quarantineIds.has(d.observationId))
      .map((d) => d.observationId),
  );
  const records = new Map(identity.observations.map((o) => [o.id as string, o]));
  const health = new Map(
    previous.lifecycle.observations.map((o) => [o.observationId as string, o]),
  );
  for (const observation of identity.observations) {
    const before =
      health.get(observation.id) ??
      ObservationHealthSchema.parse({
        observationId: observation.id,
        health: 'unknown',
        missingSince: null,
        lastCheckedAt: null,
        lastAttemptAt: null,
      });
    if (confirmed.has(observation.id))
      health.set(observation.id, {
        ...before,
        health: 'current',
        missingSince: null,
        lastCheckedAt: time,
        lastAttemptAt: time,
      });
    else if (quarantineIds.has(observation.id) || withheldIds.has(observation.id))
      health.set(observation.id, { ...before, health: 'stale', lastAttemptAt: time });
    else if (
      accepted
        .get(observation.identity.sourceId)
        ?.partitions.some((partition) => covered(observation, partition))
    )
      health.set(observation.id, {
        ...before,
        health: 'missing',
        missingSince: before.missingSince ?? time,
        lastCheckedAt: time,
        lastAttemptAt: time,
      });
    else if (
      attempted.has(observation.identity.sourceId) &&
      (!accepted.has(observation.identity.sourceId) ||
        observation.facts.locationIds.some((id) =>
          rejectedRooms.get(observation.identity.sourceId)?.has(id),
        ))
    )
      health.set(observation.id, { ...before, health: 'stale', lastAttemptAt: time });
    else if (!health.has(observation.id)) health.set(observation.id, before);
  }
  const recoveries = input.policy?.lifecycleRecovery ?? [];
  for (const recovery of recoveries) {
    const observation = records.get(recovery.observationId);
    if (
      !observation ||
      !confirmed.has(observation.id) ||
      !recovery.ruleVersion.trim() ||
      accepted.get(observation.identity.sourceId)?.adapterVersion !== recovery.adapterVersion ||
      !recovery.evidence.length ||
      recovery.evidence.some(
        (e) =>
          e.runId !== report.runId ||
          e.sourceId !== observation.identity.sourceId ||
          !observation.evidence.some((ref) => equal(ref, e)),
      )
    )
      throw new Error('Lifecycle recovery lacks reviewed current adapter evidence');
  }
  const priorEvents = new Map(previous.occurrences.map((o) => [o.id as string, o]));
  const restored = new Map(previous.lifecycle.archive.map((a) => [a.occurrence.id as string, a]));
  const groupIds = new Set(identity.groups.map((g) => g.canonicalId));
  const archive = previous.lifecycle.archive.filter((a) => !groupIds.has(a.occurrence.id));
  for (const event of previous.occurrences)
    if (!groupIds.has(event.id))
      archive.push({
        retiredAt: time,
        runId: report.runId,
        occurrence: event,
        revisions: previous.revisions.filter((r) => r.occurrenceId === event.id),
      });
  const revisions: Revision[] = previous.revisions.filter((r) => groupIds.has(r.occurrenceId));
  const events: CanonicalOccurrence[] = [];
  for (const group of identity.groups) {
    const old = priorEvents.get(group.canonicalId) ?? restored.get(group.canonicalId)?.occurrence;
    if (restored.has(group.canonicalId))
      revisions.push(...restored.get(group.canonicalId)!.revisions);
    const members = group.observationIds.map((id) => records.get(id)!);
    const fresh = members.filter((o) => confirmed.has(o.id));
    const membershipChanged =
      old !== undefined && !equal(old.sourceOccurrenceIds, group.observationIds);
    const eligible = fresh.length ? fresh : membershipChanged ? members : [];
    const sourceEvidence = (o: SourceOccurrence) =>
      confirmed.has(o.id) ? o.evidence.filter((e) => e.runId === report.runId) : o.evidence;
    const memberSources = new Set(members.map((o) => o.identity.sourceId));
    const fieldEvidence = new Map<EventField, EvidenceRef[]>(
      old?.provenance.map((p) => [
        p.field,
        p.evidence.filter((e) => memberSources.has(e.sourceId)),
      ]) ?? [],
    );
    const legacyScheduleProof = fieldEvidence.get('schedule') ?? [];
    const scheduleProof = structuredClone(
      old?.scheduleProof ?? {
        show: old?.facts.schedule.show ? legacyScheduleProof : [],
        doors: old?.facts.schedule.doors ? legacyScheduleProof : [],
        end: old?.facts.schedule.end ? legacyScheduleProof : [],
        rawDateText: old?.facts.schedule.rawDateText ? legacyScheduleProof : [],
      },
    );
    const fallback = old?.facts ?? members[0]!.facts;
    const facts: EventFacts = structuredClone(fallback);
    for (const field of Object.keys(facts) as EventField[]) {
      const ordered = [...eligible].sort((a, b) => {
        const priority = input.policy?.fieldPriority?.[field] ?? [];
        const rank = (source: string) => {
          const index = priority.indexOf(source);
          return index < 0 ? priority.length : index;
        };
        return (
          rank(a.identity.sourceId) - rank(b.identity.sourceId) ||
          Number(!old?.sourceOccurrenceIds.includes(a.id)) -
            Number(!old?.sourceOccurrenceIds.includes(b.id)) ||
          a.identity.sourceId.localeCompare(b.identity.sourceId) ||
          a.id.localeCompare(b.id)
        );
      });
      const known = ordered.filter((o) => {
        const v = o.facts[field];
        return v !== null && v !== 'unknown' && (!Array.isArray(v) || v.length > 0);
      });
      let chosen = known[0];
      if (field === 'lifecycle')
        chosen =
          known.find((o) => o.facts.lifecycle === 'cancelled') ??
          known.find((o) => o.facts.lifecycle === 'postponed') ??
          known.find((o) => o.facts.lifecycle === 'rescheduled') ??
          chosen;
      if (field === 'availability')
        chosen = known.find((o) => o.facts.availability === 'sold_out') ?? chosen;
      if (field === 'notices' || field === 'sourceLabels') {
        const freshNotices = ordered.flatMap((o) => o.facts.notices);
        const publishedNoticeSlots = new Set(
          freshNotices.flatMap((n) => n.evidence.map((e) => `${n.kind}\0${e.sourceId}`)),
        );
        // A current same-kind notice from the same source supersedes that
        // source's historical text. Absence is not affirmative recovery, and
        // all simultaneously published notices remain eligible.
        const retainedNotices = (old?.facts.notices ?? []).filter(
          (n) =>
            freshNotices.some((current) => equal(semantic(current), semantic(n))) ||
            !n.evidence.every((e) => publishedNoticeSlots.has(`${n.kind}\0${e.sourceId}`)),
        );
        const values =
          field === 'sourceLabels'
            ? members.flatMap<unknown>((o) => o.facts.sourceLabels)
            : [...retainedNotices, ...freshNotices];
        const merged =
          field === 'notices'
            ? [
                ...new Map(
                  values.reverse().map((value) => [stableJson(semantic(value)), value]),
                ).values(),
              ].reverse()
            : unique(values);
        if (merged.length) {
          (facts as unknown as Record<string, unknown>)[field] = merged;
          // Notice records retain their own exact proof. Source labels are the
          // current member facts, not an append-only audit of every collection.
          fieldEvidence.set(
            field,
            field === 'notices'
              ? unique(facts.notices.flatMap((n) => n.evidence))
              : unique(members.flatMap((o) => sourceEvidence(o))),
          );
        }
      } else if (field === 'schedule' && chosen) {
        const schedule = structuredClone(facts.schedule);
        for (const slot of ['show', 'doors', 'end'] as const) {
          const source = ordered.find((o) => o.facts.schedule[slot] !== null);
          if (source) {
            const next = source.facts.schedule[slot]!;
            const prior = schedule[slot];
            if (!(
              prior &&
              prior.localDate === next.localDate &&
              prior.localTime !== null &&
              next.localTime === null
            )) {
              schedule[slot] = next;
              scheduleProof[slot] = sourceEvidence(source);
            }
          }
        }
        if (ordered[0]?.facts.kind === 'notice' && ordered[0].facts.schedule.show === null) {
          schedule.show = null;
          scheduleProof.show = sourceEvidence(ordered[0]);
        }
        const raw = ordered.find((o) => o.facts.schedule.rawDateText !== null);
        if (raw) {
          schedule.rawDateText = raw.facts.schedule.rawDateText;
          scheduleProof.rawDateText = sourceEvidence(raw);
        }
        facts.schedule = schedule;
        fieldEvidence.set(field, unique(Object.values(scheduleProof).flat()));
      } else if (chosen) {
        let allowed = true;
        if (
          field === 'lifecycle' &&
          old &&
          ['cancelled', 'postponed', 'rescheduled'].includes(old.facts.lifecycle) &&
          chosen.facts.lifecycle === 'scheduled'
        ) {
          allowed = recoveries.some((r) => r.observationId === chosen!.id);
          if (!allowed)
            diagnostics.push({ canonicalId: group.canonicalId, code: 'lifecycle-recovery-review' });
        }
        if (allowed) {
          (facts as unknown as Record<string, unknown>)[field] = chosen.facts[field];
          fieldEvidence.set(field, sourceEvidence(chosen));
        }
      }
      if (known.length > 1 && known.some((o) => !equal(o.facts[field], known[0]!.facts[field])))
        diagnostics.push({ canonicalId: group.canonicalId, code: `conflicting-${field}` });
    }
    if (!old)
      for (const field of Object.keys(facts) as EventField[])
        if (!fieldEvidence.get(field)?.length) fieldEvidence.set(field, members[0]!.evidence);
    if (!old)
      for (const slot of ['show', 'doors', 'end', 'rawDateText'] as const)
        if (facts.schedule[slot] !== null && scheduleProof[slot].length === 0)
          scheduleProof[slot] = fieldEvidence.get('schedule') ?? members[0]!.evidence;
    const anchoredSchedule = unique(Object.values(scheduleProof).flat());
    if (anchoredSchedule.length) fieldEvidence.set('schedule', anchoredSchedule);
    else fieldEvidence.delete('schedule');
    const aliases = unique([
      ...(old?.aliases ?? []).filter((id) => !groupIds.has(id)),
      ...identity.state.redirects.filter((r) => r.to === group.canonicalId).map((r) => r.from),
    ]);
    const statuses = members.map((o) => health.get(o.id)!);
    const lastConfirmedAt = later(members.map((o) => o.lastConfirmedAt));
    const lastAttemptAt = later(statuses.map((s) => s.lastAttemptAt));
    if (statuses.some((s) => s.health === 'stale'))
      diagnostics.push({ canonicalId: group.canonicalId, code: 'source-stale' });
    if (statuses.some((s) => s.health === 'missing'))
      diagnostics.push({ canonicalId: group.canonicalId, code: 'source-missing' });
    const state =
      fresh.length > 0
        ? 'current'
        : statuses.every((s) => s.health === 'missing')
          ? 'missing'
          : statuses.some((s) => s.health === 'stale')
            ? 'stale'
            : (old?.freshness.state ?? 'unknown');
    const classificationChanged =
      old !== undefined &&
      (['title', 'description', 'sourceLabels'] as const).some(
        (field) => !equal(old.facts[field], facts[field]),
      );
    const candidate = CanonicalOccurrenceSchema.parse({
      schemaVersion: 1,
      id: group.canonicalId,
      aliases,
      sourceOccurrenceIds: group.observationIds,
      facts,
      classification: classificationChanged ? null : (old?.classification ?? null),
      freshness: {
        state,
        lastConfirmedAt,
        lastAttemptAt,
        warnings: diagnostics.filter((d) => d.canonicalId === group.canonicalId).map((d) => d.code),
      },
      scheduleProof,
      provenance: [...fieldEvidence]
        .filter(([, evidence]) => evidence.length > 0)
        .map(([field, evidence]) => ({ field, evidence })),
      revision: old?.revision ?? 1,
      ...(old?.revisionBase === undefined ? {} : { revisionBase: old.revisionBase }),
      createdAt: old?.createdAt ?? time,
      updatedAt: old?.updatedAt ?? time,
    });
    if (old) {
      const changes: Revision['changes'] = [];
      for (const field of Object.keys(facts) as EventField[])
        if (
          !equal(
            field === 'notices' ? semantic(old.facts[field]) : old.facts[field],
            field === 'notices' ? semantic(facts[field]) : facts[field],
          )
        )
          changes.push({
            field,
            before: old.facts[field] as never,
            after: facts[field] as never,
            evidence: fieldEvidence.get(field)!,
          });
      const identityEvidence = unique(members.flatMap((o) => o.evidence));
      if (!equal(old.classification, candidate.classification))
        changes.push({
          field: 'classification',
          before: old.classification,
          after: candidate.classification,
          evidence: unique(
            (['title', 'description', 'sourceLabels'] as const)
              .filter((field) => !equal(old.facts[field], facts[field]))
              .flatMap((field) => fieldEvidence.get(field) ?? []),
          ),
        });
      for (const field of ['aliases', 'sourceOccurrenceIds'] as const)
        if (!equal(old[field], candidate[field]))
          changes.push({
            field,
            before: old[field],
            after: candidate[field],
            evidence: identityEvidence,
          });
      if (changes.length) {
        candidate.revision++;
        candidate.updatedAt = time;
        revisions.push(
          RevisionSchema.parse({
            schemaVersion: 1,
            id: (input.allocateRevisionId ?? (() => `revision:${randomUUID()}`))(),
            occurrenceId: candidate.id,
            runId: report.runId,
            revision: candidate.revision,
            recordedAt: time,
            changes,
          }),
        );
      }
    }
    events.push(candidate);
  }
  const proposal = MasterSchema.parse({
    ...previous,
    revision: previous.revision + 1,
    sourceOccurrences: identity.observations,
    occurrences: events,
    revisions,
    identity: identity.state,
    lifecycle: { schemaVersion: 1, observations: [...health.values()], archive },
    runs: [...previous.runs, summarizeRun(report)],
  });
  return { master: proposal, identity, retainedCandidates, diagnostics };
}
