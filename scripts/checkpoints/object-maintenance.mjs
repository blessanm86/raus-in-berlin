import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { exportObjectEvidence } from './object-evidence.mjs';
import { privateStorage } from './private-storage.mjs';
import { sha256 } from './store.mjs';
import { TransferBudget, readLatestObjects, planObjectGarbageCollection } from './objects.mjs';
import { migrateObjectStorage } from './object-migration.mjs';
import { applyObjectGarbageCollection } from './object-gc.mjs';
import { summarizeStorageInventory } from './storage-inventory.mjs';
const json = (v) => Buffer.from(JSON.stringify(v) + '\n');
export async function runMaintenance(env = process.env) {
  const mode = env.STORAGE_MODE;
  if (
    env.STORAGE_ALLOW_LIVE !== 'true' ||
    !['migration-plan', 'migration-apply', 'gc-plan', 'gc-apply', 'evidence-export'].includes(
      mode,
    ) ||
    !env.RUNNER_TEMP
  )
    throw Error('Explicit bounded maintenance context required');
  const sourceCommit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const output = join(resolve(env.RUNNER_TEMP), 'storage-maintenance');
  await mkdir(output, { mode: 0o700 });
  // Cold GC can read five manifests at up to 16 MiB each, plus fencing reads.
  const budget = new TransferBudget(
    (mode.startsWith('migration-') ? 512 : mode === 'evidence-export' ? 32 : 96) * 1024 ** 2,
  );
  // The pinned SDK performs one GET per call. Disable SDK control-API retries too.
  const store = privateStorage();
  let result;
  try {
    let reviewed = null;
    if (mode.endsWith('-apply')) {
      if (!/^[a-f0-9]{64}$/.test(env.REVIEWED_PLAN_SHA256 ?? '') || !env.STORAGE_PLAN_PATH)
        throw Error('Exact reviewed plan artifact required');
      reviewed = JSON.parse(await readFile(env.STORAGE_PLAN_PATH, 'utf8'));
      if (sha256(json(reviewed.plan)) !== env.REVIEWED_PLAN_SHA256)
        throw Error('Reviewed plan artifact hash differs');
    }
    if (mode.startsWith('migration-')) {
      const p = reviewed?.plan;
      if (p && p.sourceCommit !== sourceCommit)
        throw Error('Migration plan code differs from current main; prepare a new reviewed plan');
      result = await migrateObjectStorage({
        store,
        root: join(resolve(env.RUNNER_TEMP), 'object-migration-state'),
        sourceCommit,
        now: p?.referenceTime ?? env.STORAGE_REFERENCE_TIME,
        expectedLegacyManifestSha256: p?.legacyManifestSha256 ?? env.LEGACY_MANIFEST_SHA256,
        expectedLegacyMasterSha256: p?.legacyMasterSha256 ?? env.LEGACY_MASTER_SHA256,
        budget,
        mode: mode === 'migration-plan' ? 'plan' : 'apply',
        reviewedPlanSha256: env.REVIEWED_PLAN_SHA256,
      });
    } else if (mode === 'evidence-export') {
      result = await exportObjectEvidence({
        reader: Object.freeze({ get: store.get }),
        root: join(resolve(env.RUNNER_TEMP), 'storage-evidence'),
        expectedManifestSha256: env.STORAGE_MANIFEST_SHA256,
        paths: JSON.parse(env.STORAGE_EVIDENCE_PATHS ?? 'null'),
        budget,
        validateMaster: async (bytes) => {
          const { defaultRegistry } = await import('../../apps/event-collector/dist/cli/config.js');
          const { validateMaster } = await import('./master.mjs');
          return validateMaster(bytes, { registry: await defaultRegistry() });
        },
      });
    } else if (mode === 'gc-plan') {
      const latest = await readLatestObjects(store, { budget });
      const listed = await store.inventory();
      let reachable;
      const plan = await planObjectGarbageCollection({
        store,
        latest,
        inventory: listed,
        budget,
        onReachability: (keys) => (reachable = keys),
      });
      result = {
        plan,
        planSha256: sha256(json(plan)),
        inventory: summarizeStorageInventory(listed, reachable, plan),
        transfer: budget.summary(),
      };
    } else {
      const fence = env.STORAGE_FENCE_PATH
        ? JSON.parse(await readFile(env.STORAGE_FENCE_PATH, 'utf8')).maintenanceFence
        : null;
      if (env.STORAGE_FENCE_PATH && !fence)
        throw Error('Missing explicit maintenance fence receipt');
      result = await applyObjectGarbageCollection({
        store,
        plan: reviewed.plan,
        reviewedPlanSha256: env.REVIEWED_PLAN_SHA256,
        budget,
        token: fence?.pointer?.maintenance?.token ?? randomBytes(32).toString('hex'),
        fence,
        includeInventory: true,
      });
    }
    await writeFile(join(output, 'plan.json'), json(result), { flag: 'wx', mode: 0o600 });
    console.log(
      JSON.stringify({
        mode,
        status: 'complete',
        planSha256: result.planSha256 ?? result.reviewedPlanSha256,
        transfer: budget.summary(),
        sourceRequests: 0,
        modelCalls: 0,
        publications: 0,
      }),
    );
  } catch (error) {
    await writeFile(
      join(output, 'failure.json'),
      json({
        mode,
        status: 'stopped',
        transfer: budget.summary(),
        ...(error.maintenanceFence ? { maintenanceFence: error.maintenanceFence } : {}),
        sourceRequests: 0,
        modelCalls: 0,
        publications: 0,
      }),
      { flag: 'wx', mode: 0o600 },
    );
    throw Error(
      'Storage maintenance stopped; inspect private receipt. No automatic retry or fence release.',
    );
  } finally {
    if (store.usage) console.log('R2 maintenance usage:', JSON.stringify(store.usage()));
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  runMaintenance().catch(() => {
    console.error('Storage maintenance stopped; inspect private receipt.');
    process.exitCode = 1;
  });
