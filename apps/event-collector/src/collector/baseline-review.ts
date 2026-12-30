import { createHash } from 'node:crypto';
import {
  ProviderResultSchema,
  type CollectionReport,
  type CollectionScope,
  type ProviderDefinition,
  type ProviderResult,
  type SourceOccurrence,
  type SourceOutcome,
} from '@raus-in-berlin/events';
import { finalPerformanceDay, performanceOverlaps } from '../parsing/performance-dates.js';
import { criticalFieldLosses } from '../sources/critical-fields.js';
import { maxUpcomingCountReferenceDays, stableJson, type Master } from '../storage/master.js';
import { RETENTION_DAYS } from '../storage/retention.js';

export const baselineReviewWindowMs = RETENTION_DAYS * 86_400_000;
const berlinDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Berlin',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const repeatCode = 'baseline-review-repeat-match';
const autoAcceptCodes = new Set(['count-drop-review', 'critical-field-loss-review']);
const optionalDriftFields = new Set([
  'description',
  'lifecycle',
  'availability',
  'showTime',
  'show-clock',
  'doors',
  'end',
  'ticket-urls',
]);
export function baselineScopeKey(scope: CollectionScope, startedAt: string): string {
  return scope.kind === 'date-bounded' &&
    scope.to === null &&
    scope.from === berlinDay.format(new Date(startedAt))
    ? 'upcoming'
    : stableJson(scope);
}

/** The first compatible run in newest-first durable history supplies the review baseline.
 * Collection supplies it to the adapter only when its scope is exact. */
export function selectSourceBaselineRun(
  history: readonly Master['runs'][number][],
  providerId: string,
  sourceId: string,
  adapterVersion: string | undefined,
  scope: CollectionScope,
  startedAt: string,
) {
  const scopeKey = baselineScopeKey(scope, startedAt);
  return history.find((r) =>
    r.results.some(
      (p) =>
        p.providerId === providerId &&
        p.disposition === 'accepted' &&
        p.sources.some(
          (s) =>
            s.sourceId === sourceId &&
            s.adapterVersion === adapterVersion &&
            (stableJson(s.requestedScope) === stableJson(scope) ||
              (scopeKey === 'upcoming' &&
                baselineScopeKey(s.requestedScope, r.startedAt) === scopeKey &&
                Date.parse(startedAt) - Date.parse(r.finishedAt) < baselineReviewWindowMs)),
        ),
    ),
  );
}

const presence = {
  description: (o: SourceOccurrence) => o.facts.description !== null,
  location: (o: SourceOccurrence) => o.facts.locationIds.length > 0,
  lifecycle: (o: SourceOccurrence) => o.facts.lifecycle !== 'unknown',
  availability: (o: SourceOccurrence) => o.facts.availability !== 'unknown',
  showTime: (o: SourceOccurrence) => o.facts.schedule.show?.localTime != null,
  'ticket-urls': (o: SourceOccurrence) => (o.currentTicketUrls ?? o.ticketUrls).length > 0,
  show: (o: SourceOccurrence) => o.facts.schedule.show !== null,
};

const belowCountFloor = (retained: number, reference: number) => retained * 100 < reference * 30;
const countDrop = (retained: number, reference: number) =>
  reference - retained >= 3 && retained * 100 <= reference * 70;
type DriftDiff = Record<string, unknown> & {
  'critical-field-loss-review'?: (readonly [string, string[]])[];
  'cross-version-field-loss-review'?: (readonly [string, string])[];
};
const observationsInWindow = (
  rows: SourceOccurrence[],
  from: string | null,
  to: string | null = null,
) =>
  from === null && to === null
    ? rows
    : rows.filter(({ facts }) => performanceOverlaps(facts.schedule, from, to));

