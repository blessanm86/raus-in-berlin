import { readLatestObjects, restoreObjectPaths } from './objects.mjs';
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
    paths.length > 64 ||
    paths.some(
      (p) => typeof p !== 'string' || p.startsWith('.local/event-collector/budget-ledgers/'),
    )
  )
    throw Error('Bounded reviewed evidence paths and exact authority are required');
  const latest = await readLatestObjects(reader, { budget });
  if (latest?.pointer.manifest.sha256 !== expectedManifestSha256)
    throw Error('Reviewed evidence authority changed');
  const selected = paths.map((path) => latest.manifest.files.find((f) => f.path === path));
  if (selected.some((f) => !f) || selected.reduce((n, f) => n + f.size, 0) > 256 * 1024 ** 2)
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
