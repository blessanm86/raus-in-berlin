import { randomUUID, createHash } from 'node:crypto';
import { z } from 'zod';
import {
  EventCatalogSchema,
  SourceOccurrenceSchema,
  SourceIdentitySchema,
  SourceOccurrenceIdSchema,
  OccurrenceIdSchema,
  SourceIdSchema,
  EvidenceRefSchema,
  InstantSchema,
  NonEmptyTextSchema,
  HttpUrlSchema,
  type SourceOccurrence,
  type SourceIdentity,
  type EventCatalog,
} from '@raus-in-berlin/events';

const commonOverride = {
  id: NonEmptyTextSchema,
  version: z.number().int().positive(),
  reason: NonEmptyTextSchema,
  reviewedAt: InstantSchema,
  evidence: z.array(EvidenceRefSchema).min(1),
};
export const IdentityOverrideSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    ...commonOverride,
    kind: z.literal('merge'),
    canonicalIds: z.array(OccurrenceIdSchema).min(2),
    target: OccurrenceIdSchema,
  }),
  z.strictObject({
    ...commonOverride,
    kind: z.literal('split'),
    observationIds: z.array(SourceOccurrenceIdSchema).min(1),
    target: OccurrenceIdSchema,
  }),
  z.strictObject({
    ...commonOverride,
    kind: z.literal('alias'),
    sourceId: SourceIdSchema,
    aliasKey: NonEmptyTextSchema,
    observationId: SourceOccurrenceIdSchema,
  }),
]);
export const SharedPerformanceClaimSchema = z.strictObject({
  observationId: SourceOccurrenceIdSchema,
  authority: NonEmptyTextSchema,
  performanceId: NonEmptyTextSchema,
  ticketUrl: HttpUrlSchema,
  evidence: EvidenceRefSchema,
});
export const IdentityStateSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    assignments: z.array(
      z.strictObject({ observationId: SourceOccurrenceIdSchema, canonicalId: OccurrenceIdSchema }),
    ),
    overrides: z.array(IdentityOverrideSchema),
    claims: z.array(SharedPerformanceClaimSchema),
    redirects: z.array(z.strictObject({ from: OccurrenceIdSchema, to: OccurrenceIdSchema })),
  })
  .superRefine((s, ctx) => {
    if (new Set(s.assignments.map((a) => a.observationId)).size !== s.assignments.length)
      ctx.addIssue({ code: 'custom', message: 'Duplicate identity assignment' });
    if (new Set(s.overrides.map((o) => `${o.id}:${o.version}`)).size !== s.overrides.length)
      ctx.addIssue({ code: 'custom', message: 'Duplicate override version' });
    for (const id of new Set(s.overrides.map((o) => o.id))) {
      const versions = s.overrides
        .filter((o) => o.id === id)
        .map((o) => o.version)
        .sort((a, b) => a - b);
      if (versions.some((version, index) => version !== index + 1))
        ctx.addIssue({ code: 'custom', message: 'Override versions must be contiguous' });
    }
    if (new Set(s.redirects.map((r) => r.from)).size !== s.redirects.length)
      ctx.addIssue({ code: 'custom', message: 'Duplicate canonical redirect' });
    const redirect = new Map(s.redirects.map((r) => [r.from, r.to]));
    for (const key of redirect.keys()) {
      const visited = new Set<string>();
      let current: string | undefined = key;
      while (current !== undefined) {
        if (visited.has(current)) {
          ctx.addIssue({ code: 'custom', message: 'Canonical redirect cycle' });
          break;
        }
        visited.add(current);
        current = redirect.get(current as never);
      }
    }
  });
export type IdentityState = z.infer<typeof IdentityStateSchema>;
export type IdentityOverride = z.infer<typeof IdentityOverrideSchema>;
export type SharedPerformanceClaim = z.infer<typeof SharedPerformanceClaimSchema>;
export const emptyIdentityState = (): IdentityState => ({
  schemaVersion: 1,
  assignments: [],
  overrides: [],
  claims: [],
  redirects: [],
});
export class IdentityConflict extends Error {}
const stable = (value: unknown) =>
  JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)))
      : item,
  );
