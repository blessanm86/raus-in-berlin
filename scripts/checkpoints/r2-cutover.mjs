import { isDeepStrictEqual } from 'node:util';
import { HeadBucketCommand } from '@aws-sdk/client-s3';
import { PrivateStoreCompareAndSwapConflict } from './conflict.mjs';
import { privateBlobStore } from './vercel.mjs';
import { privateR2Store, r2Client } from './r2.mjs';
import { sha256 } from './store.mjs';

const maxObjects = 10_000;
const maxTotalBytes = 750 * 1024 ** 2;
const maxObjectBytes = 128 * 1024 ** 2;
const authority = (key) =>
  /^(?:collector\/(?:v[12]\/)?|public-programme\/v1\/)latest\.json$/.test(key);
class CutoverRefusal extends Error {}
const stop = (message) => {
  throw new CutoverRefusal(message);
};

async function checked(reason, action) {
  try {
    return await action();
  } catch {
    stop(reason);
  }
}

// Never modify Blob. Install authority last, only after all payloads were read
// back from R2. A partial copy can resume only on exact matching bytes.
export async function copyVerifiedInventory(source, destination, { preflightOnly = false } = {}) {
  const listing = await checked('Blob inventory request failed', source.inventory);
  const files = listing.sort((a, b) => a.key.localeCompare(b.key));
  const expected = new Map(files.map(({ key, size }) => [key, size]));
  const bytes = files.reduce((sum, file) => sum + file.size, 0);
  if (
    files.length > maxObjects ||
    expected.size !== files.length ||
    bytes > maxTotalBytes ||
    files.some(({ size }) => !Number.isSafeInteger(size) || size < 0 || size > maxObjectBytes) ||
    !expected.has('collector/v2/latest.json') ||
    !expected.has('public-programme/v1/latest.json')
  )
    stop('Blob inventory failed R2 copy preflight');

  async function inventory(exact) {
    const existing = new Map();
    for (const { key, size } of await checked(
      'R2 inventory request or response failed',
      destination.inventory,
    )) {
      if (existing.has(key) || size !== expected.get(key)) stop('Unexpected R2 inventory');
      existing.set(key, size);
    }
    if (exact && existing.size !== expected.size) stop('Incomplete R2 inventory');
    return existing;
  }
  const existing = await inventory(false);
  const authorities = new Map();
  for (const { key, size } of files.filter(({ key }) => authority(key))) {
    const value = await checked('Blob authority read failed', () => source.get(key, size));
    if (!value || !value.etag || value.bytes.length !== size)
      stop('Blob authority absent or changed size');
    const pointer = await checked('Blob authority is not JSON', () => JSON.parse(value.bytes));
    if (!pointer || typeof pointer !== 'object' || pointer.maintenance)
      stop('Blob authority invalid or fenced');
    authorities.set(key, value);
  }
  async function verifySource() {
    const fresh = (await checked('Blob inventory recheck failed', source.inventory)).sort((a, b) =>
      a.key.localeCompare(b.key),
    );
    if (!isDeepStrictEqual(fresh, files)) stop('Blob inventory changed during R2 copy');
    for (const [key, { bytes, etag }] of authorities) {
      const current = await source.get(key, bytes.length);
      if (current?.etag !== etag || !current.bytes.equals(bytes))
        stop('Blob authority changed during R2 copy');
    }
  }
  if (preflightOnly) {
    await verifySource();
    return {
      preflightOnly,
      sourceObjects: files.length,
      sourceBytes: bytes,
      destinationObjects: existing.size,
    };
  }
  async function copy({ key, size }) {
    const from =
      authorities.get(key) ??
      (await checked('Blob object read failed', () => source.get(key, size)));
    if (!from || from.bytes.length !== size) stop('Blob object changed during R2 copy');
    if (!existing.has(key)) {
      try {
        await destination.put(key, from.bytes, null);
      } catch (error) {
        if (!(error instanceof PrivateStoreCompareAndSwapConflict)) stop('R2 object write failed');
      }
    }
    const to = await checked('R2 object readback failed', () => destination.get(key, size));
    if (!to || sha256(to.bytes) !== sha256(from.bytes)) stop('R2 copy hash mismatch');
  }
  // Small bounded batches leave plenty of memory for large archive objects.
  const payloads = files.filter(({ key }) => !authority(key));
  for (let i = 0; i < payloads.length; i += 4) {
    const results = await Promise.allSettled(payloads.slice(i, i + 4).map(copy));
    const failure = results.find(({ status }) => status === 'rejected');
    if (failure) throw failure.reason;
  }
  await verifySource();
  for (const file of files.filter(({ key }) => authority(key))) await copy(file);
  await verifySource();
  await inventory(true);
  return { verifiedObjects: files.length, verifiedBytes: bytes };
}

