import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { immutableObjectCache } from '../checkpoints/object-cache.mjs';
import { backfillWeeklyRows } from './backfill-weekly-status.mjs';
import {
  guardPublication,
  PublicationGuardFailed,
  publishSnapshot,
  readPublicationPointer,
  rollbackSnapshotPublication,
  stageSnapshotPublication,
  stageR2Release,
} from './snapshot-publication.mjs';
import { weeklyStatusKey } from './weekly-status.mjs';

const fixture = JSON.parse(
  await readFile(new URL('./fixtures/previous.public.json', import.meta.url)),
);
const pointerKey = 'public-programme/v1/latest.json';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

test('publication requires a valid schema, at least 70% of events and at least half of providers', () => {
  const events = Array.from({ length: 7 }, (_, i) => ({
    ...fixture.events[0],
    id: `event:d95b5b20-ff93-48f0-adf2-9510da71f94${i}`,
  }));
  const seven = { ...fixture, events };
  const six = { ...fixture, events: events.slice(0, 6) };
  assert.doesNotThrow(() => guardPublication(seven, 10, 3, 6));
  assert.throws(
    () => guardPublication({ ...seven, generatedAt: 'invalid' }, 10, 3, 6),
    PublicationGuardFailed,
  );
  assert.throws(() => guardPublication(six, 10, 3, 6), PublicationGuardFailed);
  assert.throws(() => guardPublication(seven, 11, 3, 6), PublicationGuardFailed);
  assert.throws(() => guardPublication(seven, 10, 3, 7), PublicationGuardFailed);
  assert.doesNotThrow(() => guardPublication(seven, 10, 4, 7));
});

function storeFixture() {
  const objects = new Map();
  let revision = 0;
  return {
    objects,
    reads: [],
    async get(key) {
      this.reads.push(key);
      return objects.get(key) ?? null;
    },
    async head(key) {
      const bytes = objects.get(key)?.bytes;
      return bytes ? { size: bytes.length } : null;
    },
    async put(key, bytes, etag) {
      assert.equal(
        objects.get(key)?.etag ?? null,
        etag,
        'only create or overwrite the observed ETag',
      );
      objects.set(key, { bytes, etag: String(++revision) });
    },
  };
}

function version(snapshot, runId) {
  const bytes = Buffer.from(JSON.stringify(snapshot));
  const provenanceBytes = Buffer.from(
    JSON.stringify({
      sha256: sha256(bytes),
      eventCount: snapshot.events.length,
      notices: snapshot.notices.length,
      runId,
    }),
  );
  return { bytes, provenanceBytes };
}

