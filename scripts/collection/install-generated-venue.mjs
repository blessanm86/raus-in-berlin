import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createMaintenanceStore } from '../../apps/event-collector/dist/maintenance/candidates.js';
import { VenueBundleResponseSchema } from '../../apps/event-collector/dist/maintenance/venue-contract.js';
import {
  InstallationPlanSchema,
  VenuePromotionSchema,
  gitBlobSha,
  planVenueInstallation,
} from '../../apps/event-collector/dist/maintenance/venue-install.js';
import { localTree } from '../model-policy/check.mjs';
import { git } from '../model-policy/verify-repair-merge.mjs';
import {
  catalogPath,
  indexPath,
  policyLimit,
  readCatalog,
  readPolicy,
  validatePolicy,
  venueCatalogPath,
  venuePolicyPath,
} from '../model-policy/layout.mjs';

// Keep the reviewed v1 plan and its runtime-pinned renderer unchanged. The checkout
// writer projects the exact authenticated plan onto the current tracked layout.
export async function installGeneratedVenue(storeDirectory, planHash, checkout) {
  const store = createMaintenanceStore(storeDirectory);
  const plan = await store.load(planHash, InstallationPlanSchema);
  assert(plan.productionEligible, 'Synthetic installation cannot enter a repository');
  const root = resolve(checkout);
  const branch = git(root, 'symbolic-ref', '--short', 'HEAD');
  assert(
    branch !== 'main' &&
      branch !== 'master' &&
      git(root, 'rev-parse', '--show-toplevel') === root &&
      git(root, 'status', '--porcelain') === '',
    'Use a clean isolated ticket branch',
  );
  const head = git(root, 'rev-parse', 'HEAD');
  const tree = new Map(localTree(head, root).tree.map((entry) => [entry.path, entry]));
  const read = (path, limit = 256 * 1024) => {
    assert.equal(tree.get(path)?.mode, '100644', `Expected regular file: ${path}`);
    const text = execFileSync(
      'git',
      ['--no-replace-objects', 'cat-file', 'blob', tree.get(path).sha],
      {
        cwd: root,
        encoding: 'utf8',
        timeout: 10_000,
        maxBuffer: limit,
      },
    );
    assert(
      Buffer.byteLength(text) <= limit && gitBlobSha(text) === tree.get(path).sha,
      `Invalid Git blob: ${path}`,
    );
    return text;
  };
  const [catalog, history] = await Promise.all([readCatalog(tree, read), readPolicy(tree, read)]);
  assert(!catalog.combined && !history.combined, 'Use a checkout with per-venue metadata');
  assert.equal(
    await planVenueInstallation(store, plan.promotionHash, catalog.rows),
    planHash,
    'Installation plan no longer exact',
  );
  const promotion = await store.load(plan.promotionHash, VenuePromotionSchema);
  const { slug, version } = await store.load(promotion.bundleHash, VenueBundleResponseSchema);
  const files = new Map();
  for (const item of plan.files) {
    const body = (await store.blob(item.bodyHash)).toString('utf8');
    assert.equal(gitBlobSha(body), item.gitBlobSha, 'Installation Git hash mismatch');
    files.set(item.path, body);
  }
  const next = JSON.parse(files.get(catalogPath));
  const nextByVersion = new Map(
    next.filter((row) => row.slug === slug).map((row) => [row.version, row]),
  );
  const catalogShard = venueCatalogPath(slug);
  const prior = tree.has(catalogShard) ? JSON.parse(read(catalogShard)) : { rows: [] };
  const rows = [
    ...prior.rows.map((row) => nextByVersion.get(row.version)),
    nextByVersion.get(version),
  ];
  files.delete(catalogPath);
  files.delete(indexPath);
  files.set(catalogShard, JSON.stringify({ ...prior, rows }) + '\n');
  const policyShard = venuePolicyPath(slug);
  const transitions = [
    ...(history.groups.get(slug) ?? []),
    {
      origin: 'model-output',
      packages: [
        {
          slug,
          version,
          promotionHash: plan.promotionHash,
          ...(promotion.previous.kind === 'replacement'
            ? { replacesPromotionHash: promotion.previous.promotionHash }
            : {}),
          bundleHash: promotion.bundleHash,
          workerReportHash: promotion.workerReportHash,
          replayEvidenceHash: promotion.replayHash,
        },
      ],
    },
  ];
  const policy = JSON.stringify(validatePolicy({ schemaVersion: 2, transitions }), null, 2) + '\n';
  assert(Buffer.byteLength(policy) <= policyLimit, 'Bounded policy metadata capacity exceeded');
  files.set(policyShard, policy);

  const staged = [];
  try {
    for (const [file, body] of files) {
      const path = resolve(root, file);
      assert(path.startsWith(root + '/'), 'Installation path escape');
      const existing = lstatSync(path, { throwIfNoEntry: false });
      assert(
        !existing ||
          ([catalogShard, policyShard].includes(file) && tree.has(file) && existing.isFile()),
        'Immutable installation destination exists',
      );
      for (let dir = dirname(path); dir !== root; dir = dirname(dir)) {
        const info = lstatSync(dir, { throwIfNoEntry: false });
        assert(!info || info.isDirectory(), 'Symlink installation ancestor');
      }
      await mkdir(dirname(path), { recursive: true });
      const temporary = path + '.venue-install-stage';
      await writeFile(temporary, body, { flag: 'wx', mode: 0o644 });
      staged.push({ temporary, path });
    }
    for (const { temporary, path } of staged) await rename(temporary, path);
  } finally {
    await Promise.all(staged.map(({ temporary }) => rm(temporary, { force: true })));
  }
  return { planHash, promotionHash: plan.promotionHash, active: true, files: [...files.keys()] };
}