const scoped = (sourceId: string, key: string) => JSON.stringify([sourceId, key]);
const union = <T>(a: T[], b: T[]) => [...new Map([...a, ...b].map((v) => [stable(v), v])).values()];

/** Call before constructing a SourceOccurrence. A show/production ID is deliberately never an occurrence key. */
export function deriveSourceIdentity(input: {
  sourceId: string;
  nativePerformanceId?: string | null;
  productionId?: string | null;
  occurrenceUrl?: string | null;
  fallback: {
    url: string;
    localDate: string | null;
    localTime: string | null;
    locationIds: string[];
  };
}): SourceIdentity {
  const native = input.nativePerformanceId?.trim() || null;
  let key: string;
  let strength: SourceIdentity['keyStrength'];
  if (native) {
    key = `native:${native}`;
    strength = 'native_performance_id';
  } else if (input.occurrenceUrl) {
    const url = new URL(HttpUrlSchema.parse(input.occurrenceUrl));
    url.hash = '';
    key = url.href;
    strength = 'occurrence_url';
  } else {
    const url = new URL(HttpUrlSchema.parse(input.fallback.url));
    url.hash = '';
    key = `fallback:${createHash('sha256')
      .update(
        stable({
          url: url.href,
          localDate: input.fallback.localDate,
          localTime: input.fallback.localTime,
          locationIds: [...input.fallback.locationIds].sort(),
        }),
      )
      .digest('hex')}`;
    strength = 'fallback';
  }
  return SourceIdentitySchema.parse({
    sourceId: input.sourceId,
    occurrenceKey: key,
    keyStrength: strength,
    nativePerformanceId: native,
    productionId: input.productionId ?? null,
    aliases: [],
  });
}
export interface IdentityReview {
  observationIds: string[];
  reason: 'weak-change' | 'similar-cross-source' | 'conflicting-strong-evidence';
}
export interface IdentityPlan {
  observations: SourceOccurrence[];
  groups: { canonicalId: string; observationIds: string[] }[];
  state: IdentityState;
  reviews: IdentityReview[];
  quarantined: SourceOccurrence[];
  decisions: {
    observationId: string;
    canonicalId: string;
    kind: 'existing' | 'allocated' | 'reviewed' | 'strong-shared';
  }[];
}
const compatible = (a: SourceOccurrence, b: SourceOccurrence) => {
  const x = a.facts.schedule.show;
  const y = b.facts.schedule.show;
  return (
    x !== null &&
    y !== null &&
    x.localDate === y.localDate &&
    x.localTime === y.localTime &&
    a.facts.locationIds.length > 0 &&
    a.facts.locationIds.some((id) => b.facts.locationIds.includes(id))
  );
};

