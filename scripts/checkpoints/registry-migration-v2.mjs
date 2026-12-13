import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { defaultRegistry } from '../../apps/event-collector/dist/cli/config.js';
import {
  MasterSchema,
  stableJson,
  summarizeRun,
} from '../../apps/event-collector/dist/storage/master.js';
import { readDetailedCollection } from '../../apps/event-collector/dist/collector/report.js';
import { localTree } from '../model-policy/check.mjs';
import { validateCatalog } from '../model-policy/admission.mjs';
import { policyDirectory, policyPath, readCatalog } from '../model-policy/layout.mjs';
import { operationReportPaths, reportPath } from '../collection/object-paths.mjs';
import { writeTransferFailure } from '../collection/transfer-receipt.mjs';
import { registryDelta, registryHash } from './registry-delta.mjs';
import { limits, sha256 } from './store.mjs';
import {
  TransferBudget,
  objectPointerReadLimit,
  prepareObjectCheckpoint,
  readLatestObjects,
  restoreObjectPaths,
  saveObjectCheckpoint,
} from './objects.mjs';
import { privateStorage } from './private-storage.mjs';

const HASH = /^[a-f0-9]{64}$/;
const COMMIT = /^[a-f0-9]{40}$/;
const TICKET = /^BLE-[1-9][0-9]{0,8}$/;
const MASTER = 'data/master.json';
const COLLECTIONS = ['venues', 'locations', 'sources', 'providers'];
const relationships = {
  venues: ['locationIds'],
  locations: [],
  sources: ['servedVenueIds', 'servedLocationIds'],
  providers: ['sourceIds', 'locationIds'],
};
const transferLimit = 56 * 1024 ** 2;
const same = (a, b) => stableJson(a) === stableJson(b);
const fail = (message) => {
  throw new Error(message);
};
function parseMaster(bytes) {
  const raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  const master = MasterSchema.parse(raw);
  if (!same(raw, master)) fail('Master schema normalization would change stored facts');
  return master;
}
const git = (cwd, args) =>
  execFileSync('git', args, { cwd, maxBuffer: 1024 ** 2, stdio: ['ignore', 'pipe', 'pipe'] });

/** The reviewed operator tree supplies the exact target as inert JSON, including its accepted code commit. */
export function loadRegistryReview({ cwd, operatorCommit, ticket, reviewSha256 }) {
  if (!COMMIT.test(operatorCommit) || !TICKET.test(ticket) || !HASH.test(reviewSha256))
    fail('Exact operator, ticket and review hash required');
  const path = `scripts/checkpoints/migrations/v2/${ticket}.json`;
  let bytes;
  try {
    bytes = git(cwd, ['show', `${operatorCommit}:${path}`]);
  } catch {
    fail('Registry review is absent from the exact operator commit');
  }
  if (sha256(bytes) !== reviewSha256) fail('Registry review hash differs');
  const review = JSON.parse(bytes);
  if (
    review.ticket !== ticket ||
    review.schemaVersion !== 1 ||
    !COMMIT.test(review.targetCodeCommit) ||
    !HASH.test(review.oldRegistrySha256) ||
    !HASH.test(review.newRegistrySha256) ||
    !Array.isArray(review.delta)
  )
    fail('Invalid reviewed registry contract');
  try {
    git(cwd, ['merge-base', '--is-ancestor', review.targetCodeCommit, operatorCommit]);
  } catch {
    fail('Target code is outside the accepted operator ancestry');
  }
  if (registryHash(review.target) !== review.newRegistrySha256)
    fail('Reviewed target registry hash differs');
  return review;
}

