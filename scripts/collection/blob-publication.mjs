import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { PublicSnapshotSchema } from '../../packages/events/dist/index.js';
import { privateStorage } from '../checkpoints/private-storage.mjs';
import { stageWeeklyStatus } from './weekly-status.mjs';

const prefix = 'public-programme/v1';
const pointerKey = `${prefix}/latest.json`;
const snapshotFile = 'events.public.json';
const provenanceFile = 'events.public.provenance.json';
const maxSnapshot = 32 * 1024 ** 2;
const maxProvenance = 256 * 1024;
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const validKey = (key) => typeof key === 'string' && /^[a-f0-9]{64}$/.test(key);

// SDK get() fetches directly, without the SDK's API retry policy. Keep that
// policy at zero for writes, especially compare-and-swap on mutable pointers.
export function withBlobReadRetries(store) {
  const retry =
    (method) =>
    async (...args) => {
      for (let attempt = 0; ; attempt++) {
        try {
          return await store[method](...args);
        } catch (error) {
          if (attempt === 2 || error.message !== 'Private Blob read failed') throw error;
          await setTimeout(250 * 2 ** attempt);
        }
      }
    };
  return { ...store, get: retry('get'), ...(store.head ? { head: retry('head') } : {}) };
}

export class PublicationGuardFailed extends Error {
  constructor() {
    super('publication-guard-failed');
  }
}

export function guardPublication(candidate, previousCount, accepted, enabled) {
  const parsed = PublicSnapshotSchema.safeParse(candidate);
  if (
    !parsed.success ||
    parsed.data.events.length * 10 < previousCount * 7 ||
    enabled === 0 ||
    accepted * 2 < enabled
  )
    throw new PublicationGuardFailed();
}

function publication(bytes, provenanceBytes) {
  if (bytes.length > maxSnapshot || provenanceBytes.length > maxProvenance)
    throw Error('Blob publication exceeds the size limit');
  const snapshot = PublicSnapshotSchema.parse(JSON.parse(bytes));
  const provenance = JSON.parse(provenanceBytes);
  if (
    provenance.sha256 !== digest(bytes) ||
    provenance.eventCount !== snapshot.events.length ||
    provenance.notices !== snapshot.notices.length
  )
    throw Error('Blob publication provenance does not match the snapshot');
  const key = digest(digest(bytes) + digest(provenanceBytes));
  return { key, bytes, provenanceBytes, snapshot };
}

export async function readPublicationPointer(store) {
  const object = await store.get(pointerKey, 1024);
  if (!object) return null;
  const { current, previous } = JSON.parse(object.bytes);
  if (
    !validKey(current) ||
    (previous !== null && !validKey(previous)) ||
    current === previous ||
    !object.etag
  )
    throw Error('Invalid Blob publication pointer');
  return { current, previous, etag: object.etag };
}

export async function readPublicationVersion(store, key, cache) {
  if (!validKey(key)) throw Error('Invalid publication content key');
  const snapshotKey = `${prefix}/${key}/${snapshotFile}`;
  const provenanceKey = `${prefix}/${key}/${provenanceFile}`;
  const cacheKey = `${prefix}/${key}`;
  let cached;
  if (
    await cache?.read(cacheKey, 4 + maxSnapshot + maxProvenance, (entry) => {
      const snapshotEnd = 4 + entry.readUInt32BE(0);
      if (snapshotEnd > entry.length) return false;
      cached = publication(entry.subarray(4, snapshotEnd), entry.subarray(snapshotEnd));
      return cached.key === key;
    })
  ) {
    const [snapshot, provenance] = await Promise.all([
      store.head(snapshotKey),
      store.head(provenanceKey),
    ]);
    if (
      snapshot?.size !== cached.bytes.length ||
      provenance?.size !== cached.provenanceBytes.length
    )
      throw Error('Incomplete Blob publication');
    return cached;
  }
  const [snapshot, provenance] = await Promise.all([
    store.get(snapshotKey, maxSnapshot),
    store.get(provenanceKey, maxProvenance),
  ]);
  if (!snapshot || !provenance) throw Error('Incomplete Blob publication');
  const version = publication(snapshot.bytes, provenance.bytes);
  if (version.key !== key) throw Error('Blob publication content key mismatch');
  if (cache) {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(version.bytes.length);
    await cache.write(cacheKey, Buffer.concat([length, version.bytes, version.provenanceBytes]));
  }
  return version;
}

