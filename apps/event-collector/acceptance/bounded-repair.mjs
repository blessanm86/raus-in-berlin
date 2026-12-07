import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import { constants } from 'node:fs';
import { mkdir, open, realpath } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  git,
  verifyMergedInstallation,
} from '../../../scripts/model-policy/verify-repair-merge.mjs';
import { createMaintenanceStore } from '../dist/maintenance/candidates.js';
import {
  FailureReplayCasesSchema,
  FailureRetryApprovalSchema,
  loadFailureRepair,
  MAX_FAILURE_REPORT_BYTES,
  recordedRepairFixture,
  requireRecordedRepair,
  runFailureRepair,
  runFailureRetry,
  verifyRepairedProvider,
} from '../dist/maintenance/bounded-repair.js';
import { verifyLegacyWorkerReplay } from '../dist/maintenance/legacy-worker-receipt.js';
import { canonical, digest } from '../dist/maintenance/venue-data.js';
import { columbiaNativeCaseBindings } from '../dist/maintenance/columbia-native-replay.js';
import { privatclubPrefixCaseBindings } from '../dist/maintenance/privatclub-prefix-replay.js';
import { nativeReplayCaseBindings } from '../dist/maintenance/recorded-native-replay.js';
import { createOtlpSession, OtlpSettingsSchema } from '../dist/observability/otlp.js';
import { runRecordedNativeReplay } from './legacy-recorded-native.mjs';
import { readRecordedLegacyReplay } from './legacy-recorded-suites.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
let telemetry;
async function bytes(path, max = 8_388_608) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    assert(stat.isFile() && stat.size <= max, 'Bounded regular file required');
    const buffer = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    assert.equal(bytesRead, stat.size);
    return buffer.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

function nativeSuite(failure, repairApprovalHash, receipt) {
  return canonical({
    schemaVersion: 2,
    replayDriver: failure.approval.replayDriver,
    repairApprovalHash,
    approvedRequestHash: receipt.approvalHash,
    attemptReceiptHash: receipt.attemptReceiptHash,
    replayCasesHash: failure.approval.replayCasesHash,
    pins: failure.approval.nativeReplayPins,
    failureCode: failure.approval.failureCode,
  });
}

