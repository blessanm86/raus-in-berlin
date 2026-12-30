import { randomUUID } from 'node:crypto';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { PrivateStoreCompareAndSwapConflict } from './conflict.mjs';
import { isImmutableCheckpointKey } from './objects.mjs';

const pointers = new Set([
  'collector/latest.json',
  'collector/v1/latest.json',
  'collector/v2/latest.json',
  'public-programme/v1/latest.json',
]);
const revisionField = '_r2Revision';
const status = (error) => error?.$metadata?.httpStatusCode;
const maxListAttempts = 100;
const maxListKeys = 1000;

export function r2Client(env = process.env, options = {}) {
  const { requestHandler, sessionToken } = options;
  const hasSession = Object.hasOwn(options, 'sessionToken');
  const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET } = r2Credentials(env);
  if (
    !/^[a-f0-9]{32}$/.test(R2_ACCOUNT_ID ?? '') ||
    !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(R2_BUCKET ?? '') ||
    !R2_ACCESS_KEY_ID ||
    !R2_SECRET_ACCESS_KEY ||
    (hasSession &&
      (typeof sessionToken !== 'string' || !sessionToken || /[^!-~]/.test(sessionToken)))
  )
    throw Error('Invalid private R2 configuration');
  return new S3Client({
    endpoint: `https://${R2_ACCOUNT_ID}.eu.r2.cloudflarestorage.com`,
    region: 'auto',
    forcePathStyle: true,
    maxAttempts: 1,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    credentials: {
      accessKeyId: R2_ACCESS_KEY_ID,
      secretAccessKey: R2_SECRET_ACCESS_KEY,
      ...(hasSession && { sessionToken }),
    },
    ...(requestHandler !== undefined && { requestHandler }),
  });
}

function r2Credentials(env = process.env) {
  if (!Object.hasOwn(env, 'PRIVATE_STORAGE_R2')) return env;
  try {
    const credentials = JSON.parse(env.PRIVATE_STORAGE_R2);
    if (!credentials || typeof credentials !== 'object' || Array.isArray(credentials))
      throw Error();
    return credentials;
  } catch {
    throw Error('Invalid private R2 configuration');
  }
}

