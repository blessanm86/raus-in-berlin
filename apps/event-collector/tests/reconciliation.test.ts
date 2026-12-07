import { describe, expect, it } from 'vitest';
import { MasterSchema, summarizeRun } from '../src/storage/master.js';
import { emptyIdentityState, type IdentityOverride } from '../src/events/identity.js';
import { emptyLifecycleState } from '../src/events/lifecycle-state.js';
import { proposeReconciliation } from '../src/events/reconcile.js';
import {
  CollectionReportSchema,
  CollectionScopeSchema,
  RunIdSchema,
  type EventFacts,
  type SourceOccurrence,
  type CollectionReport,
} from '@raus-in-berlin/events';
import { domain, report as initialReport } from './fixtures/storage-domain.js';
function master() {
  return MasterSchema.parse({
    ...structuredClone(domain),
    identity: emptyIdentityState(),
    lifecycle: emptyLifecycleState(),
    revision: 1,
    registry: initialReport.registry,
    runs: [summarizeRun(initialReport)],
  });
}
function run(
  number: number,
  facts?: Partial<EventFacts>,
  options: { empty?: boolean; fail?: boolean; partial?: boolean; dateBounded?: boolean } = {},
): CollectionReport {
  const report = CollectionReportSchema.parse(structuredClone(initialReport));
  const runId = RunIdSchema.parse(`run:next-${number}`);
  const start = `2026-10-${String(18 + number).padStart(2, '0')}T18:00:00Z`;
  const finish = `2026-10-${String(18 + number).padStart(2, '0')}T19:00:00Z`;
  const result = report.results[0]!;
  const source = result.sources[0]!;
  Object.assign(report, { runId, startedAt: start, finishedAt: finish });
  Object.assign(result, { runId, startedAt: start, finishedAt: finish });
  Object.assign(source, { runId, startedAt: start, finishedAt: finish });
  for (const ref of [
    ...source.scopeEvidence,
    ...source.partitions.flatMap((p: { terminationEvidence: unknown[] }) => p.terminationEvidence),
  ])
    (ref as { runId: string }).runId = runId;
  const observation = source.observations[0]!;
  observation.evidence.forEach((e: { runId: string }) => {
    e.runId = runId;
  });
  Object.assign(observation.facts, facts ?? {});
  observation.firstSeenAt = domain.sourceOccurrences[0].firstSeenAt;
  observation.lastSeenAt = finish;
  observation.lastConfirmedAt = finish;
  observation.lastConfirmedRunId = runId;
  if (observation.facts.notices)
    for (const notice of observation.facts.notices) notice.evidence = observation.evidence;
  if (options.dateBounded) {
    const scope = CollectionScopeSchema.parse({
      kind: 'date-bounded',
      from: '2026-11-01',
      to: '2026-11-30',
    });
    result.requestedScope = scope;
    source.requestedScope = scope;
    source.partitions[0]!.scope = scope;
  }
  if (options.empty) {
    source.observations = [];
    source.partitions[0]!.recordCount = 0;
    source.partitions[0]!.termination = 'explicit-empty';
    source.partitions[0]!.emptyEvidence = source.scopeEvidence;
  }
  if (options.fail || options.partial) {
    result.disposition = 'quarantined';
    result.health = 'degraded';
    result.acceptedPartitions = [];
    result.reasons = [{ code: 'source-failed', message: 'Source failed', evidence: [] }];
    source.status = options.partial ? 'partial' : 'failed';
    source.scopeComplete = false;
    source.scopeEvidence = [];
    source.diagnostics = result.reasons;
    source.partitions[0]!.complete = false;
    source.partitions[0]!.termination = options.partial ? 'request-cap' : 'failed';
  }
  return CollectionReportSchema.parse(report);
}
const propose = (
  previous: ReturnType<typeof master>,
  report: CollectionReport,
  extra: Partial<Parameters<typeof proposeReconciliation>[0]> = {},
) => proposeReconciliation({ master: previous, report, ...extra });
describe('accepted lifecycle, history and failure proposals', () => {
  it('separates failed attempts from confirmation and never promotes failed/partial candidate facts', () => {
    for (const options of [{ fail: true }, { partial: true }]) {
      const previous = master();
      const proposal = propose(
        previous,
        run(1, { title: 'bad extraction', lifecycle: 'cancelled' }, options),
      );
      expect(proposal.master.sourceOccurrences).toEqual(previous.sourceOccurrences);
      expect(proposal.master.occurrences[0]?.facts).toEqual(previous.occurrences[0]?.facts);
      expect(proposal.master.occurrences[0]?.freshness).toMatchObject({
        state: 'stale',
        lastConfirmedAt: previous.sourceOccurrences[0]!.lastConfirmedAt,
        lastAttemptAt: '2026-10-19T19:00:00Z',
      });
      expect(proposal.master.lifecycle.observations[0]).toMatchObject({
        health: 'stale',
        missingSince: null,
        lastCheckedAt: null,
      });
      expect(proposal.master.revisions).toEqual([]);
      expect(previous).toEqual(master());
    }
  });
  it('only accepted complete room/date coverage establishes absence, preserves last-seen/confirmation, and reappearance clears missing', () => {
    const previous = master();
    const absent = propose(previous, run(1, undefined, { empty: true })).master;
    expect(absent.occurrences[0]?.freshness.state).toBe('missing');
    expect(absent.sourceOccurrences).toEqual(previous.sourceOccurrences);
    expect(absent.lifecycle.observations[0]).toMatchObject({
      missingSince: '2026-10-19T19:00:00Z',
      lastCheckedAt: '2026-10-19T19:00:00Z',
    });
    expect(absent.occurrences[0]?.facts.lifecycle).toBe('unknown');
    const repeated = propose(absent, run(2, undefined, { empty: true })).master;
    expect(repeated.lifecycle.observations[0]?.missingSince).toBe('2026-10-19T19:00:00Z');
    const returned = propose(repeated, run(3)).master;
    expect(returned.lifecycle.observations[0]).toMatchObject({
      health: 'current',
      missingSince: null,
    });
    expect(returned.sourceOccurrences[0]?.lastConfirmedAt).toBe('2026-10-21T19:00:00Z');
    const outside = propose(previous, run(1, undefined, { empty: true, dateBounded: true })).master;
    expect(outside.occurrences[0]?.freshness.state).not.toBe('missing');
    expect(outside.lifecycle.observations[0]?.lastCheckedAt).toBeNull();
  });
  it('records exact changed fields with current source provenance and avoids semantic revision churn on repeat', () => {
    const previous = master();
    const updated = propose(
      previous,
      run(1, { title: 'Corrected programme', lifecycle: 'cancelled', availability: 'sold_out' }),
    ).master;
    expect(updated.occurrences[0]?.revision).toBe(2);
    expect(updated.revisions[0]?.changes.map((c) => c.field)).toEqual([
      'title',
      'lifecycle',
      'availability',
      'classification',
    ]);
    expect(
      updated.revisions[0]?.changes.every((c) => c.evidence.every((e) => e.runId === 'run:next-1')),
    ).toBe(true);
    expect(
      updated.occurrences[0]?.provenance.find((p) => p.field === 'lifecycle')?.evidence[0]?.runId,
    ).toBe('run:next-1');
    const repeat = propose(
      updated,
      run(2, { title: 'Corrected programme', lifecycle: 'cancelled', availability: 'sold_out' }),
    ).master;
    expect(repeat.revisions).toEqual(updated.revisions);
    expect(repeat.occurrences[0]?.updatedAt).toBe(updated.occurrences[0]?.updatedAt);
    expect(repeat.occurrences[0]?.revision).toBe(2);
  });
  it('keeps show, doors and end distinct and retains relocation/reschedule notices with previous values', () => {
    const schedule = structuredClone(domain.sourceOccurrences[0].facts.schedule);
    schedule.show.localDate = '2026-11-02';
    schedule.doors = { ...schedule.show, rawText: 'doors', interpretation: 'Explicit doors' };
    schedule.end = { ...schedule.show, rawText: 'end', interpretation: 'Explicit end' };
    const notices = [
      {
        kind: 'relocation',
        text: 'Moved to studio',
        priorSchedule: domain.sourceOccurrences[0].facts.schedule,
        priorLocationIds: domain.sourceOccurrences[0].facts.locationIds,
        replacementOccurrenceId: null,
        evidence: domain.sourceOccurrences[0].evidence,
      },
    ];
    const changed = propose(
      master(),
      run(1, {
        schedule,
        locationIds: ['location:studio'] as never,
        lifecycle: 'rescheduled',
        notices,
      } as never),
    ).master;
    expect(changed.occurrences[0]?.facts.schedule).toEqual(schedule);
    expect(changed.occurrences[0]?.facts.notices[0]?.priorSchedule?.show?.localDate).toBe(
      '2026-10-25',
    );
    expect(changed.occurrences[0]?.facts.locationIds).toEqual(['location:studio']);
    const noTime = propose(changed, run(2)).master;
    expect(noTime.occurrences[0]?.facts.schedule.doors).not.toBeNull();
    expect(
      noTime.occurrences[0]?.provenance
        .find((p) => p.field === 'schedule')
        ?.evidence.some((e) => e.runId === 'run:next-1'),
    ).toBe(true);
  });
  it('requires affirmative later adapter policy evidence to recover cancellation', () => {
    const cancelled = propose(master(), run(1, { lifecycle: 'cancelled' })).master;
    const scheduled = run(2, { lifecycle: 'scheduled' });
    const guarded = propose(cancelled, scheduled);
    expect(guarded.master.occurrences[0]?.facts.lifecycle).toBe('cancelled');
    expect(guarded.diagnostics).toContainEqual({
      canonicalId: 'event:stable-42',
      code: 'lifecycle-recovery-review',
    });
    const observation = scheduled.results[0]!.sources[0]!.observations[0]!;
    const recovered = propose(cancelled, scheduled, {
      policy: {
        lifecycleRecovery: [
          {
            observationId: observation.id,
            adapterVersion: '1',
            ruleVersion: 'explicit-uncancelled-v1',
            evidence: observation.evidence,
          },
        ],
      },
    });
    expect(recovered.master.occurrences[0]?.facts.lifecycle).toBe('scheduled');
    expect(() =>
      propose(cancelled, scheduled, {
        policy: {
          lifecycleRecovery: [
            {
              observationId: observation.id,
              adapterVersion: 'wrong',
              ruleVersion: 'v1',
              evidence: observation.evidence,
            },
          ],
        },
      }),
    ).toThrow('adapter evidence');
  });
  it('retains dated and undated notice-only records without inventing a show time/date', () => {
    const notice = {
      kind: 'postponement',
      text: 'New date pending',
      priorSchedule: null,
      priorLocationIds: [],
      replacementOccurrenceId: null,
      evidence: domain.sourceOccurrences[0].evidence,
    };
    const notices = run(1, {
      kind: 'notice',
      schedule: { show: null, doors: null, end: null, rawDateText: 'Date pending' },
      lifecycle: 'postponed',
      notices: [notice],
    } as never);
    const result = propose(master(), notices).master;
    expect(result.occurrences[0]?.facts.kind).toBe('notice');
    expect(result.occurrences[0]?.facts.schedule.show).toBeNull();
    expect(result.occurrences[0]?.facts.notices).toHaveLength(1);
  });
  it('archives existing nontrivial merge history unchanged and restores it on a later reviewed split', () => {
    const seed = master();
    const other = structuredClone(seed.sourceOccurrences[0]!);
    other.id = 'observation:other' as never;
    other.identity.occurrenceKey = 'performance-77';
    other.identity.nativePerformanceId = '77';
    other.identity.aliases = [];
    other.facts.title = 'Other performance';
    other.facts.schedule.show!.localDate = '2026-10-26';
    const linkNotice = {
      kind: 'reschedule' as const,
      text: 'Replacement link retained',
      priorSchedule: null,
      priorLocationIds: [],
      replacementOccurrenceId: 'event:other' as never,
      evidence: seed.sourceOccurrences[0]!.evidence,
    };
    seed.sourceOccurrences[0]!.facts.notices = [linkNotice];
    seed.occurrences[0]!.facts.notices = [linkNotice];
    seed.occurrences[0]!.provenance.push({ field: 'notices', evidence: linkNotice.evidence });
    seed.sourceOccurrences.push(other);
    const canonical = structuredClone(seed.occurrences[0]!);
    canonical.id = 'event:other' as never;
    canonical.sourceOccurrenceIds = [other.id];
    canonical.facts = other.facts;
    canonical.provenance = canonical.provenance.map((p) => ({ ...p, evidence: other.evidence }));
    seed.occurrences.push(canonical);
    function both(number: number) {
      const report = run(number, { title: 'Corrected first' });
      const second = structuredClone(other);
      const source = report.results[0]!.sources[0]!;
      source.observations[0]!.facts.notices = [
        { ...linkNotice, evidence: source.observations[0]!.evidence },
      ];
      second.evidence = source.observations[0]!.evidence;
      second.facts.title = 'Corrected second';
      source.observations.push(second);
      source.partitions[0]!.recordCount = 2;
      return CollectionReportSchema.parse(report);
    }
    const revised = propose(seed, both(1)).master;
    expect(revised.occurrences.map((o) => o.revision)).toEqual([2, 2]);
    const retiredBefore = structuredClone(revised.occurrences[1]!);
    const retiredHistory = structuredClone(
      revised.revisions.filter((r) => r.occurrenceId === retiredBefore.id),
    );
    const merge: IdentityOverride = {
      id: 'reviewed-link',
      version: 1,
      reason: 'Reviewed duplicate performance',
      reviewedAt: '2026-10-20T18:00:00Z',
      evidence: retiredBefore.provenance[0]!.evidence,
      kind: 'merge',
      canonicalIds: ['event:stable-42', 'event:other'] as never,
      target: 'event:stable-42' as never,
    };
    const merged = propose(revised, both(2), { identity: { overrides: [merge] } }).master;
    expect(merged.occurrences).toHaveLength(1);
    expect(merged.occurrences[0]?.aliases).toContain('event:other');
    expect(merged.occurrences[0]?.facts.notices[0]?.replacementOccurrenceId).toBe('event:other');
    expect(merged.sourceOccurrences[0]?.facts.notices[0]?.replacementOccurrenceId).toBe(
      'event:other',
    );
    expect(
      merged.revisions
        .filter((r) => r.runId === 'run:next-2')
        .every((r) => r.changes.every((c) => c.field !== 'notices')),
    ).toBe(true);
    expect(merged.lifecycle.archive[0]?.occurrence).toEqual(retiredBefore);
    expect(merged.lifecycle.archive[0]?.revisions).toEqual(retiredHistory);
    expect(MasterSchema.parse(JSON.parse(JSON.stringify(merged)))).toEqual(merged);
    const split: IdentityOverride = {
      id: merge.id,
      version: 2,
      reason: merge.reason,
      reviewedAt: merge.reviewedAt,
      evidence: merge.evidence,
      kind: 'split',
      observationIds: [other.id],
      target: 'event:other' as never,
    };
    const restored = propose(merged, both(3), { identity: { overrides: [split] } }).master;
    expect(restored.lifecycle.archive).toEqual([]);
    expect(restored.occurrences).toHaveLength(2);
    expect(restored.revisions.filter((r) => r.occurrenceId === retiredBefore.id)).toEqual(
      retiredHistory,
    );
    expect(restored.occurrences.find((o) => o.id === retiredBefore.id)?.revision).toBe(2);
    expect(restored.occurrences[0]?.aliases).not.toContain('event:other');
  });
  it('keeps cancellation and failed source records when another provider positively confirms a linked occurrence', () => {
    const seed = master();
    const otherObservation = structuredClone(seed.sourceOccurrences[0]!);
    const venue = structuredClone(seed.venues[0]!);
    venue.id = 'venue:other' as never;
    venue.aliases = [];
    venue.locationIds = ['location:other'] as never;
    const location = structuredClone(seed.locations[0]!);
    location.id = 'location:other' as never;
    location.aliases = [];
    location.venueId = venue.id;
    seed.venues.push(venue);
    seed.locations.push(location);
    seed.registry.venues.push(venue);
    seed.registry.locations.push(location);
    const definition = structuredClone(seed.registry.sources[0]!);
    definition.id = 'source:other' as never;
    definition.servedVenueIds = [venue.id];
    definition.servedLocationIds = [location.id];
    seed.registry.sources.push(definition);
    const provider = structuredClone(seed.registry.providers[0]!);
    provider.id = 'provider:other' as never;
    provider.venueId = venue.id;
    provider.sourceIds = [definition.id];
    provider.locationIds = [location.id];
    seed.registry.providers.push(provider);
    otherObservation.id = 'observation:other' as never;
    otherObservation.identity.sourceId = definition.id;
    otherObservation.facts.locationIds = [location.id];
    otherObservation.facts.lifecycle = 'cancelled';
    otherObservation.evidence.forEach((e) => {
      e.sourceId = definition.id;
    });
    seed.sourceOccurrences.push(otherObservation);
    seed.occurrences[0]!.sourceOccurrenceIds.push(otherObservation.id);
    seed.occurrences[0]!.facts.lifecycle = 'cancelled';
    seed.occurrences[0]!.provenance.push({
      field: 'lifecycle',
      evidence: otherObservation.evidence,
    });
    const historical = seed.runs[0]!;
    historical.registry = seed.registry;
    const historyResult = structuredClone(historical.results[0]!);
    historyResult.providerId = provider.id;
    historyResult.sources[0]!.sourceId = definition.id;
    historyResult.sources[0]!.partitions[0]!.locationIds = [location.id];
    historyResult.acceptedPartitions[0]!.sourceId = definition.id;
    historyResult.sources[0]!.scopeEvidence.forEach((e) => {
      e.sourceId = definition.id;
    });
    historyResult.sources[0]!.partitions[0]!.terminationEvidence.forEach((e) => {
      e.sourceId = definition.id;
    });
    historical.results.push(historyResult);
    const report = run(1, { lifecycle: 'scheduled' });
    report.registry = seed.registry;
    const failed = structuredClone(report.results[0]!);
    failed.providerId = provider.id;
    failed.disposition = 'quarantined';
    failed.health = 'degraded';
    failed.acceptedPartitions = [];
    failed.reasons = [{ code: 'outage', message: 'Outage', evidence: [] }];
    const failedSource = failed.sources[0]!;
    failedSource.sourceId = definition.id;
    failedSource.status = 'failed';
    failedSource.scopeComplete = false;
    failedSource.scopeEvidence = [];
    failedSource.diagnostics = failed.reasons;
    failedSource.observations = [];
    failedSource.partitions = [];
    report.results.push(failed);
    const proposal = propose(MasterSchema.parse(seed), CollectionReportSchema.parse(report));
    expect(proposal.master.sourceOccurrences.find((o) => o.id === otherObservation.id)).toEqual(
      otherObservation,
    );
    expect(proposal.master.occurrences[0]?.facts.lifecycle).toBe('cancelled');
    expect(proposal.master.occurrences[0]?.freshness.state).toBe('current');
    expect(proposal.master.occurrences[0]?.freshness.warnings).toContain('source-stale');
  });
  it('does not revise unchanged notice semantics merely because capture evidence advances', () => {
    const notice = {
      kind: 'cancellation',
      text: 'Cancelled',
      priorSchedule: null,
      priorLocationIds: [],
      replacementOccurrenceId: null,
      evidence: domain.sourceOccurrences[0].evidence,
    };
    const first = propose(
      master(),
      run(1, { lifecycle: 'cancelled', notices: [notice] } as never),
    ).master;
    const repeated = propose(
      first,
      run(2, { lifecycle: 'cancelled', notices: [notice] } as never),
    ).master;
    expect(repeated.revisions).toEqual(first.revisions);
    expect(repeated.occurrences[0]?.facts.notices).toEqual(first.occurrences[0]?.facts.notices);
  });
  it('invalidates classification on changed textual inputs but preserves it for status-only updates', () => {
    const previous = master();
    const status = propose(previous, run(1, { lifecycle: 'cancelled' })).master;
    expect(status.occurrences[0]?.classification).toEqual(previous.occurrences[0]?.classification);
    const text = propose(previous, run(1, { description: 'New classification context' })).master;
    expect(text.occurrences[0]?.classification).toBeNull();
    expect(text.revisions[0]?.changes.map((c) => c.field)).toContain('classification');
  });
  it('preserves a known show time when later accepted extraction only repeats its date', () => {
    const schedule = structuredClone(domain.sourceOccurrences[0].facts.schedule);
    Object.assign(schedule.show, {
      localTime: '20:00',
      resolution: 'resolved',
      instant: '2026-10-25T19:00:00Z',
      offset: '+01:00',
    });
    const known = propose(master(), run(1, { schedule })).master;
    const laterDateOnly = propose(known, run(2)).master;
    expect(laterDateOnly.occurrences[0]?.facts.schedule.show?.localTime).toBe('20:00');
    expect(
      laterDateOnly.occurrences[0]?.provenance
        .find((p) => p.field === 'schedule')
        ?.evidence.some((e) => e.runId === 'run:next-1'),
    ).toBe(true);
  });
  it('confirms a continuous occurrence whose last day is the bounded scope start', () => {
    const schedule = structuredClone(master().sourceOccurrences[0]!.facts.schedule);
    schedule.end = { ...schedule.show!, localDate: '2026-11-01' };
    const proposal = propose(master(), run(1, { schedule }, { dateBounded: true }));
    expect(proposal.retainedCandidates).toEqual([]);
    expect(proposal.master.sourceOccurrences[0]?.lastConfirmedRunId).toBe('run:next-1');
    expect(proposal.master.sourceOccurrences[0]?.facts.schedule).toMatchObject({
      show: { localDate: '2026-10-25' },
      end: { localDate: '2026-11-01' },
    });
  });
  it('returns date-bounded out-of-partition candidates without confirming them or inferring absence', () => {
    const report = run(1, undefined, { dateBounded: true });
    report.results[0]!.sources[0]!.observations[0]!.facts.locationIds = [];
    const proposal = propose(master(), report);
    expect(proposal.retainedCandidates).toHaveLength(1);
    expect(proposal.retainedCandidates[0]?.reason).toBe('outside-proven-coverage');
    // A known identity with unproven location is withheld and stale, never counted as established absence.
    expect(proposal.master.sourceOccurrences).toEqual(master().sourceOccurrences);
    expect(proposal.master.occurrences[0]?.freshness.state).toBe('stale');
    expect(proposal.master.lifecycle.observations[0]?.missingSince).toBeNull();
  });
  it('rejects repeated/backward runs and requires explicit lifecycle state on older snapshots', () => {
    const previous = master();
    expect(() => propose(previous, CollectionReportSchema.parse(initialReport))).toThrow(
      'already committed',
    );
    const { lifecycle: _state, ...old } = previous;
    expect(() => MasterSchema.parse(old)).toThrow('explicit migration needed');
    expect(
      MasterSchema.safeParse({
        ...previous,
        lifecycle: {
          ...emptyLifecycleState(),
          observations: [
            {
              observationId: 'observation:unknown',
              health: 'missing',
              missingSince: null,
              lastCheckedAt: null,
              lastAttemptAt: null,
            },
          ],
        },
      }).success,
    ).toBe(false);
  });
});