export async function readBlobPublication(store, pointer) {
  if (!pointer) throw Error('Missing Blob publication pointer');
  return readPublicationVersion(store, pointer.current);
}

async function putVersion(store, version) {
  for (const [file, bytes] of [
    [snapshotFile, version.bytes],
    [provenanceFile, version.provenanceBytes],
  ]) {
    const key = `${prefix}/${version.key}/${file}`;
    try {
      await store.put(key, bytes, null); // Create only; never overwrite immutable objects.
    } catch (error) {
      const existing = await store.get(key, bytes.length);
      if (!existing?.bytes.equals(bytes)) throw error;
    }
  }
}

async function putPointer(store, current, previous, etag) {
  await store.put(pointerKey, Buffer.from(JSON.stringify({ current, previous })), etag);
}

export async function publishBlob(store, pointer, bytes, provenanceBytes, baseline) {
  const next = publication(bytes, provenanceBytes);
  if (pointer?.current === next.key) return next.key;
  let previous = pointer?.current;
  if (!previous) {
    const initial = publication(baseline.bytes, baseline.provenanceBytes);
    previous = initial.key;
    await putVersion(store, initial);
  }
  await putVersion(store, next);
  await putPointer(store, next.key, previous === next.key ? null : previous, pointer?.etag ?? null);
  return next.key;
}

export async function rollbackBlobPublication(store, expectedCurrent) {
  const pointer = await readPublicationPointer(store);
  if (!pointer?.previous) throw Error('No previous Blob publication to restore');
  if (pointer.current !== expectedCurrent) throw Error('Current Blob publication has changed');
  await readPublicationVersion(store, pointer.previous);
  await putPointer(store, pointer.previous, pointer.current, pointer.etag);
  return pointer.previous;
}

export async function stageBlobPublication(store, directory) {
  const pointer = await readPublicationPointer(store);
  if (!pointer) throw Error('Missing Blob publication pointer');
  const current = await readPublicationVersion(store, pointer.current, store.objectCache);
  await mkdir(directory, { mode: 0o700 });
  await writeFile(join(directory, snapshotFile), current.bytes);
  await writeFile(join(directory, provenanceFile), current.provenanceBytes);
  return current.bytes.length + current.provenanceBytes.length;
}

export async function stageR2Release(store, directory) {
  const bytes = await stageBlobPublication(store, directory);
  return { bytes, weeklyStatus: await stageWeeklyStatus(store, directory) };
}

export async function committedPublication() {
  return {
    bytes: await readFile(`apps/web/src/data/${snapshotFile}`),
    provenanceBytes: await readFile(`apps/web/src/data/${provenanceFile}`),
  };
}

if (import.meta.main) {
  // Never surface SDK exceptions, URL details, or invalid snapshot contents in Actions logs.
  let store;
  try {
    process.env.VERCEL_BLOB_RETRIES = '0';
    const [operation, dir] = process.argv.slice(2);
    if (operation === 'stage' && dir) {
      store = withBlobReadRetries(privateStorage({ readOnly: true }));
      const { bytes, weeklyStatus } = await stageR2Release(store, dir);
      console.log(
        `Staged publication bytes: ${bytes}; weekly status: ${weeklyStatus ? 'available' : 'unavailable'}`,
      );
    } else if (operation === 'rollback' && validKey(dir)) {
      store = withBlobReadRetries(privateStorage());
      console.log(`Current publication key: ${await rollbackBlobPublication(store, dir)}`);
    } else throw Error('Invalid private publication operation');
  } catch {
    console.error('Private publication operation failed');
    process.exitCode = 1;
  } finally {
    if (store?.usage) {
      const usage = `R2 publication usage: ${JSON.stringify(store.usage())}`;
      console.log(usage);
      if (process.env.GITHUB_STEP_SUMMARY)
        await writeFile(process.env.GITHUB_STEP_SUMMARY, `\n${usage}\n`, { flag: 'a' });
    }
  }
}
