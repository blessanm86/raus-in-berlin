import { randomUUID } from 'node:crypto';
import { mkdir, lstat, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import {
  inventory,
  checkpointFileLimit,
  limits,
  sha256,
  venueHealthPath,
  reportCaptureIndexPath,
  assertKnownCheckpointFields,
} from './store.mjs';

export const objectPrefix = 'collector/v2/';
export const objectLatestKey = `${objectPrefix}latest.json`;
export const objectPointerReadLimit = 4096;
export const legacyObjectLatestKey = 'collector/v1/latest.json';
export const objectManifestKeyPattern = /^collector\/v2\/manifests\/([a-f0-9]{64})\.json(\.gz)?$/;
const objectKeyPattern = /^collector\/v2\/objects\/[a-f0-9]{64}\.gz$/;
const legacyImmutableKeyPattern =
  /^collector\/v1\/(?:archives\/[a-f0-9]{64}\.json\.gz|manifests\/[a-f0-9]{64}\.json)$/;
export const isImmutableCheckpointKey = (key) =>
  objectKeyPattern.test(key) ||
  objectManifestKeyPattern.test(key) ||
  legacyImmutableKeyPattern.test(key);
const maxDecodedManifestBytes = 64 * 1024 ** 2;
export const objectPolicy = Object.freeze({
  recoveryDays: 14,
  previousCheckpoints: 4,
  orphanGraceHours: 2,
  packBytes: 4 * 1024 ** 2,
  maxNewObjects: 100,
  collectionReadBytes: 192 * 1024 ** 2,
});
const DAY = 86400000;
const HASH = /^[a-f0-9]{64}$/;
const json = (value) => Buffer.from(JSON.stringify(value) + '\n');
const integer = (value) => Number.isSafeInteger(value) && value >= 0;
const fail = (message) => {
  throw new Error(message);
};
const date = (value) =>
  typeof value === 'string' &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;
const validPath = (path) =>
  typeof path === 'string' &&
  (path === venueHealthPath ||
    /^data\/master\.json(?:\.backup-[a-f0-9]{64}\.json)?$/.test(path) ||
    /^data\/runs\/[a-f0-9]{64}\.json$/.test(path) ||
    /^\.local\/event-collector\/captures\/sha256\/[a-f0-9]{64}$/.test(path) ||
    /^\.local\/event-collector\/captures\/runs\/[a-zA-Z0-9:_-]+\/[a-zA-Z0-9_-]+\.json$/.test(
      path,
    ) ||
    /^\.local\/event-collector\/budget-ledgers\/[a-zA-Z0-9_.-]+\.json$/.test(path));

/** Bounds each operation, not the team's monthly meter. Failed reads retain their reservation. */
export class TransferBudget {
  #manifestCache = new WeakMap();
  constructor(maxBytes) {
    if (!integer(maxBytes)) fail('Invalid transfer budget');
    this.maxBytes = maxBytes;
    this.reservedBytes = 0;
    this.receivedBytes = 0;
    this.attempts = 0;
    this.failedAttempts = 0;
    this.unknownBytesUpperBound = 0;
    this.manifestCacheHits = 0;
    this.cacheHits = 0;
    this.cacheBytes = 0;
  }
  preflight(bytes) {
    if (!integer(bytes) || this.reservedBytes + bytes > this.maxBytes)
      fail('Transfer budget exhausted before download');
  }
  async get(store, key, maxBytes, { diskHash, manifestWireHash, ...options } = {}) {
    const match = options.useCache === true && objectManifestKeyPattern.exec(key);
    const manifestHash = match && (match[2] ? manifestWireHash : match[1]);
    const cached = manifestHash && this.#manifestCache.get(store)?.get(key);
    if (cached) {
      if (!integer(maxBytes) || cached.bytes.length > maxBytes)
        fail('Cached manifest exceeds requested download bound');
      if (sha256(cached.bytes) !== manifestHash) fail('Cached manifest hash mismatch');
      this.manifestCacheHits++;
      this.recordCacheHit(cached.bytes.length);
      return { ...cached, bytes: Buffer.from(cached.bytes) };
    }
    const rememberManifest = (value) => {
      if (!this.#manifestCache.has(store)) this.#manifestCache.set(store, new Map());
      this.#manifestCache
        .get(store)
        .set(key, { bytes: Buffer.from(value.bytes), etag: value.etag });
    };
    const cache = diskHash && store.objectCache;
    const matches = (bytes) => bytes.length === maxBytes && sha256(bytes) === diskHash;
    const local = await cache?.read(key, maxBytes, matches);
    if (local) {
      // Local integrity alone cannot prove that the authoritative object still exists.
      if ((await store.head(key))?.size !== maxBytes)
        fail('Object checkpoint Blob missing or size mismatch');
      this.recordCacheHit(local.length);
      const value = { bytes: local };
      if (manifestHash) rememberManifest(value);
      return value;
    }
    this.preflight(maxBytes);
    this.reservedBytes += maxBytes;
    this.attempts++;
    try {
      const value = await store.get(
        key,
        maxBytes,
        cache ? { ...options, useCache: false } : options,
      );
      const size = value?.receivedBytes ?? value?.bytes?.length ?? 0;
      if (!integer(size) || size > maxBytes) {
        this.receivedBytes += integer(size) ? size : 0;
        fail('Store exceeded reserved download bound');
      }
      this.receivedBytes += size;
      // Successful short metadata reads free unused reservations. Failures do not.
      this.reservedBytes -= maxBytes - size;
      // Copy authenticated manifest bytes so store/caller mutation can't change them.
      if (manifestHash && value && sha256(value.bytes) === manifestHash) rememberManifest(value);
      if (cache && value && matches(value.bytes)) await cache.write(key, value.bytes);
      return value;
    } catch (error) {
      this.failedAttempts++;
      this.unknownBytesUpperBound += maxBytes;
      throw error;
    }
  }
  recordCacheHit(size) {
    this.cacheHits++;
    this.cacheBytes += size;
  }
  summary() {
    return {
      maxBytes: this.maxBytes,
      reservedBytes: this.reservedBytes,
      receivedBytes: this.receivedBytes,
      attempts: this.attempts,
      failedAttempts: this.failedAttempts,
      unknownBytesUpperBound: this.unknownBytesUpperBound,
      manifestCacheHits: this.manifestCacheHits,
      cacheHits: this.cacheHits,
      cacheBytes: this.cacheBytes,
      blobBytes: this.receivedBytes,
    };
  }
}
const requireBudget = (budget) => {
  if (!(budget instanceof TransferBudget)) fail('Explicit transfer budget is required');
  return budget;
};
// UUIDv8: the same exact reviewed transition reuses its collision-resistant ID.
export function reviewedCheckpointId(reviewIdentity) {
  const bytes = Buffer.from(sha256(reviewIdentity).slice(0, 32), 'hex');
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return bytes
    .toString('hex')
    .replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5');
}
function descriptor(d, kind) {
  const compressed = kind === 'manifests' && typeof d?.key === 'string' && d.key.endsWith('.gz');
  const suffix = kind === 'objects' ? 'gz' : compressed ? 'json.gz' : 'json';
  if (
    !d ||
    !HASH.test(d.sha256) ||
    !integer(d.size) ||
    d.size > (kind === 'objects' ? limits.archive : limits.metadata) ||
    (compressed && (typeof d.wireSha256 !== 'string' || !HASH.test(d.wireSha256))) ||
    d.key !== `${objectPrefix}${kind}/${d.sha256}.${suffix}`
  )
    fail('Invalid object checkpoint descriptor');
  return d;
}
function manifestSchema(m) {
  if (
    m?.schemaVersion !== 2 ||
    !integer(m.sequence) ||
    m.sequence < 1 ||
    !/^[a-f0-9-]{36}$/.test(m.checkpointId) ||
    !/^[a-f0-9]{40}$/.test(m.sourceCommit) ||
    !date(m.createdAt) ||
    !Array.isArray(m.files) ||
    m.files.length > limits.files ||
    !Array.isArray(m.retained) ||
    m.retained.length > objectPolicy.previousCheckpoints
  )
    fail('Invalid object checkpoint manifest');
  const paths = new Set(),
    hashes = new Map(),
    keys = new Map();
  for (const f of m.files) {
    if (
      !validPath(f.path) ||
      !HASH.test(f.sha256) ||
      !integer(f.size) ||
      f.size > checkpointFileLimit(f.path, f.sha256) ||
      paths.has(f.path)
    )
      fail('Invalid object checkpoint inventory');
    if (f.path.includes('/sha256/') && !f.path.endsWith(f.sha256))
      fail('Capture CAS hash mismatch');
    descriptor(f.object, 'objects');
    if (
      !integer(f.offset) ||
      !integer(f.object.decodedSize) ||
      f.offset + f.size > f.object.decodedSize ||
      f.object.decodedSize > limits.masterFile ||
      ((f.offset !== 0 || f.size !== f.object.decodedSize) &&
        f.object.decodedSize > objectPolicy.packBytes)
    )
      fail('Invalid packed object bounds');
    if (
      hashes.has(f.sha256) &&
      hashes.get(f.sha256) !== JSON.stringify([f.size, f.object, f.offset])
    )
      fail('Conflicting content descriptors');
    const owner = keys.get(f.object.key);
    if (owner && owner.descriptor !== JSON.stringify(f.object))
      fail('Conflicting compressed object ownership');
    if (!owner) keys.set(f.object.key, { descriptor: JSON.stringify(f.object), ranges: [] });
    keys.get(f.object.key).ranges.push({ offset: f.offset, size: f.size, sha256: f.sha256 });
    hashes.set(f.sha256, JSON.stringify([f.size, f.object, f.offset]));
    paths.add(f.path);
  }
  for (const owner of keys.values()) {
    const ranges = owner.ranges.sort((a, b) => a.offset - b.offset || a.size - b.size);
    let previous;
    for (const r of ranges) {
      if (
        previous &&
        r.offset < previous.offset + previous.size &&
        JSON.stringify(r) !== JSON.stringify(previous)
      )
        fail('Overlapping packed object ranges');
      if (!previous || r.offset + r.size > previous.offset + previous.size) previous = r;
    }
  }
  if (!paths.has('data/master.json')) fail('Object checkpoint has no master');
  const retained = new Set();
  for (const r of m.retained) {
    descriptor(r.manifest, 'manifests');
    if (
      !date(r.createdAt) ||
      r.createdAt > m.createdAt ||
      Date.parse(m.createdAt) - Date.parse(r.createdAt) > objectPolicy.recoveryDays * DAY ||
      retained.has(r.manifest.key)
    )
      fail('Invalid recovery checkpoint');
    if (r.objects !== undefined)
      for (const hashes of [r.objects?.captures, r.objects?.other])
        if (
          !Array.isArray(hashes) ||
          hashes.length > limits.files ||
          hashes.some(
            (hash, i) =>
              typeof hash !== 'string' || !HASH.test(hash) || (i > 0 && hashes[i - 1] >= hash),
          )
        )
          fail('Invalid recovery object index');
    retained.add(r.manifest.key);
  }
  return m;
}
function stateSchema(latest) {
  if (!latest || latest.pointer?.schemaVersion !== 2)
    fail('Expected explicit v2 checkpoint; migrate legacy state first');
  const d = descriptor(latest.pointer.manifest, 'manifests'),
    body = json(latest.manifest),
    compressed = d.key.endsWith('.gz');
  if (
    (compressed ? body.length > maxDecodedManifestBytes : body.length !== d.size) ||
    sha256(body) !== d.sha256
  )
    fail('Manifest does not match authenticated pointer');
  return manifestSchema(latest.manifest);
}
const pointerFields = ['schemaVersion', 'manifest', 'maintenance'];
const manifestFields = [
  'schemaVersion',
  'checkpointId',
  'sequence',
  'createdAt',
  'sourceCommit',
  'files',
  'retained',
];
async function verified(store, d, kind, budget, diskCache = true) {
  descriptor(d, kind);
  const wireHash = kind === 'manifests' && d.key.endsWith('.gz') ? d.wireSha256 : d.sha256;
  const value = await requireBudget(budget).get(store, d.key, d.size, {
    useCache: true,
    diskHash: diskCache ? wireHash : undefined,
    manifestWireHash: kind === 'manifests' ? wireHash : undefined,
  });
  if (!value || value.bytes.length !== d.size || sha256(value.bytes) !== wireHash)
    fail(
      kind === 'manifests'
        ? 'Object manifest hash mismatch or missing blob'
        : 'Object checkpoint hash mismatch or missing blob',
    );
  return value.bytes;
}
// The manifest pin identifies the canonical JSON across encodings. Authenticate
// wire bytes before decompression, and verify the JSON pin before exposing rows.
export async function readObjectManifest(store, d, budget, diskCache = true) {
  const wire = await verified(store, d, 'manifests', budget, diskCache);
  if (!d.key.endsWith('.gz')) return manifestSchema(JSON.parse(wire));
  const body = gunzipSync(wire, { maxOutputLength: maxDecodedManifestBytes });
  if (sha256(body) !== d.sha256) fail('Decoded manifest hash mismatch');
  const manifest = manifestSchema(JSON.parse(body));
  if (!body.equals(json(manifest))) fail('Noncanonical object checkpoint manifest');
  return manifest;
}
export async function readLatestObjects(store, { budget, diskCache = true } = {}) {
  const current = await requireBudget(budget).get(store, objectLatestKey, objectPointerReadLimit, {
    useCache: false,
  });
  if (!current) return null;
  const pointer = JSON.parse(current.bytes);
  if (pointer.schemaVersion !== 2 || typeof current.etag !== 'string' || !current.etag)
    fail('Invalid object latest pointer');
  if (pointer.maintenance !== undefined)
    fail('Private checkpoint maintenance fence is active; collector remains paused');
  const manifest = await readObjectManifest(store, pointer.manifest, budget, diskCache);
  const latest = { etag: current.etag, pointer, manifest };
  if (!pointer.manifest.key.endsWith('.gz')) stateSchema(latest);
  return latest;
}
function recoveryObjects(manifest) {
  const captures = new Set(),
    other = new Set();
  for (const f of manifest.files)
    (f.path.startsWith('.local/event-collector/captures/') ? captures : other).add(f.object.sha256);
  return { captures: [...captures].sort(), other: [...other].sort() };
}
async function readRecoveryManifest(store, root, budget) {
  const manifest = await readObjectManifest(store, root.manifest, budget);
  assertKnownCheckpointFields(manifest, manifestFields);
  if (manifest.createdAt !== root.createdAt) fail('Recovery checkpoint timestamp mismatch');
  return manifest;
}
async function safeDirectory(path) {
  try {
    await mkdir(path, { mode: 0o700 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink()) fail('Unsafe materialization directory');
}
/** Selection is explicit: no default that silently downloads every historical object. */
export async function restoreObjectPaths({
  store,
  root,
  latest,
  paths,
  validateMaster,
  budget,
  createRoot = true,
  diskCache = true,
}) {
  const m = stateSchema(latest);
  requireBudget(budget);
  if (
    !Array.isArray(paths) ||
    new Set(paths).size !== paths.length ||
    paths.some((p) => !validPath(p))
  )
    fail('Explicit unique restore paths are required');
  const byPath = new Map(m.files.map((f) => [f.path, f]));
  const selected = paths.map((p) => byPath.get(p) ?? fail('Selected checkpoint path is missing'));
  const unique = [...new Map(selected.map((f) => [f.object.key, f])).values()];
  budget.preflight(unique.reduce((n, f) => n + f.object.size, 0));
  if (selected.reduce((n, f) => n + f.size, 0) > limits.restore)
    fail('Selected restore byte bound exceeded');
  if (typeof validateMaster !== 'function') fail('Master validation is required');
  const objects = new Map(),
    content = new Map();
  for (const f of unique) {
    const bytes = gunzipSync(await verified(store, f.object, 'objects', budget, diskCache), {
      maxOutputLength: Math.max(1, f.object.decodedSize),
    });
    if (bytes.length !== f.object.decodedSize) fail('Decoded object size mismatch');
    objects.set(f.object.key, bytes);
  }
  for (const f of selected) {
    const bytes = objects.get(f.object.key).subarray(f.offset, f.offset + f.size);
    if (bytes.length !== f.size || sha256(bytes) !== f.sha256)
      fail('Decoded object hash or size mismatch');
    content.set(f.path, bytes);
  }
  const master = selected.find((f) => f.path === 'data/master.json');
  if (master) await validateMaster(content.get(master.path));
  // No destination files appear until every selected content hash validates.
  if (createRoot) await mkdir(root, { mode: 0o700 });
  else {
    const s = await lstat(root);
    if (!s.isDirectory() || s.isSymbolicLink()) fail('Unsafe materialization root');
  }
  for (const file of selected) {
    const parts = dirname(file.path).split('/');
    let parent = root;
    for (const part of parts) {
      parent = join(parent, part);
      await safeDirectory(parent);
    }
    await writeFile(join(root, file.path), content.get(file.path), { flag: 'wx', mode: 0o600 });
  }
  return m;
}
/** Plan exactly the objects save will upload; small capture bodies/sidecars share bounded packs. */
export async function prepareObjectUploads({
  root,
  base = null,
  maxNewObjects = objectPolicy.maxNewObjects,
}) {
  if (!integer(maxNewObjects) || maxNewObjects > objectPolicy.maxNewObjects)
    fail('Invalid new-object operation budget');
  const prior = base ? stateSchema(base) : null,
    localInventory = await inventory(root);
  const known = new Map(
    (prior?.files ?? []).map((f) => [
      f.sha256,
      { object: f.object, offset: f.offset, size: f.size },
    ]),
  );
  const prepared = new Map(),
    fresh = new Map(),
    uploads = new Map();
  for (const f of localInventory) {
    const existing = known.get(f.sha256);
    if (existing) {
      if (existing.size !== f.size) fail('Conflicting local content size');
      prepared.set(f.path, { ...f, object: existing.object, offset: existing.offset });
    } else {
      if (!fresh.has(f.sha256)) fresh.set(f.sha256, []);
      fresh.get(f.sha256).push(f);
    }
  }
  let pack = [],
    packSize = 0;
  function emit(entries) {
    const decoded = Buffer.concat(entries.map((e) => e.bytes)),
      compressed = gzipSync(decoded);
    if (compressed.length > limits.archive) fail('Compressed object bound exceeded');
    const hash = sha256(compressed),
      object = {
        key: `${objectPrefix}objects/${hash}.gz`,
        sha256: hash,
        size: compressed.length,
        decodedSize: decoded.length,
      };
    uploads.set(object.key, compressed);
    if (uploads.size > maxNewObjects) fail('New-object operation budget exhausted before uploads');
    let offset = 0;
    for (const entry of entries) {
      for (const f of entry.files) prepared.set(f.path, { ...f, object, offset });
      offset += entry.bytes.length;
    }
  }
  function flush() {
    if (pack.length) emit(pack);
    pack = [];
    packSize = 0;
  }
  for (const files of fresh.values()) {
    const f = files[0],
      bytes = await readFile(join(root, f.path));
    if (bytes.length !== f.size || sha256(bytes) !== f.sha256)
      fail('Local state changed during checkpoint preparation');
    const packable =
      files.every((f) => f.path.startsWith('.local/event-collector/captures/')) &&
      bytes.length <= objectPolicy.packBytes;
    if (!packable) {
      flush();
      emit([{ files, bytes }]);
    } else {
      if (packSize + bytes.length > objectPolicy.packBytes) flush();
      pack.push({ files, bytes });
      packSize += bytes.length;
    }
  }
  flush();
  return {
    files: localInventory.map((f) => prepared.get(f.path)),
    uploads,
    localInventory,
    newObjectCount: uploads.size,
    uploadBytes: [...uploads.values()].reduce((n, b) => n + b.length, 0),
  };
}

function encodeManifest(manifest, compressed, { keepRecoveryIndex = false } = {}) {
  let canonical = json(manifest);
  const wire = () =>
    !compressed
      ? canonical
      : canonical.length <= maxDecodedManifestBytes
        ? gzipSync(canonical)
        : null;
  let body = wire();
  if (
    !keepRecoveryIndex &&
    (!body || body.length > limits.metadata) &&
    manifest.retained.some((r) => r.objects)
  ) {
    manifest.retained = manifest.retained.map(({ objects, ...r }) => r);
    canonical = json(manifest);
    body = wire();
  }
  if (!body || body.length > limits.metadata) fail('Object manifest bound exceeded');
  const digest = sha256(canonical);
  const pointer = {
    schemaVersion: 2,
    manifest: {
      key: `${objectPrefix}manifests/${digest}.json${compressed ? '.gz' : ''}`,
      sha256: digest,
      size: body.length,
      ...(compressed ? { wireSha256: sha256(body) } : {}),
    },
  };
  return { pointer, manifest, body, pointerBytes: json(pointer) };
}

/** Prepare the exact manifest and writes without consulting remote authority. */
export async function prepareObjectCheckpoint({
  root,
  base,
  sourceCommit,
  validateMaster,
  removePaths = [],
  now,
  maxNewObjects,
  compressManifest = false,
  checkpointId = randomUUID(),
}) {
  if (!/^[a-f0-9]{40}$/.test(sourceCommit) || !date(now) || typeof validateMaster !== 'function')
    fail('Invalid checkpoint save context');
  const previous = base ? stateSchema(base) : null;
  if (previous) {
    assertKnownCheckpointFields(base.pointer, pointerFields);
    assertKnownCheckpointFields(previous, manifestFields);
  }
  if (previous && now < previous.createdAt) fail('Checkpoint clock moved backwards');
  if (
    !Array.isArray(removePaths) ||
    new Set(removePaths).size !== removePaths.length ||
    removePaths.some(
      (p) =>
        !validPath(p) ||
        p === 'data/master.json' ||
        p.startsWith('.local/event-collector/budget-ledgers/'),
    )
  )
    fail('Invalid retention removals');
  const prior = new Map((previous?.files ?? []).map((f) => [f.path, f]));
  for (const p of removePaths)
    if (!prior.has(p)) fail('Retention removal has no authenticated prior path');
  const {
    files: localFiles,
    uploads,
    localInventory: local,
    newObjectCount,
    uploadBytes,
  } = await prepareObjectUploads({ root, base, maxNewObjects });
  const master = local.find((f) => f.path === 'data/master.json');
  const masterBytes = await readFile(join(root, master.path));
  if (masterBytes.length !== master.size || sha256(masterBytes) !== master.sha256)
    fail('Master changed during checkpoint validation');
  await validateMaster(masterBytes);
  if (removePaths.some((p) => local.some((f) => f.path === p)))
    fail('Removed path remains materialized');
  const merged = new Map(prior);
  for (const p of removePaths) merged.delete(p);
  for (const f of localFiles) {
    const old = prior.get(f.path);
    if (
      old &&
      old.sha256 !== f.sha256 &&
      f.path !== 'data/master.json' &&
      f.path !== venueHealthPath &&
      f.path !== reportCaptureIndexPath &&
      !f.path.startsWith('.local/event-collector/budget-ledgers/')
    )
      fail('Immutable evidence file changed');
    merged.set(f.path, f);
  }
  const retained = previous
    ? [{ manifest: base.pointer.manifest, createdAt: previous.createdAt }, ...previous.retained]
        .filter((r) => Date.parse(now) - Date.parse(r.createdAt) <= objectPolicy.recoveryDays * DAY)
        .slice(0, objectPolicy.previousCheckpoints)
    : [];
  const manifest = manifestSchema({
    schemaVersion: 2,
    checkpointId,
    sequence: (previous?.sequence ?? 0) + 1,
    createdAt: now,
    sourceCommit,
    files: [...merged.values()].sort((a, b) => a.path.localeCompare(b.path)),
    retained,
  });
  const compressed = compressManifest || base?.pointer.manifest.key.endsWith('.gz');
  return { ...encodeManifest(manifest, compressed), uploads, local, newObjectCount, uploadBytes };
}

/** Preserve nonmaterialized descriptors. Explicit removals are supplied only by reviewed retention policy. */
export async function saveObjectCheckpoint({
  store,
  root,
  base,
  sourceCommit,
  validateMaster,
  removePaths = [],
  now = new Date().toISOString(),
  budget,
  bootstrap = false,
  migrationPlanSha256 = null,
  maxNewObjects = objectPolicy.maxNewObjects,
  preflight,
  reclaimHeadroom,
  indexRecovery = false,
  compressManifest = false,
  checkpointId,
  provesNoChange,
  prepareOptional,
}) {
  // The reviewed plan must describe the bytes we write, with no optional substitute.
  if (prepareOptional && (preflight || migrationPlanSha256 !== null))
    fail('Optional checkpoint evidence cannot be combined with an approved save');
  requireBudget(budget);
  if (!base && !bootstrap) fail('Explicit v2 bootstrap/migration is required');
  if (!base) {
    const legacy = await budget.get(store, legacyObjectLatestKey, 4096, { useCache: false });
    if (legacy) {
      let marker;
      try {
        marker = JSON.parse(legacy.bytes);
      } catch {
        fail('Legacy authority is not a reviewed migration fence');
      }
      if (
        !HASH.test(marker.retiredByV2) ||
        marker.retiredByV2 !== migrationPlanSha256 ||
        !date(marker.retiredAt) ||
        marker.retiredAt > now
      )
        fail('Legacy authority requires its exact reviewed migration fence');
    } else if (migrationPlanSha256 !== null) fail('Reviewed legacy migration authority is missing');
  }
  const prepared = await prepareObjectCheckpoint({
    root,
    base,
    sourceCommit,
    validateMaster,
    removePaths,
    now,
    maxNewObjects,
    compressManifest,
    checkpointId,
  });
  const { manifest, local, newObjectCount, uploadBytes } = prepared;
  const assertCurrent = async () => {
    const current = await readLatestObjects(store, { budget });
    if (
      (current?.etag ?? null) !== (base?.etag ?? null) ||
      (current?.pointer.manifest.sha256 ?? null) !== (base?.pointer.manifest.sha256 ?? null)
    )
      fail('Stale object checkpoint writer');
    if (current) assertKnownCheckpointFields(current.pointer, pointerFields);
    return current;
  };
  if (base && !removePaths.length && (await provesNoChange?.(local))) {
    await preflight?.({
      pointer: prepared.pointer,
      manifest,
      pointerBytes: prepared.pointerBytes,
      newObjectCount,
      uploadBytes,
    });
    if (JSON.stringify(await inventory(root)) !== JSON.stringify(local))
      fail('Local state changed during checkpoint comparison');
    const current = await assertCurrent();
    const skippedBytes = uploadBytes + prepared.body.length + prepared.pointerBytes.length;
    return { ...current, addedBytes: 0, writtenBytes: 0, skippedBytes };
  }
  // Bind exact object sets to their root descriptors in the hash-verified manifest.
  // Older tools can ignore this optional metadata and still perform cold GC.
  if (indexRecovery)
    for (const [i, r] of manifest.retained.entries())
      if (!r.objects)
        manifest.retained[i] = {
          ...r,
          objects: recoveryObjects(
            i === 0 ? base.manifest : await readRecoveryManifest(store, r, budget),
          ),
        };
  const compressed = prepared.pointer.manifest.key.endsWith('.gz');
  const ordinary = indexRecovery
    ? { ...prepared, ...encodeManifest(manifest, compressed) }
    : prepared;
  const wireBytes = (plan) => plan.uploadBytes + plan.body.length + plan.pointerBytes.length;
  await preflight?.({
    pointer: ordinary.pointer,
    manifest,
    pointerBytes: ordinary.pointerBytes,
    newObjectCount,
    uploadBytes,
  });
  const headroomError = 'Private storage headroom exhausted; no objects deleted';
  const available = limits.store - (await store.usedBytes());
  const requiredBytes = wireBytes(ordinary);
  const shortfall = requiredBytes - available;
  if (shortfall > 0 && (!base || !reclaimHeadroom)) fail(headroomError);
  // Optional evidence never triggers cleanup. Use the same observed inventory and
  // authenticated recovery index for both choices; only stock may reclaim headroom.
  let selected = ordinary,
    selectedRoot = root,
    optionalUploads;
  if (prepareOptional && shortfall <= 0) {
    const optional = await prepareOptional(ordinary);
    if (optional) {
      const candidate = { ...optional.plan.manifest, retained: manifest.retained };
      try {
        const plan = {
          ...optional.plan,
          ...encodeManifest(candidate, compressed, { keepRecoveryIndex: true }),
        };
        const extra = [...plan.uploads].filter(([key]) => !ordinary.uploads.has(key));
        // Reserve the full ordinary save even if every optional PUT lands and
        // the last response is lost. The same object limit covers both paths.
        const extraBytes = extra.reduce((sum, [, bytes]) => sum + bytes.length, 0);
        if (
          ordinary.uploads.size + extra.length <= maxNewObjects &&
          requiredBytes + extraBytes + plan.body.length <= available &&
          wireBytes(plan) <= available
        ) {
          selected = plan;
          selectedRoot = optional.root;
          optionalUploads = extra;
        }
      } catch {
        // The ordinary encoded plan passed its bounds before optional preparation.
      }
    }
    if (JSON.stringify(await inventory(root)) !== JSON.stringify(local))
      fail('Ordinary staging changed during replay preparation');
  }
  let current = await assertCurrent();
  if (shortfall > 0) {
    if (!(await reclaimHeadroom(current, shortfall))) fail(headroomError);
    if ((await store.usedBytes()) + requiredBytes > limits.store)
      fail('Private storage headroom still exhausted after garbage collection');
    // Our maintenance fence changes the pointer ETag, not its manifest. Never
    // reuse preparations if another writer has advanced checkpoint authority.
    current = await readLatestObjects(store, { budget });
    if (current?.pointer.manifest.sha256 !== base.pointer.manifest.sha256)
      fail('Stale object checkpoint writer');
    assertKnownCheckpointFields(current.pointer, pointerFields);
  }
  let addedBytes = 0;
  const staged = new Set();
  if (optionalUploads) {
    // These keys cannot change authority. Skip on any unconfirmed optional
    // write, without conflict GETs that could consume the ordinary read budget.
    const signal = AbortSignal.timeout(10_000);
    try {
      for (const [key, bytes] of [
        ...optionalUploads,
        [selected.pointer.manifest.key, selected.body],
      ]) {
        signal.throwIfAborted();
        await store.put(key, bytes, null, { signal });
        staged.add(key);
        addedBytes += bytes.length;
      }
    } catch {
      selected = ordinary;
      selectedRoot = root;
    }
  }
  const { pointer, body, pointerBytes, uploads } = selected;
  async function putImmutable(key, bytes, kind) {
    if (staged.has(key)) return;
    try {
      await store.put(key, bytes, null);
    } catch {
      // An interrupted prior attempt may have already created identical immutable content.
      const expected =
        kind === 'manifests'
          ? pointer.manifest
          : { key, sha256: sha256(bytes), size: bytes.length };
      const existing = await verified(store, expected, kind, budget);
      if (!existing.equals(bytes)) fail('Immutable object conflict');
      return;
    }
    addedBytes += bytes.length;
    await store.objectCache?.write(key, bytes);
  }
  for (const [key, bytes] of uploads) await putImmutable(key, bytes, 'objects');
  await putImmutable(pointer.manifest.key, body, 'manifests');
  if (
    optionalUploads &&
    selectedRoot !== root &&
    JSON.stringify(await inventory(root)) !== JSON.stringify(local)
  )
    fail('Ordinary staging changed during replay preparation');
  if (JSON.stringify(await inventory(selectedRoot)) !== JSON.stringify(selected.local))
    fail('Local state changed during upload');
  await store.put(objectLatestKey, pointerBytes, current?.etag ?? null);
  return {
    pointer,
    manifest: selected.manifest,
    newObjectCount: selected.newObjectCount,
    uploadBytes: selected.uploadBytes,
    addedBytes,
    writtenBytes: addedBytes + pointerBytes.length,
    skippedBytes: 0,
    ...(prepareOptional && { usedOptional: selectedRoot !== root }),
  };
}

/** Read-only mark phase. Never follows historical manifests' own recovery lists recursively. */
export async function planObjectGarbageCollection({
  store,
  latest,
  inventory: listed,
  budget,
  now = new Date().toISOString(),
  onReachability,
  useRecoveryIndex = false,
}) {
  const m = stateSchema(latest);
  requireBudget(budget);
  assertKnownCheckpointFields(latest.pointer, pointerFields);
  assertKnownCheckpointFields(m, manifestFields);
  if (!date(now) || now < m.createdAt || !Array.isArray(listed))
    fail('Invalid garbage collection planning context');
  const roots = [{ manifest: latest.pointer.manifest, createdAt: m.createdAt }, ...m.retained];
  const reachable = new Map([[objectLatestKey, 'authority']]);
  const rootSizes = new Map(roots.map((r) => [r.manifest.key, r.manifest.size]));
  for (const r of roots) {
    reachable.set(r.manifest.key, 'retainedManifest');
    const objects =
      (useRecoveryIndex && r.objects) ||
      recoveryObjects(
        r.manifest.key === latest.pointer.manifest.key
          ? m
          : await readRecoveryManifest(store, r, budget),
      );
    for (const [hashes, kind] of [
      [objects.captures, 'retainedCaptureObject'],
      [objects.other, 'retainedOtherObject'],
    ])
      for (const hash of hashes) {
        const key = `${objectPrefix}objects/${hash}.gz`,
          prior = reachable.get(key);
        reachable.set(key, prior && prior !== kind ? 'retainedMixedObject' : kind);
      }
  }
  let legacyRetirement = null;
  if (
    listed.some((item) => typeof item?.key === 'string' && item.key.startsWith('collector/v1/'))
  ) {
    const marker = await budget.get(store, legacyObjectLatestKey, 4096, { useCache: false });
    if (marker) {
      if (!listed.some((item) => item.key === legacyObjectLatestKey))
        fail('Incomplete listing omits legacy authority');
      let value;
      try {
        value = JSON.parse(marker.bytes);
      } catch {
        /* Invalid legacy authority is preserved, never guessed. */
      }
      if (
        HASH.test(value?.retiredByV2) &&
        date(value?.retiredAt) &&
        value.retiredAt <= now &&
        typeof marker.etag === 'string' &&
        marker.etag
      )
        legacyRetirement = {
          key: legacyObjectLatestKey,
          sha256: sha256(marker.bytes),
          etag: marker.etag,
          retiredByV2: value.retiredByV2,
          retiredAt: value.retiredAt,
        };
    }
  }
  const legacyExpired =
    legacyRetirement &&
    Date.parse(now) - Date.parse(legacyRetirement.retiredAt) > objectPolicy.recoveryDays * DAY;
  const candidates = [],
    protectedKeys = [],
    seen = new Set();
  for (const item of listed) {
    if (
      !item ||
      typeof item.key !== 'string' ||
      !integer(item.size) ||
      !date(item.uploadedAt) ||
      seen.has(item.key)
    )
      fail('Invalid complete object listing');
    seen.add(item.key);
    if (rootSizes.has(item.key) && rootSizes.get(item.key) !== item.size)
      fail('Retained manifest listing size mismatch');
    if (item.key.startsWith('collector/v1/')) {
      if (
        legacyExpired &&
        legacyImmutableKeyPattern.test(item.key) &&
        Date.parse(now) - Date.parse(item.uploadedAt) > objectPolicy.recoveryDays * DAY
      )
        candidates.push({ key: item.key, size: item.size });
      else protectedKeys.push(item.key);
      continue;
    }
    if (!item.key.startsWith(objectPrefix)) continue;
    if (
      item.key !== objectLatestKey &&
      !objectKeyPattern.test(item.key) &&
      !objectManifestKeyPattern.test(item.key)
    )
      fail('Unexpected v2 storage key');
    if (
      reachable.has(item.key) ||
      Date.parse(now) - Date.parse(item.uploadedAt) <= objectPolicy.orphanGraceHours * 3600000
    )
      protectedKeys.push(item.key);
    else candidates.push({ key: item.key, size: item.size });
  }
  for (const key of reachable.keys())
    if (!seen.has(key)) fail('Incomplete listing omits retained authority');
  const current = await readLatestObjects(store, { budget });
  if (
    current?.etag !== latest.etag ||
    current?.pointer.manifest.sha256 !== latest.pointer.manifest.sha256
  )
    fail('Authority changed during garbage collection plan');
  onReachability?.(reachable);
  return {
    schemaVersion: 1,
    mode: 'plan-only',
    legacyRetirement,
    authoritySha256: latest.pointer.manifest.sha256,
    authorityEtag: latest.etag,
    generatedAt: now,
    recoveryDays: objectPolicy.recoveryDays,
    previousCheckpoints: objectPolicy.previousCheckpoints,
    orphanGraceHours: objectPolicy.orphanGraceHours,
    protectedKeys: protectedKeys.sort(),
    candidates: candidates.sort((a, b) => a.key.localeCompare(b.key)),
    candidateBytes: candidates.reduce((n, f) => n + f.size, 0),
    deletes: 0,
  };
}

/** Fencing changes the latest ETag, so already-started writers also lose their CAS token. */
export async function acquireObjectMaintenance({ store, latest, token, budget }) {
  stateSchema(latest);
  requireBudget(budget);
  if (
    !HASH.test(token) ||
    latest.pointer.maintenance !== undefined ||
    typeof latest.etag !== 'string' ||
    !latest.etag
  )
    fail('Invalid maintenance acquisition');
  const current = await readLatestObjects(store, { budget });
  if (
    current?.etag !== latest.etag ||
    current?.pointer.manifest.sha256 !== latest.pointer.manifest.sha256
  )
    fail('Authority changed before maintenance acquisition');
  assertKnownCheckpointFields(current.pointer, pointerFields);
  const pointer = { schemaVersion: 2, manifest: latest.pointer.manifest, maintenance: { token } };
  // Reserve room for verification before installing a fence that requires explicit recovery.
  budget.preflight(4096);
  await store.put(objectLatestKey, json(pointer), latest.etag);
  const fenced = await budget.get(store, objectLatestKey, 4096, { useCache: false });
  if (
    !fenced ||
    typeof fenced.etag !== 'string' ||
    !fenced.etag ||
    !fenced.bytes.equals(json(pointer))
  )
    fail('Maintenance fence verification failed; leave paused');
  return { ...latest, pointer, etag: fenced.etag };
}

/** Release is explicit. Any preceding error leaves the fence installed for operator recovery. */
export async function releaseObjectMaintenance({ store, fence, budget }) {
  stateSchema(fence);
  requireBudget(budget);
  assertKnownCheckpointFields(fence.pointer, pointerFields);
  if (!HASH.test(fence.pointer.maintenance?.token) || typeof fence.etag !== 'string' || !fence.etag)
    fail('Invalid maintenance release');
  const current = await budget.get(store, objectLatestKey, 4096, { useCache: false });
  if (!current || current.etag !== fence.etag || !current.bytes.equals(json(fence.pointer)))
    fail('Maintenance fence changed; leave paused');
  const pointer = { schemaVersion: 2, manifest: fence.pointer.manifest };
  await store.put(objectLatestKey, json(pointer), fence.etag);
}