it('separates accepted positive all-published ingestion from location-based absence proof', () => {
  const incoming = run(1);
  incoming.results[0]!.sources[0]!.observations[0]!.facts.locationIds = [];
  const first = propose(master(), incoming);
  expect(first.master.sourceOccurrences[0]!.facts.locationIds).toEqual([]);
  expect(first.retainedCandidates).toEqual([]);
  const absent = propose(first.master, run(2, undefined, { empty: true }));
  expect(absent.master.occurrences[0]!.freshness.state).not.toBe('missing');
  expect(absent.master.sourceOccurrences[0]!.facts.locationIds).toEqual([]);
  const failed = propose(master(), run(1, { locationIds: [] }, { fail: true }));
  expect(failed.master.sourceOccurrences[0]!.facts.locationIds).toEqual(
    master().sourceOccurrences[0]!.facts.locationIds,
  );
  const bounded = propose(master(), run(1, { locationIds: [] }, { dateBounded: true }));
  expect(bounded.retainedCandidates).toHaveLength(1);
  expect(bounded.master.sourceOccurrences[0]!.facts.locationIds).toEqual(
    master().sourceOccurrences[0]!.facts.locationIds,
  );
});

it('cannot borrow positive-ingestion authority from a different shared-source provider outcome', () => {
  const previous = master();
  const venue = structuredClone(previous.venues[0]!);
  venue.id = 'venue:shared-other' as typeof venue.id;
  venue.aliases = [];
  venue.locationIds = [];
  previous.venues.push(venue);
  previous.registry.venues.push(venue);
  previous.registry.sources[0]!.servedVenueIds.push(venue.id);
  const definition = structuredClone(previous.registry.providers[0]!);
  definition.id = 'provider:shared-other' as typeof definition.id;
  definition.venueId = venue.id;
  definition.locationIds = [];
  definition.acceptanceUnit = 'independent-partitions';
  previous.registry.providers.push(definition);
  const report = run(1);
  report.registry = structuredClone(previous.registry);
  const other = structuredClone(report.results[0]!);
  other.providerId = definition.id;
  const candidate = other.sources[0]!.observations[0]!;
  candidate.id = 'observation:unproven-other' as typeof candidate.id;
  candidate.identity.nativePerformanceId = 'unproven-other';
  candidate.identity.occurrenceKey = 'unproven-other';
  candidate.identity.aliases = [];
  candidate.facts.locationIds = [];
  other.sources[0]!.partitions[0]!.locationIds = [];
  report.results.push(other);
  const checked = CollectionReportSchema.parse(report);
  const proposal = propose(previous, checked);
  expect(proposal.retainedCandidates.map((c) => c.observation.id)).toContain(candidate.id);
  expect(proposal.master.sourceOccurrences.some((o) => o.id === candidate.id)).toBe(false);
});

