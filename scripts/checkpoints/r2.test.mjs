import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PrivateStoreCompareAndSwapConflict } from './conflict.mjs';
import { copyVerifiedInventory, r2RequestFailure } from './r2-cutover.mjs';
import { privateR2Store, r2Client } from './r2.mjs';

const serviceError = (httpStatusCode) =>
  Object.assign(Error('raw details'), { $metadata: { httpStatusCode } });
const json = (value) => Buffer.from(JSON.stringify(value) + '\n');
const checkpoint = 'collector/v2/latest.json';
const publication = 'public-programme/v1/latest.json';

test('read-only preflight reports shape before validation without logging credential values', () => {
  const result = spawnSync(
    process.execPath,
    [fileURLToPath(new URL('./r2-cutover.mjs', import.meta.url))],
    {
      encoding: 'utf8',
      env: {
        R2_PREFLIGHT_ONLY: 'true',
        R2_ACCOUNT_ID: 'aabbcc\n',
        R2_BUCKET: 'raus-in-berlin-collector',
        R2_ACCESS_KEY_ID: '0123abcdef',
        R2_SECRET_ACCESS_KEY: '"https://fake.example"',
      },
    },
  );
  assert.equal(result.status, 1);
  const prefix = 'R2 credential shapes: ';
  assert.ok(result.stdout.startsWith(prefix));
  assert.deepEqual(JSON.parse(result.stdout.slice(prefix.length)), {
    R2_ACCOUNT_ID: {
      length: 7,
      lowercaseHex: false,
      hasWhitespace: true,
      hasQuotes: false,
      hasHttps: false,
      matchesConfirmed: false,
    },
    R2_BUCKET: {
      length: 24,
      lowercaseHex: false,
      hasWhitespace: false,
      hasQuotes: false,
      hasHttps: false,
      matchesConfirmed: true,
    },
    R2_ACCESS_KEY_ID: {
      length: 10,
      lowercaseHex: true,
      hasWhitespace: false,
      hasQuotes: false,
      hasHttps: false,
    },
    R2_SECRET_ACCESS_KEY: {
      length: 22,
      lowercaseHex: false,
      hasWhitespace: false,
      hasQuotes: true,
      hasHttps: true,
    },
  });
  assert.equal(result.stderr, 'R2 cutover qualification failed; live backend unchanged\n');
});

test('endpoint diagnostics choose the exact account hosts without emitting provider error text', async () => {
  const account = 'a'.repeat(32);
  const env = {
    R2_ACCOUNT_ID: account,
    R2_ACCESS_KEY_ID: 'synthetic-key',
    R2_SECRET_ACCESS_KEY: 'synthetic-secret',
    R2_BUCKET: 'synthetic-bucket',
  };
  const eu = r2Client(env);
  const global = r2Client(env, 'default');
  try {
    assert.equal((await eu.config.endpoint()).hostname, `${account}.eu.r2.cloudflarestorage.com`);
    assert.equal((await global.config.endpoint()).hostname, `${account}.r2.cloudflarestorage.com`);
    const error = Object.assign(Error('Jurisdiction denied for synthetic-secret'), {
      name: 'InvalidArgument',
      $metadata: { httpStatusCode: 400 },
    });
    assert.deepEqual(r2RequestFailure(error), {
      httpStatus: 400,
      reason: 'InvalidArgument',
      hint: 'jurisdiction',
    });
  } finally {
    eu.destroy();
    global.destroy();
  }
});

