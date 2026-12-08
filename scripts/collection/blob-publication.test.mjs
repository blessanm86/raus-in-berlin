import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PrivateBlobCompareAndSwapConflict, privateBlobStore } from '../checkpoints/vercel.mjs';
import { blobObjectCache } from '../checkpoints/object-cache.mjs';
import { backfillWeeklyRows } from './backfill-weekly-status.mjs';
import {
  guardPublication,
  PublicationGuardFailed,
  publishBlob,
  readPublicationPointer,
  rollbackBlobPublication,
  stageBlobPublication,
  stageR2Release,
} from './blob-publication.mjs';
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
  await publishBlob(store, null, next.bytes, next.provenanceBytes, baseline);
  const status = { schemaVersion: 1, runs: [] };
  store.objects.set(weeklyStatusKey, { bytes: Buffer.from(JSON.stringify(status)) });
  const env = process.env.PUBLIC_SNAPSHOT_DIR;
  process.env.PUBLIC_SNAPSHOT_DIR = validDir;
  t.after(() => {
    if (env === undefined) delete process.env.PUBLIC_SNAPSHOT_DIR;
    else process.env.PUBLIC_SNAPSHOT_DIR = env;
  });
  assert.equal((await stageR2Release(store, validDir)).weeklyStatus, true);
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
  const key = await publishBlob(
    store,
    null,
    historical.bytes,
    historical.provenanceBytes,
    baseline,
  );
  const newer = version(fixture, 'run:manual');
  await publishBlob(store, await readPublicationPointer(store), newer.bytes, newer.provenanceBytes);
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

test('private Blob CAS accepts a current weak read ETag, not a stale one', async (t) => {
  // Intercept the pinned Blob SDK's own HTTP transport; no credentials or live requests.
  const { MockAgent, getGlobalDispatcher, setGlobalDispatcher } = createRequire(
    import.meta.resolve('@vercel/blob'),
  )('undici');
  const agent = new MockAgent();
  const original = getGlobalDispatcher();
  agent.disableNetConnect();
  setGlobalDispatcher(agent);
  t.after(async () => {
    setGlobalDispatcher(original);
    await agent.close();
  });
  const blobs = new Map();
  const store = privateBlobStore(['vercel', 'blob', 'rw', 'offline', 'unused'].join('_'));
  const delivery = 'https://offline.private.blob.vercel-storage.com';
  const api = 'https://vercel.com';
  agent
    .get(delivery)
    .intercept({ method: 'GET', path: /\?cache=0$/ })
    .reply(({ path }) => {
      const object = blobs.get(new URL(path, delivery).pathname.slice(1));
      if (!object) return { statusCode: 404, data: '' };
      return {
        statusCode: 200,
        data: object.bytes.toString(),
        responseOptions: { headers: { etag: `W/${object.etag}` } },
      };
    })
    .persist();
  agent
    .get(api)
    .intercept({ method: 'PUT', path: /^\/api\/blob\/\?/ })
    .reply(({ path, body, headers }) => {
      const key = new URL(path, api).searchParams.get('pathname');
      const previous = blobs.get(key);
      if (
        headers['x-allow-overwrite'] !== (previous ? '1' : '0') ||
        headers['x-if-match'] !== previous?.etag
      )
        return { statusCode: 412, data: { error: { code: 'precondition_failed' } } };
      const bytes = Buffer.from(body);
      const etag = `"${sha256(bytes)}"`;
      blobs.set(key, { bytes, etag });
      return { statusCode: 200, data: { etag } };
    })
    .persist();

  await t.test('reads authoritative size metadata and maps an absent object to null', async () => {
    const key = 'collector/v2/objects/offline.gz';
    const metadataPath = `/api/blob?${new URLSearchParams({ url: key })}`;
    const mock = agent.get(api);
    const uploadedAt = '2026-12-07T04:00:00.000Z';
    mock
      .intercept({ method: 'GET', path: metadataPath })
      .reply(200, { size: 381, etag: '"storage-revision"', uploadedAt });
    mock
      .intercept({ method: 'GET', path: metadataPath })
      .reply(404, { error: { code: 'not_found' } });
    assert.deepEqual(await store.head(key), {
      size: 381,
      etag: '"storage-revision"',
      uploadedAt: new Date(uploadedAt),
    });
    assert.equal(await store.head(key), null);
  });

  await t.test('replaces the live publication pointer but refuses a stale publisher', async () => {
    const baseline = version(fixture, 'baseline');
    const first = version(fixture, 'first');
    const current = await publishBlob(store, null, first.bytes, first.provenanceBytes, baseline);
    const pointer = await readPublicationPointer(store);
    const next = version(fixture, 'next');
    const updated = await publishBlob(store, pointer, next.bytes, next.provenanceBytes, baseline);
    const after = await readPublicationPointer(store);
    assert.equal(after.current, updated);
    assert.equal(after.previous, current);
    const stale = version(fixture, 'stale');
    await assert.rejects(
      publishBlob(store, pointer, stale.bytes, stale.provenanceBytes, baseline),
      PrivateBlobCompareAndSwapConflict,
    );
    assert.deepEqual(await readPublicationPointer(store), after);
  });
});

