import { randomBytes } from 'node:crypto';
import { sha256 } from './store.mjs';
import {
  TransferBudget,
  objectLatestKey,
  legacyObjectLatestKey,
  objectPolicy,
  readLatestObjects,
  planObjectGarbageCollection,
  acquireObjectMaintenance,
  releaseObjectMaintenance,
} from './objects.mjs';
import { summarizeStorageInventory } from './storage-inventory.mjs';

const json = (value) => Buffer.from(JSON.stringify(value) + '\n');
const HASH = /^[a-f0-9]{64}$/;
const KEY =
  /^collector\/(?:v2\/(?:objects\/[a-f0-9]{64}\.gz|manifests\/[a-f0-9]{64}\.json)|v1\/(?:archives\/[a-f0-9]{64}\.json\.gz|manifests\/[a-f0-9]{64}\.json))$/;
const fail = (message) => {
  throw new Error(message);
};
export const objectGarbageCollectionPlanSha256 = (plan) => sha256(json(plan));
function validatePlan(plan, reviewedPlanSha256) {
  if (
    !HASH.test(reviewedPlanSha256) ||
    objectGarbageCollectionPlanSha256(plan) !== reviewedPlanSha256
  )
    fail('Reviewed garbage collection plan hash differs');
  if (
    plan?.schemaVersion !== 1 ||
    plan.mode !== 'plan-only' ||
    plan.deletes !== 0 ||
    !HASH.test(plan.authoritySha256) ||
    typeof plan.authorityEtag !== 'string' ||
    !plan.authorityEtag ||
    !Number.isFinite(Date.parse(plan.generatedAt)) ||
    new Date(plan.generatedAt).toISOString() !== plan.generatedAt ||
    plan.recoveryDays !== objectPolicy.recoveryDays ||
    plan.previousCheckpoints !== objectPolicy.previousCheckpoints ||
    plan.orphanGraceHours !== objectPolicy.orphanGraceHours ||
    !Array.isArray(plan.candidates) ||
    !Array.isArray(plan.protectedKeys)
  )
    fail('Invalid reviewed garbage collection plan');
  if (
    plan.legacyRetirement !== null &&
    (!plan.legacyRetirement ||
      plan.legacyRetirement.key !== legacyObjectLatestKey ||
      !HASH.test(plan.legacyRetirement.sha256) ||
      !HASH.test(plan.legacyRetirement.retiredByV2) ||
      typeof plan.legacyRetirement.etag !== 'string' ||
      !plan.legacyRetirement.etag ||
      !Number.isFinite(Date.parse(plan.legacyRetirement.retiredAt)))
  )
    fail('Invalid legacy retirement binding');
  const keys = new Set(),
    protectedKeys = new Set(plan.protectedKeys);
  let bytes = 0;
  if (protectedKeys.size !== plan.protectedKeys.length)
    fail('Duplicate protected garbage collection key');
  for (const item of plan.candidates) {
    if (
      !item ||
      !KEY.test(item.key) ||
      !Number.isSafeInteger(item.size) ||
      item.size < 0 ||
      keys.has(item.key) ||
      protectedKeys.has(item.key)
    )
      fail('Invalid reviewed garbage collection candidate');
    keys.add(item.key);
    bytes += item.size;
  }
  if (!Number.isSafeInteger(bytes) || bytes !== plan.candidateBytes)
    fail('Garbage collection byte total differs');
}
async function verifyFence({ store, fence, token, budget }) {
  if (
    !fence ||
    fence.pointer?.schemaVersion !== 2 ||
    fence.pointer.maintenance?.token !== token ||
    !HASH.test(token) ||
    typeof fence.etag !== 'string' ||
    !fence.etag
  )
    fail('Invalid garbage collection maintenance fence');
  const value = await budget.get(store, objectLatestKey, 4096, { useCache: false });
  if (!value || value.etag !== fence.etag || !value.bytes.equals(json(fence.pointer)))
    fail('Garbage collection maintenance fence changed');
}
async function verifyLegacyRetirement({ store, plan, budget }) {
  if (!plan.legacyRetirement) {
    if (plan.candidates.some((item) => item.key.startsWith('collector/v1/')))
      fail('Legacy garbage requires authenticated retirement');
    return;
  }
  const marker = await budget.get(store, legacyObjectLatestKey, 4096, { useCache: false });
  if (
    !marker ||
    marker.etag !== plan.legacyRetirement.etag ||
    sha256(marker.bytes) !== plan.legacyRetirement.sha256
  )
    fail('Legacy retirement marker changed; leave paused');
}
function assertAuthority(latest, plan) {
  if (
    !latest ||
    latest.etag !== plan.authorityEtag ||
    latest.pointer.manifest.sha256 !== plan.authoritySha256
  )
    fail('Reviewed garbage collection authority changed');
}