async function verifyActivation(review, cwd, operatorCommit, loadTargetRegistry) {
  const { providerId, promotionHash } = review.activation ?? {};
  if (typeof providerId !== 'string' || !HASH.test(promotionHash))
    fail('Activation requires an exact provider and promotion');
  if (
    git(cwd, [
      'diff',
      '--name-only',
      review.targetCodeCommit,
      operatorCommit,
      '--',
      'apps/event-collector',
      'packages/events',
      'package.json',
      'pnpm-lock.yaml',
      'pnpm-workspace.yaml',
      'tsconfig.base.json',
      policyPath,
      policyDirectory,
      'scripts/model-policy/layout.mjs',
      'scripts/model-policy/admission.mjs',
      '.github/workflows/collector.yml',
    ]).length
  )
    fail('Collector code differs from the reviewed activation target');
  const tree = new Map(
    localTree(review.targetCodeCommit, cwd).tree.map((entry) => [entry.path, entry]),
  );
  const { rows } = await readCatalog(tree, (path, limit = 256 * 1024) => {
    if (tree.get(path)?.mode !== '100644') fail(`Expected regular catalog at ${path}`);
    const bytes = git(cwd, ['show', `${review.targetCodeCommit}:${path}`]);
    if (bytes.length > limit) fail(`Catalog exceeds bound at ${path}`);
    return bytes.toString('utf8');
  });
  const active = validateCatalog(rows).filter((entry) => entry.active);
  if (
    !active.some(
      (entry) => entry.providerId === providerId && entry.promotionHash === promotionHash,
    )
  )
    fail('Activation requires the matching active admitted generated provider');
  if (!same(await loadTargetRegistry(), review.target))
    fail('Activation target differs from scheduled registry defaults');
  return active.filter((entry) => entry.providerId !== providerId).map((entry) => entry.providerId);
}

function verifyActivationDelta(current, target, activation, delta) {
  const ids = (collection) =>
    delta
      .filter((row) => row.collection === collection)
      .map((row) => row.id)
      .sort();
  const provider = target.providers.find((row) => row.id === activation.providerId);
  const venues = ids('venues');
  const locations = ids('locations');
  if (
    delta.some((change) => !change.added) ||
    COLLECTIONS.some(
      (key) =>
        !same(
          current[key],
          target[key].filter((row) => !ids(key).includes(row.id)),
        ),
    ) ||
    !same(ids('providers'), [activation.providerId]) ||
    provider?.state !== 'enabled' ||
    !same(venues, [provider.venueId]) ||
    !same(ids('sources'), [...provider.sourceIds].sort()) ||
    !same(locations, [...provider.locationIds].sort()) ||
    target.venues.find((row) => row.id === provider.venueId)?.state !== 'enabled'
  )
    fail('Activation must add exactly one enabled provider and its new registry graph');
}

function updatedMaster(current, review) {
  if (registryHash(current.registry) !== review.oldRegistrySha256)
    fail('Stored registry differs from review');
  const target = review.target;
  if (registryHash(target) !== review.newRegistrySha256)
    fail('Target registry differs from review');
  const delta = registryDelta(current.registry, target);
  if (!delta.length || !same(delta, review.delta)) fail('Registry delta differs from review');
  for (const key of COLLECTIONS) {
    const priorIds = new Set(current.registry[key].map((row) => row.id));
    const retained =
      key === 'locations'
        ? target.locations.filter((row) => priorIds.has(row.id))
        : target[key].slice(0, priorIds.size);
    if (
      !same(
        [...priorIds],
        retained.map((row) => row.id),
      )
    )
      fail('Registry identities must stay in order');
  }
  if (review.activation !== undefined)
    verifyActivationDelta(current.registry, target, review.activation, delta);
  for (const change of review.activation === undefined ? delta : []) {
    if (change.collection === 'providers' && change.added?.state === 'enabled')
      fail('Adding an enabled provider requires separately reviewed activation');
    if (
      (change.collection === 'sources' && ['origin', 'servedVenueIds'].includes(change.field)) ||
      (change.collection === 'providers' &&
        ['venueId', 'state', 'blockedReason'].includes(change.field)) ||
      (change.collection === 'locations' && ['venueId', 'parentLocationId'].includes(change.field))
    )
      fail('Registry ownership or activation changed');
    if (
      relationships[change.collection].includes(change.field) &&
      (!Array.isArray(change.after) || change.before.some((id) => !change.after.includes(id)))
    )
      fail('Registry dependency removal requires separate review');
  }
  const expected = {
    ...current,
    registry: target,
    venues: target.venues,
    locations: target.locations,
    revision: current.revision + 1,
  };
  const proposal = MasterSchema.parse(expected);
  if (!same(expected, proposal) || !Number.isSafeInteger(proposal.revision))
    fail('Unexpected master change');
  return proposal;
}