it.each([{ locationIds: [] }, { locationIds: ['location:offsite'] }])(
  'ingests affirmative upcoming facts with location $locationIds without extending absence authority',
  ({ locationIds }) => {
    const seed = master();
    const offsite = {
      ...structuredClone(seed.locations[0]!),
      id: 'location:offsite' as (typeof seed.locations)[0]['id'],
      aliases: [],
      venueId: null,
    };
    seed.locations.push(offsite);
    seed.registry.locations.push(offsite);
    seed.registry.sources[0]!.servedLocationIds.push(offsite.id);
    const report = run(1);
    report.registry = structuredClone(seed.registry);
    report.results[0]!.sources[0]!.observations[0]!.facts.locationIds =
      locationIds as EventFacts['locationIds'];
    const scope = CollectionScopeSchema.parse({
      kind: 'date-bounded',
      from: '2026-10-25',
      to: '2026-10-25',
    });
    const provider = report.results[0]!,
      source = provider.sources[0]!;
    provider.requestedScope = scope;
    source.requestedScope = scope;
    source.partitions[0]!.scope = scope;
    const first = propose(seed, report);
    expect(first.retainedCandidates).toEqual([]);
    expect(first.master.sourceOccurrences[0]!.facts.locationIds).toEqual(locationIds);
    expect(first.master.sourceOccurrences[0]!.lastConfirmedRunId).toBe(report.runId);
    {
      const empty = run(2, undefined, { empty: true });
      empty.registry = structuredClone(seed.registry);
      empty.results[0]!.requestedScope = scope;
      empty.results[0]!.sources[0]!.requestedScope = scope;
      empty.results[0]!.sources[0]!.partitions[0]!.scope = scope;
      const omitted = propose(first.master, empty);
      expect(omitted.master.occurrences[0]!.freshness.state).not.toBe('missing');
    }
  },
);
it('retains out-of-date and undated positive candidates under bounded collection', () => {
  for (const from of ['2026-10-26', '2026-10-24']) {
    const report = run(1, { locationIds: [] });
    const scope = CollectionScopeSchema.parse({ kind: 'date-bounded', from, to: null });
    const provider = report.results[0]!,
      source = provider.sources[0]!;
    provider.requestedScope = scope;
    source.requestedScope = scope;
    source.partitions[0]!.scope = scope;
    if (from === '2026-10-24') {
      source.observations[0]!.facts.kind = 'notice';
      source.observations[0]!.facts.notices = [
        {
          kind: 'other',
          text: 'Date to be announced',
          priorSchedule: null,
          priorLocationIds: [],
          replacementOccurrenceId: null,
          evidence: source.observations[0]!.evidence,
        },
      ];
      source.observations[0]!.facts.schedule.show = null;
      source.observations[0]!.facts.schedule.doors = null;
    }
    const result = propose(master(), report);
    expect(result.retainedCandidates).toHaveLength(1);
    expect(result.master.sourceOccurrences).toEqual(master().sourceOccurrences);
  }
});
