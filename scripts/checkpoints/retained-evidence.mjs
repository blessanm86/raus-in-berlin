import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  objectLatestKey,
  objectManifestKeyPattern,
  objectPolicy,
  objectPrefix,
  readLatestObjects,
  readObjectManifest,
  restoreObjectPaths,
  TransferBudget,
} from './objects.mjs';
import { limits, sha256 } from './store.mjs';
import { reportPath } from '../collection/object-paths.mjs';

const hash = /^[a-f0-9]{64}$/;
export const captureRoot = '.local/event-collector/captures';
export const recoveryBytes = 32 * 1024 ** 2;
export const recoverySidecars = 1_024;
export const recoveryObjects = 16;
export const recoveryDecodedBytes = 64 * 1024 ** 2;
const pointerBytes = 4096;
const day = 86400000;
export const nativeFields = Object.freeze([
  'runId',
  'requestedUrl',
  'finalUrl',
  'capturedAt',
  'sha256',
  'bytes',
  'contentType',
  'status',
  'attempts',
  'requestAccept',
  'safePaginationHeaders',
  'sourceRuntime',
]);
export class RetainedRecoveryError extends Error {}

export function requireFact(condition, message) {
  if (!condition) throw new RetainedRecoveryError(message);
}
const instant = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value));

export function one(items, matches, message) {
  requireFact(Array.isArray(items), message);
  const found = items.filter(matches);
  requireFact(found.length === 1, message);
  return found[0];
}

export function selectReportSource(report, pin) {
  const collection = report?.collection;
  requireFact(
    report?.schemaVersion === 1 &&
      report.committed === true &&
      report.commitOutcome === 'committed' &&
      collection?.schemaVersion === 1 &&
      collection.runId === pin.runId,
    'Pinned report run or commit differs',
  );
  const provider = one(
    collection.results,
    (p) => p.providerId === pin.providerId,
    'Unique pinned provider result required',
  );
  const source = one(
    provider.sources,
    (s) => s.sourceId === pin.sourceId,
    'Unique pinned source result required',
  );
  requireFact(
    provider.runId === pin.runId &&
      source.runId === pin.runId &&
      instant(source.startedAt) &&
      instant(source.finishedAt) &&
      Date.parse(source.startedAt) <= Date.parse(source.finishedAt) &&
      Number.isSafeInteger(source.requestCount) &&
      source.requestCount > 0,
    'Pinned source run or request context differs',
  );

  return { provider, source };
}

export function sourceEvidence(source, reasons = []) {
  return [
    ...reasons.flatMap((reason) => reason.evidence),
    ...source.scopeEvidence,
    ...source.partitions.flatMap((p) => [
      ...p.terminationEvidence,
      ...p.emptyEvidence,
      ...p.warnings.flatMap((w) => w.evidence),
    ]),
    ...source.diagnostics.flatMap((d) => d.evidence),
    ...source.observations.flatMap((o) => o.evidence),
    ...source.observations.flatMap((o) => (o.facts?.notices ?? []).flatMap((n) => n.evidence)),
  ];
}

function reportContext(report, pin) {
  const { source } = selectReportSource(report, pin);
  requireFact(
    Array.isArray(source.partitions) &&
      source.partitions.length > 0 &&
      source.partitions.every(
        (p) =>
          Array.isArray(p.visitedUrls) && p.visitedUrls.every((url) => url === pin.requestedUrl),
      ) &&
      source.partitions.some((p) => p.visitedUrls.includes(pin.requestedUrl)),
    'Pinned single-response request graph differs',
  );
  const refs = sourceEvidence(source);
  requireFact(
    refs.length > 0 &&
      refs.every(
        (e) =>
          e.sourceId === pin.sourceId &&
          e.runId === pin.runId &&
          e.url === pin.requestedUrl &&
          e.captureHash === pin.responseSha256,
      ),
    'Pinned report capture graph differs',
  );

  return {
    providerId: pin.providerId,
    sourceId: pin.sourceId,
    runId: pin.runId,
    startedAt: source.startedAt,
    finishedAt: source.finishedAt,
    requestCount: source.requestCount,
    requestedUrl: pin.requestedUrl,
    reportSha256: pin.reportSha256,
  };
}