function selectedObjectBytes(manifest, paths) {
  const byPath = new Map(manifest.files.map((file) => [file.path, file]));
  const selected = new Map();
  let decodedBytes = 0;
  for (const path of paths) {
    const { object, size } = byPath.get(path) ?? fail('Selected verification report is missing');
    selected.set(object.key, object.size);
    decodedBytes += size;
  }
  if (decodedBytes > limits.restore) fail('Selected verification exceeds decoded restore bound');
  return [...selected.values()].reduce((total, size) => total + size, 0);
}

async function verifyReports(root, master, reports) {
  for (const run of master.runs.filter((run) => reports.includes(reportPath(run.runId)))) {
    const detailed = await readDetailedCollection(join(root, 'data/runs'), run.runId);
    if (!same(summarizeRun(detailed), run))
      fail('Restored report differs from retained run summary');
  }
}

// UUIDv8: replaying one exact reviewed transition reuses its identity, while
// changes to authority, review, output or time select another collision-resistant ID.
function migrationCheckpointId(base, operatorCommit, reviewSha256, referenceTime, masterSha256) {
  const bytes = Buffer.from(
    sha256(
      stableJson([
        'registry-migration-v2',
        base.pointer.manifest.sha256,
        base.etag,
        operatorCommit,
        reviewSha256,
        referenceTime,
        masterSha256,
      ]),
    ).slice(0, 32),
    'hex',
  );
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return bytes
    .toString('hex')
    .replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5');
}

function checkpointEstimate(base, prepared, paths) {
  const { manifest, pointer, pointerBytes, newObjectCount, uploadBytes } = prepared;
  const master = manifest.files.find((file) => file.path === MASTER);
  const retained = manifest.retained.map((row) => row.manifest.sha256);
  if (retained[0] !== base.pointer.manifest.sha256)
    fail('Current checkpoint would fall outside the recovery window');
  if (
    manifest.files.length !== base.manifest.files.length ||
    base.manifest.files.some(
      (file, index) =>
        file.path !== manifest.files[index].path ||
        (file.path !== MASTER && !same(file, manifest.files[index])),
    )
  )
    fail('Unexpected checkpoint inventory change');
  const coldPayloadBytes = selectedObjectBytes(manifest, paths);
  const manifestBytes = pointer.manifest.size;
  // The three pointer reads are fresh. An immutable PUT conflict and the
  // post-save authority checks share the authenticated manifest cache; the new
  // manifest can cost at most one GET. Object conflict and cold payload reads
  // are still both reserved.
  const remainingGetBytes =
    3 * objectPointerReadLimit + uploadBytes + manifestBytes + coldPayloadBytes;
  return {
    files: manifest.files.length,
    retained,
    newObjectCount,
    uploadBytes,
    manifestBytes,
    pointerBytes: pointerBytes.length,
    coldPayloadBytes,
    remainingGetBytes,
    masterObjectBytes: master.object.size,
  };
}

