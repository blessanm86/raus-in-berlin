import type {
  CollectionScope,
  Diagnostic,
  EvidenceRef,
  LocationId,
  SourceDefinition,
  SourceOccurrence,
  SourceOutcome,
} from '@raus-in-berlin/events';
import { requiredFieldLosses, optionalFieldLosses } from './critical-fields.js';

const berlinDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Berlin',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function presence(records: readonly SourceOccurrence[]) {
  return {
    description: records.filter((o) => o.facts.description !== null).length,
    location: records.filter((o) => o.facts.locationIds.length > 0).length,
    lifecycle: records.filter((o) => o.facts.lifecycle !== 'unknown').length,
    availability: records.filter((o) => o.facts.availability !== 'unknown').length,
    showTime: records.filter((o) => o.facts.schedule.show?.localTime != null).length,
    show: records.filter((o) => o.facts.schedule.show !== null).length,
  };
}

/** Pure gate used by both the legacy crawler and the staged generated graph. */
export function coverageGate(input: {
  source: SourceDefinition;
  scope: CollectionScope;
  referenceTime: number;
  observations: ReadonlyMap<string, SourceOccurrence>;
  locations: ReadonlySet<string>;
  listedRooms?: ReadonlyMap<LocationId, EvidenceRef>;
  unprovenScope: 'scope-unproven' | 'termination-proof-required' | null;
  emptyProven: boolean;
  previous?: SourceOutcome | null;
  fieldTiers?: boolean;
}): (Pick<Diagnostic, 'code' | 'evidence'> & { warning?: true })[] {
  const {
    source,
    scope,
    referenceTime,
    observations,
    locations,
    listedRooms,
    unprovenScope,
    emptyProven,
    previous,
    fieldTiers,
  } = input;
  const records = [...observations.values()];
  const diagnostics: (Pick<Diagnostic, 'code' | 'evidence'> & { warning?: true })[] = [];
  if (unprovenScope) diagnostics.push({ code: unprovenScope, evidence: [] });
  if (!records.length && !emptyProven)
    diagnostics.push({ code: 'unexplained-empty', evidence: [] });
  if (!unprovenScope) {
    // Coverage can include a room with no listings; assignments must substantiate positive claims.
    const assigned = new Set(records.flatMap((row) => row.facts.locationIds));
    const missingListedRooms = [...(listedRooms ?? [])].filter(([id]) => !assigned.has(id));
    const today = berlinDate.format(referenceTime);
    const current = records.filter(({ facts: { schedule } }) => {
      const day = schedule.show?.localDate ?? schedule.doors?.localDate;
      return !day || day >= today;
    });
    if (
      source.servedLocationIds.some((id) => !locations.has(id)) ||
      missingListedRooms.length ||
      (current.length > 0 && current.every((row) => !row.facts.locationIds.length))
    )
      diagnostics.push({
        code: 'required-room-missing',
        evidence: [...new Set(missingListedRooms.map(([, evidence]) => evidence))],
      });
  }
  if (!previous) return diagnostics;
  const oldScope = previous.requestedScope;
  if (
    previous.sourceId !== source.id ||
    previous.adapterVersion !== source.adapterVersion ||
    previous.status !== 'success' ||
    oldScope.kind !== scope.kind ||
    (oldScope.kind === 'date-bounded' &&
      scope.kind === 'date-bounded' &&
      (oldScope.from !== scope.from || oldScope.to !== scope.to))
  ) {
    diagnostics.push({ code: 'baseline-scope-mismatch', evidence: [] });
    return diagnostics;
  }
  for (const before of previous.observations) {
    const after = observations.get(before.identity.occurrenceKey);
    if (!after) continue;
    const optional = optionalFieldLosses(before, after);
    if (requiredFieldLosses(before, after).length || (!fieldTiers && optional.length))
      diagnostics.push({ code: 'critical-field-loss-review', evidence: after.evidence });
    else if (optional.length)
      diagnostics.push({ code: 'optional-field-loss', evidence: after.evidence, warning: true });
  }
  if (previous.observations.length >= 10) {
    if (records.length < previous.observations.length * 0.7)
      diagnostics.push({ code: 'count-drop-review', evidence: [] });
    const before = presence(previous.observations),
      after = presence(records);
    for (const key of Object.keys(before) as (keyof typeof before)[]) {
      if (
        records.length &&
        before[key] / previous.observations.length - after[key] / records.length > 0.3
      ) {
        diagnostics.push({
          code: `field-regression-${key}`,
          evidence: [],
          ...(fieldTiers && key !== 'show' && key !== 'location' ? { warning: true } : {}),
        });
      }
    }
  }
  return diagnostics;
}