function drift(previous: SourceOutcome, current: SourceOutcome, upcoming: boolean): DriftDiff {
  const scope = current.requestedScope;
  // Already elapsed rows must not look like a count drop when Berlin's date moves.
  const from = upcoming && scope.kind === 'date-bounded' ? scope.from : null;
  const before = observationsInWindow(previous.observations, from);
  const after = observationsInWindow(current.observations, from);
  const next = new Map(current.observations.map((o) => [o.identity.occurrenceKey, o]));
  const comparable = new Set(after.map((o) => o.identity.occurrenceKey));
  const lost = (has: (o: SourceOccurrence) => boolean) =>
    before
      .filter((o) => {
        const row = next.get(o.identity.occurrenceKey);
        return has(o) && (!row || !comparable.has(o.identity.occurrenceKey) || !has(row));
      })
      .map((o) => o.identity.occurrenceKey)
      .sort();
  const changes: Record<string, unknown> = {};
  const legacyCritical =
    current.status === 'partial' &&
    [...current.diagnostics, ...current.partitions.flatMap((p) => p.warnings)].some(
      (d) => driftFamily(d.code) === 'critical',
    );
  const critical = before
    .flatMap((old) => {
      const row = next.get(old.identity.occurrenceKey);
      if (!row) return [];
      const fields = criticalFieldLosses(old, row);
      if (old.facts.schedule.show && !row.facts.schedule.show) fields.push('show');
      if (presence.location(old) && !presence.location(row)) fields.push('location');
      // Some legacy adapters also report these as critical. They must not ride
      // along with otherwise eligible availability or lifecycle loss.
      if (legacyCritical && presence.description(old) && !presence.description(row))
        fields.push('description');
      if (legacyCritical && old.ticketUrls.length && !row.ticketUrls.length)
        fields.push('ticket-urls');
      return fields.length ? [[old.identity.occurrenceKey, fields.sort()] as const] : [];
    })
    .sort(([a], [b]) => a.localeCompare(b));
  if (before.length >= 10) {
    for (const [field, has] of Object.entries(presence)) {
      if (
        after.length &&
        before.filter(has).length / before.length - after.filter(has).length / after.length > 0.3
      ) {
        changes[`field-regression-${field}`] = lost(has);
      }
    }
  }
  return { ...changes, ...(critical.length ? { 'critical-field-loss-review': critical } : {}) };
}

function driftFamily(code: string) {
  if (/^(?:(?:normalized|upcoming|bounded)-)?count-drop-review$/.test(code)) return 'count';
  if (/^(?:(?:normalized|bounded)-)?critical-field-loss(?:-review)?$/.test(code)) return 'critical';
  if (
    code === 'bounded-field-regression-review' ||
    Object.keys(presence).some((field) => code === `field-regression-${field}`)
  )
    return 'field';
  return null;
}

export type BaselineApproval = { providerId: string; fingerprint: string; note: string };
type RetainedHistory = {
  runs: readonly Master['runs'][number][];
  readReport: (run: Master['runs'][number]) => Promise<CollectionReport>;
};
type CountReference = NonNullable<Master['upcomingCountReferences']>[number];
type OnDateLimit = (providerId: CountReference['providerId']) => void;
const autoAccepted = 'baseline-review-auto-accepted';
const fromDate = (scope: CollectionScope) => (scope.kind === 'date-bounded' ? scope.from : null);
const referenceCount = (ref: CountReference, from: string) =>
  typeof ref.counts === 'number'
    ? ref.counts
    : ref.counts.reduce((n, [day, count]) => (day >= from ? n + count : n), 0);
const acceptedSources = (history: RetainedHistory, providerId: string, sourceId: string) =>
  history.runs.flatMap((run) => {
    const source = run.results
      .find((p) => p.providerId === providerId && p.disposition === 'accepted')
      ?.sources.find((s) => s.sourceId === sourceId);
    return source ? [{ run, source }] : [];
  });
const detailedSource = async (
  history: Pick<RetainedHistory, 'readReport'>,
  providerId: string,
  sourceId: string,
  run: Master['runs'][number],
) => {
  try {
    return (await history.readReport(run)).results
      .find((p) => p.providerId === providerId)
      ?.sources.find((s) => s.sourceId === sourceId);
  } catch {
    return undefined;
  }
};

async function crossVersionBaseline(
  history: RetainedHistory,
  providerId: string,
  current: SourceOutcome,
  startedAt: string,
) {
  const scope = current.requestedScope;
  const key = baselineScopeKey(scope, startedAt);
  const latest = acceptedSources(history, providerId, current.sourceId).find(
    ({ run, source }) =>
      stableJson(scope) === stableJson(source.requestedScope) ||
      baselineScopeKey(source.requestedScope, run.startedAt) === key,
  );
  // Only use the latest comparable acceptance. Missing verified detail is
  // unknown, not an empty report or a reason to fall back to older evidence.
  if (latest && latest.source.adapterVersion !== current.adapterVersion)
    return detailedSource(history, providerId, current.sourceId, latest.run);
  return undefined;
}

