import { isDeepStrictEqual } from 'node:util';
import { PrivateStoreCompareAndSwapConflict } from './conflict.mjs';
import { privateBlobStore } from './vercel.mjs';
import { privateR2Store, r2Client } from './r2.mjs';
import { sha256 } from './store.mjs';

const maxObjects = 10_000;
const maxTotalBytes = 750 * 1024 ** 2;
const maxObjectBytes = 128 * 1024 ** 2;
const authority = (key) =>
  /^(?:collector\/(?:v[12]\/)?|public-programme\/v1\/)latest\.json$/.test(key);

// Never modify Blob. Install authority last, only after all payloads were read
// back from R2. A partial copy can resume only on exact matching bytes.
export async function copyVerifiedInventory(source, destination) {
  const files = (await source.inventory()).sort((a, b) => a.key.localeCompare(b.key));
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
    throw Error('Blob inventory failed R2 copy preflight');

  async function inventory(exact) {
    const existing = new Map();
    for (const { key, size } of await destination.inventory()) {
      if (existing.has(key) || size !== expected.get(key)) throw Error('Unexpected R2 inventory');
      existing.set(key, size);
    }
    if (exact && existing.size !== expected.size) throw Error('Incomplete R2 inventory');
    return existing;
  }
  const existing = await inventory(false);
  const authorities = new Map();
  for (const { key, size } of files.filter(({ key }) => authority(key))) {
    const value = await source.get(key, size);
    if (!value || !value.etag || value.bytes.length !== size || JSON.parse(value.bytes).maintenance)
      throw Error('Blob authority absent or fenced');
    authorities.set(key, value);
  }
  async function verifySource() {
    const fresh = (await source.inventory()).sort((a, b) => a.key.localeCompare(b.key));
    if (!isDeepStrictEqual(fresh, files)) throw Error('Blob inventory changed during R2 copy');
    for (const [key, { bytes, etag }] of authorities) {
      const current = await source.get(key, bytes.length);
      if (current?.etag !== etag || !current.bytes.equals(bytes))
        throw Error('Blob authority changed during R2 copy');
    }
  }
  async function copy({ key, size }) {
    const from = authorities.get(key) ?? (await source.get(key, size));
    if (!from || from.bytes.length !== size) throw Error('Blob object changed during R2 copy');
    if (!existing.has(key)) {
      try {
        await destination.put(key, from.bytes, null);
      } catch (error) {
        if (!(error instanceof PrivateStoreCompareAndSwapConflict)) throw error;
      }
    }
    const to = await destination.get(key, size);
    if (!to || sha256(to.bytes) !== sha256(from.bytes)) throw Error('R2 copy hash mismatch');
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

if (import.meta.main) {
  let destination, client;
  try {
    client = r2Client();
    destination = privateR2Store({
      client,
      rawCopy: true,
      limits: { put: maxObjects, list: 25, delete: 0 },
    });
    const source = privateBlobStore();
    const verified = await copyVerifiedInventory(
      { get: source.get, inventory: source.inventory },
      destination,
    );
    console.log(JSON.stringify(verified));
  } catch {
    console.error('R2 cutover qualification failed; live backend unchanged');
    process.exitCode = 1;
  } finally {
    if (destination) console.log('R2 copy usage:', JSON.stringify(destination.usage()));
    client?.destroy();
  }
}
