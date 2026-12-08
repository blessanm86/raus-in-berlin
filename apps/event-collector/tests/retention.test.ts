import { describe, expect, it } from 'vitest';
import { CollectionReportSchema, EventTimeSchema } from '@raus-in-berlin/events';
import { proposeReconciliation } from '../src/events/reconcile.js';
import { emptyIdentityState } from '../src/events/identity.js';
import { LifecycleStateSchema, emptyLifecycleState } from '../src/events/lifecycle-state.js';
import {
  MasterSchema,
  masterFileJson,
  stableJson,
  summarizeRun,
  type Master,
} from '../src/storage/master.js';
import { berlinRetentionDate, isFinishedEvent, pruneMaster } from '../src/storage/retention.js';
import { domain, report } from './fixtures/storage-domain.js';

const dateOnly = (date: string) =>
  EventTimeSchema.parse({
    localDate: date,
    localTime: null,
    timezone: 'Europe/Berlin',
    resolution: 'date_only',
    instant: null,
    offset: null,
    rawText: date,
    interpretation: 'Synthetic date-only programme',
  });
const base = () =>
  MasterSchema.parse({
    ...structuredClone(domain),
    identity: emptyIdentityState(),
    lifecycle: emptyLifecycleState(),
    revision: 1,
    registry: structuredClone(report.registry),
    runs: [summarizeRun(report)],
  });
function addEvent(master: Master, id: string, date: string | null) {
  const original = base();
  const observation = structuredClone(original.sourceOccurrences[0]!);
  const occurrence = structuredClone(original.occurrences[0]!);
  // Parse the independently specified fixture IDs rather than casting runtime data.
  const changed = MasterSchema.parse({
    ...original,
    sourceOccurrences: [
      {
        ...observation,
        id: `observation:${id}`,
        identity: {
          ...observation.identity,
          nativePerformanceId: id,
          occurrenceKey: id,
          aliases: [],
        },
      },
    ],
    occurrences: [
      { ...occurrence, id: `event:${id}`, aliases: [], sourceOccurrenceIds: [`observation:${id}`] },
    ],
  });
  const source = changed.sourceOccurrences[0]!;
  const canonical = changed.occurrences[0]!;
  const facts = {
    ...source.facts,
    schedule: {
      ...source.facts.schedule,
      show: date === null ? null : dateOnly(date),
      doors: null,
      end: null,
    },
  };
  if (date === null) {
    facts.kind = 'notice';
    facts.notices = [
      {
        kind: 'postponement',
        text: 'New date to be announced',
        priorSchedule: null,
        priorLocationIds: [],
        replacementOccurrenceId: null,
        evidence: source.evidence,
      },
    ];
  }
  source.facts = structuredClone(facts);
  canonical.facts = structuredClone(facts);
  if (date === null) canonical.provenance.push({ field: 'notices', evidence: source.evidence });
  master.sourceOccurrences.push(source);
  master.occurrences.push(canonical);
  return { source, canonical };
}
const emptyEvents = () => {
  const master = base();
  master.occurrences = [];
  master.sourceOccurrences = [];
  return master;
};