function crossVersionDrift(previous: SourceOutcome, current: SourceOutcome): DriftDiff {
  const scope = current.requestedScope;
  const from = fromDate(scope);
  const to = scope.kind === 'date-bounded' ? scope.to : null;
  const before = observationsInWindow(previous.observations, from, to);
  const after = observationsInWindow(current.observations, from, to);
  const changes: DriftDiff = {};
  // Small samples and material count swings do not establish bulk key drift.
  const smaller = Math.min(before.length, after.length);
  if (smaller >= 5 && smaller * 100 > Math.max(before.length, after.length) * 70) {
    const oldKeys = new Set(before.map((row) => row.identity.occurrenceKey));
    const newKeys = new Set(after.map((row) => row.identity.occurrenceKey));
    const previousOnly = [...oldKeys].filter((key) => !newKeys.has(key)).sort();
    if ((oldKeys.size - previousOnly.length) * 2 < oldKeys.size) {
      changes['cross-version-identity-unmatched'] = {
        previousOnly,
        currentOnly: [...newKeys].filter((key) => !oldKeys.has(key)).sort(),
      };
    }
  }
  const next = new Map(current.observations.map((row) => [row.identity.occurrenceKey, row]));
  const pairs = before.flatMap((old) => {
    const row = next.get(old.identity.occurrenceKey);
    return row && (!row.facts.schedule.show || performanceOverlaps(row.facts.schedule, from, to))
      ? [[old, row] as const]
      : [];
  });
  // Title, event URL and performance date are schema-mandatory. A retained
  // occurrence can still lose its date by becoming a valid undated notice.
  const losses = pairs
    .filter(([old, row]) => old.facts.schedule.show && !row.facts.schedule.show)
    .map(([old]) => [old.identity.occurrenceKey, 'show'] as const);
  const optional = {
    description: presence.description,
    'ticket-urls': (row: SourceOccurrence) => (row.currentTicketUrls ?? row.ticketUrls).length > 0,
  };
  const optionalLosses = Object.entries(optional).flatMap(([field, has]) => {
    const lost = pairs.filter(([old, row]) => has(old) && !has(row));
    const net = lost.length - pairs.filter(([old, row]) => !has(old) && has(row)).length;
    // Don't turn one sparse listing or ordinary event turnover into a review.
    return net >= 2 && net * 100 > pairs.length * 30
      ? lost.map(([old]) => [old.identity.occurrenceKey, field] as const)
      : [];
  });
  if (losses.length || optionalLosses.length) {
    changes['cross-version-field-loss-review'] = [...losses, ...optionalLosses].sort(
      ([a, f], [b, g]) => a.localeCompare(b) || f.localeCompare(g),
    );
  }
  return changes;
}

function upcomingReference(
  providerId: CountReference['providerId'],
  source: SourceOutcome,
  from: string,
  onDateLimit: OnDateLimit,
): CountReference {
  const identity = { providerId, sourceId: source.sourceId, runId: source.runId };
  const rows = observationsInWindow(source.observations, from);
  const days = new Map<string, number>();
  for (const row of rows) {
    const day = finalPerformanceDay(row.facts.schedule)!;
    days.set(day, (days.get(day) ?? 0) + 1);
    if (days.size > maxUpcomingCountReferenceDays) {
      // Keep the whole in-window count, never a histogram with dates omitted.
      onDateLimit(providerId);
      return { ...identity, counts: rows.length };
    }
  }
  return { ...identity, counts: [...days].sort(([a], [b]) => a.localeCompare(b)) };
}

export async function recoverUpcomingCountReference(
  history: RetainedHistory,
  providerId: CountReference['providerId'],
  sourceId: string,
  from: string,
  onDateLimit: OnDateLimit,
) {
  const accepted = acceptedSources(history, providerId, sourceId).filter(
    ({ run, source }) => baselineScopeKey(source.requestedScope, run.startedAt) === 'upcoming',
  );
  let best: CountReference | undefined;
  let unknown: CountReference | undefined;
  for (const { run, source } of accepted) {
    if (best && referenceCount(best, from) >= source.observationCount) continue;
    const full = await detailedSource(history, providerId, sourceId, run);
    if (!full) {
      if (!unknown || referenceCount(unknown, from) < source.observationCount)
        unknown = {
          providerId,
          sourceId: source.sourceId,
          runId: run.runId,
          counts: source.observationCount,
        };
      continue;
    }
    const ref = upcomingReference(providerId, full, from, onDateLimit);
    if (!best || referenceCount(ref, from) > referenceCount(best, from)) best = ref;
  }
  // An auto-accepted legacy result alone cannot establish what the pre-drop programme was.
  const materialUnknown =
    unknown && (!best || referenceCount(unknown, from) > referenceCount(best, from))
      ? unknown
      : undefined;
  if (materialUnknown) return materialUnknown;
  const oldest = accepted.at(-1);
  return best && oldest?.source.diagnostics.some((d) => d.code === autoAccepted)
    ? { ...best, counts: referenceCount(best, from) }
    : best;
}

