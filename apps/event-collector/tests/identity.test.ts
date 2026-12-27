import { emptyLifecycleState } from '../src/events/lifecycle-state.js';
import { describe, expect, it } from 'vitest';
import {
  EventCatalogSchema,
  SourceOccurrenceSchema,
  type SourceOccurrence,
} from '@raus-in-berlin/events';
import { domain, report } from './fixtures/storage-domain.js';
import { MasterSchema, summarizeRun } from '../src/storage/master.js';
import {
  deriveSourceIdentity,
  reconcileIdentities,
  emptyIdentityState,
  IdentityStateSchema,
  type IdentityPlan,
  type IdentityOverride,
} from '../src/events/identity.js';
const catalog = () => EventCatalogSchema.parse(structuredClone(domain));
const old = () => catalog().sourceOccurrences[0]!;
function incoming(
  id: string,
  options: {
    source?: string;
    native?: string | null;
    date?: string;
    strength?: 'fallback' | 'occurrence_url';
    title?: string;
  } = {},
): SourceOccurrence {
  const o = structuredClone(domain.sourceOccurrences[0]);
  o.id = `observation:${id}`;
  const sourceId = options.source ?? 'source:programme';
  o.identity = deriveSourceIdentity({
    sourceId,
    nativePerformanceId: options.strength ? null : (options.native ?? id),
    productionId: 'same-production',
    occurrenceUrl:
      options.strength === 'occurrence_url'
        ? `https://example.invalid/event?eventdate_id=${id}`
        : null,
    fallback: {
      url: 'https://example.invalid/programme',
      localDate: options.date ?? '2026-10-25',
      localTime: null,
      locationIds: o.facts.locationIds,
    },
  });
  if (options.date) o.facts.schedule.show.localDate = options.date;
  if (options.title) o.facts.title = options.title;
  o.evidence = o.evidence.map((e: object) => ({ ...e, sourceId }));
  return SourceOccurrenceSchema.parse(o);
}
function allocator() {
  let i = 0;
  return () => `event:new-${++i}`;
}
function accepted(plan: IdentityPlan) {
  const previous = catalog();
  return EventCatalogSchema.parse({
    ...previous,
    sourceOccurrences: plan.observations,
    occurrences: plan.groups.map((group) => {
      const first = plan.observations.find((o) => o.id === group.observationIds[0])!;
      const base = structuredClone(previous.occurrences[0]!);
      return {
        ...base,
        id: group.canonicalId,
        aliases: plan.state.redirects.filter((r) => r.to === group.canonicalId).map((r) => r.from),
        sourceOccurrenceIds: group.observationIds,
        facts: first.facts,
        provenance: base.provenance.map((p) => ({ ...p, evidence: first.evidence })),
      };
    }),
    revisions: [],
  });
}
const reviewBase = () => ({
  id: 'review-1',
  version: 1,
  reason: 'Reviewed source performance evidence',
  reviewedAt: '2026-10-18T18:00:00Z',
  evidence: old().evidence,
});
describe('conservative occurrence identity', () => {
  it('prioritizes native performances and retains exact occurrence queries; production IDs never collapse repeats', () => {
    const a = incoming('a', { date: '2026-10-25' });
    const b = incoming('b', { date: '2026-10-26' });
    expect(a.identity.keyStrength).toBe('native_performance_id');
    expect(a.identity.occurrenceKey).not.toBe(b.identity.occurrenceKey);
    const x = incoming('x', { strength: 'occurrence_url' });
    const y = incoming('y', { strength: 'occurrence_url' });
    expect(x.identity.occurrenceKey).toContain('eventdate_id=x');
    expect(x.identity.occurrenceKey).not.toBe(y.identity.occurrenceKey);
    expect(
      reconcileIdentities({
        catalog: catalog(),
        incoming: [a, b, x, y],
        allocateCanonicalId: allocator(),
      }).groups,
    ).toHaveLength(5);
  });
  it('preserves allocated IDs across native date/location corrections, aliases old keys and deduplicates listing evidence', () => {
    const corrected = incoming('fresh', { native: '42', date: '2026-11-03' });
    corrected.facts.locationIds = corrected.facts.locationIds.slice(0, 1);
    const duplicate = structuredClone(corrected);
    duplicate.evidence[0]!.locator = '#another-list';
    duplicate.ticketUrls = ['https://tickets.invalid/42'];
    const before = catalog();
    const plan = reconcileIdentities({ catalog: before, incoming: [corrected, duplicate] });
    expect(plan.groups).toEqual([
      { canonicalId: 'event:stable-42', observationIds: ['observation:performance-42'] },
    ]);
    expect(plan.observations[0]?.identity.aliases).toContain('performance-42');
    expect(plan.observations[0]?.facts.schedule.show?.localDate).toBe('2026-11-03');
    expect(plan.observations[0]?.evidence).toHaveLength(2);
    expect(plan.observations[0]?.ticketUrls).toContain('https://tickets.invalid/42');
    expect(before).toEqual(catalog());
  });
  it('keeps changed weak date/time keys separate and emits review instead of reschedule', () => {
    const before = catalog();
    const weak = incoming('weak', { strength: 'fallback' });
    before.sourceOccurrences[0]!.identity = weak.identity;
    const changed = incoming('weak-again', { strength: 'fallback', date: '2026-10-26' });
    const plan = reconcileIdentities({
      catalog: before,
      incoming: [changed],
      allocateCanonicalId: allocator(),
    });
    expect(plan.groups).toHaveLength(2);
    expect(plan.reviews[0]?.reason).toBe('weak-change');
    // Even an adapter mistakenly reusing its old fallback key/ID cannot turn a date change into identity continuity.
    changed.id = before.sourceOccurrences[0]!.id;
    changed.identity = before.sourceOccurrences[0]!.identity;
    const reused = reconcileIdentities({
      catalog: before,
      incoming: [changed],
      allocateCanonicalId: allocator(),
      allocateObservationId: () => 'observation:new-weak',
    });
    expect(reused.groups).toHaveLength(2);
    expect(reused.observations).toHaveLength(2);
  });
  it('never merges cross-source title/date matches without explicit shared performance claims', () => {
    const plan = reconcileIdentities({
      catalog: catalog(),
      incoming: [incoming('other', { source: 'source:other' })],
      allocateCanonicalId: allocator(),
    });
    expect(plan.groups).toHaveLength(2);
    expect(plan.reviews[0]?.reason).toBe('similar-cross-source');
  });
  it('requires explicit ticket performance proof and compatible dates/rooms for cross-source automatic merge', () => {
    const before = catalog();
    const next = incoming('other', { source: 'source:other' });
    before.sourceOccurrences[0]!.ticketUrls = ['https://tickets.invalid/show?performance=42'];
    next.ticketUrls = ['https://tickets.invalid/show?performance=42'];
    const claims = [before.sourceOccurrences[0]!, next].map((o) => ({
      observationId: o.id,
      authority: 'tickets.invalid',
      performanceId: '42',
      ticketUrl: o.ticketUrls[0]!,
      evidence: o.evidence[0]!,
    }));
    const plan = reconcileIdentities({
      catalog: before,
      incoming: [next],
      claims,
      allocateCanonicalId: allocator(),
    });
    expect(plan.groups).toHaveLength(1);
    expect(plan.groups[0]?.canonicalId).toBe('event:stable-42');
    next.facts.schedule.show!.localDate = '2026-10-26';
    const conflict = reconcileIdentities({
      catalog: before,
      incoming: [next],
      claims,
      allocateCanonicalId: allocator(),
    });
    expect(conflict.groups).toHaveLength(2);
    expect(conflict.reviews.some((r) => r.reason === 'conflicting-strong-evidence')).toBe(true);
    expect(() =>
      reconcileIdentities({
        catalog: before,
        incoming: [next],
        claims: [{ ...claims[1]!, authority: 'other.invalid' }],
        allocateCanonicalId: allocator(),
      }),
    ).toThrow('lacks source/ticket evidence');
  });
  it('persists reviewed merge and split decisions across subsequent collections', () => {
    const first = reconcileIdentities({
      catalog: catalog(),
      incoming: [incoming('other', { source: 'source:other' })],
      allocateCanonicalId: allocator(),
    });
    const merge: IdentityOverride = {
      ...reviewBase(),
      kind: 'merge',
      canonicalIds: ['event:stable-42', 'event:new-1'] as never,
      target: 'event:stable-42' as never,
    };
    const merged = reconcileIdentities({
      catalog: accepted(first),
      incoming: [],
      state: first.state,
      overrides: [merge],
    });
    expect(merged.groups).toHaveLength(1);
    expect(merged.state.redirects).toEqual([{ from: 'event:new-1', to: 'event:stable-42' }]);
    const split: IdentityOverride = {
      ...reviewBase(),
      id: 'review-split',
      kind: 'split',
      observationIds: ['observation:other'] as never,
      target: 'event:split' as never,
    };
    const separated = reconcileIdentities({
      catalog: accepted(merged),
      incoming: [],
      state: merged.state,
      overrides: [split],
    });
    expect(separated.groups).toHaveLength(2);
    const repeated = reconcileIdentities({
      catalog: accepted(separated),
      incoming: [incoming('other', { source: 'source:other' })],
      state: separated.state,
    });
    expect(repeated.groups.find((g) => g.canonicalId === 'event:split')?.observationIds).toEqual([
      'observation:other',
    ]);
  });
  it('quarantines changed conflicting evidence after a prior strong shared merge', () => {
    const before = catalog();
    const next = incoming('other', { source: 'source:other' });
    for (const o of [before.sourceOccurrences[0]!, next])
      o.ticketUrls = ['https://tickets.invalid/show?performance=42'];
    const claims = [before.sourceOccurrences[0]!, next].map((o) => ({
      observationId: o.id,
      authority: 'tickets.invalid',
      performanceId: '42',
      ticketUrl: o.ticketUrls[0]!,
      evidence: o.evidence[0]!,
    }));
    const first = reconcileIdentities({
      catalog: before,
      incoming: [next],
      claims,
      allocateCanonicalId: allocator(),
    });
    const existing = accepted(first);
    const changed = structuredClone(next);
    changed.facts.schedule.show!.localDate = '2026-11-17';
    const replay = reconcileIdentities({
      catalog: existing,
      incoming: [changed],
      state: first.state,
    });
    expect(replay.quarantined).toHaveLength(1);
    expect(replay.quarantined[0]?.facts.schedule.show?.localDate).toBe('2026-11-17');
    expect(replay.observations.find((o) => o.id === next.id)).toEqual(
      existing.sourceOccurrences.find((o) => o.id === next.id),
    );
    expect(replay.reviews.some((r) => r.reason === 'conflicting-strong-evidence')).toBe(true);
  });
  it('allows a versioned split to restore an ID retired by its earlier reviewed merge', () => {
    const first = reconcileIdentities({
      catalog: catalog(),
      incoming: [incoming('other', { source: 'source:other' })],
      allocateCanonicalId: allocator(),
    });
    const merge: IdentityOverride = {
      ...reviewBase(),
      kind: 'merge',
      canonicalIds: ['event:stable-42', 'event:new-1'] as never,
      target: 'event:stable-42' as never,
    };
    const merged = reconcileIdentities({
      catalog: accepted(first),
      incoming: [],
      state: first.state,
      overrides: [merge],
    });
    const split: IdentityOverride = {
      ...reviewBase(),
      version: 2,
      kind: 'split',
      observationIds: ['observation:other'] as never,
      target: 'event:new-1' as never,
    };
    const restored = reconcileIdentities({
      catalog: accepted(merged),
      incoming: [],
      state: merged.state,
      overrides: [split],
    });
    expect(restored.state.redirects).toEqual([]);
    expect(restored.groups).toHaveLength(2);
    const replay = reconcileIdentities({
      catalog: accepted(restored),
      incoming: [],
      state: restored.state,
    });
    expect(replay.groups).toEqual(restored.groups);
    expect(replay.state.overrides).toHaveLength(2);
  });
  it('replays reviewed source aliases and rejects changed override versions/colliding aliases', () => {
    const alias: IdentityOverride = {
      ...reviewBase(),
      kind: 'alias',
      sourceId: old().identity.sourceId,
      aliasKey: 'replacement-key',
      observationId: old().id,
    };
    const first = reconcileIdentities({ catalog: catalog(), incoming: [], overrides: [alias] });
    const changed = incoming('changed', { native: '42' });
    changed.identity.occurrenceKey = 'replacement-key';
    const next = reconcileIdentities({
      catalog: accepted(first),
      incoming: [changed],
      state: first.state,
    });
    expect(next.groups).toHaveLength(1);
    expect(() =>
      reconcileIdentities({
        catalog: accepted(first),
        incoming: [],
        state: first.state,
        overrides: [{ ...alias, reason: 'silently changed' }],
      }),
    ).toThrow('immutable');
    expect(
      IdentityStateSchema.safeParse({
        ...emptyIdentityState(),
        overrides: [{ ...alias, version: 2 }],
      }).success,
    ).toBe(false);
  });
  it('rejects contradictory duplicate facts without modifying prior records', () => {
    const a = incoming('a');
    const b = structuredClone(a);
    b.facts.title = 'Different';
    const before = catalog();
    expect(() =>
      reconcileIdentities({ catalog: before, incoming: [a, b], allocateCanonicalId: allocator() }),
    ).toThrow('contradictory facts');
    expect(before).toEqual(catalog());
  });
  it('requires durable versioned identity state and validates its references', () => {
    const master = {
      ...domain,
      revision: 1,
      identity: emptyIdentityState(),
      lifecycle: emptyLifecycleState(),
      registry: report.registry,
      runs: [summarizeRun(report)],
    };
    expect(MasterSchema.safeParse(master).success).toBe(true);
    const { identity: _identity, ...missing } = master;
    expect(() => MasterSchema.parse(missing)).toThrow('explicit migration needed');
    expect(
      MasterSchema.safeParse({
        ...master,
        identity: {
          ...emptyIdentityState(),
          assignments: [{ observationId: old().id, canonicalId: 'event:unknown' }],
        },
      }).success,
    ).toBe(false);
    expect(
      MasterSchema.safeParse({ ...master, identity: { ...emptyIdentityState(), schemaVersion: 2 } })
        .success,
    ).toBe(false);
  });
});