/** Pure identity proposal; lifecycle facts/history and atomic master writes are separate acceptance stages. */
export function reconcileIdentities(input: {
  catalog: EventCatalog;
  incoming: SourceOccurrence[];
  state?: IdentityState;
  claims?: SharedPerformanceClaim[];
  overrides?: IdentityOverride[];
  allocateCanonicalId?: () => string;
  allocateObservationId?: () => string;
}): IdentityPlan {
  const catalog = EventCatalogSchema.parse(input.catalog);
  const state = IdentityStateSchema.parse(input.state ?? emptyIdentityState());
  const records = new Map(catalog.sourceOccurrences.map((o) => [o.id as string, o]));
  const assignments = new Map<string, string>();
  for (const event of catalog.occurrences)
    for (const id of event.sourceOccurrenceIds) assignments.set(id, event.id);
  for (const assignment of state.assignments) {
    if (
      !records.has(assignment.observationId) ||
      assignments.get(assignment.observationId) !== assignment.canonicalId
    )
      throw new IdentityConflict('Stored identity assignment disagrees with catalog');
  }
  const usedCanonicalIds = new Set<string>(
    catalog.occurrences.flatMap((o) => [o.id, ...o.aliases]),
  );
  const allocate = () => {
    const id = OccurrenceIdSchema.parse(
      (input.allocateCanonicalId ?? (() => `event:${randomUUID()}`))(),
    );
    if (usedCanonicalIds.has(id))
      throw new IdentityConflict('Canonical allocator reused an identifier');
    usedCanonicalIds.add(id);
    return id;
  };
  const reviews: IdentityReview[] = [];
  const decisions: IdentityPlan['decisions'] = [];
  const keys = new Map<string, string>();
  const natives = new Map<string, string>();
  function index(record: SourceOccurrence) {
    for (const key of [record.identity.occurrenceKey, ...record.identity.aliases]) {
      const scopedKey = scoped(record.identity.sourceId, key);
      const previous = keys.get(scopedKey);
      if (previous && previous !== record.id)
        throw new IdentityConflict('Source alias collides with another occurrence');
      keys.set(scopedKey, record.id);
    }
    if (
      record.identity.nativePerformanceId &&
      record.identity.keyStrength === 'native_performance_id'
    ) {
      const key = scoped(record.identity.sourceId, record.identity.nativePerformanceId);
      const previous = natives.get(key);
      if (previous && previous !== record.id)
        throw new IdentityConflict('Native performance identity collision');
      natives.set(key, record.id);
    }
  }
  for (const record of records.values()) index(record);
  // Versioned review records are append-only; latest version of each decision is replayed every run.
  const overrides = [...state.overrides];
  for (const raw of input.overrides ?? []) {
    const override = IdentityOverrideSchema.parse(raw);
    const existing = overrides.find((o) => o.id === override.id && o.version === override.version);
    if (existing) {
      if (stable(existing) !== stable(override))
        throw new IdentityConflict('Reviewed override version is immutable');
      continue;
    }
    const previousVersions = overrides.filter((o) => o.id === override.id).map((o) => o.version);
    if (override.version !== Math.max(0, ...previousVersions) + 1)
      throw new IdentityConflict('Override versions must be contiguous');
    overrides.push(override);
  }
  const latestById = new Map<string, IdentityOverride>();
  for (const o of overrides)
    if ((latestById.get(o.id)?.version ?? 0) < o.version) latestById.set(o.id, o);
  const latest = [...latestById.values()];
  for (const override of latest)
    if (override.kind === 'alias') {
      const record = records.get(override.observationId);
      if (!record || record.identity.sourceId !== override.sourceId)
        throw new IdentityConflict(
          'Reviewed alias references another or unknown source occurrence',
        );
      record.identity.aliases = union(record.identity.aliases, [override.aliasKey]).filter(
        (key) => key !== record.identity.occurrenceKey,
      );
      index(record);
    }
  function directMatch(incoming: SourceOccurrence) {
    const byNative =
      incoming.identity.keyStrength === 'native_performance_id' &&
      incoming.identity.nativePerformanceId
        ? natives.get(scoped(incoming.identity.sourceId, incoming.identity.nativePerformanceId))
        : undefined;
    const byKey = keys.get(scoped(incoming.identity.sourceId, incoming.identity.occurrenceKey));
    if (byNative && byKey && byNative !== byKey)
      throw new IdentityConflict('Native and alias identity disagree');
    const id = byNative ?? byKey;
    const prior = id ? records.get(id) : undefined;
    const changedWeak =
      prior &&
      prior.identity.keyStrength === 'fallback' &&
      incoming.identity.keyStrength === 'fallback' &&
      stable([
        prior.facts.schedule.show?.localDate,
        prior.facts.schedule.show?.localTime,
        [...prior.facts.locationIds].sort(),
      ]) !==
        stable([
          incoming.facts.schedule.show?.localDate,
          incoming.facts.schedule.show?.localTime,
          [...incoming.facts.locationIds].sort(),
        ]);
    return { prior, matchedId: changedWeak ? undefined : id };
  }
  // A weak-change review concerns a missing prior accepted observation, never two positively co-observed dates.
  // Match the entire batch before mutation so a repeated programme is independent of input order.
  const priorCatalogIds = new Set(catalog.sourceOccurrences.map((o) => o.id as string));
  const positivelyMatchedPrior = new Set<string>();
  const batch = input.incoming.map((raw) => SourceOccurrenceSchema.parse(raw));
  const keyClaims = new Map<string, number>();
  const nativeClaims = new Map<string, number>();
  for (const { identity } of batch) {
    for (const key of [identity.occurrenceKey, ...identity.aliases]) {
      const claim = scoped(identity.sourceId, key);
      keyClaims.set(claim, (keyClaims.get(claim) ?? 0) + 1);
    }
    if (identity.keyStrength === 'native_performance_id' && identity.nativePerformanceId) {
      const claim = scoped(identity.sourceId, identity.nativePerformanceId);
      nativeClaims.set(claim, (nativeClaims.get(claim) ?? 0) + 1);
    }
  }
  const upgrades = new Map<SourceOccurrence, string>();
  for (const incoming of batch) {
    const { prior, matchedId } = directMatch(incoming);
    if (matchedId) positivelyMatchedPrior.add(matchedId);
    const { sourceId, occurrenceKey, keyStrength, nativePerformanceId, aliases, productionId } =
      incoming.identity;
    if (prior || keyStrength !== 'native_performance_id' || !nativePerformanceId || !aliases.length)
      continue;
    // An incoming alias can corroborate a promotion, but cannot choose among prior owners.
    const owners = new Set(
      aliases.map((key) => keys.get(scoped(sourceId, key))).filter((id) => id !== undefined),
    );
    const [owner] = owners;
    if (!owner || owners.size !== 1) continue;
    const old = records.get(owner)!;
    const show = incoming.facts.schedule.show;
    const oldShow = old.facts.schedule.show;
    if (
      old.identity.keyStrength !== 'fallback' ||
      old.identity.nativePerformanceId !== null ||
      !aliases.includes(old.identity.occurrenceKey) ||
      (productionId && old.identity.productionId && productionId !== old.identity.productionId) ||
      incoming.eventUrl !== old.eventUrl ||
      incoming.facts.kind !== 'performance' ||
      old.facts.kind !== 'performance' ||
      incoming.facts.title !== old.facts.title ||
      !show?.localTime ||
      show.localDate !== oldShow?.localDate ||
      show.localTime !== oldShow.localTime ||
      (show.instant &&
        oldShow.instant &&
        Date.parse(show.instant) !== Date.parse(oldShow.instant)) ||
      !incoming.facts.locationIds.length ||
      stable([...incoming.facts.locationIds].sort()) !== stable([...old.facts.locationIds].sort())
    )
      continue;
    // Include keys the promotion would inherit as well as those the new row already claims.
    const claimed = new Set([occurrenceKey, ...aliases]);
    if (
      nativeClaims.get(scoped(sourceId, nativePerformanceId)) !== 1 ||
      [...claimed, ...old.identity.aliases].some(
        (key) => (keyClaims.get(scoped(sourceId, key)) ?? 0) > (claimed.has(key) ? 1 : 0),
      )
    )
      continue;
    upgrades.set(incoming, old.id);
    positivelyMatchedPrior.add(old.id);
  }
  const rawIds = new Map<string, string>();
  const seen = new Set<string>();
  const remapped = new Map<string, string>();
  for (const raw of batch) {
    let incoming = raw;
    const rawKey = scoped(incoming.identity.sourceId, incoming.identity.occurrenceKey);
    if (rawIds.has(incoming.id) && rawIds.get(incoming.id) !== rawKey)
      throw new IdentityConflict('Candidate observation ID reused for distinct occurrences');
    rawIds.set(incoming.id, rawKey);
    const { prior, matchedId: directId } = directMatch(incoming);
    const matchedId = upgrades.get(raw) ?? directId;
    if (matchedId) {
      const old = records.get(matchedId)!;
      if (
        old.identity.nativePerformanceId &&
        incoming.identity.nativePerformanceId &&
        old.identity.nativePerformanceId !== incoming.identity.nativePerformanceId
      )
        throw new IdentityConflict('Conflicting native performance IDs');
      if (seen.has(matchedId) && stable(old.facts) !== stable(incoming.facts))
        throw new IdentityConflict('Duplicate listing has contradictory facts');
      remapped.set(incoming.id, matchedId);
      const rank = { fallback: 0, occurrence_url: 1, native_performance_id: 2 };
      const identity =
        rank[incoming.identity.keyStrength] >= rank[old.identity.keyStrength]
          ? incoming.identity
          : old.identity;
      incoming = SourceOccurrenceSchema.parse({
        ...incoming,
        id: old.id,
        identity: {
          ...identity,
          aliases: union(union(old.identity.aliases, incoming.identity.aliases), [
            old.identity.occurrenceKey,
            incoming.identity.occurrenceKey,
          ]).filter((key) => key !== identity.occurrenceKey),
        },
        firstSeenAt: old.firstSeenAt,
        evidence: union(old.evidence, incoming.evidence),
        currentTicketUrls: incoming.ticketUrls,
        ticketUrls: union(
          incoming.ticketUrls,
          state.claims.filter((c) => c.observationId === old.id).map((c) => c.ticketUrl),
        ),
      });
    } else {
      if (prior && incoming.identity.keyStrength === 'fallback') {
        incoming.identity = deriveSourceIdentity({
          sourceId: incoming.identity.sourceId,
          productionId: incoming.identity.productionId,
          fallback: {
            url: incoming.eventUrl,
            localDate: incoming.facts.schedule.show?.localDate ?? null,
            localTime: incoming.facts.schedule.show?.localTime ?? null,
            locationIds: incoming.facts.locationIds,
          },
        });
      }
      const supplied = incoming.id;
      if (records.has(supplied))
        incoming.id = SourceOccurrenceIdSchema.parse(
          (input.allocateObservationId ?? (() => `observation:${randomUUID()}`))(),
        );
      if (records.has(incoming.id))
        throw new IdentityConflict('Observation allocator reused identifier');
      remapped.set(supplied, incoming.id);
      for (const old of records.values()) {
        if (old.facts.title.trim().toLowerCase() !== incoming.facts.title.trim().toLowerCase())
          continue;
        if (
          old.identity.sourceId === incoming.identity.sourceId &&
          (old.identity.keyStrength === 'fallback' ||
            incoming.identity.keyStrength === 'fallback') &&
          priorCatalogIds.has(old.id) &&
          !positivelyMatchedPrior.has(old.id)
        )
          reviews.push({ observationIds: [old.id, incoming.id], reason: 'weak-change' });
        else if (old.identity.sourceId !== incoming.identity.sourceId)
          reviews.push({ observationIds: [old.id, incoming.id], reason: 'similar-cross-source' });
      }
    }
    if (incoming.currentTicketUrls === undefined)
      incoming.currentTicketUrls = [...incoming.ticketUrls];
    records.set(incoming.id, incoming);
    index(incoming);
    seen.add(incoming.id);
    if (!assignments.has(incoming.id)) assignments.set(incoming.id, allocate());
    decisions.push({
      observationId: incoming.id,
      canonicalId: assignments.get(incoming.id)!,
      kind: matchedId ? 'existing' : 'allocated',
    });
  }
  const claims = [...state.claims];
  for (const raw of input.claims ?? []) {
    const claim = SharedPerformanceClaimSchema.parse(raw);
    const id = remapped.get(claim.observationId) ?? claim.observationId;
    claims.push({ ...claim, observationId: SourceOccurrenceIdSchema.parse(id) });
  }
  const validatedClaims = union([], claims).map((claim) => {
    const observation = records.get(claim.observationId);
    if (
      !observation ||
      !observation.ticketUrls.includes(claim.ticketUrl) ||
      new URL(claim.ticketUrl).host !== claim.authority ||
      claim.evidence.sourceId !== observation.identity.sourceId ||
      !observation.evidence.some((e) => stable(e) === stable(claim.evidence))
    )
      throw new IdentityConflict('Shared performance claim lacks source/ticket evidence');
    return claim;
  });
  const redirects = new Map<string, string>(state.redirects.map((r) => [r.from, r.to]));
  const resolve = (id: string): string => {
    const visited = new Set<string>();
    while (redirects.has(id)) {
      if (visited.has(id)) throw new IdentityConflict('Canonical redirect cycle');
      visited.add(id);
      id = redirects.get(id)!;
    }
    return id;
  };
  const splitIds = new Set(latest.flatMap((o) => (o.kind === 'split' ? o.observationIds : [])));
  function merge(from: string, target: string) {
    from = resolve(from);
    target = resolve(target);
    if (from === target) return;
    redirects.set(from, target);
    for (const [id, current] of assignments)
      if (resolve(current) === target) assignments.set(id, target);
  }
  const quarantined = new Map<string, SourceOccurrence>();
  const claimGroups = new Map<string, SharedPerformanceClaim[]>();
  for (const claim of validatedClaims) {
    const key = scoped(claim.authority, claim.performanceId);
    claimGroups.set(key, [...(claimGroups.get(key) ?? []), claim]);
  }
  for (const claims of claimGroups.values()) {
    const members = [
      ...new Map(
        claims.map((claim) => [claim.observationId, records.get(claim.observationId)!]),
      ).values(),
    ];
    let conflicts = false;
    for (let i = 0; i < members.length; i++)
      for (const right of members.slice(i + 1)) {
        const left = members[i]!;
        if (
          left.identity.sourceId === right.identity.sourceId ||
          splitIds.has(left.id) ||
          splitIds.has(right.id)
        )
          continue;
        if (!compatible(left, right)) {
          conflicts = true;
          reviews.push({
            observationIds: [left.id, right.id],
            reason: 'conflicting-strong-evidence',
          });
          if (resolve(assignments.get(left.id)!) === resolve(assignments.get(right.id)!)) {
            for (const record of [left, right]) {
              const old = catalog.sourceOccurrences.find((o) => o.id === record.id);
              if (old && seen.has(record.id)) {
                quarantined.set(record.id, record);
                records.set(record.id, old);
              }
            }
          }
        }
      }
    if (conflicts) continue;
    // A claim reused by two source-local performances is not sufficient to merge either through a third source.
    if (new Set(members.map((o) => o.identity.sourceId)).size !== members.length) continue;
    const eligible = members.filter((o) => !splitIds.has(o.id));
    const first = eligible[0];
    if (!first) continue;
    const target = resolve(assignments.get(first.id)!);
    for (const member of eligible.slice(1)) {
      merge(assignments.get(member.id)!, target);
      for (const d of decisions) if (d.observationId === member.id) d.kind = 'strong-shared';
    }
  }
  for (const override of latest) {
    if (override.kind === 'merge') {
      if (
        !override.canonicalIds.includes(override.target) ||
        override.canonicalIds.some((id) => !usedCanonicalIds.has(id) && !redirects.has(id))
      )
        throw new IdentityConflict('Reviewed merge references an unknown canonical occurrence');
      for (const id of override.canonicalIds) merge(id, override.target);
    } else if (override.kind === 'split') {
      // Explicit reviewed splitting may restore a retired ID; the updater removes its former alias.
      redirects.delete(override.target);
      if (
        [...assignments].some(
          ([id, target]) =>
            target === override.target && !override.observationIds.includes(id as never),
        )
      )
        throw new IdentityConflict('Split target belongs to unrelated observations');
      usedCanonicalIds.add(override.target);
      for (const id of override.observationIds) {
        if (!assignments.has(id))
          throw new IdentityConflict('Reviewed split references an unknown occurrence');
        assignments.set(id, override.target);
      }
    }
  }
  for (const d of decisions) {
    d.canonicalId = resolve(assignments.get(d.observationId)!);
    if (
      latest.some((o) => o.kind === 'split' && o.observationIds.includes(d.observationId as never))
    )
      d.kind = 'reviewed';
  }
  const groups = new Map<string, string[]>();
  for (const [id, canonical] of assignments) {
    const target = resolve(canonical);
    assignments.set(id, target);
    groups.set(target, [...(groups.get(target) ?? []), id]);
  }
  return {
    observations: [...records.values()],
    groups: [...groups].map(([canonicalId, observationIds]) => ({ canonicalId, observationIds })),
    reviews: union([], reviews),
    quarantined: [...quarantined.values()],
    decisions,
    state: IdentityStateSchema.parse({
      schemaVersion: 1,
      assignments: [...assignments].map(([observationId, canonicalId]) => ({
        observationId,
        canonicalId,
      })),
      overrides,
      claims: validatedClaims.filter(
        (claim) =>
          !quarantined.has(claim.observationId) ||
          state.claims.some((old) => stable(old) === stable(claim)),
      ),
      redirects: [...redirects].map(([from, to]) => ({ from, to: resolve(to) })),
    }),
  };
}