export async function migrateRegistryV2({
  store,
  root,
  cwd,
  operatorCommit,
  ticket,
  reviewSha256,
  authority,
  referenceTime,
  budget,
  mode,
  reviewedPlanSha256,
  loadTargetRegistry = defaultRegistry,
  onCheck,
}) {
  // Report only fixed check names; the thrown error may contain private data.
  onCheck?.('migration-context');
  if (
    !['plan', 'apply'].includes(mode) ||
    !HASH.test(authority?.manifestSha256) ||
    !HASH.test(authority?.masterSha256) ||
    !Number.isSafeInteger(authority?.masterRevision) ||
    !Number.isFinite(Date.parse(referenceTime)) ||
    new Date(referenceTime).toISOString() !== referenceTime ||
    !(budget instanceof TransferBudget) ||
    budget.maxBytes > transferLimit ||
    budget.attempts !== 0 ||
    (mode === 'apply' && !HASH.test(reviewedPlanSha256))
  )
    fail('Invalid V2 registry migration context');
  onCheck?.('registry-review');
  const review = loadRegistryReview({ cwd, operatorCommit, ticket, reviewSha256 });
  onCheck?.('activation-review');
  const otherActive =
    review.activation === undefined
      ? []
      : await verifyActivation(review, cwd, operatorCommit, loadTargetRegistry);
  // Plan/apply bind initial GET bytes; keep these initial reads cache-independent.
  onCheck?.('read-authority');
  const base = await readLatestObjects(store, { budget, diskCache: false });
  onCheck?.('authority-pins');
  if (
    !base ||
    base.pointer.manifest.sha256 !== authority.manifestSha256 ||
    base.manifest.files.find((file) => file.path === MASTER)?.sha256 !== authority.masterSha256
  )
    fail('Checkpoint authority changed; review a new migration');
  onCheck?.('restore-prior-master');
  const priorRoot = join(root, 'prior');
  await mkdir(root, { mode: 0o700 });
  await restoreObjectPaths({
    store,
    root: priorRoot,
    latest: base,
    paths: [MASTER],
    validateMaster: parseMaster,
    budget,
    diskCache: false,
  });
  const current = parseMaster(await readFile(join(priorRoot, MASTER)));
  onCheck?.('master-revision');
  if (current.revision !== authority.masterRevision)
    fail('Stored master revision differs from review');
  onCheck?.('registry-delta');
  if (otherActive.some((id) => !current.registry.providers.some((row) => row.id === id)))
    fail('Every other active generated provider must already exist in the stored registry');
  const proposal = updatedMaster(current, review);
  onCheck?.('prepare-checkpoint');
  const bytes = Buffer.from(stableJson(proposal));
  const masterSha256 = sha256(bytes);
  const writeRoot = join(root, 'next');
  await mkdir(join(writeRoot, 'data'), { recursive: true, mode: 0o700 });
  await writeFile(join(writeRoot, MASTER), bytes, { flag: 'wx', mode: 0o600 });
  const validateMaster = (candidate) => {
    if (sha256(candidate) !== masterSha256) fail('Resulting master differs from review');
    return parseMaster(candidate);
  };
  const reports = operationReportPaths(proposal, { mode: 'verify-state', now: referenceTime });
  const paths = [MASTER, ...reports];
  // Even a fixed-width random UUID can change the gzip size between plan and apply.
  const checkpointId = base.pointer.manifest.key.endsWith('.gz')
    ? migrationCheckpointId(base, operatorCommit, reviewSha256, referenceTime, masterSha256)
    : undefined;
  const context = {
    root: writeRoot,
    base,
    sourceCommit: operatorCommit,
    now: referenceTime,
    validateMaster,
    maxNewObjects: 1,
    checkpointId,
  };
  const prepared = await prepareObjectCheckpoint(context);
  onCheck?.('checkpoint-inventory');
  const estimate = checkpointEstimate(base, prepared, paths);
  const priorReportBytes = selectedObjectBytes(base.manifest, reports);
  onCheck?.('transfer-preflight');
  budget.preflight(estimate.remainingGetBytes + priorReportBytes);
  if (reports.length) {
    onCheck?.('verify-prior-reports');
    await restoreObjectPaths({
      store,
      root: priorRoot,
      latest: base,
      paths: reports,
      validateMaster: parseMaster,
      budget,
      diskCache: false,
      createRoot: false,
    });
    await verifyReports(priorRoot, current, reports);
  }
  onCheck?.('reviewed-plan');
  const plan = {
    schemaVersion: 1,
    ticket: review.ticket,
    reviewSha256,
    operatorCommit,
    targetCodeCommit: review.targetCodeCommit,
    referenceTime,
    authority: {
      ...authority,
      checkpointId: base.manifest.checkpointId,
      sequence: base.manifest.sequence,
      etagSha256: sha256(base.etag),
    },
    oldRegistrySha256: review.oldRegistrySha256,
    newRegistrySha256: review.newRegistrySha256,
    ...(review.activation === undefined ? {} : { activation: review.activation }),
    delta: review.delta,
    result: {
      masterSha256,
      revision: proposal.revision,
      sequence: base.manifest.sequence + 1,
      ...(checkpointId ? { checkpointId, manifest: prepared.pointer.manifest } : {}),
    },
    verificationPaths: paths,
    estimate,
    transferLimit: budget.maxBytes,
    initialGetBytes: budget.reservedBytes,
  };
  const planSha256 = sha256(stableJson(plan));
  if (mode === 'plan') return { plan, planSha256, transfer: budget.summary() };
  if (planSha256 !== reviewedPlanSha256) fail('Apply requires the exact reviewed plan');
  onCheck?.('save-checkpoint');
  const saved = await saveObjectCheckpoint({
    ...context,
    store,
    budget,
    preflight(actual) {
      if (!same(checkpointEstimate(base, actual, paths), estimate))
        fail('Checkpoint upload or transfer estimate changed');
      if (checkpointId && !same(actual.pointer.manifest, plan.result.manifest))
        fail('Checkpoint manifest differs from the exact reviewed plan');
      budget.preflight(estimate.remainingGetBytes);
    },
  });
  onCheck?.('saved-authority');
  const latest = await readLatestObjects(store, { budget });
  if (!latest || !same(latest.pointer.manifest, saved.pointer.manifest))
    fail('Checkpoint authority changed during verification');
  onCheck?.('cold-restore');
  const coldRoot = join(root, 'verified');
  await restoreObjectPaths({ store, root: coldRoot, latest, paths, validateMaster, budget });
  await verifyReports(coldRoot, proposal, reports);
  onCheck?.('final-authority');
  const final = await readLatestObjects(store, { budget });
  if (
    final?.etag !== latest.etag ||
    final?.pointer.manifest.sha256 !== latest.pointer.manifest.sha256
  )
    fail('Checkpoint authority changed during verification');
  return {
    plan,
    planSha256,
    checkpointId: latest.manifest.checkpointId,
    manifestSha256: latest.pointer.manifest.sha256,
    coldRestoreVerified: true,
    transfer: budget.summary(),
  };
}

