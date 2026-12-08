import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, lstat, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';

export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const hashPattern = /^[a-f0-9]{64}$/;
const prefix = 'collector/v1/';
const latestKey = `${prefix}latest.json`;
export const limits = {
  store: 4 * 1024 ** 3, // Leave margin within R2 Standard's 10 GB-month free tier.
  archive: 64 * 1024 ** 2,
  decoded: 512 * 1024 ** 2,
  file: 128 * 1024 ** 2,
  masterFile: 320 * 1024 ** 2,
  restore: 4 * 1024 ** 3,
  files: 100_000,
  metadata: 16 * 1024 ** 2,
};
export const venueHealthPath = 'data/venue-health.json';
// A reserved, non-run ID keeps the derived index readable by older V2 tools.
export const reportCaptureIndexPath = `data/runs/${sha256('collector:report-capture-index:v1')}.json`;
const fail = (message) => {
  throw new Error(message);
};
const json = (value) => Buffer.from(JSON.stringify(value) + '\n');
const integer = (n) => Number.isSafeInteger(n) && n >= 0;
// Readers leave top-level metadata opaque. Writers that rebuild an envelope
// cannot safely round-trip unknown JSON values (including numeric precision).
export class CheckpointUnknownMetadata extends Error {
  constructor() {
    super('Cannot write checkpoint with unknown metadata');
  }
}
export function assertKnownCheckpointFields(value, fields) {
  if (Object.keys(value).some((key) => !fields.includes(key)))
    throw new CheckpointUnknownMetadata();
}
// Safe for public logs: a JSON-quoted relative path and a check defined by inventory only.
export class CheckpointInventoryError extends Error {
  constructor(path, check) {
    super(`Checkpoint inventory: ${JSON.stringify(path)}: ${check}`);
  }
}
export function assertLegacyCheckpointWritable(pointer, manifest) {
  if (pointer.schemaVersion !== 1) fail('Invalid legacy checkpoint version');
  assertKnownCheckpointFields(pointer, ['schemaVersion', 'manifest', 'retiredByV2', 'retiredAt']);
  assertKnownCheckpointFields(manifest, [
    'schemaVersion',
    'checkpointId',
    'sequence',
    'parent',
    'createdAt',
    'sourceCommit',
    'files',
    'archives',
  ]);
}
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
/** Large allowance is restricted to the master and content-addressed master backups. */
export function checkpointFileLimit(path, expectedHash) {
  if (path === venueHealthPath) return 1024 ** 2;
  if (path === reportCaptureIndexPath) return 4 * 1024 ** 2;
  if (path === 'data/master.json') return limits.masterFile;
  const backup = /^data\/master\.json\.backup-([a-f0-9]{64})\.json$/.exec(path);
  if (backup) {
    if (expectedHash !== undefined && backup[1] !== expectedHash)
      fail('Master backup hash mismatch');
    return limits.masterFile;
  }
  return limits.file;
}
/** Check encoded length before allocating decoded bytes; eligibility comes from the validated manifest. */
export function decodeCheckpointObject(object, masterHashes = new Set(), expectedSize) {
  if (!hashPattern.test(object?.sha256) || typeof object.bytes !== 'string')
    fail('Invalid archived object');
  const max = masterHashes.has(object.sha256) ? limits.masterFile : limits.file;
  const encoded = object.bytes;
  if (encoded.length > 4 * Math.ceil(max / 3) || encoded.length % 4 !== 0)
    fail('Corrupt archived content');
  const size =
    (encoded.length / 4) * 3 - (encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0);
  if (size > max) fail('Corrupt archived content');
  if (expectedSize !== undefined && size !== expectedSize)
    fail('Invalid duplicate or size mismatch');
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length > max || bytes.toString('base64') !== encoded || sha256(bytes) !== object.sha256)
    fail('Corrupt archived content');
  return bytes;
}
function descriptor(d, kind) {
  if (
    !d ||
    !hashPattern.test(d.sha256) ||
    !integer(d.size) ||
    d.size > (kind === 'archive' ? limits.archive : limits.metadata) ||
    d.key !== `${prefix}${kind}s/${d.sha256}.${kind === 'archive' ? 'json.gz' : 'json'}`
  )
    fail('Invalid checkpoint descriptor');
}
function manifestSchema(m) {
  if (
    m?.schemaVersion !== 1 ||
    !integer(m.sequence) ||
    m.sequence < 1 ||
    typeof m.checkpointId !== 'string' ||
    !/^[a-f0-9]{40}$/.test(m.sourceCommit) ||
    !Array.isArray(m.archives) ||
    !Array.isArray(m.files) ||
    m.files.length > limits.files ||
    m.archives.length > 10000
  )
    fail('Invalid checkpoint manifest');
  const paths = new Set(),
    sizes = new Map();
  for (const f of m.files) {
    if (
      !validPath(f.path) ||
      !hashPattern.test(f.sha256) ||
      !integer(f.size) ||
      f.size > checkpointFileLimit(f.path, f.sha256) ||
      paths.has(f.path) ||
      (sizes.has(f.sha256) && sizes.get(f.sha256) !== f.size)
    )
      fail('Invalid checkpoint file inventory');
    paths.add(f.path);
    sizes.set(f.sha256, f.size);
  }
  if (!paths.has('data/master.json')) fail('Checkpoint has no master');
  for (const a of m.archives) descriptor(a, 'archive');
  if (new Set(m.archives.map((a) => a.key)).size !== m.archives.length)
    fail('Duplicate checkpoint archive');
  return m;
}
async function verified(store, d, kind) {
  descriptor(d, kind);
  const value = await store.get(d.key, kind === 'archive' ? limits.archive : limits.metadata);
  if (!value || value.bytes.length !== d.size || sha256(value.bytes) !== d.sha256)
    fail('Checkpoint hash mismatch or missing blob');
  return value.bytes;
}
export async function readLatest(store) {
  // Explicit adapter-visible probe: transfer-budget wrappers account for this too.
  if (await store.get('collector/v2/latest.json', 4096))
    fail('Legacy checkpoint retired; use v2 operations');
  const current = await store.get(latestKey, limits.metadata);
  if (!current) return null;
  const pointer = JSON.parse(current.bytes);
  if (pointer.retiredByV2) fail('Legacy checkpoint fenced for reviewed v2 migration');
  if (pointer.schemaVersion !== 1) fail('Invalid latest pointer');
  const manifest = manifestSchema(JSON.parse(await verified(store, pointer.manifest, 'manifest')));
  return { etag: current.etag, pointer, manifest };
}
// Only these roots are scanned. Unexpected files within them (including a live lock)
// stop publication; unrelated local acceptance archives and secrets are never scanned.
export async function inventory(root) {
  if ((await lstat(root)).isSymbolicLink()) fail('Symlink checkpoint root');
  const files = [];
  async function walk(relative) {
    const absolute = join(root, relative);
    let stat;
    try {
      stat = await lstat(absolute);
    } catch (e) {
      if (e.code === 'ENOENT') return;
      throw e;
    }
    if (stat.isSymbolicLink())
      throw new CheckpointInventoryError(relative, 'not a regular file (symlink)');
    if (stat.isDirectory()) {
      if (relative.includes('.lock')) fail('Active or ambiguous master lock; stop writers first');
      for (const entry of (await readdir(absolute)).sort()) await walk(`${relative}/${entry}`);
    } else {
      if (!stat.isFile()) throw new CheckpointInventoryError(relative, 'not a regular file');
      if (!validPath(relative)) throw new CheckpointInventoryError(relative, 'invalid path');
      const limit = checkpointFileLimit(relative);
      if (stat.size > limit)
        throw new CheckpointInventoryError(
          relative,
          `${stat.size} bytes exceeds ${limit}-byte limit`,
        );
      const bytes = await readFile(absolute);
      const digest = sha256(bytes);
      checkpointFileLimit(relative, digest);
      if (relative.includes('/sha256/') && !relative.endsWith(digest))
        fail('Capture CAS hash mismatch');
      files.push({ path: relative, sha256: digest, size: bytes.length });
      if (files.length > limits.files) fail('Checkpoint file bound exceeded');
    }
  }
  await walk('data');
  await walk('.local/event-collector/captures');
  await walk('.local/event-collector/budget-ledgers');
  if (!files.some((f) => f.path === 'data/master.json')) fail('Missing authoritative master');
  return files;
}
export async function saveCheckpoint({ store, root, base, sourceCommit, validateMaster }) {
  if (!/^[a-f0-9]{40}$/.test(sourceCommit)) fail('Expected exact source commit');
  if ((await lstat(root)).isSymbolicLink() || (await lstat(join(root, 'data'))).isSymbolicLink())
    fail('Symlink checkpoint state');
  const masterPath = join(root, 'data/master.json'),
    masterStat = await lstat(masterPath);
  if (!masterStat.isFile() || masterStat.isSymbolicLink() || masterStat.size > limits.masterFile)
    fail('Unexpected or oversized master file');
  await validateMaster(await readFile(masterPath));
  const files = await inventory(root);
  const priorFiles = base?.manifest.files ?? [];
  for (const f of priorFiles)
    if (!files.some((n) => n.path === f.path))
      fail('Durable file disappeared; recovery requires explicit review');
  for (const old of priorFiles) {
    const next = files.find((f) => f.path === old.path);
    if (
      next.sha256 !== old.sha256 &&
      old.path !== 'data/master.json' &&
      !old.path.startsWith('.local/event-collector/budget-ledgers/')
    )
      fail('Immutable evidence file changed');
  }
  const known = new Set(priorFiles.map((f) => f.sha256));
  const added = [];
  for (const file of files) {
    if (known.has(file.sha256)) continue;
    const bytes = await readFile(join(root, file.path));
    if (sha256(bytes) !== file.sha256) fail('State changed during checkpoint');
    added.push({ sha256: file.sha256, bytes: bytes.toString('base64') });
    known.add(file.sha256);
  }
  const decoded = json({ schemaVersion: 1, objects: added });
  if (decoded.length > limits.decoded) fail('Checkpoint decoded archive bound exceeded');
  const archive = gzipSync(decoded);
  if (archive.length > limits.archive) fail('Checkpoint archive bound exceeded');
  const archiveDescriptor = {
    key: `${prefix}archives/${sha256(archive)}.json.gz`,
    sha256: sha256(archive),
    size: archive.length,
  };
  const manifest = manifestSchema({
    schemaVersion: 1,
    checkpointId: randomUUID(),
    sequence: (base?.manifest.sequence ?? 0) + 1,
    parent: base?.pointer.manifest ?? null,
    createdAt: new Date().toISOString(),
    sourceCommit,
    files,
    archives: [...(base?.manifest.archives ?? []), ...(added.length ? [archiveDescriptor] : [])],
  });
  const bytes = json(manifest);
  if (bytes.length > limits.metadata) fail('Manifest bound exceeded');
  const d = {
    key: `${prefix}manifests/${sha256(bytes)}.json`,
    sha256: sha256(bytes),
    size: bytes.length,
  };
  const pointer = json({ schemaVersion: 1, manifest: d });
  if ((await store.usedBytes()) + archive.length + bytes.length + pointer.length > limits.store)
    fail('Private storage headroom exhausted; no history deleted');
  // The caller must supply its original restore token. Never reload latest here and
  // accidentally allow an obsolete runner to replace a newer committed checkpoint.
  const current = await readLatest(store);
  if ((current?.etag ?? null) !== (base?.etag ?? null)) fail('Stale checkpoint writer');
  if (current) assertLegacyCheckpointWritable(current.pointer, current.manifest);
  async function immutable(key, body) {
    const existing = await store.get(key, limits.archive);
    if (existing) {
      if (sha256(existing.bytes) !== sha256(body)) fail('Immutable blob collision');
      return;
    }
    await store.put(key, body, null);
  }
  if (added.length) await immutable(archiveDescriptor.key, archive);
  await immutable(d.key, bytes);
  await store.put(latestKey, pointer, base?.etag ?? null);
  // Check no local writer raced the upload. Latest is already durable; report a
  // conflict instead of claiming this local directory remains an authoritative copy.
  if (JSON.stringify(await inventory(root)) !== JSON.stringify(files))
    fail('Local state changed during upload; inspect cloud checkpoint before retry');
  return { pointer: JSON.parse(pointer), manifest };
}
export async function restoreCheckpoint({ store, root, latest, validateMaster }) {
  if (!latest) fail('No private checkpoint; bootstrap explicitly');
  // mkdir without recursive refuses existing roots, even if empty. Materialization
  // happens only after all paths, archive hashes and current file contents verify.
  await mkdir(root, { mode: 0o700 });
  const m = manifestSchema(latest.manifest);
  const wanted = new Map(m.files.map((f) => [f.sha256, f.size]));
  const masterHashes = new Set(
    m.files
      .filter((f) => checkpointFileLimit(f.path, f.sha256) === limits.masterFile)
      .map((f) => f.sha256),
  );
  const content = new Map();
  let total = 0;
  for (const d of m.archives) {
    const decoded = gunzipSync(await verified(store, d, 'archive'), {
      maxOutputLength: limits.decoded,
    });
    const archive = JSON.parse(decoded);
    if (archive.schemaVersion !== 1 || !Array.isArray(archive.objects))
      fail('Invalid checkpoint archive');
    for (const o of archive.objects) {
      const bytes = decodeCheckpointObject(o, masterHashes, wanted.get(o.sha256));
      total += bytes.length;
      if (total > limits.restore) fail('Restore byte bound exceeded');
      if (wanted.has(o.sha256)) {
        if (wanted.get(o.sha256) !== bytes.length || content.has(o.sha256))
          fail('Invalid duplicate or size mismatch');
        content.set(o.sha256, bytes);
      }
    }
  }
  if (content.size !== wanted.size) fail('Missing checkpoint content');
  const master = m.files.find((f) => f.path === 'data/master.json');
  await validateMaster(content.get(master.sha256));
  for (const file of m.files) {
    const path = join(root, file.path);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(path, content.get(file.sha256), { flag: 'wx', mode: 0o600 });
  }
  return m;
}