test('content-derived ETags reject old writers after checkpoint fence release and publication rollback', async () => {
  const objects = new Map();
  const client = {
    async send({ constructor, input }) {
      const existing = objects.get(input.Key);
      switch (constructor.name) {
        case 'PutObjectCommand': {
          assert.ok(input.IfNoneMatch === '*' || input.IfMatch);
          if (input.IfNoneMatch === '*' ? existing : input.IfMatch !== existing?.ETag)
            throw serviceError(412);
          const ETag = `"${createHash('md5').update(input.Body).digest('hex')}"`;
          objects.set(input.Key, { ETag, bytes: input.Body });
          return { ETag };
        }
        case 'GetObjectCommand':
          if (!existing) throw serviceError(404);
          return {
            ETag: existing.ETag,
            ContentLength: existing.bytes.length,
            Body: Readable.from([existing.bytes]),
          };
        default:
          assert.fail(constructor.name);
      }
    },
  };
  const store = privateR2Store({ client });
  for (const [key, a, b] of [
    [checkpoint, json({ manifest: 'A' }), json({ manifest: 'A', maintenance: { token: 'fence' } })],
    [publication, json({ current: 'A', previous: 'B' }), json({ current: 'B', previous: 'A' })],
  ]) {
    await store.put(key, a, null);
    await assert.rejects(store.put(key, b, null), PrivateStoreCompareAndSwapConflict);
    const stale = await store.get(key, 1024);
    await store.put(key, b, stale.etag);
    const intermediate = await store.get(key, 1024);
    assert.deepEqual(intermediate.bytes, b);
    await store.put(key, a, intermediate.etag);
    const current = await store.get(key, 1024);
    assert.deepEqual(current.bytes, a);
    assert.notEqual(current.etag, stale.etag);
    await assert.rejects(store.put(key, b, stale.etag), PrivateStoreCompareAndSwapConflict);
  }
});

test('bounded GET closes an overlong response, and exhausted PUT/list budgets stop before sending', async () => {
  const sent = [];
  const stream = Readable.from([Buffer.from('unexpected')]);
  const client = {
    async send({ constructor, input }) {
      sent.push(constructor.name);
      if (constructor.name === 'GetObjectCommand')
        return { ETag: '"tag"', ContentLength: 2, Body: stream };
      if (constructor.name === 'ListObjectsV2Command') {
        assert.deepEqual(input.ContinuationToken, sent.length === 3 ? undefined : 'page-2');
        return {
          IsTruncated: true,
          NextContinuationToken: sent.length === 3 ? 'page-2' : 'page-3',
        };
      }
      return {};
    },
  };
  const store = privateR2Store({ client, limits: { put: 1, list: 2 } });
  await assert.rejects(store.get('immutable', 2), /Private R2 read failed/);
  assert.equal(stream.destroyed, true);
  await store.put('immutable', Buffer.from('data'), null);
  await assert.rejects(store.inventory(), /r2-list-budget-exceeded/);
  await assert.rejects(store.put('immutable', Buffer.alloc(1), null), /r2-list-budget-exceeded/);
  await assert.rejects(store.deleteReviewedObject(checkpoint), /Only reviewed immutable/);
  assert.deepEqual(sent, [
    'GetObjectCommand',
    'PutObjectCommand',
    'ListObjectsV2Command',
    'ListObjectsV2Command',
  ]);
  assert.deepEqual(store.usage(), {
    readBytes: 10,
    writtenBytes: 4,
    operations: { get: 1, head: 0, put: 1, list: 2, delete: 0 },
    budgetExceeded: 'r2-list-budget-exceeded',
  });
});

test('copy cold-verifies every object, puts authority last and refuses same-size corruption', async () => {
  const origin = new Map([
    [checkpoint, json({ manifest: 'A' })],
    ['payload', Buffer.from('data')],
    [publication, json({ current: 'A' })],
  ]);
  const target = new Map();
  const writes = [];
  const reader = (objects) => ({
    inventory: async () => [...objects].map(([key, bytes]) => ({ key, size: bytes.length })),
    get: async (key) => (objects.has(key) ? { bytes: objects.get(key), etag: '"pinned"' } : null),
  });
  const destination = {
    ...reader(target),
    put: async (key, bytes, etag) => {
      assert.equal(etag, null);
      assert.ok(!target.has(key));
      writes.push(key);
      target.set(key, key === 'payload' ? Buffer.from('oops') : bytes);
    },
  };
  assert.deepEqual(
    await copyVerifiedInventory(reader(origin), destination, { preflightOnly: true }),
    {
      preflightOnly: true,
      sourceObjects: 3,
      sourceBytes: 37,
      destinationObjects: 0,
    },
  );
  assert.deepEqual(writes, []);
  await assert.rejects(copyVerifiedInventory(reader(origin), destination), /hash mismatch/);
  assert.deepEqual(writes, ['payload']);
  target.set('payload', origin.get('payload'));
  const result = await copyVerifiedInventory(reader(origin), destination);
  assert.deepEqual(writes, ['payload', checkpoint, publication]);
  assert.deepEqual(result, { verifiedObjects: 3, verifiedBytes: 37 });
  assert.deepEqual(target, origin);
});