export function advanceUpcomingCountReference(
  providerId: CountReference['providerId'],
  source: SourceOutcome,
  from: string,
  prior: CountReference | undefined,
  manualCount: boolean,
  onDateLimit: OnDateLimit,
) {
  if (!manualCount && prior && source.diagnostics.some((d) => d.code === autoAccepted))
    return prior;
  const current = upcomingReference(providerId, source, from, onDateLimit);
  // Another scalar cannot establish when the existing floor should start to age.
  if (!manualCount && typeof prior?.counts === 'number' && typeof current.counts === 'number')
    return prior;
  if (manualCount || !prior || referenceCount(current, from) >= referenceCount(prior, from))
    return current;
  return prior;
}

async function countDrift(
  history: RetainedHistory,
  providerId: string,
  current: SourceOutcome,
  startedAt: string,
  reference: CountReference | undefined,
) {
  const scope = current.requestedScope;
  const key = baselineScopeKey(scope, startedAt);
  const from = key === 'upcoming' ? fromDate(scope) : null;
  const currentRows = observationsInWindow(current.observations, from);
  const n = currentRows.length;
  const ref = from === null ? undefined : reference;
  const floor = ref && from !== null ? referenceCount(ref, from) : 0;
  const accepted = acceptedSources(history, providerId, current.sourceId);
  const latest = accepted.find(
    ({ run, source }) =>
      stableJson(scope) === stableJson(source.requestedScope) ||
      (key === 'upcoming' && baselineScopeKey(source.requestedScope, run.startedAt) === key),
  );
  const summaryDrop = latest && countDrop(n, latest.source.observationCount);
  const latestFrom = latest && fromDate(latest.source.requestedScope);
  const recheckScalar =
    typeof ref?.counts === 'number' &&
    belowCountFloor(n, floor) &&
    latest &&
    latest === accepted[0] &&
    from !== null &&
    latestFrom != null &&
    latestFrom <= from &&
    baselineScopeKey(latest.source.requestedScope, latest.run.startedAt) === 'upcoming';
  const full =
    latest && (summaryDrop || recheckScalar)
      ? await detailedSource(history, providerId, current.sourceId, latest.run)
      : undefined;
  const rows = full && observationsInWindow(full.observations, from);
  if (latest && summaryDrop) {
    const before =
      rows?.length ?? (ref?.runId === latest.run.runId ? floor : latest.source.observationCount);
    if (countDrop(n, before)) {
      const next = new Set(currentRows.map((row) => row.identity.occurrenceKey));
      return {
        runId: latest.run.runId,
        diff: rows
          ? rows
              .map((o) => o.identity.occurrenceKey)
              .filter((k) => !next.has(k))
              .sort()
          : [...next].sort(),
        ...(!rows ? { evidence: 'current-keys' as const } : {}),
        blocked:
          !rows ||
          typeof ref?.counts === 'number' ||
          belowCountFloor(n, before) ||
          belowCountFloor(n, floor),
      };
    }
  }
  // An undated scalar cannot establish a loss on its own when the latest clean,
  // verified acceptance covers the same window and shows no material drop.
  // An auto-accepted drop cannot stand in for the earlier programme's count.
  if (
    recheckScalar &&
    full?.status === 'success' &&
    full.scopeComplete &&
    !full.diagnostics.some((d) => d.code === autoAccepted) &&
    rows &&
    !countDrop(n, rows.length)
  )
    return undefined;
  // The durable floor can independently surface drift even after a newer,
  // smaller comparator stopped triggering a per-step review (or was pruned).
  if (ref && (belowCountFloor(n, floor) || (!latest && countDrop(n, floor))))
    return {
      runId: ref.runId,
      diff: currentRows.map((o) => o.identity.occurrenceKey).sort(),
      evidence: 'current-keys' as const,
      blocked: true,
    };
  return undefined;
}

