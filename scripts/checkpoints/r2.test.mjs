import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { PrivateStoreCompareAndSwapConflict } from './conflict.mjs';
import { privateStorage } from './private-storage.mjs';
import { privateR2Store, r2Client } from './r2.mjs';

const serviceError = (httpStatusCode) =>
  Object.assign(Error('raw details'), { $metadata: { httpStatusCode } });
const json = (value) => Buffer.from(JSON.stringify(value) + '\n');
const checkpoint = 'collector/v2/latest.json';
const publication = 'public-programme/v1/latest.json';

const credentials = {
  R2_ACCOUNT_ID: 'a'.repeat(32),
  R2_ACCESS_KEY_ID: 'synthetic-key',
  R2_SECRET_ACCESS_KEY: 'synthetic-secret',
  R2_BUCKET: 'synthetic-bucket',
};

test('the R2 client uses the EU account endpoint without SDK retries', async (t) => {
  const client = r2Client({
    PRIVATE_STORAGE_R2: JSON.stringify({
      ...credentials,
      R2_SESSION_TOKEN: 'unused-hosted-field',
      sessionToken: 'unused-sdk-field',
    }),
    AWS_SESSION_TOKEN: 'unused-aws-field',
  });
  t.after(() => client.destroy());
  assert.equal(
    (await client.config.endpoint()).hostname,
    `${credentials.R2_ACCOUNT_ID}.eu.r2.cloudflarestorage.com`,
  );
  assert.equal(await client.config.maxAttempts(), 1);
  const identity = await client.config.credentials();
  assert.equal(identity.accessKeyId, credentials.R2_ACCESS_KEY_ID);
  assert.equal(identity.secretAccessKey, credentials.R2_SECRET_ACCESS_KEY);
  assert.equal(identity.sessionToken, undefined);
});

test('private storage requires explicit R2 and keeps the read-only capability', (t) => {
  const env = process.env;
  for (const key of ['PRIVATE_STORAGE_BACKEND', 'PRIVATE_STORAGE_R2']) {
    const previous = env[key];
    t.after(() => {
      if (previous === undefined) delete env[key];
      else env[key] = previous;
    });
  }
  env.PRIVATE_STORAGE_R2 = JSON.stringify(credentials);
  delete env.PRIVATE_STORAGE_BACKEND;
  assert.throws(() => privateStorage(), /PRIVATE_STORAGE_BACKEND must be r2/);
  env.PRIVATE_STORAGE_BACKEND = 'blob';
  assert.throws(() => privateStorage(), /PRIVATE_STORAGE_BACKEND must be r2/);
  env.PRIVATE_STORAGE_BACKEND = 'r2';
  const reader = privateStorage({ readOnly: true });
  assert.equal(Object.isFrozen(reader), true);
  assert.equal(typeof reader.get, 'function');
  assert.equal(typeof reader.usedBytes, 'function');
  for (const key of ['put', 'deleteReviewedObject', 'inventory'])
    assert.equal(key in reader, false);
  assert.equal(typeof privateStorage().put, 'function');
});

test('read-only R2 quota refuses incomplete or malformed pagination', async (t) => {
  for (const [name, secondPage, error] of [
    ['missing truncation flag', {}, /Private R2 inventory failed/],
    ['missing next token', { IsTruncated: true }, /Private R2 inventory failed/],
    [
      'looping token',
      { IsTruncated: true, NextContinuationToken: 'page-2' },
      /Private R2 inventory failed/,
    ],
    [
      'token on final page',
      { IsTruncated: false, NextContinuationToken: 'page-3' },
      /Private R2 inventory failed/,
    ],
    ['budget exhausted', null, /r2-list-budget-exceeded/],
  ])
    await t.test(name, async () => {
      const tokens = [];
      const store = privateR2Store({
        bucket: 'synthetic',
        limits: { list: secondPage ? 2 : 1 },
        readOnly: true,
        client: {
          async send({ constructor, input }) {
            assert.equal(constructor.name, 'ListObjectsV2Command');
            tokens.push(input.ContinuationToken);
            return tokens.length === 1
              ? {
                  IsTruncated: true,
                  NextContinuationToken: 'page-2',
                  Contents: [{ Key: 'other/receipt', Size: 137, LastModified: new Date(0) }],
                }
              : secondPage;
          },
        },
      });
      await assert.rejects(store.usedBytes(), error);
      assert.deepEqual(tokens, secondPage ? [undefined, 'page-2'] : [undefined]);
    });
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