export async function recoverRetainedEvidence({ reader, output, plan, budget, now }) {
  const startedAt = now ?? new Date().toISOString();
  const pin = plan?.candidate;
  const historical = pin?.manifest;
  const currentHash = plan?.lastRecordedCurrentManifestSha256;
  const historicalKey =
    typeof historical?.key === 'string' && objectManifestKeyPattern.exec(historical.key);
  const compressed = Boolean(historicalKey?.[2]);
  requireFact(
    budget instanceof TransferBudget &&
      budget.maxBytes <= recoveryBytes &&
      budget.attempts === 0 &&
      hash.test(currentHash) &&
      hash.test(historical?.sha256) &&
      historical.sha256 !== currentHash &&
      historicalKey?.[1] === historical.sha256 &&
      (!compressed ||
        (typeof historical.wireSha256 === 'string' && hash.test(historical.wireSha256))) &&
      Number.isSafeInteger(historical.size) &&
      historical.size > 0 &&
      historical.size <= limits.metadata &&
      Number.isSafeInteger(pin.checkpointSequence) &&
      pin.checkpointSequence >= 1 &&
      /^[a-f0-9-]{36}$/.test(pin.checkpointId) &&
      /^run:[a-zA-Z0-9_-]+$/.test(pin.runId) &&
      /^provider:[a-z0-9-]+$/.test(pin.providerId) &&
      /^source:[a-z0-9-]+$/.test(pin.sourceId) &&
      /^https:\/\/[a-z0-9.-]+\/$/.test(pin.requestedUrl) &&
      hash.test(pin.reportSha256) &&
      hash.test(pin.responseSha256) &&
      instant(startedAt),
    'Exact retained recovery plan required',
  );

  // The digest pins the current manifest in either supported encoding.
  const currentKey = objectPrefix + 'manifests/' + currentHash + '.json';
  const allowed = new Set([objectLatestKey, currentKey, `${currentKey}.gz`]);
  const store = Object.freeze({
    get(key, maxBytes, options) {
      requireFact(allowed.has(key), 'Read outside reviewed recovery selection');
      return reader.get(key, maxBytes, options);
    },
  });
  const current = await readLatestObjects(store, { budget });
  requireFact(current?.pointer.manifest.sha256 === currentHash, 'Pinned current authority differs');
  const retained = one(
    current.manifest.retained,
    (r) =>
      r.manifest.key === historical.key &&
      r.manifest.sha256 === historical.sha256 &&
      r.manifest.size === historical.size &&
      (!compressed || r.manifest.wireSha256 === historical.wireSha256),
    'Exact retained root required',
  );
  const expiresAt = Date.parse(retained.createdAt) + objectPolicy.recoveryDays * day;
  requireFact(
    Date.parse(startedAt) >= Date.parse(current.manifest.createdAt) &&
      Date.parse(startedAt) <= expiresAt,
    'Retained root expired or clock precedes authority',
  );

  allowed.add(historical.key);
  const manifest = await readObjectManifest(store, retained.manifest, budget);
  requireFact(
    manifest.sequence === pin.checkpointSequence &&
      manifest.sequence < current.manifest.sequence &&
      manifest.checkpointId === pin.checkpointId &&
      manifest.createdAt === retained.createdAt &&
      Array.isArray(manifest.files) &&
      manifest.files.length <= limits.files,
    'Historical checkpoint identity differs',
  );

  const report = reportPath(pin.runId);
  const body = captureRoot + '/sha256/' + pin.responseSha256;
  const runPrefix = captureRoot + '/runs/' + pin.runId.slice(4) + '/';
  const reportEntry = one(
    manifest.files,
    (f) => f.path === report && f.sha256 === pin.reportSha256,
    'Pinned report entry required',
  );
  const bodyEntry = one(
    manifest.files,
    (f) => f.path === body && f.sha256 === pin.responseSha256,
    'Pinned response entry required',
  );
  const sidecars = manifest.files.filter((f) => f.path.startsWith(runPrefix));
  requireFact(
    sidecars.length > 0 && sidecars.length <= recoverySidecars,
    'Run provenance inventory exceeds recovery bound or is empty',
  );

  const selected = [reportEntry, bodyEntry, ...sidecars];
  const objects = new Map(selected.map((f) => [f.object.key, f.object]));
  requireFact(
    objects.size <= recoveryObjects &&
      [...objects.values()].reduce((n, d) => n + d.decodedSize, 0) <= recoveryDecodedBytes,
    'Selected pack count or decoded size exceeds recovery bound',
  );
  budget.preflight(pointerBytes + [...objects.values()].reduce((n, d) => n + d.size, 0));
  for (const key of objects.keys()) allowed.add(key);

  // Native restore authenticates the manifest schema, compressed payloads and selected slices.
  // The owner-only scratch tree is removed on both success and failure.
  const scratch = await mkdtemp(join(dirname(output), '.retained-recovery-'));
  try {
    await restoreObjectPaths({
      store,
      root: scratch,
      latest: { pointer: { schemaVersion: 2, manifest: retained.manifest }, manifest },
      paths: selected.map((f) => f.path),
      budget,
      createRoot: false,
      validateMaster: () => {
        throw new Error('Recovery cannot restore a master');
      },
    });
    const context = reportContext(JSON.parse(await readFile(join(scratch, report))), pin);
    const candidates = [];
    for (const entry of sidecars) {
      const bytes = await readFile(join(scratch, entry.path));
      const p = JSON.parse(bytes);
      requireFact(
        p?.runId === pin.runId &&
          hash.test(p.sha256) &&
          typeof p.requestedUrl === 'string' &&
          typeof p.finalUrl === 'string',
        'Invalid native run provenance',
      );
      if (p.requestedUrl === pin.requestedUrl || p.finalUrl === pin.requestedUrl)
        candidates.push({ p, bytes, entry });
    }
    const { p, bytes, entry } = one(
      candidates,
      () => true,
      'Unique native provenance for pinned request required',
    );
    requireFact(
      p.requestedUrl === pin.requestedUrl &&
        p.finalUrl === pin.requestedUrl &&
        p.sha256 === pin.responseSha256 &&
        p.bytes === bodyEntry.size &&
        p.bytes > 0 &&
        p.status === 200 &&
        typeof p.contentType === 'string' &&
        /^text\/html(?:\s*;\s*charset=[a-z0-9_-]+)?$/i.test(p.contentType) &&
        Number.isSafeInteger(p.attempts) &&
        p.attempts === context.requestCount &&
        instant(p.capturedAt) &&
        Date.parse(p.capturedAt) >= Date.parse(context.startedAt) &&
        Date.parse(p.capturedAt) <= Date.parse(context.finishedAt),
      'Pinned native response provenance differs',
    );
    requireFact(
      Object.keys(p).every((key) => nativeFields.includes(key)) &&
        (p.requestAccept === 'text/html' ||
          p.requestAccept === 'application/json,text/html,text/plain;q=0.9') &&
        p.safePaginationHeaders &&
        !Array.isArray(p.safePaginationHeaders) &&
        typeof p.safePaginationHeaders === 'object' &&
        Object.keys(p.safePaginationHeaders).length === 0 &&
        p.sourceRuntime &&
        Object.keys(p.sourceRuntime).length === 2 &&
        Number.isSafeInteger(p.sourceRuntime.maxRequests) &&
        p.sourceRuntime.maxRequests >= p.attempts &&
        Number.isSafeInteger(p.sourceRuntime.runTimeoutMs) &&
        p.sourceRuntime.runTimeoutMs > 0,
      'Native provenance contains unsupported metadata',
    );

    allowed.clear();
    allowed.add(objectLatestKey);
    allowed.add(currentKey);
    const final = await readLatestObjects(store, { budget });
    requireFact(
      final?.etag === current.etag &&
        final?.pointer.manifest.sha256 === currentHash &&
        final.pointer.manifest.size === current.pointer.manifest.size,
      'Authority changed during retained recovery',
    );
    requireFact(
      (now === undefined ? Date.now() : Date.parse(now)) <= expiresAt,
      'Retained root expired during recovery',
    );

    const receipt = {
      schemaVersion: 1,
      mode: 'retained-v2-recovery',
      currentManifestSha256: currentHash,
      historicalManifestSha256: historical.sha256,
      checkpointId: pin.checkpointId,
      checkpointSequence: pin.checkpointSequence,
      report: context,
      responseSha256: pin.responseSha256,
      nativeProvenancePath: entry.path,
      nativeProvenanceSha256: entry.sha256,
      provenanceEntriesInspected: sidecars.length,
      payloadObjects: objects.size,
      transfer: budget.summary(),
      storageWrites: 0,
      venueRequests: 0,
      modelCalls: 0,
    };
    const response = await readFile(join(scratch, body));
    await mkdir(output, { mode: 0o700 });
    try {
      await writeFile(join(output, 'response.html'), response, { flag: 'wx', mode: 0o600 });
      await writeFile(join(output, 'provenance.json'), bytes, { flag: 'wx', mode: 0o600 });
      await writeFile(join(output, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n', {
        flag: 'wx',
        mode: 0o600,
      });
    } catch (error) {
      await rm(output, { recursive: true, force: true });
      throw error;
    }
    return receipt;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