async function clearsHistoricalCountFloor(
  history: RetainedHistory,
  providerId: string,
  current: SourceOutcome,
  startedAt: string,
) {
  const today = berlinDay.format(new Date(startedAt));
  const scope = current.requestedScope;
  const from =
    scope.kind === 'date-bounded' && scope.from !== null && scope.from > today ? scope.from : today;
  const to = scope.kind === 'date-bounded' ? scope.to : null;
  const count = (rows: SourceOccurrence[]) => observationsInWindow(rows, from, to).length;
  const retained = count(current.observations);
  const scopeKey = baselineScopeKey(scope, startedAt);
  for (const run of history.runs) {
    const age = Date.parse(startedAt) - Date.parse(run.finishedAt);
    if (age < 0 || age >= baselineReviewWindowMs) continue;
    const source = run.results
      .find((p) => p.providerId === providerId && p.disposition === 'accepted')
      ?.sources.find(
        (s) =>
          s.sourceId === current.sourceId &&
          (stableJson(s.requestedScope) === stableJson(scope) ||
            baselineScopeKey(s.requestedScope, run.startedAt) === scopeKey),
      );
    // The summary's raw count is only an upper bound to save report reads.
    if (!source || !belowCountFloor(retained, source.observationCount)) continue;
    try {
      const report = await history.readReport(run);
      const reference = report.results
        .find((p) => p.providerId === providerId)
        ?.sources.find((s) => s.sourceId === current.sourceId);
      if (!reference || belowCountFloor(retained, count(reference.observations))) return false;
    } catch {
      // An unverified reference can neither authorize a repeat nor prevent exact manual review.
      return false;
    }
  }
  return true;
}