/** Routine collection uses the same reachability, grace and fence as reviewed maintenance. */
export async function collectObjectGarbage({ store, latest, budget, minimumBytes = 0 }) {
  const plan = await planObjectGarbageCollection({
    store,
    latest,
    inventory: await store.inventory(),
    budget,
    useRecoveryIndex: true,
  });
  if (!plan.candidates.length || plan.candidateBytes < minimumBytes) return null;
  return applyObjectGarbageCollection({
    store,
    plan,
    reviewedPlanSha256: objectGarbageCollectionPlanSha256(plan),
    budget,
    token: randomBytes(32).toString('hex'),
    useRecoveryIndex: true,
  });
}

/**
 * Deletes only the exact reviewed unreachable set under an ETag-changing writer fence.
 * A failed operation attaches its fence to the error for private operator recovery.
 * Resume accepts that same fence/token and allows only already-deleted approved keys
 * to be missing; every protected object must remain present. It never widens the plan.
 */
export async function applyObjectGarbageCollection({
  store,
  plan,
  reviewedPlanSha256,
  budget,
  token,
  fence = null,
  includeInventory = false,
  useRecoveryIndex = false,
}) {
  validatePlan(plan, reviewedPlanSha256);
  if (
    !HASH.test(token) ||
    typeof store.inventory !== 'function' ||
    typeof store.deleteReviewedObject !== 'function'
  )
    fail('Explicit garbage collection capabilities and maintenance token are required');
  let activeFence = fence;
  try {
    let authority,
      planReader = store,
      planningBudget = budget;
    if (activeFence) {
      await verifyFence({ store, fence: activeFence, token, budget });
      if (activeFence.pointer.manifest.sha256 !== plan.authoritySha256)
        fail('Resume fence belongs to another authority');
      const { maintenance, ...pointer } = activeFence.pointer;
      authority = { ...activeFence, etag: plan.authorityEtag, pointer };
      // The fence has already been read fresh. Only this planning view presents its
      // unchanged manifest as the pre-fence pointer, without another network read.
      planningBudget = new TransferBudget(Number.MAX_SAFE_INTEGER);
      planReader = {
        get: (key, maxBytes, options) =>
          key === objectLatestKey
            ? Promise.resolve({ bytes: json(authority.pointer), etag: plan.authorityEtag })
            : budget.get(store, key, maxBytes, options),
      };
    } else {
      authority = await readLatestObjects(store, { budget });
      assertAuthority(authority, plan);
    }
    const listed = await store.inventory();
    const byKey = new Map(listed.map((item) => [item.key, item]));
    const absent = plan.candidates.filter((item) => !byKey.has(item.key));
    if (!activeFence && absent.length) fail('Reviewed garbage collection inventory changed');
    // Reinsert already-deleted approved candidates solely for exact requalification
    // of a resumed plan. These synthetic rows never become delete operations.
    const comparisonInventory = [
      ...listed,
      ...absent.map((item) => ({
        ...item,
        // Old enough to requalify absent v1 as well as v2 candidates.
        uploadedAt: new Date(
          Date.parse(plan.generatedAt) - (plan.recoveryDays + 1) * 86400000,
        ).toISOString(),
      })),
    ];
    let reachable;
    const recomputed = await planObjectGarbageCollection({
      store: planReader,
      latest: authority,
      inventory: comparisonInventory,
      budget: planningBudget,
      now: plan.generatedAt,
      useRecoveryIndex,
      onReachability: includeInventory ? (keys) => (reachable = keys) : undefined,
    });
    if (objectGarbageCollectionPlanSha256(recomputed) !== reviewedPlanSha256)
      fail('Reviewed garbage collection inventory or reachability changed');
    if (!activeFence)
      activeFence = await acquireObjectMaintenance({ store, latest: authority, token, budget });
    await verifyLegacyRetirement({ store, plan, budget });
    const deleted = [],
      alreadyAbsent = absent.map((item) => item.key);
    for (const item of plan.candidates) {
      await verifyFence({ store, fence: activeFence, token, budget });
      if (item.key.startsWith('collector/v1/'))
        await verifyLegacyRetirement({ store, plan, budget });
      if (!byKey.has(item.key)) continue;
      await store.deleteReviewedObject(item.key);
      deleted.push(item.key);
    }
    const remaining = await store.inventory();
    const candidateKeys = new Set(plan.candidates.map((item) => item.key));
    if (remaining.some((item) => candidateKeys.has(item.key)))
      fail('Deleted garbage remains in inventory; leave paused');
    const inventory = includeInventory
      ? summarizeStorageInventory(remaining, reachable, plan)
      : null;
    await releaseObjectMaintenance({ store, fence: activeFence, budget });
    return {
      schemaVersion: 1,
      mode: 'applied',
      reviewedPlanSha256,
      authoritySha256: plan.authoritySha256,
      deletedKeys: deleted,
      deletedBytes: plan.candidates
        .filter((item) => deleted.includes(item.key))
        .reduce((n, item) => n + item.size, 0),
      alreadyAbsent,
      verifiedAbsentKeys: plan.candidates.map((item) => item.key),
      maintenanceReleased: true,
      ...(inventory && { inventory }),
    };
  } catch (cause) {
    if (!activeFence) throw cause;
    const error = new Error('Reviewed garbage collection failed; maintenance fence retained', {
      cause,
    });
    error.maintenanceFence = activeFence;
    throw error;
  }
}
