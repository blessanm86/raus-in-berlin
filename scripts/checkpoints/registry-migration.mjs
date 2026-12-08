import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import {
  MasterSchema,
  masterFileJson,
  stableJson,
  withMasterWriter,
} from '../../apps/event-collector/dist/storage/master.js';
import { planMasterUpdate } from '../../apps/event-collector/dist/storage/recovery.js';
import { tempodromRegistry } from '../../apps/event-collector/dist/venues/tempodrom/definition.js';
import {
  milestoneTwoBaseRegistry,
  milestoneTwoAdditionRegistry,
  milestoneTwoCandidateRegistry,
} from '../../apps/event-collector/dist/venues/milestone-two-candidate.js';
import { milestoneThreeBaseRegistry } from '../../apps/event-collector/dist/venues/milestone-three-candidate.js';
import { ProviderRegistrySchema } from '../../packages/events/dist/index.js';
import milestoneThreeReview from './migrations/ble248.json' with { type: 'json' };
import { productionRegistry } from '../../apps/event-collector/dist/venues/registry.js';
import { privateBlobStore } from './vercel.mjs';
import { readLatest, restoreCheckpoint, saveCheckpoint, sha256 } from './store.mjs';
import { registryDelta, registryHash } from './registry-delta.mjs';
const fail = (message) => {
  throw Error(message);
};
const same = (a, b) => stableJson(a) === stableJson(b);
export { registryDelta, registryHash };
const registryCollections = ['venues', 'locations', 'sources', 'providers'];
// The v1 migration uses its committed review even after the live registry evolves.
export const milestoneThreeAdditionRegistry = ProviderRegistrySchema.parse({
  schemaVersion: 1,
  ...Object.fromEntries(
    registryCollections.map((key) => [
      key,
      milestoneThreeReview.delta.filter((row) => row.collection === key).map((row) => row.added),
    ]),
  ),
});
export const milestoneThreeCandidateRegistry = ProviderRegistrySchema.parse({
  schemaVersion: 1,
  ...Object.fromEntries(
    registryCollections.map((key) => [
      key,
      [...milestoneThreeBaseRegistry[key], ...milestoneThreeAdditionRegistry[key]],
    ]),
  ),
});
export function proposedMaster(input, contract, target = productionRegistry) {
  const current = MasterSchema.parse(input);
  if (
    current.revision !== contract.masterRevision ||
    registryHash(current.registry) !== contract.oldRegistrySha256
  )
    fail('Unreviewed old registry or revision');
  if (registryHash(target) !== contract.newRegistrySha256)
    fail('Configured target registry differs from review');
  if (!same(registryDelta(current.registry, target), contract.delta))
    fail('Registry delta differs from review');
  if (contract.kind === 'milestone-three-additions-v1') {
    if (
      contract.ticket !== 'BLE-248' ||
      contract.additionRegistrySha256 !== registryHash(milestoneThreeAdditionRegistry) ||
      !same(current.registry, milestoneThreeBaseRegistry)
    )
      fail('Unreviewed milestone-three provider additions');
    for (const collection of ['venues', 'locations', 'sources', 'providers'])
      if (
        !same(target[collection], [
          ...current.registry[collection],
          ...milestoneThreeAdditionRegistry[collection],
        ])
      )
        fail('Milestone-three additions differ from accepted fragments');
    if (
      !same(current.venues, current.registry.venues) ||
      !same(current.locations, current.registry.locations)
    )
      fail('Existing master metadata differs from registry');
  } else if (contract.kind === 'milestone-two-additions-v1') {
    if (
      contract.ticket !== 'BLE-215' ||
      contract.additionRegistrySha256 !== registryHash(milestoneTwoAdditionRegistry) ||
      !same(current.registry, milestoneTwoBaseRegistry)
    )
      fail('Unreviewed milestone-two provider additions');
    for (const collection of ['venues', 'locations', 'sources', 'providers'])
      if (
        !same(target[collection], [
          ...current.registry[collection],
          ...milestoneTwoAdditionRegistry[collection],
        ])
      )
        fail('Milestone-two additions differ from accepted fragments');
    if (
      !same(current.venues, current.registry.venues) ||
      !same(current.locations, current.registry.locations)
    )
      fail('Existing master metadata differs from registry');
  } else if (contract.kind === 'tempodrom-addition-v1') {
    if (
      contract.ticket !== 'BLE-211' ||
      contract.additionRegistrySha256 !== registryHash(tempodromRegistry)
    )
      fail('Unreviewed provider addition');
    // One reviewed addition only. Existing identities, ordering and complete metadata stay exact.
    for (const collection of ['venues', 'locations', 'sources', 'providers']) {
      if (
        !same(target[collection], [
          ...current.registry[collection],
          ...tempodromRegistry[collection],
        ])
      )
        fail('Provider addition differs from accepted Tempodrom fragment');
    }
    if (
      !same(current.venues, current.registry.venues) ||
      !same(current.locations, current.registry.locations)
    )
      fail('Existing master metadata differs from registry');
  } else {
    if (contract.kind !== undefined) fail('Unknown migration kind');
    for (const collection of ['venues', 'locations'])
      for (const old of current.registry[collection]) {
        if (
          !same(
            old,
            target[collection].find((row) => row.id === old.id),
          )
        )
          fail('Existing venue/location changed');
      }
    for (const collection of ['sources', 'providers'])
      if (
        !same(
          current.registry[collection].map((row) => row.id),
          target[collection].map((row) => row.id),
        )
      )
        fail('Provider/source identity changed');
    const added = target.locations.filter(
      (row) => !current.locations.some((old) => old.id === row.id),
    );
    if (added.some((row) => row.venueId !== null || row.address !== null))
      fail('New offsite location must not invent venue/address');
  }
  const proposal = MasterSchema.parse({
    ...current,
    registry: target,
    venues: target.venues,
    locations: target.locations,
    revision: current.revision + 1,
  });
  for (const key of Object.keys(current))
    if (
      !['registry', 'venues', 'locations', 'revision'].includes(key) &&
      !same(current[key], proposal[key])
    )
      fail('Historical data changed');
  return proposal;
}
export function assertBase(base, contract) {
  if (
    !base ||
    base.manifest.sequence !== contract.checkpointSequence ||
    base.manifest.checkpointId !== contract.checkpointId ||
    base.pointer.manifest.sha256 !== contract.manifestSha256 ||
    base.manifest.files.find((f) => f.path === 'data/master.json')?.sha256 !== contract.masterSha256
  )
    fail('Checkpoint authority changed; review a new migration');
}
export async function migrate({
  store,
  root,
  contract,
  target = productionRegistry,
  activeRegistry = productionRegistry,
  mode,
  reviewedMasterSha256,
  sourceCommit,
}) {
  if (!['plan', 'apply-reviewed'].includes(mode)) fail('Invalid migration mode');
  if (
    mode === 'apply-reviewed' &&
    contract.kind === 'milestone-two-additions-v1' &&
    (!same(activeRegistry, milestoneTwoCandidateRegistry) ||
      !same(target, milestoneTwoCandidateRegistry))
  )
    fail('Production activation must match the reviewed candidate before apply');
  if (
    mode === 'apply-reviewed' &&
    contract.kind === 'milestone-three-additions-v1' &&
    (!same(activeRegistry, milestoneThreeCandidateRegistry) ||
      !same(target, milestoneThreeCandidateRegistry))
  )
    fail('Production activation must match the reviewed candidate before apply');
  const base = await readLatest(store);
  assertBase(base, contract);
  const validateOld = (bytes) => {
    if (sha256(bytes) !== contract.masterSha256) fail('Old master bytes differ from review');
    const m = MasterSchema.parse(JSON.parse(bytes));
    if (
      m.revision !== contract.masterRevision ||
      registryHash(m.registry) !== contract.oldRegistrySha256
    )
      fail('Old master contract differs');
    return m;
  };
  await restoreCheckpoint({ store, root, latest: base, validateMaster: validateOld });
  const path = join(root, 'data/master.json');
  const prior = await readFile(path);
  const proposal = proposedMaster(validateOld(prior), contract, target);
  const plannedSha256 = sha256(masterFileJson(proposal));
  const plan = await planMasterUpdate(path, proposal);
  if (
    plan.expectedHash !== contract.masterSha256 ||
    plan.expectedRevision !== contract.masterRevision ||
    ['additions', 'updates', 'removed', 'merges', 'rejectedProviders'].some(
      (key) => plan[key].length,
    )
  )
    fail('Unexpected event/history migration delta');
  const summary = {
    ticket: contract.ticket,
    mode,
    oldCheckpoint: base.manifest.checkpointId,
    oldSequence: base.manifest.sequence,
    oldMasterSha256: contract.masterSha256,
    oldRegistrySha256: contract.oldRegistrySha256,
    newRegistrySha256: contract.newRegistrySha256,
    plannedMasterSha256: plannedSha256,
    nextRevision: proposal.revision,
    historyPreserved: true,
    eventChanges: 0,
    registryDelta: contract.delta,
    sourceRequests: 0,
    modelCalls: 0,
    sourceCommit,
  };
  if (mode === 'plan') return summary;
  if (!/^[a-f0-9]{64}$/.test(reviewedMasterSha256 ?? '') || reviewedMasterSha256 !== plannedSha256)
    fail('Apply requires the exact reviewed plan master hash');
  await withMasterWriter(path, async (writer) => {
    const loaded = await writer.load();
    if (
      loaded.hash !== contract.masterSha256 ||
      loaded.master?.revision !== contract.masterRevision
    )
      fail('Local master changed since review');
    await writer.replace(loaded, proposal);
  });
  const validateNew = (bytes) => {
    if (sha256(bytes) !== plannedSha256) fail('Applied master hash changed');
    const m = MasterSchema.parse(JSON.parse(bytes));
    if (!same(m.registry, target)) fail('Applied registry changed');
    return m;
  };
  await validateNew(await readFile(path));
  const backup = `data/master.json.backup-${contract.masterSha256}.json`;
  if (sha256(await readFile(join(root, backup))) !== contract.masterSha256)
    fail('Exact old master backup missing');
  const saved = await saveCheckpoint({
    store,
    root,
    base,
    sourceCommit,
    validateMaster: validateNew,
  });
  // Re-read authority and cold-restore the new checkpoint before claiming success.
  const latest = await readLatest(store);
  if (latest.pointer.manifest.sha256 !== saved.pointer.manifest.sha256)
    fail('Cloud authority advanced during verification');
  const verifiedRoot = root + '-verified';
  await restoreCheckpoint({ store, root: verifiedRoot, latest, validateMaster: validateNew });
  if (sha256(await readFile(join(verifiedRoot, backup))) !== contract.masterSha256)
    fail('Cloud old master backup mismatch');
  return {
    ...summary,
    checkpointId: saved.manifest.checkpointId,
    sequence: saved.manifest.sequence,
    manifestSha256: saved.pointer.manifest.sha256,
    backupSha256: contract.masterSha256,
    coldRestoreVerified: true,
    files: saved.manifest.files.length,
  };
}
async function main() {
  if (!process.env.RUNNER_TEMP || process.env.GITHUB_REF !== 'refs/heads/main')
    fail('Migration requires an isolated main Actions runner');
  const contracts = {
    ble194: './migrations/ble194.json',
    ble211: './migrations/ble211.json',
    ble215: './migrations/ble215.json',
    ble248: './migrations/ble248.json',
  };
  const selected = process.env.MIGRATION_CONTRACT ?? 'ble211';
  if (!Object.hasOwn(contracts, selected)) fail('Unknown reviewed contract');
  const contract = JSON.parse(await readFile(new URL(contracts[selected], import.meta.url)));
  const target =
    selected === 'ble248'
      ? milestoneThreeCandidateRegistry
      : selected === 'ble215'
        ? milestoneTwoCandidateRegistry
        : productionRegistry;
  if (
    process.env.MIGRATION_MODE === 'apply-reviewed' &&
    selected === 'ble215' &&
    !same(productionRegistry, target)
  )
    fail('Production activation must match the reviewed candidate before apply');
  const summary = await migrate({
    target,
    store: privateBlobStore(),
    root: join(resolve(process.env.RUNNER_TEMP), 'registry-migration'),
    contract,
    mode: process.env.MIGRATION_MODE,
    reviewedMasterSha256: process.env.REVIEWED_MASTER_SHA,
    sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  });
  const output = join(resolve(process.env.RUNNER_TEMP), 'migration-summary');
  await mkdir(output, { mode: 0o700 });
  await writeFile(join(output, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', {
    mode: 0o600,
  });
  console.log(JSON.stringify(summary));
  if (process.env.GITHUB_STEP_SUMMARY)
    await writeFile(
      process.env.GITHUB_STEP_SUMMARY,
      '### Reviewed registry migration\n\n```json\n' + JSON.stringify(summary, null, 2) + '\n```\n',
      { flag: 'a' },
    );
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(() => {
    console.error(
      'Registry migration stopped. Inspect the reviewed plan and private checkpoint; no automatic retry, reset or deletion.',
    );
    process.exitCode = 1;
  });
