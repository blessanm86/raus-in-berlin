import {
  get,
  head,
  put,
  list,
  del,
  BlobNotFoundError,
  BlobPreconditionFailedError,
} from '@vercel/blob';
import { blobObjectCache } from './object-cache.mjs';
import { PrivateStoreCompareAndSwapConflict } from './conflict.mjs';

export { PrivateStoreCompareAndSwapConflict as PrivateBlobCompareAndSwapConflict };
// No raw SDK errors escape the adapter: response messages can contain credentialed URLs.
export function privateBlobReader(token = process.env.BLOB_READ_WRITE_TOKEN) {
  if (!token || !token.startsWith('vercel_blob_rw_'))
    throw new Error('A dedicated private Blob store credential is required');
  if (process.env.VERCEL_BLOB_API_URL || process.env.NEXT_PUBLIC_VERCEL_BLOB_API_URL)
    throw new Error('Blob endpoint overrides are forbidden');
  const cacheDirectory = process.env.BLOB_OBJECT_CACHE_DIR;
  return Object.freeze({
    objectCache: cacheDirectory ? blobObjectCache(cacheDirectory, token) : undefined,
    async head(key) {
      try {
        const metadata = await head(key, { token, abortSignal: AbortSignal.timeout(30000) });
        return { size: metadata.size, etag: metadata.etag, uploadedAt: metadata.uploadedAt };
      } catch (e) {
        if (e instanceof BlobNotFoundError) return null;
        throw new Error('Private Blob read failed');
      }
    },
    async get(key, maxBytes, options = {}) {
      try {
        // Only immutable content-addressed objects may opt into caching. Authority stays fresh.
        const immutable = /^collector\/v2\/(objects|manifests)\/[a-f0-9]{64}\.(json|gz)$/.test(key);
        const result = await get(key, {
          token,
          access: 'private',
          useCache: immutable && options.useCache === true,
          abortSignal: AbortSignal.timeout(30000),
        });
        if (!result) return null;
        if (result.statusCode !== 200 || result.blob.size > maxBytes) throw new Error();
        const reader = result.stream.getReader();
        const parts = [];
        let size = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.length;
            if (size > maxBytes) throw new Error();
            parts.push(value);
          }
        } finally {
          await reader.cancel();
        }
        return { bytes: Buffer.concat(parts), etag: result.blob.etag };
      } catch (e) {
        if (e instanceof BlobNotFoundError) return null;
        throw new Error('Private Blob read failed');
      }
    },
  });
}
// Mutating operations remain a separate capability; evidence export imports only the reader.
export function privateBlobStore(token = process.env.BLOB_READ_WRITE_TOKEN) {
  const reader = privateBlobReader(token);
  return {
    ...reader,
    async put(key, bytes, etag) {
      try {
        // Private GET can weaken the validator for compression; PUT compares the
        // quoted storage tag. Preserve the caller's revision, not a fresh read.
        const ifMatch = etag === null ? null : etag.replace(/^W\/"/, '"');
        if (ifMatch === '') throw new Error('A conditional overwrite requires an ETag');
        return await put(key, bytes, {
          token,
          access: 'private',
          addRandomSuffix: false,
          allowOverwrite: ifMatch !== null,
          ...(ifMatch === null ? {} : { ifMatch }),
          contentType: 'application/octet-stream',
        });
      } catch (error) {
        if (error instanceof BlobPreconditionFailedError)
          throw new PrivateStoreCompareAndSwapConflict('Private Blob writer conflict');
        throw new Error('Private Blob write failed or checkpoint writer conflict');
      }
    },
    async inventory() {
      try {
        let cursor;
        const files = [];
        let pages = 0;
        do {
          const result = await list({ token, cursor, limit: 1000 });
          for (const b of result.blobs)
            files.push({ key: b.pathname, size: b.size, uploadedAt: b.uploadedAt.toISOString() });
          cursor = result.hasMore ? result.cursor : undefined;
          if (++pages > 100 || (result.hasMore && !cursor)) throw Error();
        } while (cursor);
        return files;
      } catch {
        throw Error('Private Blob inventory failed');
      }
    },
    async deleteReviewedObject(key) {
      if (
        !/^collector\/(?:v2\/(?:objects\/[a-f0-9]{64}\.gz|manifests\/[a-f0-9]{64}\.json)|v1\/(?:archives\/[a-f0-9]{64}\.json\.gz|manifests\/[a-f0-9]{64}\.json))$/.test(
          key,
        )
      )
        throw Error('Only reviewed immutable checkpoint garbage may be deleted');
      try {
        await del(key, { token });
      } catch {
        throw Error('Reviewed object deletion failed; maintenance fence retained');
      }
    },
    async usedBytes() {
      try {
        let cursor;
        let used = 0;
        let pages = 0;
        do {
          const result = await list({ token, cursor, limit: 1000 });
          for (const b of result.blobs) used += b.size;
          cursor = result.hasMore ? result.cursor : undefined;
          if (++pages > 100 || (result.hasMore && !cursor)) throw new Error();
        } while (cursor);
        return used;
      } catch {
        throw new Error('Private Blob quota inventory failed');
      }
    },
  };
}