it('keeps simultaneous weak repeat dates distinct without inventing first-batch changes', () => {
  const empty = catalog();
  empty.occurrences = [];
  empty.sourceOccurrences = [];
  empty.revisions = [];
  const first = incoming('first', { strength: 'fallback', date: '2026-10-25' });
  const second = incoming('second', { strength: 'fallback', date: '2026-10-26' });
  const plan = reconcileIdentities({
    catalog: empty,
    incoming: [first, second],
    allocateCanonicalId: allocator(),
  });
  expect(plan.groups).toHaveLength(2);
  expect(plan.reviews).toEqual([]);
});
it.each([false, true])(
  'recognizes an existing positive weak date before reviewing an additional date (reverse=%s)',
  (reverse) => {
    const before = catalog();
    const same = incoming('same', { strength: 'fallback', date: '2026-10-25' });
    before.sourceOccurrences[0]!.identity = same.identity;
    const another = incoming('another', { strength: 'fallback', date: '2026-10-26' });
    const observations = reverse ? [another, same] : [same, another];
    const plan = reconcileIdentities({
      catalog: before,
      incoming: observations,
      allocateCanonicalId: allocator(),
    });
    expect(plan.groups).toHaveLength(2);
    expect(plan.reviews).toEqual([]);
  },
);
it('does not treat a reused weak key with changed date as a positive old observation', () => {
  const before = catalog();
  const prior = incoming('prior', { strength: 'fallback', date: '2026-10-25' });
  before.sourceOccurrences[0]!.identity = prior.identity;
  const changed = incoming('changed', { strength: 'fallback', date: '2026-10-26' });
  changed.identity = structuredClone(prior.identity);
  const plan = reconcileIdentities({
    catalog: before,
    incoming: [changed],
    allocateCanonicalId: allocator(),
  });
  expect(plan.groups).toHaveLength(2);
  expect(plan.reviews.some((r) => r.reason === 'weak-change')).toBe(true);
});