function r2CredentialShapes(env) {
  const expected = {
    R2_ACCOUNT_ID: '4ff4613caf042a30f39c723e45e82709',
    R2_BUCKET: 'raus-in-berlin-collector',
    R2_ACCESS_KEY_ID: null,
    R2_SECRET_ACCESS_KEY: null,
  };
  return Object.fromEntries(
    Object.entries(expected).map(([name, confirmed]) => {
      const value = env[name] ?? '';
      return [
        name,
        {
          length: value.length,
          lowercaseHex: value.length > 0 && !/[^a-f0-9]/.test(value),
          hasWhitespace: /\s/.test(value),
          hasQuotes: /['"]/.test(value),
          hasHttps: value.includes('https://'),
          ...(confirmed === null ? {} : { matchesConfirmed: value === confirmed }),
        },
      ];
    }),
  );
}

export function r2RequestFailure(error) {
  const httpStatus = error?.$metadata?.httpStatusCode;
  const message = typeof error?.message === 'string' ? error.message : '';
  return {
    httpStatus: Number.isSafeInteger(httpStatus) ? httpStatus : null,
    reason: [
      'AccessDenied',
      'NoSuchBucket',
      'InvalidAccessKeyId',
      'SignatureDoesNotMatch',
      'AuthorizationHeaderMalformed',
      'InvalidArgument',
      'NotImplemented',
      'TimeoutError',
    ].includes(error?.name)
      ? error.name
      : 'unclassified',
    hint: /jurisdiction|location constraint/i.test(message)
      ? 'jurisdiction'
      : /access key|secret key|credential|authoriz|signature|token/i.test(message)
        ? 'authentication'
        : /account/i.test(message)
          ? 'account'
          : /bucket/i.test(message)
            ? 'bucket'
            : /max-keys|list-type|continuation-token/i.test(message)
              ? 'listing-parameter'
              : 'unclassified',
  };
}

async function probeR2Bucket(jurisdiction, client, bucket) {
  try {
    const result = await client.send(new HeadBucketCommand({ Bucket: bucket }), {
      abortSignal: AbortSignal.timeout(10000),
    });
    return { jurisdiction, httpStatus: result.$metadata.httpStatusCode, reason: 'ok' };
  } catch (error) {
    return { jurisdiction, ...r2RequestFailure(error) };
  }
}

if (import.meta.main) {
  let destination, client, requestFailure;
  const preflightOnly = process.env.R2_PREFLIGHT_ONLY === 'true';
  try {
    if (preflightOnly)
      console.log('R2 credential shapes:', JSON.stringify(r2CredentialShapes(process.env)));
    client = r2Client();
    destination = privateR2Store({
      client: {
        async send(command, options) {
          try {
            return await client.send(command, options);
          } catch (error) {
            const httpStatus = error?.$metadata?.httpStatusCode;
            if (httpStatus !== 412)
              requestFailure = {
                operation: command.constructor.name,
                ...r2RequestFailure(error),
              };
            throw error;
          }
        },
      },
      rawCopy: true,
      limits: { put: preflightOnly ? 0 : maxObjects, list: 25, delete: 0 },
    });
    const source = privateBlobStore();
    const verified = await copyVerifiedInventory(
      { get: source.get, inventory: source.inventory },
      destination,
      { preflightOnly },
    );
    console.log(JSON.stringify(verified));
  } catch (error) {
    console.error('R2 cutover qualification failed; live backend unchanged');
    if (error instanceof CutoverRefusal) console.error('Cutover stop:', error.message);
    if (requestFailure) console.error('R2 request failure:', JSON.stringify(requestFailure));
    if (preflightOnly && requestFailure?.operation === 'ListObjectsV2Command') {
      const defaultClient = r2Client(process.env, 'default');
      try {
        const bucket = process.env.R2_BUCKET;
        const probes = await Promise.all([
          probeR2Bucket('eu', client, bucket),
          probeR2Bucket('default', defaultClient, bucket),
        ]);
        console.log('R2 read-only HeadBucket probes:', JSON.stringify(probes));
      } finally {
        defaultClient.destroy();
      }
    }
    process.exitCode = 1;
  } finally {
    if (destination) console.log('R2 copy usage:', JSON.stringify(destination.usage()));
    client?.destroy();
  }
}
