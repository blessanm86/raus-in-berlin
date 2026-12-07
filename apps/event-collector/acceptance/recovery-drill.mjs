/** Explicit OFFLINE synthetic operator drill. Creates a NEW isolated directory; never reads production state. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, readdir, cp } from 'node:fs/promises';
import { join, resolve, isAbsolute, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { MasterSchema, stableJson, withMasterWriter } from '../dist/storage/master.js';
import {
  readMaster,
  restoreMaster,
  planMasterUpdate,
  inspectMasterLock,
  recoverMasterLock,
  writeReconstructedReport,
} from '../dist/storage/recovery.js';
import { DetailedReportSchema, writeDetailedReport } from '../dist/collector/report.js';
import { createMaintenanceStore } from '../dist/maintenance/candidates.js';
import {
  createDurableAttemptGate,
  readBudgetLedger,
  exposureNanoUsd,
} from '../dist/models/budget.js';
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
async function files(root, path = root) {
  const result = [];
  for (const entry of (await readdir(path, { withFileTypes: true })).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const p = join(path, entry.name);
    assert(!entry.isSymbolicLink(), 'Drill does not follow symlinks');
    if (entry.isDirectory()) result.push(...(await files(root, p)));
    else {
      const bytes = await readFile(p);
      result.push({ path: relative(root, p), bytes: bytes.length, sha256: sha(bytes) });
    }
  }
  return result;
}
const destination = process.argv.length === 3 ? process.argv[2] : null;
if (!destination || !isAbsolute(destination))
  throw Error(
    'Usage: node apps/event-collector/acceptance/recovery-drill.mjs /absolute/NEW-isolated-directory',
  );
await mkdir(destination, { recursive: false, mode: 0o700 }); // EEXIST protects every existing state directory.
let networkCalls = 0;
globalThis.fetch = async () => {
  networkCalls++;
  throw Error('Offline drill forbids HTTP');
};
const startedAt = new Date().toISOString(),
  working = join(destination, 'working'),
  backup = join(destination, 'independent-copy'),
  masterPath = join(working, 'data', 'master.json');
await mkdir(join(working, 'data'), { recursive: true });
const fixture = JSON.parse(
  await readFile(new URL('./fixtures/recovery-drill.json', import.meta.url), 'utf8'),
);
const captureBytes = Buffer.from(
  '<p>Explicit synthetic offline recovery evidence, not an official source response.</p>',
);
const captureHash = sha(captureBytes);
function bindCapture(value) {
  if (Array.isArray(value)) return value.map(bindCapture);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        k === 'captureHash' && v !== null ? captureHash : bindCapture(v),
      ]),
    );
  return value;
}
const master = MasterSchema.parse(bindCapture(fixture.master));
const detailed = DetailedReportSchema.parse(bindCapture(fixture.detailed));
const initial = await withMasterWriter(masterPath, (w) =>
  w.replace({ master: null, hash: null }, master),
);
const reportPath = await writeDetailedReport(
  join(working, 'data', 'runs'),
  detailed.collection.runId,
  detailed,
);
const capturePath = join(working, '.local', 'event-collector', 'captures', 'sha256', captureHash);
await mkdir(resolve(capturePath, '..'), { recursive: true });
await writeFile(capturePath, captureBytes, { flag: 'wx' });
const casDirectory = join(
  working,
  '.local',
  'event-collector',
  'maintenance',
  'synthetic-drill',
  'objects',
);
const store = createMaintenanceStore(casDirectory);
const objectHash = await store.put(
  'Synthetic retained investigation/CAS object; never generated parser code.',
);
const settings = {
  model: 'fixture/model',
  allowedProviders: ['Fixture'],
  reasoningEffort: 'medium',
  temperature: 0,
  maxOutputTokens: 100,
  timeoutMs: 1000,
  maxPromptBytes: 2000,
  maxResponseBytes: 2000,
};
const policy = {
  id: 'synthetic-drill-only',
  model: settings.model,
  providers: ['Fixture'],
  inputNanoUsdPerToken: '0',
  outputNanoUsdPerToken: '0',
  fixedNanoUsd: '1000000000',
  maxInputTokens: 100000,
  maxOutputTokens: 1000,
  inputTokensPerWireByte: 1,
  inputProtocolOverheadTokens: 100,
  tokenBoundEvidence: 'Synthetic offline fixture bound',
  pricingEvidence: 'Synthetic fixed exposure, NOT a market price',
  reviewedBy: 'offline-drill',
  reviewedAt: '2026-01-01T00:00:00Z',
  validUntil: '2030-01-01T00:00:00Z',
  allChargesIncluded: true,
  outputCapIncludesReasoning: true,
};
const gate = createDurableAttemptGate({
  ledgerDirectory: join(working, '.local', 'event-collector', 'budget-ledgers'),
  runId: 'run:synthetic-recovery-budget',
  purpose: 'classification',
  pricing: [policy],
  clock: () => new Date('2026-10-28T00:00:00Z'),
});
await gate.authorize({
  attemptId: 'attempt:synthetic-undispatched',
  workId: 'synthetic:drill',
  requestBodyBytes: 100,
  operation: 'classification',
  promptVersion: 'synthetic-v1',
  promptHash: 'a'.repeat(64),
  schemaHash: null,
  settingsHash: sha(stableJson(settings)),
  settings,
});
const ledgerBefore = await readFile(gate.ledgerPath);
assert.equal(exposureNanoUsd(await readBudgetLedger(gate.ledgerPath)), 1000000000n); // Reservation only: no SDK construction/dispatch.
const sourceIndex = await files(working);
await cp(working, backup, { recursive: true, errorOnExist: true, force: false });
assert.deepEqual(await files(backup), sourceIndex);
await writeFile(
  join(destination, 'independent-copy-index.json'),
  JSON.stringify(sourceIndex, null, 2) + '\n',
  { flag: 'wx' },
);
const copiedStore = createMaintenanceStore(
  join(backup, '.local', 'event-collector', 'maintenance', 'synthetic-drill', 'objects'),
);
assert.deepEqual(await copiedStore.blob(objectHash), await store.blob(objectHash));
assert.equal(
  sha(await readFile(join(backup, '.local', 'event-collector', 'captures', 'sha256', captureHash))),
  captureHash,
);
const backupPath = join(backup, 'data', 'master.json');
const validBackup = await readMaster(backupPath);
assert.equal(validBackup.hash, initial.hash);
await withMasterWriter(masterPath, async (w) => {
  const loaded = await w.load();
  await w.replace(loaded, { ...loaded.master, revision: 2 });
});
const revision2 = await readMaster(masterPath);
await writeFile(join(destination, 'retained-revision-2.json'), await readFile(masterPath), {
  flag: 'wx',
});
const validRequest = {
  expectedCurrentHash: revision2.hash,
  expectedBackupHash: validBackup.hash,
  nextRevision: 3,
  reason: 'Explicit isolated synthetic rollback drill',
};
for (const change of [
  { expectedCurrentHash: '0'.repeat(64) },
  { expectedBackupHash: '0'.repeat(64) },
  { nextRevision: 2 },
  { reason: ' ' },
]) {
  await assert.rejects(restoreMaster(masterPath, backupPath, { ...validRequest, ...change }));
  assert.equal((await readMaster(masterPath)).hash, revision2.hash);
}
await withMasterWriter(masterPath, async () => {
  assert.equal((await inspectMasterLock(masterPath)).state, 'live');
  await assert.rejects(restoreMaster(masterPath, backupPath, validRequest));
});
// Actual child owns the same writer lock; only an observed dead local PID is recoverable.
const moduleURL = new URL('../dist/storage/master.js', import.meta.url).href;
const child = spawn(
  process.execPath,
  [
    '--input-type=module',
    '-e',
    `import{withMasterWriter}from ${JSON.stringify(moduleURL)};setInterval(()=>{},1000);await withMasterWriter(${JSON.stringify(masterPath)},async()=>{process.stdout.write('ready');await new Promise(()=>{});});`,
  ],
  { stdio: ['ignore', 'pipe', 'pipe'] },
);
const exited = once(child, 'exit');
let timer;
try {
  await Promise.race([
    once(child.stdout, 'data'),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('Child lock deadline')), 5000);
    }),
  ]);
  clearTimeout(timer);
  const live = await inspectMasterLock(masterPath);
  assert.equal(live.state, 'live');
  await assert.rejects(recoverMasterLock(masterPath, live.owner.token));
  child.kill('SIGKILL');
  await exited;
  const dead = await inspectMasterLock(masterPath);
  assert.equal(dead.state, 'dead');
  await writeFile(join(destination, 'crashed-lock-owner.json'), stableJson(dead), { flag: 'wx' });
  await assert.rejects(recoverMasterLock(masterPath, 'wrong-token'));
  await recoverMasterLock(masterPath, dead.owner.token);
} finally {
  clearTimeout(timer);
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  await exited;
}
const corrupted = Buffer.from([0xff, 0x00, 0xfe]);
await writeFile(masterPath, corrupted);
await assert.rejects(readMaster(masterPath));
const restored = await restoreMaster(masterPath, backupPath, {
  ...validRequest,
  expectedCurrentHash: sha(corrupted),
});
assert.equal(restored.master.revision, 3);
assert.deepEqual(restored.master.occurrences, master.occurrences);
assert.equal((await readMaster(masterPath)).hash, restored.hash);
assert.deepEqual(await readFile(`${masterPath}.backup-${sha(corrupted)}.json`), corrupted);
const intentName = (await readdir(join(working, 'data'))).find((n) => n.includes('.restore-'));
const intent = JSON.parse(await readFile(join(working, 'data', intentName), 'utf8'));
assert.equal(intent.committedHash, restored.hash);
assert.equal(intent.nextRevision, 3);
assert.equal(intent.reason, validRequest.reason);
const reconstruction = await writeReconstructedReport(
  masterPath,
  'run:fixture',
  join(working, 'reconstructed-runs'),
);
assert.equal(reconstruction.report.completeDetailedReport, false);
assert.equal(reconstruction.report.kind, 'reconstructed-summary');
assert.equal(reconstruction.report.summary.results[0].sources[0].observationCount, 1);
assert(!('observations' in reconstruction.report.summary.results[0].sources[0]));
assert.equal(
  sha(await readFile(reportPath)),
  sourceIndex.find((f) => f.path === relative(working, reportPath)).sha256,
);
assert.deepEqual(await readFile(gate.ledgerPath), ledgerBefore);
assert.equal(exposureNanoUsd(await readBudgetLedger(gate.ledgerPath)), 1000000000n);
const beforePlan = await files(working);
const plan = await planMasterUpdate(masterPath, { ...restored.master, revision: 4 });
assert.equal(plan.expectedHash, restored.hash);
assert.deepEqual(await files(working), beforePlan);
assert.equal(networkCalls, 0);
const proof = {
  schemaVersion: 1,
  ticket: 'BLE-63',
  mode: 'isolated-synthetic-offline-recovery-drill',
  startedAt,
  finishedAt: new Date().toISOString(),
  productionTouched: false,
  sourceRequests: 0,
  modelDispatches: 0,
  backendExports: 0,
  independentCopyFiles: sourceIndex.length,
  independentCopyVerified: true,
  referencedCaptureVerified: true,
  casObjectVerified: true,
  guardedRefusals: [
    'stale-current-hash',
    'stale-backup-hash',
    'nonadvancing-revision',
    'empty-reason',
    'live-writer',
    'live-stale-recovery',
    'wrong-owner-token',
  ],
  actualCrashedWriterRecovered: true,
  corruptedBytesArchived: true,
  backupRevision: 1,
  knownPreviousRevision: 2,
  restoredRevision: 3,
  restoredHash: restored.hash,
  intentCommittedHashMatches: true,
  reconstructedDetailedReport: false,
  syntheticUndispatchedReservationRetainedNanoUsd: '1000000000',
  ledgerByteIdentical: true,
  readOnlyPlanUnchanged: true,
  limitations: [
    'All source data, CAS bytes and pricing are explicitly synthetic; this is not provider, model, Docker or backend acceptance.',
    'No historical ledger was reset; the synthetic reservation was never dispatched.',
    'Intent is checked against authoritative master hash, not treated as independent commit proof.',
  ],
  artifacts: await files(destination),
};
await writeFile(join(destination, 'drill.json'), JSON.stringify(proof, null, 2) + '\n', {
  flag: 'wx',
});
process.stdout.write(
  JSON.stringify({ proofPath: join(destination, 'drill.json'), ...proof }, null, 2) + '\n',
);