// Count requests before send, including failures. SDK retries are disabled so a
// request cannot bypass accounting.
export function privateR2Store({
  client = r2Client(),
  bucket = r2Credentials().R2_BUCKET,
  limits = { put: 256, delete: 1024 },
  readOnly = false,
} = {}) {
  const listLimit = Math.min(maxListAttempts, limits.list ?? maxListAttempts);
  const operations = { get: 0, head: 0, put: 0, list: 0, delete: 0 };
  let readBytes = 0,
    writtenBytes = 0,
    budgetExceeded;
  async function send(kind, Command, input, signal = AbortSignal.timeout(30000)) {
    if (budgetExceeded && ['put', 'list', 'delete'].includes(kind)) throw Error(budgetExceeded);
    if (operations[kind] >= (kind === 'list' ? listLimit : (limits[kind] ?? Infinity))) {
      budgetExceeded ??= `r2-${kind}-budget-exceeded`;
      throw Error(budgetExceeded);
    }
    operations[kind]++;
    return client.send(new Command({ Bucket: bucket, ...input }), {
      abortSignal: signal,
    });
  }
  async function inventory() {
    const files = [];
    const cursors = new Set();
    const keys = new Set();
    let cursor;
    try {
      do {
        const response = await send('list', ListObjectsV2Command, {
          ContinuationToken: cursor,
          MaxKeys: maxListKeys,
        });
        const { IsTruncated, NextContinuationToken, Contents = [], KeyCount } = response;
        if (
          typeof IsTruncated !== 'boolean' ||
          !Array.isArray(Contents) ||
          Contents.length > maxListKeys ||
          (KeyCount !== undefined && KeyCount !== Contents.length) ||
          (IsTruncated
            ? typeof NextContinuationToken !== 'string' ||
              !NextContinuationToken.trim() ||
              cursors.has(NextContinuationToken)
            : NextContinuationToken !== undefined)
        )
          throw Error();
        for (const object of Contents) {
          if (
            typeof object.Key !== 'string' ||
            !object.Key ||
            keys.has(object.Key) ||
            !Number.isSafeInteger(object.Size) ||
            object.Size < 0 ||
            !object.LastModified
          )
            throw Error();
          keys.add(object.Key);
          files.push({
            key: object.Key,
            size: object.Size,
            uploadedAt: object.LastModified.toISOString(),
          });
        }
        cursor = NextContinuationToken;
        if (cursor) cursors.add(cursor);
      } while (cursor);
      return files;
    } catch {
      throw Error(budgetExceeded ?? 'Private R2 inventory failed');
    }
  }
  async function usedBytes(reserveRescan) {
    const start = operations.list;
    const files = await inventory();
    // Estimate a rescan from actual attempts, plus one page for a possible new
    // manifest row. R2 may paginate differently; send() still enforces the cap.
    const rescanPages = operations.list - start + 1;
    if (reserveRescan && operations.list + rescanPages > listLimit)
      throw Error('Insufficient R2 LIST headroom for checkpoint inventory rescan');
    return files.reduce((sum, { size }) => sum + size, 0);
  }
  const reader = {
    usedBytes: () => usedBytes(false),
    usedBytesWithRescanHeadroom: () => usedBytes(true),
    usage: () => ({
      readBytes,
      writtenBytes,
      operations: { ...operations },
      ...(budgetExceeded ? { budgetExceeded } : {}),
    }),
    async head(key) {
      try {
        const result = await send('head', HeadObjectCommand, { Key: key });
        return { size: result.ContentLength, etag: result.ETag, uploadedAt: result.LastModified };
      } catch (error) {
        if (status(error) === 404) return null;
        throw Error('Private R2 read failed');
      }
    },
    async get(key, maxBytes) {
      let body;
      try {
        const result = await send('get', GetObjectCommand, { Key: key });
        body = result.Body;
        if (
          !body ||
          !Number.isSafeInteger(result.ContentLength) ||
          result.ContentLength > maxBytes ||
          !result.ETag
        )
          throw Error();
        const parts = [];
        let size = 0;
        for await (const chunk of body) {
          size += chunk.length;
          readBytes += chunk.length;
          if (size > maxBytes || size > result.ContentLength) throw Error();
          parts.push(chunk);
        }
        if (size !== result.ContentLength) throw Error();
        let bytes = Buffer.concat(parts);
        if (pointers.has(key)) {
          const pointer = JSON.parse(bytes);
          if (Object.hasOwn(pointer, revisionField)) {
            const { [revisionField]: revision, ...logical } = pointer;
            if (!/^[a-f0-9-]{36}$/.test(revision)) throw Error();
            bytes = Buffer.from(JSON.stringify(logical) + (bytes.at(-1) === 10 ? '\n' : ''));
          }
        }
        return { bytes, receivedBytes: size, etag: result.ETag };
      } catch (error) {
        if (status(error) === 404) return null;
        throw Error('Private R2 read failed');
      } finally {
        body?.destroy();
      }
    },
  };
  if (readOnly) return Object.freeze(reader);
  const writer = {
    ...reader,
    inventory,
    async put(key, bytes, etag, { signal } = {}) {
      try {
        if (etag !== null && (typeof etag !== 'string' || !/^"[^"\r\n]+"$/.test(etag)))
          throw Error();
        if (pointers.has(key)) {
          const pointer = JSON.parse(bytes);
          bytes = Buffer.from(
            JSON.stringify({ ...pointer, [revisionField]: randomUUID() }) +
              (bytes.at(-1) === 10 ? '\n' : ''),
          );
        }
        const result = await send(
          'put',
          PutObjectCommand,
          {
            Key: key,
            Body: bytes,
            ContentType: 'application/octet-stream',
            ...(etag === null ? { IfNoneMatch: '*' } : { IfMatch: etag }),
          },
          signal,
        );
        writtenBytes += bytes.length;
        return result;
      } catch (error) {
        if ([409, 412].includes(status(error)))
          throw new PrivateStoreCompareAndSwapConflict('Private R2 writer conflict');
        throw Error(budgetExceeded ?? 'Private R2 write failed');
      }
    },
    async compareAndSwap(key, bytes, etag) {
      try {
        await writer.put(key, bytes, etag);
        return true;
      } catch (error) {
        if (error instanceof PrivateStoreCompareAndSwapConflict) return false;
        throw error;
      }
    },
    async deleteReviewedObject(key) {
      if (!isImmutableCheckpointKey(key))
        throw Error('Only reviewed immutable checkpoint garbage may be deleted');
      try {
        await send('delete', DeleteObjectCommand, { Key: key });
      } catch {
        throw Error(
          budgetExceeded ?? 'Reviewed object deletion failed; maintenance fence retained',
        );
      }
    },
  };
  return writer;
}