async function main(env = process.env) {
  if (
    !env.RUNNER_TEMP ||
    env.GITHUB_REF !== 'refs/heads/main' ||
    env.REGISTRY_ALLOW_LIVE !== 'true' ||
    !['plan', 'apply'].includes(env.REGISTRY_MODE) ||
    (env.REGISTRY_MODE === 'apply' && env.REGISTRY_ROLLOUT_WINDOW !== 'true')
  )
    fail('Explicit bounded registry maintenance context required');
  const operatorCommit = git(undefined, ['rev-parse', 'HEAD']).toString().trim();
  if (operatorCommit !== env.GITHUB_SHA) fail('Operator must be the exact main dispatch commit');
  const output = join(env.RUNNER_TEMP, 'migration-summary');
  const budget = new TransferBudget(transferLimit);
  const mode = env.REGISTRY_MODE;
  let failedCheck = 'reference-time';
  try {
    const referenceTime = env.REGISTRY_REFERENCE_TIME;
    const elapsed = Date.now() - Date.parse(referenceTime);
    if (!Number.isFinite(elapsed) || elapsed < 0 || elapsed > 48 * 3600000)
      fail('Registry reference time is outside the 48-hour review window');
    failedCheck = 'open-checkpoint-store';
    const result = await migrateRegistryV2({
      operatorCommit,
      ticket: env.REGISTRY_TICKET,
      reviewSha256: env.REGISTRY_REVIEW_SHA256,
      mode,
      budget,
      referenceTime,
      reviewedPlanSha256: env.REGISTRY_PLAN_SHA256,
      authority: {
        manifestSha256: env.REGISTRY_MANIFEST_SHA256,
        masterSha256: env.REGISTRY_MASTER_SHA256,
        masterRevision: Number(env.REGISTRY_MASTER_REVISION),
      },
      root: join(env.RUNNER_TEMP, 'registry-migration-v2'),
      store: privateStorage({ readOnly: mode === 'plan' }),
      onCheck(check) {
        failedCheck = check;
      },
    });
    failedCheck = 'write-result';
    await mkdir(output, { mode: 0o700 });
    await writeFile(join(output, 'summary.json'), stableJson(result), { flag: 'wx', mode: 0o600 });
    console.log(JSON.stringify({ mode, planSha256: result.planSha256, transfer: result.transfer }));
  } catch {
    await writeTransferFailure({ output, mode, sourceCommit: operatorCommit, budget, failedCheck });
    fail(
      'Registry maintenance stopped; inspect the transfer receipt and exact V2 authority before retrying',
    );
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