describe('upcoming production retention', () => {
  it('removes finished identities and their source health, while preserving today, future and unknown dates', () => {
    const master = emptyEvents();
    addEvent(master, 'past', '2026-11-18');
    addEvent(master, 'today', '2026-11-19');
    addEvent(master, 'future', '2028-05-01');
    addEvent(master, 'undated', null);
    master.lifecycle.observations.push({
      observationId: master.sourceOccurrences[0]!.id,
      health: 'unknown',
      missingSince: null,
      lastCheckedAt: null,
      lastAttemptAt: null,
    });
    const before = stableJson(master);
    const plan = pruneMaster(master, '2026-11-19T11:00:00Z');
    expect(plan.master.occurrences.map((o) => o.id)).toEqual([
      'event:today',
      'event:future',
      'event:undated',
    ]);
    expect(plan.master.sourceOccurrences.map((o) => o.id)).toEqual([
      'observation:today',
      'observation:future',
      'observation:undated',
    ]);
    expect(plan.master.lifecycle.observations).toEqual([]);
    expect(plan.summary.retainedUnknownOccurrenceIds).toEqual(['event:undated']);
    expect(plan.summary.removed.occurrenceIds).toEqual(['event:past']);
    expect(plan.master.revision).toBe(master.revision);
    expect(stableJson(master)).toBe(before);
    expect(MasterSchema.safeParse(plan.master).success).toBe(true);
  });
  it('expires date-only final days at Berlin midnight, across winter and summer offsets', () => {
    const master = emptyEvents();
    const { canonical } = addEvent(master, 'winter', '2026-11-19');
    expect(berlinRetentionDate('2026-11-19T22:59:59Z')).toBe('2026-11-19');
    expect(isFinishedEvent(canonical.facts, '2026-11-19T22:59:59Z')).toBe(false);
    expect(isFinishedEvent(canonical.facts, '2026-11-19T23:00:00Z')).toBe(true);
    canonical.facts.schedule.show = dateOnly('2026-07-19');
    expect(isFinishedEvent(canonical.facts, '2026-07-19T21:59:59Z')).toBe(false);
    expect(isFinishedEvent(canonical.facts, '2026-07-19T22:00:00Z')).toBe(true);
  });
  it('preserves ongoing multi-day and late-night events; a resolved end is the finish', () => {
    const master = emptyEvents();
    const { canonical } = addEvent(master, 'range', '2026-11-18');
    canonical.facts.schedule.end = dateOnly('2026-11-20');
    expect(isFinishedEvent(canonical.facts, '2026-11-19T11:00:00Z')).toBe(false);
    expect(isFinishedEvent(canonical.facts, '2026-11-20T23:00:00Z')).toBe(true);
    canonical.facts.schedule.end = EventTimeSchema.parse({
      localDate: '2026-11-19',
      localTime: '02:00',
      timezone: 'Europe/Berlin',
      resolution: 'resolved',
      instant: '2026-11-19T01:00:00Z',
      offset: '+01:00',
      rawText: null,
      interpretation: 'Known source-backed end',
    });
    expect(isFinishedEvent(canonical.facts, '2026-11-19T00:59:59Z')).toBe(false);
    expect(isFinishedEvent(canonical.facts, '2026-11-19T01:00:00Z')).toBe(true);
  });
  it('does not invent an instant for DST ambiguity or a finish from a show start', () => {
    const master = emptyEvents();
    const { canonical } = addEvent(master, 'dst', '2026-10-25');
    canonical.facts.schedule.end = EventTimeSchema.parse({
      localDate: '2026-10-25',
      localTime: '02:30',
      timezone: 'Europe/Berlin',
      resolution: 'ambiguous',
      instant: null,
      offset: null,
      rawText: null,
      interpretation: 'Unresolved overlap',
    });
    expect(isFinishedEvent(canonical.facts, '2026-10-25T05:00:00Z')).toBe(false);
    expect(isFinishedEvent(canonical.facts, '2026-10-25T23:00:00Z')).toBe(true);
    canonical.facts.schedule.end = dateOnly('2026-10-24');
    expect(isFinishedEvent(canonical.facts, '2026-11-19T12:00:00Z')).toBe(false);
  });
  it('retains source/canonical disagreements and reschedule dependencies instead of adjudicating them', () => {
    const master = emptyEvents();
    const old = addEvent(master, 'old', '2026-11-18');
    const rescheduled = addEvent(master, 'replacement', '2026-12-01');
    old.source.facts.schedule.show = dateOnly('2026-12-01');
    const previous = addEvent(master, 'previous', '2026-11-01');
    rescheduled.canonical.facts.notices.push({
      kind: 'reschedule',
      text: 'Replaces the original date',
      priorSchedule: null,
      priorLocationIds: [],
      replacementOccurrenceId: previous.canonical.id,
      evidence: rescheduled.source.evidence,
    });
    rescheduled.canonical.provenance.push({
      field: 'notices',
      evidence: rescheduled.source.evidence,
    });
    const plan = pruneMaster(master, '2026-11-19T12:00:00Z');
    expect(plan.master.occurrences.map((o) => o.id)).toEqual([
      'event:old',
      'event:replacement',
      'event:previous',
    ]);
    expect(plan.summary.retainedExpiredDependencyIds).toEqual(['event:old', 'event:previous']);
  });
  it('does not delete a postponed event whose old date passed but replacement date is unknown', () => {
    const master = emptyEvents();
    const { source, canonical } = addEvent(master, 'postponed', '2026-11-01');
    source.facts.lifecycle = 'postponed';
    canonical.facts.lifecycle = 'postponed';
    canonical.provenance.push({ field: 'lifecycle', evidence: source.evidence });
    const plan = pruneMaster(master, '2026-11-19T12:00:00Z');
    expect(plan.master.occurrences.map((o) => o.id)).toEqual(['event:postponed']);
    expect(plan.summary.retainedUnknownOccurrenceIds).toEqual(['event:postponed']);
  });
  it('retains reviewed predecessor aliases, archived history and complete override versions for a future target', () => {
    const master = emptyEvents();
    const target = addEvent(master, 'target', '2026-12-01');
    const old = addEvent(master, 'retired', '2026-11-01');
    master.occurrences = [target.canonical];
    target.canonical.aliases = [old.canonical.id];
    master.lifecycle.archive = [
      {
        retiredAt: '2026-11-01T12:00:00Z',
        runId: master.runs[0]!.runId,
        occurrence: old.canonical,
        revisions: [],
      },
    ];
    master.identity.redirects = [{ from: old.canonical.id, to: target.canonical.id }];
    master.identity.assignments = [
      { canonicalId: target.canonical.id, observationId: target.source.id },
    ];
    master.identity.overrides = [1, 2].map((version) => ({
      id: 'reviewed-merge',
      version,
      kind: 'merge',
      target: target.canonical.id,
      canonicalIds: [target.canonical.id, old.canonical.id],
      reason: 'Reviewed same performance',
      reviewedAt: '2026-11-01T12:00:00Z',
      evidence: target.source.evidence,
    }));
    const plan = pruneMaster(master, '2026-11-19T12:00:00Z');
    expect(plan.master.lifecycle.archive.map((a) => a.occurrence.id)).toEqual(['event:retired']);
    expect(plan.master.identity.redirects).toEqual(master.identity.redirects);
    expect(plan.master.identity.overrides.map((o) => o.version)).toEqual([1, 2]);
    expect(plan.master.sourceOccurrences.map((o) => o.id)).toEqual([
      'observation:target',
      'observation:retired',
    ]);
    expect(pruneMaster(plan.master, '2027-01-01T12:00:00Z').master.lifecycle.archive).toEqual([]);
  });
  it('retains current proof and latest accepted source baselines, but drops unreferenced old run metadata', () => {
    const master = base();
    const obsolete = structuredClone(master.runs[0]!);
    obsolete.runId = 'run:obsolete' as typeof obsolete.runId;
    const latest = structuredClone(master.runs[0]!);
    latest.runId = 'run:latest' as typeof latest.runId;
    // Run/source IDs must match inside the summary, independently of event proof.
    for (const run of [obsolete, latest]) {
      const remap = (value: unknown): void => {
        if (Array.isArray(value)) value.forEach(remap);
        else if (value && typeof value === 'object')
          for (const [key, item] of Object.entries(value)) {
            if (key === 'runId') (value as Record<string, unknown>)[key] = run.runId;
            else remap(item);
          }
      };
      remap(run);
    }
    master.runs = [obsolete, master.runs[0]!, latest];
    const plan = pruneMaster(master, '2026-11-19T12:00:00Z');
    expect(plan.master.runs.map((r) => r.runId)).toEqual(['run:latest']); // All fixture events are now finished.
    expect(plan.dependencies.baselineRunIds).toEqual(['run:latest']);
    expect(plan.summary.removed.runIds).toEqual(['run:obsolete', 'run:fixture']);
    expect(plan.dependencies.captureHashes).toContain(
      domain.sourceOccurrences[0].evidence[0].captureHash,
    );
  });
  it('retains a failed source exact-scope baseline older than the window without fetching every proof-only run report', () => {
    const master = base();
    master.sourceOccurrences[0]!.facts.schedule.show = dateOnly('2029-01-01');
    master.occurrences[0]!.facts.schedule.show = dateOnly('2029-01-01');
    const makeReport = (id: string, from: string, time: string) =>
      CollectionReportSchema.parse(
        JSON.parse(
          JSON.stringify(report, (key, value: unknown) =>
            key === 'runId'
              ? id
              : key === 'startedAt' || key === 'finishedAt'
                ? time
                : key === 'scope' || key === 'requestedScope'
                  ? { kind: 'date-bounded', from, to: null }
                  : value,
          ),
        ),
      );
    master.runs = [summarizeRun(makeReport('run:fixture', '2026-10-18', '2026-10-18T18:00:00Z'))];
    const exact = makeReport('run:old-exact', '2026-11-18', '2026-10-19T12:00:00Z');
    const other = makeReport('run:new-other-scope', '2026-11-19', '2026-10-20T12:00:00Z');
    const failed = makeReport('run:latest-failed', '2026-11-18', '2026-11-19T12:00:00Z');
    const provider = failed.results[0]!;
    const source = provider.sources[0]!;
    provider.disposition = 'quarantined';
    provider.health = 'failed';
    provider.acceptedPartitions = [];
    provider.reasons = [
      { code: 'critical-field-loss-review', message: 'Required field disappeared', evidence: [] },
    ];
    source.status = 'failed';
    source.scopeComplete = false;
    source.partitions = [];
    source.observations = [];
    source.diagnostics = provider.reasons;
    master.runs.push(summarizeRun(exact), summarizeRun(other), summarizeRun(failed));
    const plan = pruneMaster(master, '2026-11-19T12:00:00Z');
    expect(plan.dependencies.requiredReportRunIds).toEqual([
      'run:latest-failed',
      'run:new-other-scope',
      'run:old-exact',
    ]);
    expect(plan.dependencies.runIds).toContain('run:fixture'); // Current facts still cite this summary.
    expect(plan.dependencies.requiredReportRunIds).not.toContain('run:fixture');
    expect(plan.master.runs.map((r) => r.runId)).toContain('run:old-exact');
    expect(MasterSchema.safeParse(plan.master).success).toBe(true);
  });
  it('reapplying retention to an old snapshot cannot resurrect finished events', () => {
    const original = base();
    const plan = pruneMaster(original, '2026-11-19T12:00:00Z');
    expect(plan.master.occurrences).toEqual([]);
    expect(stableJson(pruneMaster(plan.master, '2026-11-19T12:00:00Z').master)).toBe(
      stableJson(plan.master),
    );
  });
  it('stable daily programme volume plateaus instead of retaining every historical event', () => {
    let master = emptyEvents();
    const counts: number[] = [];
    const runCounts: number[] = [];
    master.runs = [];
    for (let day = 0; day < 75; day++) {
      const now = new Date(Date.UTC(2026, 10, 19 + day, 12)).toISOString();
      const showDate = new Date(Date.UTC(2026, 10, 21 + day, 12)).toISOString().slice(0, 10);
      const event = addEvent(master, `daily-${day}`, showDate);
      const currentRunId = `run:daily-${day}`;
      const summary = summarizeRun(
        JSON.parse(
          JSON.stringify(report, (key, value: unknown) =>
            key === 'runId'
              ? currentRunId
              : key === 'startedAt' || key === 'finishedAt'
                ? now
                : value,
          ),
        ),
      );
      master.runs.push(summary);
      const remapProof = (value: unknown): void => {
        if (Array.isArray(value)) value.forEach(remapProof);
        else if (value && typeof value === 'object')
          for (const [key, item] of Object.entries(value)) {
            if (key === 'runId' || key === 'lastConfirmedRunId')
              (value as Record<string, unknown>)[key] = currentRunId;
            else remapProof(item);
          }
      };
      remapProof(event.source);
      remapProof(event.canonical);
      master = pruneMaster(master, now).master;
      counts.push(master.occurrences.length);
      runCounts.push(master.runs.length);
      expect(MasterSchema.safeParse(master).success).toBe(true);
    }
    expect(counts.slice(10)).toEqual(Array(65).fill(3));
    expect(master.sourceOccurrences).toHaveLength(3);
    expect(runCounts.slice(20)).toEqual(Array(55).fill(15));
  });
  it('keeps a fixed master size for unchanged daily collections once the recovery window is full', () => {
    const programme = structuredClone(report);
    programme.results[0]!.sources[0]!.observations[0]!.facts.schedule.show = dateOnly('2029-06-01');
    let master: Master = { ...emptyEvents(), runs: [] };
    const sizes: number[] = [];
    for (let day = 0; day < 30; day++) {
      const now = new Date(Date.UTC(2026, 10, 19 + day, 12)).toISOString();
      const runId = `run:unchanged-${String(day).padStart(2, '0')}`;
      const current = CollectionReportSchema.parse(
        JSON.parse(
          JSON.stringify(programme, (key, value: unknown) =>
            key === 'runId' ? runId : key === 'startedAt' || key === 'finishedAt' ? now : value,
          ),
        ),
      );
      master = pruneMaster(proposeReconciliation({ master, report: current }).master, now).master;
      sizes.push(Buffer.byteLength(masterFileJson(master)));
    }
    expect(master.occurrences).toHaveLength(1);
    expect(master.revisions).toHaveLength(0);
    expect(master.runs.map((run) => run.runId)).toEqual([
      'run:unchanged-00', // The original confirmation still anchors unchanged fallback fields.
      ...Array.from({ length: 15 }, (_, i) => `run:unchanged-${i + 15}`),
    ]);
    expect(new Set(sizes.slice(20)).size).toBe(1);
  });
  it('bounds a persistent far-future identity through real reconciliation, changing facts and new proof URLs every day', () => {
    let master = base();
    master.sourceOccurrences[0]!.facts.schedule.show = dateOnly('2029-06-01');
    master.occurrences[0]!.facts.schedule.show = dateOnly('2029-06-01');
    const sizes: number[] = [];
    const runCounts: number[] = [];
    const proofCounts: number[] = [];
    for (let day = 0; day < 75; day++) {
      const suffix = String(day).padStart(3, '0');
      const now = new Date(Date.UTC(2026, 10, 19 + day, 12)).toISOString();
      const runId = `run:changing-${suffix}`;
      const incoming = structuredClone(report);
      incoming.results[0]!.sources[0]!.observations[0]!.facts.schedule.show =
        dateOnly('2029-06-01');
      incoming.results[0]!.sources[0]!.observations[0]!.facts.title = `Current title ${suffix}`;
      incoming.results[0]!.sources[0]!.observations[0]!.facts.notices = [
        {
          kind: 'other',
          text: `Current venue notice ${suffix}`,
          priorSchedule: null,
          priorLocationIds: [],
          replacementOccurrenceId: null,
          evidence: incoming.results[0]!.sources[0]!.observations[0]!.evidence,
        },
      ];
      incoming.results[0]!.sources[0]!.observations[0]!.eventUrl = `https://example.invalid/performance/${suffix}`;
      incoming.results[0]!.sources[0]!.observations[0]!.ticketUrls = [
        `https://example.invalid/tickets/${suffix}`,
      ];
      const updated = CollectionReportSchema.parse(
        JSON.parse(
          JSON.stringify(incoming, (key, value: unknown) =>
            key === 'runId'
              ? runId
              : key === 'startedAt' || key === 'finishedAt'
                ? now
                : key === 'captureHash'
                  ? (day + 1).toString(16).padStart(64, '0')
                  : key === 'locator'
                    ? `card-${suffix}`
                    : key === 'url'
                      ? `https://example.invalid/programme/${suffix}`
                      : value,
          ),
        ),
      );
      master = proposeReconciliation({ master, report: updated }).master;
      const plan = pruneMaster(master, now);
      master = plan.master;
      expect(master.occurrences[0]!.facts.title).toBe(`Current title ${suffix}`);
      expect(master.occurrences[0]!.facts.notices.map((n) => n.text)).toEqual([
        `Current venue notice ${suffix}`,
      ]);
      expect(master.occurrences).toHaveLength(1);
      expect(master.sourceOccurrences).toHaveLength(1);
      expect(master.sourceOccurrences[0]!.evidence).toHaveLength(1);
      expect(master.sourceOccurrences[0]!.ticketUrls).toEqual([
        `https://example.invalid/tickets/${suffix}`,
      ]);
      sizes.push(Buffer.byteLength(stableJson(master)));
      runCounts.push(master.runs.length);
      proofCounts.push(plan.dependencies.captureHashes.length);
    }
    expect(master.occurrences[0]!.revision).toBe(76);
    expect(master.occurrences[0]!.revisionBase).toBe(61);
    expect(master.revisions.map((r) => r.revision)).toEqual(
      Array.from({ length: 15 }, (_, i) => i + 62),
    );
    expect(runCounts.slice(30)).toEqual(Array(45).fill(15));
    expect(proofCounts.slice(30)).toEqual(Array(45).fill(15));
    // UUIDs, padded names, URLs and dates have fixed widths. After the window,
    // no daily payload or proof list keeps increasing the serialized state.
    expect(Math.max(...sizes.slice(30)) - Math.min(...sizes.slice(30))).toBeLessThan(200);
    expect(
      MasterSchema.safeParse({ ...master, revisions: master.revisions.slice(1) }).success,
    ).toBe(false);
  });
  it('preserves known-time fallback proof and sticky cancellation while replacing current slot proof', () => {
    const master = base();
    const event = master.occurrences[0]!;
    const source = master.sourceOccurrences[0]!;
    const known = EventTimeSchema.parse({
      localDate: '2029-06-01',
      localTime: '20:00',
      timezone: 'Europe/Berlin',
      resolution: 'resolved',
      instant: '2029-06-01T18:00:00Z',
      offset: '+02:00',
      rawText: null,
      interpretation: 'Known source-backed show time',
    });
    source.facts.schedule.show = known;
    event.facts.schedule.show = known;
    source.facts.lifecycle = 'cancelled';
    event.facts.lifecycle = 'cancelled';
    event.provenance.push({ field: 'lifecycle', evidence: source.evidence });
    const oldProof = structuredClone(
      event.provenance.find((p) => p.field === 'schedule')!.evidence,
    );
    const incoming = structuredClone(report);
    incoming.results[0]!.sources[0]!.observations[0]!.facts.schedule.show = dateOnly('2029-06-01');
    incoming.results[0]!.sources[0]!.observations[0]!.facts.lifecycle = 'scheduled';
    const updated = CollectionReportSchema.parse(
      JSON.parse(
        JSON.stringify(incoming, (key, value: unknown) =>
          key === 'runId'
            ? 'run:fallback'
            : key === 'startedAt' || key === 'finishedAt'
              ? '2026-11-19T12:00:00Z'
              : key === 'captureHash'
                ? 'f'.repeat(64)
                : value,
        ),
      ),
    );
    const plan = pruneMaster(
      proposeReconciliation({ master, report: updated }).master,
      '2026-11-19T12:00:00Z',
    );
    const retained = plan.master.occurrences[0]!;
    expect(retained.facts.schedule.show).toEqual(known);
    expect(retained.scheduleProof!.show).toEqual(oldProof);
    expect(retained.facts.lifecycle).toBe('cancelled');
    expect(retained.provenance.find((p) => p.field === 'lifecycle')!.evidence).toEqual(
      source.evidence,
    );
    expect(retained.scheduleProof!.rawDateText.every((e) => e.runId === 'run:fallback')).toBe(true);
    expect(plan.dependencies.captureHashes).toContain(oldProof[0]!.captureHash);
    expect(plan.dependencies.captureHashes).toContain('f'.repeat(64));
  });
  it('retains simultaneous same-kind notices and does not infer recovery when the source omits them', () => {
    let master = base();
    master.sourceOccurrences[0]!.facts.schedule.show = dateOnly('2029-01-01');
    master.occurrences[0]!.facts.schedule.show = dateOnly('2029-01-01');
    const notices = ['First simultaneous notice', 'Second simultaneous notice'].map((text) => ({
      kind: 'other',
      text,
      priorSchedule: null,
      priorLocationIds: [],
      replacementOccurrenceId: null,
      evidence: structuredClone(master.sourceOccurrences[0]!.evidence),
    }));
    function nextReport(id: string, now: string, published: unknown[]) {
      const incoming = structuredClone(report);
      incoming.results[0]!.sources[0]!.observations[0]!.facts.schedule.show =
        dateOnly('2029-01-01');
      incoming.results[0]!.sources[0]!.observations[0]!.facts.notices =
        published as (typeof incoming.results)[0]['sources'][0]['observations'][0]['facts']['notices'];
      return CollectionReportSchema.parse(
        JSON.parse(
          JSON.stringify(incoming, (key, value: unknown) =>
            key === 'runId' ? id : key === 'startedAt' || key === 'finishedAt' ? now : value,
          ),
        ),
      );
    }
    master = pruneMaster(
      proposeReconciliation({
        master,
        report: nextReport('run:notice-pair', '2026-11-19T12:00:00Z', notices),
      }).master,
      '2026-11-19T12:00:00Z',
    ).master;
    expect(master.occurrences[0]!.facts.notices.map((n) => n.text).sort()).toEqual([
      'First simultaneous notice',
      'Second simultaneous notice',
    ]);
    master = pruneMaster(
      proposeReconciliation({
        master,
        report: nextReport('run:notice-omitted', '2026-11-20T12:00:00Z', []),
      }).master,
      '2026-11-20T12:00:00Z',
    ).master;
    expect(master.occurrences[0]!.facts.notices.map((n) => n.text).sort()).toEqual([
      'First simultaneous notice',
      'Second simultaneous notice',
    ]);
    expect(
      master.occurrences[0]!.provenance.find((p) => p.field === 'notices')!.evidence.every(
        (e) => e.runId === 'run:notice-pair',
      ),
    ).toBe(true);
  });
  it('keeps exact claim anchors until a fresh same-performance claim replaces them, preserving all current URLs', () => {
    const master = base();
    const source = master.sourceOccurrences[0]!;
    const event = master.occurrences[0]!;
    source.facts.schedule.show = dateOnly('2029-01-01');
    event.facts.schedule.show = dateOnly('2029-01-01');
    source.ticketUrls = ['https://example.invalid/ticket-old'];
    master.identity.claims = [
      {
        observationId: source.id,
        authority: 'example.invalid',
        performanceId: 'performance-42',
        ticketUrl: source.ticketUrls[0]!,
        evidence: source.evidence[0]!,
      },
    ];
    const incoming = structuredClone(report);
    const candidate = incoming.results[0]!.sources[0]!.observations[0]!;
    candidate.facts.schedule.show = dateOnly('2029-01-01');
    candidate.ticketUrls = [
      'https://example.invalid/ticket-new',
      'https://example.invalid/another-current-ticket',
    ];
    const updated = CollectionReportSchema.parse(
      JSON.parse(
        JSON.stringify(incoming, (key, value: unknown) =>
          key === 'runId'
            ? 'run:fresh-claim'
            : key === 'startedAt' || key === 'finishedAt'
              ? '2026-11-19T12:00:00Z'
              : key === 'captureHash'
                ? 'f'.repeat(64)
                : value,
        ),
      ),
    );
    const proof = updated.results[0]!.sources[0]!.observations[0]!.evidence[0]!;
    const noReplacement = pruneMaster(
      proposeReconciliation({ master, report: updated }).master,
      '2026-11-19T12:00:00Z',
    );
    expect(noReplacement.master.sourceOccurrences[0]!.ticketUrls).toContain(
      'https://example.invalid/ticket-old',
    );
    expect(noReplacement.master.sourceOccurrences[0]!.evidence).toContainEqual(
      master.identity.claims[0]!.evidence,
    );
    const replaced = pruneMaster(
      proposeReconciliation({
        master,
        report: updated,
        identity: {
          claims: [
            {
              observationId: source.id,
              authority: 'example.invalid',
              performanceId: 'performance-42',
              ticketUrl: 'https://example.invalid/ticket-new',
              evidence: proof,
            },
          ],
        },
      }).master,
      '2026-11-19T12:00:00Z',
    );
    expect(replaced.master.identity.claims).toHaveLength(1);
    expect(replaced.master.identity.claims[0]!.evidence).toEqual(proof);
    expect(replaced.master.sourceOccurrences[0]!.ticketUrls).toEqual([
      'https://example.invalid/ticket-new',
      'https://example.invalid/another-current-ticket',
    ]);
    expect(replaced.master.sourceOccurrences[0]!.evidence).toEqual([proof]);
  });
  it('requires a contiguous retained suffix for archived identities too', () => {
    const master = base();
    const occurrence = structuredClone(master.occurrences[0]!);
    occurrence.revision = 5;
    occurrence.revisionBase = 3;
    const revisions = [4, 5].map((revision) => ({
      schemaVersion: 1,
      id: `revision:archived-${revision}`,
      occurrenceId: occurrence.id,
      runId: 'run:fixture',
      revision,
      recordedAt: '2026-10-18T18:00:00Z',
      changes: [
        {
          field: 'title',
          before: `Previous ${revision}`,
          after: `New ${revision}`,
          evidence: master.sourceOccurrences[0]!.evidence,
        },
      ],
    }));
    const state = {
      schemaVersion: 1,
      observations: [],
      archive: [{ retiredAt: '2026-11-19T12:00:00Z', runId: 'run:fixture', occurrence, revisions }],
    };
    expect(LifecycleStateSchema.safeParse(state).success).toBe(true);
    state.archive[0]!.revisions.shift();
    expect(LifecycleStateSchema.safeParse(state).success).toBe(false);
  });
  it('rejects invalid timestamps and retention windows before producing a destructive plan', () => {
    expect(() => pruneMaster(base(), 'invalid')).toThrow(/reference instant/);
    expect(() => pruneMaster(base(), '2026-11-19T12:00:00Z', { recoveryDays: 0 })).toThrow(
      /window/,
    );
  });
});
