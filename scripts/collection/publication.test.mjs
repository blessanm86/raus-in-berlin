import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { composePublication } from './publication.mjs';
const original = JSON.parse(
  readFileSync(new URL('./fixtures/previous.public.json', import.meta.url)),
);
const now = original.generatedAt;
const failed = original.coverage.find((p) => p.venueId === 'venue:astra-kulturhaus');
const locations = original.locations.filter((l) => l.venueId === failed.venueId).map((l) => l.id);
const fallback = original.events.find(
  (e) =>
    e.locationIds.some((id) => locations.includes(id)) &&
    e.schedule.show.localDate > original.localDate,
);
const base = () => {
  const fresh = structuredClone(original);
  fresh.events = fresh.events.filter((e) => e.id !== fallback.id);
  return fresh;
};
test('failed venue retains original facts, IDs and confirmation time with explicit degradation', () => {
  const fresh = base();
  const result = composePublication({ fresh, previous: original, collectedAt: now, now });
  const e = result.snapshot.events.find((e) => e.id === fallback.id);
  assert.ok(e);
  assert.equal(e.title, fallback.title);
  assert.deepEqual(e.schedule, fallback.schedule);
  assert.equal(e.freshness.lastConfirmedAt, fallback.freshness.lastConfirmedAt);
  assert.equal(e.freshness.state, 'stale');
  assert.ok(e.freshness.warnings.includes('source-degraded'));
});
test('healthy source absence does not revive previous records', () => {
  const fresh = base();
  const healthy = fresh.coverage.find((p) => p.health === 'healthy');
  Object.assign(
    fresh.coverage.find((p) => p.providerId === failed.providerId),
    structuredClone(healthy),
    { providerId: failed.providerId, venueId: failed.venueId },
  );
  // Partitions are valid scoped locations, but belonging provider identity is unchanged.
  const result = composePublication({ fresh, previous: original, collectedAt: now, now });
  assert.ok(!result.snapshot.events.some((e) => e.id === fallback.id));
});
test('single-venue run never invents attempts or refreshed confirmation times for other venues', () => {
  const fresh = base();
  const later = '2026-11-12T07:00:00.000Z';
  const retried = fresh.coverage.find((p) => p.venueId === 'venue:cassiopeia');
  retried.lastAttemptAt = retried.lastAcceptedAt = later;
  const result = composePublication({ fresh, previous: original, collectedAt: later, now: later });
  const e = result.snapshot.events.find((e) => e.id === fallback.id);
  assert.equal(e.freshness.lastAttemptAt, failed.lastAttemptAt);
  assert.equal(e.freshness.lastConfirmedAt, fallback.freshness.lastConfirmedAt);
  assert.equal(result.snapshot.generatedAt, later);
  assert.equal(e.title, fallback.title);
  assert.deepEqual(e.schedule, fallback.schedule);
  assert.deepEqual(
    result.snapshot.coverage.find((p) => p.providerId === failed.providerId),
    failed,
  );
  assert.equal(
    result.snapshot.coverage.find((p) => p.providerId === retried.providerId).lastAcceptedAt,
    later,
  );
});
test('expired fallback is removed and corrupt input cannot produce a candidate', () => {
  const later = '2100-01-01T00:00:00.000Z';
  const result = composePublication({
    fresh: base(),
    previous: original,
    collectedAt: now,
    now: later,
  });
  assert.equal(result.snapshot.events.length, 0);
  assert.throws(() => composePublication({ fresh: {}, previous: original, collectedAt: now, now }));
  assert.throws(() =>
    composePublication({ fresh: base(), previous: original, collectedAt: 'bad', now }),
  );
});
test('publication uses actual collection time, not export/build time; duplicate IDs remain unique', () => {
  const result = composePublication({
    fresh: original,
    previous: original,
    collectedAt: now,
    now: '2026-11-12T07:00:00.000Z',
  });
  assert.equal(result.snapshot.generatedAt, now);
  assert.equal(
    new Set(result.snapshot.events.map((e) => e.id)).size,
    result.snapshot.events.length,
  );
});

test('reviewed aliases suppress retired rows even when failed-source fallback is active', () => {
  const previous = structuredClone(original);
  previous.events = [
    structuredClone(fallback),
    { ...structuredClone(fallback), id: 'event:unrelated' },
  ];
  const fresh = structuredClone(original);
  fresh.events = [
    { ...structuredClone(fallback), id: 'event:reviewed-target', aliases: [fallback.id] },
  ];
  const out = composePublication({ fresh, previous, collectedAt: now, now });
  assert.deepEqual(
    new Set(out.snapshot.events.map((e) => e.id)),
    new Set(['event:reviewed-target', 'event:unrelated']),
  );
  assert.equal(out.retained, 1);
  assert.equal(
    out.snapshot.events.find((e) => e.id === 'event:unrelated').freshness.lastConfirmedAt,
    fallback.freshness.lastConfirmedAt,
  );
});
