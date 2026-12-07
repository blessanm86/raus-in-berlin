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

const pointers = new Set([
  'collector/latest.json',
  'collector/v1/latest.json',
  'collector/v2/latest.json',
  'public-programme/v1/latest.json',
]);
const reviewedKey =
  /^collector\/(?:v2\/(?:objects\/[a-f0-9]{64}\.gz|manifests\/[a-f0-9]{64}\.json)|v1\/(?:archives\/[a-f0-9]{64}\.json\.gz|manifests\/[a-f0-9]{64}\.json))$/;
const revisionField = '_r2Revision';
const status = (error) => error?.$metadata?.httpStatusCode;

export function r2Client(env = process.env, jurisdiction = 'eu') {
  const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET } = r2Credentials(env);
  if (
    !/^[a-f0-9]{32}$/.test(R2_ACCOUNT_ID ?? '') ||
    !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(R2_BUCKET ?? '') ||
    !R2_ACCESS_KEY_ID ||
    !R2_SECRET_ACCESS_KEY
  )
    throw Error('Invalid private R2 configuration');
  return new S3Client({
    endpoint: `https://${R2_ACCOUNT_ID}${jurisdiction === 'default' ? '' : '.eu'}.r2.cloudflarestorage.com`,
    region: 'auto',
    forcePathStyle: true,
    maxAttempts: 1,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY },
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

// Production and copy have different fixed ceilings. Count requests before send,
// including failures; disable SDK retries so a request cannot bypass accounting.
export function privateR2Store({
  client = r2Client(),
  bucket = r2Credentials().R2_BUCKET,
  limits = { put: 256, list: 100, delete: 1024 },
  readOnly = false,
  rawCopy = false,
} = {}) {
  const operations = { get: 0, head: 0, put: 0, list: 0, delete: 0 };
  let readBytes = 0,
    writtenBytes = 0,
    budgetExceeded;
  async function send(kind, Command, input) {
    if (budgetExceeded && ['put', 'list', 'delete'].includes(kind)) throw Error(budgetExceeded);
    if (operations[kind] >= (limits[kind] ?? Infinity)) {
      budgetExceeded ??= `r2-${kind}-budget-exceeded`;
      throw Error(budgetExceeded);
    }
    operations[kind]++;
    return client.send(new Command({ Bucket: bucket, ...input }), {
      abortSignal: AbortSignal.timeout(30000),
    });
  }
  async function inventory() {
    const files = [];
    const cursors = new Set();
    let cursor;
    try {
      do {
        const response = await send('list', ListObjectsV2Command, {
          ContinuationToken: cursor,
          MaxKeys: 1000,
        });
        for (const object of response.Contents ?? []) {
          if (
            !object.Key ||
            !Number.isSafeInteger(object.Size) ||
            object.Size < 0 ||
            !object.LastModified
          )
            throw Error();
          files.push({
            key: object.Key,
            size: object.Size,
            uploadedAt: object.LastModified.toISOString(),
          });
        }
        cursor = response.IsTruncated ? response.NextContinuationToken : undefined;
        if (response.IsTruncated && (!cursor || cursors.has(cursor))) throw Error();
        cursors.add(cursor);
      } while (cursor);
      return files;
    } catch {
      throw Error(budgetExceeded ?? 'Private R2 inventory failed');
    }
  }
  const reader = {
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
        if (!rawCopy && pointers.has(key)) {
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
  return {
    ...reader,
    inventory,
    async usedBytes() {
      return (await inventory()).reduce((sum, { size }) => sum + size, 0);
    },
    async put(key, bytes, etag) {
      try {
        if (etag !== null && (typeof etag !== 'string' || !/^"[^"\r\n]+"$/.test(etag)))
          throw Error();
        if (rawCopy && etag !== null) throw Error();
        if (!rawCopy && pointers.has(key)) {
          const pointer = JSON.parse(bytes);
          bytes = Buffer.from(
            JSON.stringify({ ...pointer, [revisionField]: randomUUID() }) +
              (bytes.at(-1) === 10 ? '\n' : ''),
          );
        }
        const result = await send('put', PutObjectCommand, {
          Key: key,
          Body: bytes,
          ContentType: 'application/octet-stream',
          ...(etag === null ? { IfNoneMatch: '*' } : { IfMatch: etag }),
        });
        writtenBytes += bytes.length;
        return result;
      } catch (error) {
        if ([409, 412].includes(status(error)))
          throw new PrivateStoreCompareAndSwapConflict('Private R2 writer conflict');
        throw Error(budgetExceeded ?? 'Private R2 write failed');
      }
    },
    async deleteReviewedObject(key) {
      if (!reviewedKey.test(key))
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
}