export async function reviewBaseline(input: {
  provider: ProviderDefinition;
  candidate: ProviderResult;
  baselines: ReadonlyMap<string, SourceOutcome>;
  history: RetainedHistory;
  countReferences: ReadonlyMap<string, CountReference>;
  onManualCountAcceptance: (sourceId: string) => void;
  prior?: {
    result: Pick<ProviderResult, 'disposition' | 'reasons'> & {
      sources: readonly Pick<SourceOutcome, 'sourceId' | 'diagnostics'>[];
    };
    finishedAt: string;
  };
  startedAt: string;
  approval?: BaselineApproval;
  validate: (candidate: ProviderResult) => void;
}): Promise<ProviderResult> {
  const { candidate, provider, baselines, prior, startedAt, approval } = input;
  if (
    !['accepted', 'quarantined'].includes(candidate.disposition) ||
    provider.sourceIds.some((id) => !candidate.sources.some((s) => s.sourceId === id))
  )
    return candidate;
  const applicableScope = baselineScopeKey(candidate.requestedScope, startedAt);
  const observedChanges = (
    await Promise.all(
      candidate.sources.map(async (source) => {
        const supplied = baselines.get(source.sourceId);
        const baseline = supplied?.adapterVersion === source.adapterVersion ? supplied : undefined;
        // Cross-version evidence may flag an otherwise accepted candidate, never
        // reproduce a legacy rejection or qualify a candidate for repeat acceptance.
        const crossVersion =
          !baseline && candidate.disposition === 'accepted'
            ? await crossVersionBaseline(input.history, provider.id, source, startedAt)
            : undefined;
        const driftDiff = {
          ...(baseline ? drift(baseline, source, applicableScope === 'upcoming') : {}),
          ...(crossVersion ? crossVersionDrift(crossVersion, source) : {}),
        };
        const driftBaseline = Object.keys(driftDiff).length
          ? (baseline ?? crossVersion)!.runId
          : undefined;
        const count = await countDrift(
          input.history,
          provider.id,
          source,
          startedAt,
          input.countReferences.get(source.sourceId),
        );
        const diff: DriftDiff = {
          ...driftDiff,
          ...(count ? { 'count-drop-review': count.diff } : {}),
        };
        return count || driftBaseline
          ? [
              {
                sourceId: source.sourceId,
                version: source.adapterVersion,
                baseline: driftBaseline ?? count!.runId,
                diff,
                ...(driftBaseline && count && driftBaseline !== count.runId
                  ? { countBaseline: count.runId }
                  : {}),
                ...(count?.evidence ? { countEvidence: count.evidence } : {}),
                belowCountFloor: count?.blocked ?? false,
              },
            ]
          : [];
      }),
    )
  )
    .flat()
    .sort((a, b) => a.sourceId.localeCompare(b.sourceId));
  if (!observedChanges.length) return candidate;
  const reproduced = (code: string, change: (typeof observedChanges)[number]) =>
    Object.keys(change.diff).some((actual) => {
      const { diff } = change;
      if (driftFamily(actual) === 'count' && change.countEvidence) return false;
      if (code.startsWith('field-regression-')) return actual === code;
      if (driftFamily(actual) !== driftFamily(code)) return false;
      // Newly surfaced risk is not proof that an opaque legacy gate passed.
      return (
        actual !== 'critical-field-loss-review' ||
        diff[actual]?.some(([, fields]) =>
          fields.some(
            (field) => !['show', 'location', 'description', 'ticket-urls'].includes(field),
          ),
        )
      );
    });

  // A legacy partial outcome only qualifies if every rejection is independently
  // reproduced as drift and the retained partition proofs pass normal acceptance.
  if (candidate.disposition === 'quarantined') {
    const gateReasons = new Set(['source-not-accepted', 'required-room-missing']);
    if (
      !candidate.sources.some((s) => s.status === 'partial') ||
      candidate.reasons.some(
        (d) => !gateReasons.has(d.code) && !observedChanges.some((c) => reproduced(d.code, c)),
      )
    )
      return candidate;
  }
  const sources: SourceOutcome[] = [];
  for (const source of candidate.sources) {
    if (source.status === 'success') {
      sources.push(source);
      continue;
    }
    const change = observedChanges.find((c) => c.sourceId === source.sourceId);
    const diagnostics = [...source.diagnostics, ...source.partitions.flatMap((p) => p.warnings)];
    const literalNoticeEvidence = new Set(
      source.observations
        .flatMap((row) => row.facts.notices.filter((notice) => notice.kind === 'other'))
        .flatMap((notice) => notice.evidence.map(stableJson)),
    );
    if (
      source.status !== 'partial' ||
      !change ||
      !source.diagnostics.some((d) => reproduced(d.code, change)) ||
      diagnostics.some(
        (d) =>
          !reproduced(d.code, change) &&
          // A literal notice on a current row is advisory. Unbound warnings
          // still cannot justify reconstructing an incomplete source outcome.
          !(
            d.code === 'unrecognized-status-notice' &&
            d.evidence.length &&
            d.evidence.every((e) => literalNoticeEvidence.has(stableJson(e)))
          ),
      )
    )
      return candidate;
    const partitions = source.partitions.map((p) => ({ ...p, complete: true }));
    if (
      partitions.some(
        (p) =>
          !['source-end', 'explicit-empty'].includes(p.termination) ||
          !p.terminationEvidence.length ||
          !p.visitedUrls.length ||
          p.detailFailureCount ||
          (!p.recordCount && !p.emptyEvidence.length),
      )
    )
      return candidate;
    sources.push({
      ...source,
      status: 'success',
      scopeComplete: true,
      scopeEvidence: partitions.flatMap((p) => p.terminationEvidence),
      partitions,
    });
  }
  if (
    provider.locationIds.some(
      (id) =>
        !sources.some((s) => s.partitions.some((p) => p.complete && p.locationIds.includes(id))),
    )
  )
    return candidate;
  const accepted = ProviderResultSchema.parse({
    ...candidate,
    disposition: 'accepted',
    health: 'healthy',
    reasons: [],
    sources,
    acceptedPartitions: sources.flatMap((s) =>
      s.partitions.map((p) => ({ sourceId: s.sourceId, partitionId: p.id })),
    ),
  });
  input.validate(accepted);

  const changes = observedChanges.flatMap(({ diff, ...change }) => {
    const warningFields = new Set<string>();
    const optional = (field: string) => {
      if (!optionalDriftFields.has(field) && !field.startsWith('notice:')) return false;
      warningFields.add(field);
      return true;
    };
    for (const code of Object.keys(diff)) {
      if (
        code.startsWith('field-regression-') &&
        optional(code.slice('field-regression-'.length))
      ) {
        delete diff[code];
      } else if (code === 'critical-field-loss-review' && diff[code]) {
        const required = diff[code].flatMap(([key, fields]) => {
          const remaining = fields.filter((field) => !optional(field));
          return remaining.length ? [[key, remaining] as const] : [];
        });
        if (required.length) diff[code] = required;
        else delete diff[code];
      } else if (code === 'cross-version-field-loss-review' && diff[code]) {
        const required = diff[code].filter(([, field]) => !optional(field));
        if (required.length) diff[code] = required;
        else delete diff[code];
      }
    }
    if (warningFields.size) {
      accepted.sources
        .find((source) => source.sourceId === change.sourceId)!
        .diagnostics.push({
          code: 'baseline-review-optional-field-loss',
          message: `Optional field losses: ${[...warningFields].sort().join(', ')}`,
          evidence: [],
        });
    }
    return Object.keys(diff).length ? [{ ...change, diff }] : [];
  });
  if (!changes.length) return accepted;

  // The floor only affects automatic eligibility, not the exact approval evidence.
  const evidence = changes.map(({ belowCountFloor, ...change }) => change);
  const fingerprint = createHash('sha256')
    .update(stableJson([candidate.providerId, applicableScope, evidence]))
    .digest('hex');
  const manual =
    approval?.providerId === candidate.providerId && approval.fingerprint === fingerprint;
  // Match count drops, not occurrence keys, as elapsed events leave the Berlin window.
  // Required-field losses must never qualify for repeat acceptance.
  const repeatChanges = evidence.map(({ diff, ...binding }) => ({
    ...binding,
    codes: Object.keys(diff).sort(),
    criticalFields: [
      ...new Set(diff['critical-field-loss-review']?.flatMap(([, fields]) => fields)),
    ].sort(),
  }));
  let repeatKey =
    !manual &&
    !changes.some((c) => c.belowCountFloor) &&
    repeatChanges.every(
      ({ codes, criticalFields }) =>
        codes.every((code) => autoAcceptCodes.has(code)) && !criticalFields.length,
    )
      ? createHash('sha256')
          .update(stableJson([repeatCode, candidate.providerId, applicableScope, repeatChanges]))
          .digest('hex')
      : null;
  if (repeatKey !== null && applicableScope !== 'upcoming')
    for (const source of sources) {
      if (
        changes.some((c) => c.sourceId === source.sourceId && 'count-drop-review' in c.diff) &&
        !(await clearsHistoricalCountFloor(input.history, candidate.providerId, source, startedAt))
      ) {
        repeatKey = null;
        break;
      }
    }
  const repeatSource = changes[0]!.sourceId;
  const repeated =
    !approval &&
    repeatKey !== null &&
    prior?.result.disposition === 'quarantined' &&
    Date.parse(startedAt) - Date.parse(prior.finishedAt) < baselineReviewWindowMs &&
    prior.result.reasons.some((d) => d.code === 'baseline-review') &&
    prior.result.sources.some(
      (s) =>
        s.sourceId === repeatSource &&
        s.diagnostics.some((d) => d.code === repeatCode && d.message === repeatKey),
    );
  if (manual || repeated) {
    for (const source of accepted.sources.filter((s) =>
      changes.some((c) => c.sourceId === s.sourceId),
    )) {
      if (
        manual &&
        changes.some((c) => c.sourceId === source.sourceId && 'count-drop-review' in c.diff)
      )
        input.onManualCountAcceptance(source.sourceId);
      source.diagnostics.push({
        code: manual ? 'baseline-review-manually-accepted' : autoAccepted,
        message: manual ? approval.note : 'Drift matched the previous complete collection',
        evidence: [],
      });
    }
    return accepted;
  }
  // Store the streak key in source diagnostics, not the provider reasons consumed by incidents.
  return ProviderResultSchema.parse({
    ...candidate,
    disposition: 'quarantined',
    health: 'degraded',
    acceptedPartitions: [],
    sources: candidate.sources.map((s) =>
      repeatKey !== null && s.sourceId === repeatSource
        ? {
            ...s,
            diagnostics: [...s.diagnostics, { code: repeatCode, message: repeatKey, evidence: [] }],
          }
        : s,
    ),
    reasons: [
      { code: 'baseline-review', message: fingerprint, evidence: [] },
      ...[...new Set(changes.flatMap((c) => Object.keys(c.diff)))]
        .sort()
        .map((code) => ({ code, message: code, evidence: [] })),
    ],
  });
}
