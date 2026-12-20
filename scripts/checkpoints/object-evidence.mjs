import { mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  objectLatestKey,
  objectPointerReadLimit,
  objectPrefix,
  readLatestObjects,
  restoreObjectPaths,
  TransferBudget,
} from './objects.mjs';
import { validateCurrentEvidenceOutput } from './current-native-evidence.mjs';
import {
  captureRoot,
  recoveryBytes,
  requireFact,
  selectReportSource,
  sourceEvidence,
} from './retained-evidence.mjs';
import { reportPath } from '../collection/object-paths.mjs';

const maxEvidencePaths = 64;
const maxEvidenceDecodedBytes = 256 * 1024 ** 2;

/** Explicit current-authority export. Historical/expired pins require a separate recovery plan. */
export async function exportObjectEvidence({
  reader,
  root,
  expectedManifestSha256,
  paths,
  budget,
  validateMaster,
}) {
  if (
    !/^[a-f0-9]{64}$/.test(expectedManifestSha256 ?? '') ||
    !Array.isArray(paths) ||
    paths.length < 1 ||
    paths.length > maxEvidencePaths ||
    paths.some(
      (p) => typeof p !== 'string' || p.startsWith('.local/event-collector/budget-ledgers/'),
    )
  )
    throw Error('Bounded reviewed evidence paths and exact authority are required');
  const latest = await readLatestObjects(reader, { budget });
  if (latest?.pointer.manifest.sha256 !== expectedManifestSha256)
    throw Error('Reviewed evidence authority changed');
  const selected = paths.map((path) => latest.manifest.files.find((f) => f.path === path));
  if (
    selected.some((f) => !f) ||
    selected.reduce((n, f) => n + f.size, 0) > maxEvidenceDecodedBytes
  )
    throw Error('Selected evidence decoded size exceeds bounded export');
  await restoreObjectPaths({ store: reader, root, latest, paths, validateMaster, budget });
  const final = await readLatestObjects(reader, { budget });
  if (final?.etag !== latest.etag || final?.pointer.manifest.sha256 !== expectedManifestSha256)
    throw Error('Authority changed during evidence export; do not use output as current');
  return {
    schemaVersion: 1,
    mode: 'selected-evidence',
    manifestSha256: expectedManifestSha256,
    files: paths.length,
    transfer: budget.summary(),
    storeWrites: 0,
    sourceRequests: 0,
    modelCalls: 0,
  };
}

/** Export one exact report and explicit, report-bound bodies to a fresh private directory. */
export async function exportDiagnosticEvidence({
  reader,
  output,
  expectedManifestSha256,
  runId,
  providerId,
  sourceId,
  reportSha256,
  captureHashes = [],
  budget = new TransferBudget(recoveryBytes),
}) {
  const hash = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  requireFact(
    hash(expectedManifestSha256) &&
      hash(reportSha256) &&
      typeof runId === 'string' &&
      /^run:[a-zA-Z0-9_-]{1,128}$/.test(runId) &&
      typeof providerId === 'string' &&
      /^provider:[a-z0-9-]+$/.test(providerId) &&
      typeof sourceId === 'string' &&
      /^source:[a-z0-9-]+$/.test(sourceId) &&
      Array.isArray(captureHashes) &&
      [...captureHashes].every(hash) &&
      budget instanceof TransferBudget &&
      budget.attempts === 0 &&
      budget.maxBytes <= recoveryBytes,
    'Exact diagnostic evidence pins and fresh bounded budget required',
  );
  const hashes = [...new Set(captureHashes)];
  requireFact(1 + hashes.length <= maxEvidencePaths, 'Diagnostic evidence path bound exceeded');
  await validateCurrentEvidenceOutput(output);

  const manifestKey = `${objectPrefix}manifests/${expectedManifestSha256}.json`;
  const allowed = new Set([objectLatestKey, manifestKey, `${manifestKey}.gz`]);
  const store = Object.freeze({
    get(key, maxBytes, options) {
      requireFact(allowed.has(key), 'Read outside reviewed diagnostic evidence selection');
      return reader.get(key, maxBytes, options);
    },
  });
  const latest = await readLatestObjects(store, { budget });
  const manifest = latest?.pointer.manifest;
  requireFact(manifest?.sha256 === expectedManifestSha256, 'Pinned current authority differs');

  const inventory = new Map(latest.manifest.files.map((file) => [file.path, file]));
  const report = inventory.get(reportPath(runId));
  requireFact(report?.sha256 === reportSha256, 'Pinned report entry required');
  const captures = hashes.map((digest) => {
    const capture = inventory.get(`${captureRoot}/sha256/${digest}`);
    requireFact(capture?.sha256 === digest, 'Pinned capture entry required');
    return capture;
  });
  const captureObjects = new Map(captures.map(({ object }) => [object.key, object]));
  const objects = [...captureObjects.values(), report.object];
  // Account for both phases if the report happens to share a pack with a selected body.
  requireFact(
    [report, ...captures].reduce((sum, file) => sum + file.size, 0) <= maxEvidenceDecodedBytes &&
      objects.reduce((sum, object) => sum + object.decodedSize, 0) <= maxEvidenceDecodedBytes,
    'Selected diagnostic evidence decoded size exceeds bound',
  );
  budget.preflight(objectPointerReadLimit + objects.reduce((sum, object) => sum + object.size, 0));

  const scratch = await mkdtemp(join(dirname(output), '.diagnostic-evidence-'));
  try {
    const root = join(scratch, 'export');
    const restore = (paths, createRoot) =>
      restoreObjectPaths({
        store,
        root,
        latest,
        paths,
        budget,
        createRoot,
        validateMaster: () => requireFact(false, 'Diagnostic evidence cannot restore a master'),
      });
    allowed.add(report.object.key);
    await restore([report.path], true);
    const { provider, source } = selectReportSource(
      JSON.parse(await readFile(join(root, report.path), 'utf8')),
      {
        runId,
        providerId,
        sourceId,
      },
    );
    if (captures.length) {
      const referenced = new Set(
        sourceEvidence(source, provider.reasons)
          .filter((ref) => ref.runId === runId && ref.sourceId === sourceId)
          .map((ref) => ref.captureHash),
      );
      requireFact(
        hashes.every((digest) => referenced.has(digest)),
        'Capture lacks pinned source evidence',
      );
      for (const key of captureObjects.keys()) allowed.add(key);
      await restore(
        captures.map(({ path }) => path),
        false,
      );
    }

    // The fence can GET the pointer again, but must use the operation's cached manifest.
    allowed.clear();
    allowed.add(objectLatestKey);
    const final = await readLatestObjects(store, { budget });
    requireFact(
      final?.etag === latest.etag &&
        final.pointer.manifest.key === manifest.key &&
        final.pointer.manifest.size === manifest.size &&
        final.pointer.manifest.wireSha256 === manifest.wireSha256,
      'Authority changed during diagnostic evidence export',
    );
    await validateCurrentEvidenceOutput(output);
    await rename(root, output);
    return {
      schemaVersion: 1,
      mode: 'diagnostic-evidence',
      manifestSha256: expectedManifestSha256,
      runId,
      providerId,
      sourceId,
      report: { path: report.path, sha256: report.sha256 },
      captures: captures.map(({ path, sha256 }) => ({ path, sha256 })),
      transfer: budget.summary(),
    };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