describe('fallback-to-native upgrades through an incoming alias', () => {
  function upgrade() {
    const before = catalog();
    const prior = before.sourceOccurrences[0]!;
    prior.identity = incoming('prior', { strength: 'fallback' }).identity;
    prior.identity.aliases = ['historical-alias'];
    prior.facts.schedule.show = {
      ...prior.facts.schedule.show!,
      localTime: '19:30',
      resolution: 'unresolved',
    };
    const native = incoming('native');
    native.facts = structuredClone(prior.facts);
    native.identity.aliases = ['unowned-alias', prior.identity.occurrenceKey];
    return { before, prior, native };
  }

  it('keeps a co-observed repeat date separate in either input order', () => {
    const { before, native } = upgrade();
    const repeat = incoming('repeat', { strength: 'fallback', date: '2026-10-26' });
    for (const batch of [
      [repeat, native],
      [native, repeat],
    ]) {
      const plan = reconcileIdentities({
        catalog: before,
        incoming: batch,
        allocateCanonicalId: allocator(),
      });
      expect(plan.groups).toEqual([
        { canonicalId: 'event:stable-42', observationIds: ['observation:performance-42'] },
        { canonicalId: 'event:new-1', observationIds: ['observation:repeat'] },
      ]);
      expect(plan.reviews).toEqual([]);
    }
  });

  it.each(['primary', 'historical alias', 'native ID'])(
    'rejects a second incoming claim through the %s in either input order',
    (claim) => {
      const { before, prior, native } = upgrade();
      const rival = incoming('rival', { native: native.identity.nativePerformanceId });
      rival.identity.occurrenceKey = 'native:rival-key';
      rival.facts = structuredClone(prior.facts);
      if (claim !== 'native ID') {
        rival.identity.nativePerformanceId = 'rival';
        rival.identity.aliases = [
          claim === 'primary' ? prior.identity.occurrenceKey : prior.identity.aliases[0]!,
        ];
      }
      for (const batch of [
        [rival, native],
        [native, rival],
      ])
        expect(() => reconcileIdentities({ catalog: before, incoming: batch })).toThrow(
          'Source alias collides with another occurrence',
        );
    },
  );

  it('rejects an alias pointing to a second accepted fallback, even when its facts differ', () => {
    const { before, native } = upgrade();
    const other = incoming('other', {
      strength: 'fallback',
      date: '2026-10-26',
      title: 'Other show',
    });
    const both = accepted(
      reconcileIdentities({ catalog: before, incoming: [other], allocateCanonicalId: allocator() }),
    );
    native.identity.aliases.push(other.identity.occurrenceKey);
    expect(() => reconcileIdentities({ catalog: both, incoming: [native] })).toThrow(
      'Source alias collides with another occurrence',
    );
  });

  it('rejects continuity based only on a prior historical alias', () => {
    const { before, prior, native } = upgrade();
    native.identity.aliases = [...prior.identity.aliases];
    expect(() => reconcileIdentities({ catalog: before, incoming: [native] })).toThrow(
      'Source alias collides with another occurrence',
    );
  });

  it.each(['URL', 'title', 'date', 'locations', 'date-only schedules'])(
    'does not promote on alias overlap with noncorroborating %s',
    (fact) => {
      const { before, prior, native } = upgrade();
      if (fact === 'URL') native.eventUrl = 'https://example.invalid/other-event';
      if (fact === 'title') native.facts.title = 'Another programme';
      if (fact === 'date') native.facts.schedule.show!.localDate = '2026-10-26';
      if (fact === 'locations') native.facts.locationIds = prior.facts.locationIds.slice(0, 1);
      if (fact === 'date-only schedules') {
        prior.facts.schedule.show!.localTime = native.facts.schedule.show!.localTime = null;
        prior.facts.schedule.show!.resolution = native.facts.schedule.show!.resolution =
          'date_only';
      }
      expect(() => reconcileIdentities({ catalog: before, incoming: [native] })).toThrow(
        'Source alias collides with another occurrence',
      );
    },
  );
});