test('build stages the pointer-selected pair; invalid or unreachable data do not fall back', async (t) => {
  const store = storeFixture();
  const baseline = version(fixture, 'baseline');
  const next = version({ ...fixture, generatedAt: '2026-11-11T07:17:00.000Z' }, 'next');
  const current = await publishBlob(store, null, next.bytes, next.provenanceBytes, baseline);
  const root = await mkdtemp(join(tmpdir(), 'blob-publication-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const output = join(root, 'good');
  await stageBlobPublication(store, output);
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
  await assert.rejects(stageBlobPublication(store, outputInvalid), { name: 'ZodError' });
  await assert.rejects(stat(outputInvalid), { code: 'ENOENT' });
  const outputUnreachable = join(root, 'unreachable');
  await assert.rejects(
    stageBlobPublication(
      {
        get(key) {
          if (key !== pointerKey) throw Error('Blob unreachable');
          return store.get(key);
        },
      },
      outputUnreachable,
    ),
    /Blob unreachable/,
  );
  await assert.rejects(stat(outputUnreachable), { code: 'ENOENT' });
  await assert.rejects(
    stageBlobPublication(storeFixture(), join(root, 'missing')),
    /Missing Blob publication pointer/,
  );
});

test('warm staging still honors a fresh pointer and refuses a missing remote pair member', async (t) => {
  const store = storeFixture();
  const baseline = version(fixture, 'baseline');
  const next = version(fixture, 'next');
  const current = await publishBlob(store, null, next.bytes, next.provenanceBytes, baseline);
  const root = await mkdtemp(join(tmpdir(), 'publication-cache-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  store.objectCache = blobObjectCache(join(root, 'cache'), 'synthetic cache credential');
  await stageBlobPublication(store, join(root, 'cold'));
  store.reads.length = 0;
  await stageBlobPublication(store, join(root, 'warm'));
  assert.deepEqual(store.reads, [pointerKey]);
  assert.deepEqual(
    await readFile(join(root, 'warm/events.public.provenance.json')),
    next.provenanceBytes,
  );
  const key = `public-programme/v1/${current}/events.public.provenance.json`;
  store.objects.delete(key);
  await assert.rejects(
    stageBlobPublication(store, join(root, 'incomplete')),
    /Incomplete Blob publication/,
  );
  assert.equal(
    await rollbackBlobPublication(store, current),
    (await readPublicationPointer(store)).current,
  );
  await stageBlobPublication(store, join(root, 'rolled-back'));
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
  const current = await publishBlob(store, null, next.bytes, next.provenanceBytes, baseline);
  const before = await readPublicationPointer(store);
  assert.equal(before.current, current);
  assert.notEqual(before.previous, current);
  const immutable = [...store.objects].filter(([key]) => key !== pointerKey);
  assert.equal(immutable.length, 4);
  assert.equal(await rollbackBlobPublication(store, current), before.previous);
  const after = await readPublicationPointer(store);
  assert.equal(after.current, before.previous);
  assert.equal(after.previous, current);
  assert.deepEqual(
    [...store.objects].filter(([key]) => key !== pointerKey),
    immutable,
  );
  await assert.rejects(
    rollbackBlobPublication(store, current),
    /Current Blob publication has changed/,
  );
  assert.deepEqual(await readPublicationPointer(store), after);
});