test('R2 release staging and the web loader preserve the programme when status is invalid', async (t) => {
  const store = storeFixture();
  const root = await mkdtemp(join(tmpdir(), 'weekly-staging-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const validDir = join(root, 'valid');
  const invalidDir = join(root, 'invalid');
  const baseline = version(fixture, 'baseline');
  const next = version({ ...fixture, generatedAt: '2026-11-11T07:17:00.000Z' }, 'next');
  await publishSnapshot(store, null, next.bytes, next.provenanceBytes, baseline);
  const status = { schemaVersion: 1, runs: [] };
  store.objects.set(weeklyStatusKey, { bytes: Buffer.from(JSON.stringify(status)) });
  const env = process.env.PUBLIC_SNAPSHOT_DIR;
  process.env.PUBLIC_SNAPSHOT_DIR = validDir;
  t.after(() => {
    if (env === undefined) delete process.env.PUBLIC_SNAPSHOT_DIR;
    else process.env.PUBLIC_SNAPSHOT_DIR = env;
  });
  const staged = await stageR2Release(store, validDir);
  assert.equal(staged.weeklyStatus, true);
  const nextContentKey = sha256(sha256(next.bytes) + sha256(next.provenanceBytes));
  assert.equal(staged.publicationFingerprint, sha256(nextContentKey));
  assert.deepEqual(
    (await import('../../apps/web/src/lib/weekly-status.ts?available')).weeklyStatus,
    status,
  );
  const invalid = Buffer.from('{"schemaVersion":2,"runs":[]}');
  store.objects.set(weeklyStatusKey, { bytes: invalid });
  assert.equal((await stageR2Release(store, invalidDir)).weeklyStatus, false);
  assert.deepEqual(await readFile(join(invalidDir, 'events.public.json')), next.bytes);
  assert.deepEqual(
    await readFile(join(invalidDir, 'events.public.provenance.json')),
    next.provenanceBytes,
  );
  await assert.rejects(stat(join(invalidDir, 'weekly-status.json')), { code: 'ENOENT' });
  process.env.PUBLIC_SNAPSHOT_DIR = invalidDir;
  assert.equal(
    (await import('../../apps/web/src/lib/weekly-status.ts?unavailable')).weeklyStatus,
    null,
  );
  await writeFile(join(invalidDir, 'weekly-status.json'), invalid);
  assert.equal(
    (await import('../../apps/web/src/lib/weekly-status.ts?invalid')).weeklyStatus,
    null,
  );
});

test('weekly backfill uses the historical immutable pair instead of the current programme', async () => {
  const store = storeFixture();
  const reportId = 'run:weekly';
  const historical = version({ ...fixture, generatedAt: '2026-11-11T07:17:00.000Z' }, reportId);
  const baseline = version(fixture, 'baseline');
  const key = await publishSnapshot(
    store,
    null,
    historical.bytes,
    historical.provenanceBytes,
    baseline,
  );
  const newer = version(fixture, 'run:manual');
  await publishSnapshot(
    store,
    await readPublicationPointer(store),
    newer.bytes,
    newer.provenanceBytes,
  );
  const { rows } = await backfillWeeklyRows({
    store,
    master: { runs: [] },
    health: { runs: [] },
    runs: [
      {
        id: 245,
        head_sha: 'test-head',
        head_branch: 'main',
        status: 'completed',
        event: 'workflow_dispatch',
        display_title: 'Weekly collection (Vercel)',
      },
    ],
    jobsFor: async () => [
      {
        id: 179,
        name: 'collect',
        run_id: 245,
        started_at: '2026-11-11T07:10:00Z',
        steps: [
          {
            name: 'Restore, collect and checkpoint before public export',
            conclusion: 'success',
            started_at: '2026-11-11T07:11:00Z',
            completed_at: '2026-11-11T07:17:02Z',
          },
        ],
      },
    ],
    logFor: async () =>
      '2026-11-11T07:17:01.12Z ' +
      JSON.stringify({
        schemaVersion: 1,
        mode: 'collect-and-publish',
        sourceCommit: 'test-head',
        runId: reportId,
        publicationKey: key,
        status: 'candidate',
      }),
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].outcome, 'published');
  assert.deepEqual(
    rows[0].venues.find((v) => v.venueId === 'venue:astra-kulturhaus'),
    {
      venueId: 'venue:astra-kulturhaus',
      name: 'Astra Kulturhaus',
      health: 'degraded',
      acceptedEventCount: null,
      lastAcceptedAt: '2026-11-09T17:07:50.845Z',
    },
  );
});

test('build stages the pointer-selected pair; invalid or unreachable data do not fall back', async (t) => {
  const store = storeFixture();
  const baseline = version(fixture, 'baseline');
  const next = version({ ...fixture, generatedAt: '2026-11-11T07:17:00.000Z' }, 'next');
  const current = await publishSnapshot(store, null, next.bytes, next.provenanceBytes, baseline);
  const root = await mkdtemp(join(tmpdir(), 'snapshot-publication-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const output = join(root, 'good');
  await stageSnapshotPublication(store, output);
  assert.deepEqual(await readFile(join(output, 'events.public.json')), next.bytes);
  assert.deepEqual(
    await readFile(join(output, 'events.public.provenance.json')),
    next.provenanceBytes,
  );

  const snapshotKey = `public-programme/v1/${current}/events.public.json`;
  const outputInvalid = join(root, 'invalid');
  store.objects.set(snapshotKey, {
    bytes: Buffer.from(JSON.stringify({ ...fixture, events: null })),
  });
  await assert.rejects(stageSnapshotPublication(store, outputInvalid), { name: 'ZodError' });
  await assert.rejects(stat(outputInvalid), { code: 'ENOENT' });
  const outputUnreachable = join(root, 'unreachable');
  await assert.rejects(
    stageSnapshotPublication(
      {
        get(key) {
          if (key !== pointerKey) throw Error('R2 unreachable');
          return store.get(key);
        },
      },
      outputUnreachable,
    ),
    /R2 unreachable/,
  );
  await assert.rejects(stat(outputUnreachable), { code: 'ENOENT' });
  await assert.rejects(
    stageSnapshotPublication(storeFixture(), join(root, 'missing')),
    /Missing R2 publication pointer/,
  );
});

test('warm staging still honors a fresh pointer and refuses a missing remote pair member', async (t) => {
  const store = storeFixture();
  const baseline = version(fixture, 'baseline');
  const next = version(fixture, 'next');
  const current = await publishSnapshot(store, null, next.bytes, next.provenanceBytes, baseline);
  const root = await mkdtemp(join(tmpdir(), 'publication-cache-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  store.objectCache = immutableObjectCache(join(root, 'cache'), 'synthetic cache credential');
  await stageSnapshotPublication(store, join(root, 'cold'));
  store.reads.length = 0;
  await stageSnapshotPublication(store, join(root, 'warm'));
  assert.deepEqual(store.reads, [pointerKey]);
  assert.deepEqual(
    await readFile(join(root, 'warm/events.public.provenance.json')),
    next.provenanceBytes,
  );
  const key = `public-programme/v1/${current}/events.public.provenance.json`;
  store.objects.delete(key);
  await assert.rejects(
    stageSnapshotPublication(store, join(root, 'incomplete')),
    /Incomplete R2 publication/,
  );
  assert.equal(
    await rollbackSnapshotPublication(store, current),
    (await readPublicationPointer(store)).current,
  );
  await stageSnapshotPublication(store, join(root, 'rolled-back'));
  assert.deepEqual(
    await readFile(join(root, 'rolled-back/events.public.provenance.json')),
    baseline.provenanceBytes,
  );
});

test('rollback swaps current and previous, preserves immutable bytes and refuses a stale repeat', async () => {
  const store = storeFixture();
  // Identical snapshot bytes but different provenance still have distinct keys.
  const baseline = version(fixture, 'baseline');
  const next = version(fixture, 'next');
  const current = await publishSnapshot(store, null, next.bytes, next.provenanceBytes, baseline);
  const before = await readPublicationPointer(store);
  assert.equal(before.current, current);
  assert.notEqual(before.previous, current);
  const immutable = [...store.objects].filter(([key]) => key !== pointerKey);
  assert.equal(immutable.length, 4);
  assert.equal(await rollbackSnapshotPublication(store, current), before.previous);
  const after = await readPublicationPointer(store);
  assert.equal(after.current, before.previous);
  assert.equal(after.previous, current);
  assert.deepEqual(
    [...store.objects].filter(([key]) => key !== pointerKey),
    immutable,
  );
  await assert.rejects(
    rollbackSnapshotPublication(store, current),
    /Current R2 publication has changed/,
  );
  assert.deepEqual(await readPublicationPointer(store), after);
});