async function main(args) {
  if (args.length === 1 && args[0] === '--help') {
    return {
      operations: [
        'stage EXPECTED_SHA256 INPUT_FILE',
        'stage-report EXPECTED_RAW_SHA256 DETAILED_REPORT_JSON',
        'dispatch APPROVAL_SHA256 BASELINE_CHECKOUT BASELINE_JSON RUNTIME_JSON COMPILER_DIR --execute-paid [--telemetry-config FILE [--incident-id NUMBER]]',
        'replay-native APPROVAL_SHA256 BASELINE_CHECKOUT BASELINE_JSON RUNTIME_JSON COMPILER_DIR ATTEMPT_RECEIPT_SHA256',
        'retry RETRY_APPROVAL_SHA256 BASELINE_CHECKOUT BASELINE_JSON --execute-source-retry',
      ],
      runbook: 'docs/event-collector/bounded-failure-repair.md',
    };
  }
  const [command, expectedHash, ...rest] = args;
  assert(
    /^[a-f0-9]{64}$/.test(expectedHash ?? ''),
    'An independently reviewed SHA-256 is required',
  );
  const common = git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  const directory = join(dirname(common), '.local/event-collector/maintenance/legacy-repair');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  assert.equal(await realpath(directory), directory);
  const store = createMaintenanceStore(join(directory, 'evidence'));
  if (command === 'stage' || command === 'stage-report') {
    assert.equal(rest.length, 1);
    const body = await bytes(
      rest[0],
      command === 'stage-report' ? MAX_FAILURE_REPORT_BYTES : undefined,
    );
    assert.equal(digest(body), expectedHash);
    if (command === 'stage-report') {
      return { reportHash: expectedHash, compressedReportHash: await store.put(gzipSync(body)) };
    }
    return { hash: await store.put(body) };
  }
  const [checkoutPath, baselinePath, ...flags] = rest;
  assert(checkoutPath && baselinePath);
  const checkout = await realpath(checkoutPath);
  assert.equal(git(checkout, 'rev-parse', '--path-format=absolute', '--git-common-dir'), common);
  const baseline = JSON.parse(await bytes(resolve(baselinePath), 65_536));
  if (command === 'preflight-native' || command === 'replay-native') {
    assert(!process.env.OPENROUTER_API_KEY);
    const [runtimePath, compilerDirectory, attemptReceiptHash, ...extra] = flags;
    assert(runtimePath && compilerDirectory && !extra.length);
    const failure = await loadFailureRepair(directory, expectedHash, baseline);
    assert.notEqual(failure.approval.replayDriver, 'gretchen-recorded-v1');
    let attempt;
    if (command === 'replay-native') {
      assert.match(attemptReceiptHash ?? '', /^[a-f0-9]{64}$/);
      const receipt = await requireRecordedRepair(directory, failure.failureKey, {
        repairApprovalHash: expectedHash,
        attemptReceiptHash,
      });
      assert.equal(receipt.approvalHash, digest(canonical(failure.approval.worker)));
      const suiteHash = await store.put(nativeSuite(failure, expectedHash, receipt));
      attempt = { approvedRequestHash: receipt.approvalHash, attemptReceiptHash, suiteHash };
    } else {
      assert.equal(attemptReceiptHash, undefined);
    }
    return runRecordedNativeReplay({
      root,
      checkout,
      baseline: failure.baseline,
      pins: failure.approval.nativeReplayPins,
      cases: failure.columbiaCases ?? failure.privatclubPrefixCases ?? failure.nativeCases,
      store,
      runtimePath: resolve(runtimePath),
      compilerDirectory: resolve(compilerDirectory),
      attempt,
      gate: {
        driver: failure.approval.replayDriver,
        origin: failure.approval.worker.origin,
        failureCode: failure.approval.failureCode,
      },
    });
  }
  if (command === 'dispatch') {
    const [runtime, compiler, paid, ...telemetryFlags] = flags;
    const [configFlag, configPath, incidentFlag, incidentId] = telemetryFlags;
    assert(runtime && compiler && paid === '--execute-paid');
    assert(
      telemetryFlags.length === 0 ||
        (configFlag === '--telemetry-config' &&
          configPath &&
          (telemetryFlags.length === 2 ||
            (telemetryFlags.length === 4 &&
              incidentFlag === '--incident-id' &&
              /^[1-9][0-9]{0,15}$/.test(incidentId)))),
    );
    const apiKey = process.env.OPENROUTER_API_KEY?.trim();
    assert(apiKey && !/\s/.test(apiKey));
    if (configPath)
      telemetry = createOtlpSession(
        {
          settings: OtlpSettingsSchema.parse(JSON.parse(await bytes(resolve(configPath), 65_536))),
          diagnostics: [],
        },
        [],
        {},
      );
    return runFailureRepair({
      checkout,
      evidenceDirectory: directory,
      repairApprovalHash: expectedHash,
      baseline,
      apiKey,
      signals: telemetry?.telemetry,
      incidentId,
      async verifyReplayCapability(failure) {
        const env = Object.fromEntries(
          ['HOME', 'LANG', 'LC_ALL', 'PATH', 'TMPDIR', 'TZ']
            .filter((key) => process.env[key] !== undefined)
            .map((key) => [key, process.env[key]]),
        );
        if (failure.approval.replayDriver !== 'gretchen-recorded-v1') {
          await promisify(execFile)(
            process.execPath,
            [
              fileURLToPath(import.meta.url),
              'preflight-native',
              expectedHash,
              checkout,
              resolve(baselinePath),
              resolve(runtime),
              resolve(compiler),
            ],
            { cwd: root, env, timeout: 180_000, maxBuffer: 65_536 },
          );
          return;
        }
        const { stdout } = await promisify(execFile)(
          process.execPath,
          [
            fileURLToPath(new URL('./legacy-baseline.mjs', import.meta.url)),
            resolve(runtime),
            '--recorded-preflight',
            resolve(compiler),
            resolve(baselinePath),
          ],
          { cwd: root, env, timeout: 180_000, maxBuffer: 65_536 },
        );
        assert.deepEqual(JSON.parse(stdout), {
          replayDriver: 'gretchen-recorded-v1',
          baselineHash: digest(canonical(baseline)),
        });
      },
    });
  }
  assert.equal(command, 'retry');
  assert.deepEqual(flags, ['--execute-source-retry']);
  assert(!process.env.OPENROUTER_API_KEY);
  const approval = await store.load(expectedHash, FailureRetryApprovalSchema);
  const failure = await loadFailureRepair(directory, approval.repairApprovalHash, baseline);
  assert.equal(approval.providerId, failure.provider.id);
  assert.equal(failure.approval.worker.origin, 'model-output');
  const receipt = await requireRecordedRepair(directory, failure.failureKey, approval);
  const proof = await verifyLegacyWorkerReplay(store, {
    checkout,
    baseline,
    approvedRequestHash: receipt.approvalHash,
    attemptReceiptHash: approval.attemptReceiptHash,
    replayEvidenceHash: approval.replayEvidenceHash,
  });
  assert.equal(proof.origin, 'model-output');
  assert.equal(proof.artifactHash, receipt.artifactHash);
  const replay = JSON.parse(await store.blob(approval.replayEvidenceHash));
  if (failure.approval.replayDriver !== 'gretchen-recorded-v1') {
    const suite = nativeSuite(failure, approval.repairApprovalHash, receipt);
    assert.equal(receipt.approvalHash, digest(canonical(failure.approval.worker)));
    assert.equal(digest(suite), replay.suiteHash);
    assert.equal((await store.blob(replay.suiteHash)).toString('utf8'), suite);
    const { origin } = failure.approval.worker;
    const bindings = failure.columbiaCases
      ? await columbiaNativeCaseBindings(store, failure.columbiaCases, origin)
      : failure.privatclubPrefixCases
        ? await privatclubPrefixCaseBindings(store, failure.privatclubPrefixCases, {
            origin,
            failureCode: failure.approval.failureCode,
          })
        : await nativeReplayCaseBindings(store, failure.nativeCases, {
            origin,
            failureCode: failure.approval.failureCode,
          });
    assert.deepEqual(replay.cases, bindings);
  } else {
    const suite = await readRecordedLegacyReplay(store, replay.suiteHash);
    assert.equal(suite.approvedRequestHash, receipt.approvalHash);
    assert.equal(suite.attemptReceiptHash, approval.attemptReceiptHash);
    assert.equal(digest(canonical(suite.baseline)), proof.baselineHash);
    const cases = FailureReplayCasesSchema.parse(suite.cases.map(({ html: _html, ...row }) => row));
    assert.equal(digest(canonical(cases)), failure.approval.replayCasesHash);
    assert.equal(replay.cases.length, suite.cases.length);
    for (const row of suite.cases) {
      const fixtureHash = recordedRepairFixture(row, row.html).sha256;
      assert(
        replay.cases.some(
          (result) =>
            result.id === row.id &&
            result.fixtureHash === fixtureHash &&
            result.expectedHash === digest(canonical(row.expected)),
        ),
      );
    }
  }
  await store.blob(approval.reviewHash);
  await verifyMergedInstallation(root, approval, failure.baseline, proof);
  process.chdir(root);
  return runFailureRetry({
    directory,
    failureKey: failure.failureKey,
    approval,
    approvalHash: expectedHash,
    ceiling: failure.approval.retryCeiling,
    async execute(signal) {
      const { defaultServices } = await import('../dist/cli/config.js');
      const { registry, adapters } = await defaultServices();
      return verifyRepairedProvider({ directory, registry, adapters, approval, signal });
    },
  });
}

process.umask(0o077);
try {
  const result = await main(process.argv.slice(2));
  console.log(JSON.stringify(result));
  if (result.status === 'blocked' || result.status === 'parked') process.exitCode = 2;
} catch {
  console.error(
    'Bounded repair operation stopped. Inspect the approved evidence, exact Git pins and durable claims.',
  );
  process.exitCode = 2;
} finally {
  await telemetry?.shutdown();
}
