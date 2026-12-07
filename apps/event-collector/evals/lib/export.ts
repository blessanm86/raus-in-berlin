import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { TAXONOMY_VERSION } from '@raus-in-berlin/events';
import {
  RULES_VERSION,
  RULES_DIGEST,
  INPUT_VERSION,
} from '../../dist/events/classification/cache.js';
import { SONNET_CLASSIFICATION_VERSION } from '../../dist/events/classification/sonnet.js';
import { budgetLedgerPath, readBudgetLedger, exposureNanoUsd } from '../../dist/models/budget.js';
import { stableJson } from '../../dist/storage/master.js';
import { ManifestSchema, TaskAuditSchema, ScorerAuditSchema, type Mode } from './contracts.ts';
import {
  loadFixture,
  settings,
  digest,
  SDK_VERSION,
  EVALITE_VERSION,
  REFERENCE_TIME,
  TASK_VERSION,
  SCORER_VERSION,
} from './task.ts';
async function optional(path: string) {
  try {
    return await readFile(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}
/** Reconstruct an owned export even when framework tasks/scorers failed before producing output. */
export async function exportManifest(input: {
  directory: string;
  runId: string;
  mode: Mode;
  exitCode: number | null;
  signal: string | null;
  vitestVersion: string;
  nodeVersion: string;
  pnpmVersion: string;
}) {
  const fixture = await loadFixture();
  const fixtureBytes = await readFile(new URL('../fixtures/sdk-cases.json', import.meta.url));
  const rawExport = await optional(join(input.directory, 'evalite.json'));
  const guardBytes = await optional(join(input.directory, 'offline-guard.json'));
  const implementation = await Promise.all(
    [
      'lib/contracts.ts',
      'lib/task.ts',
      'lib/export.ts',
      'spike.eval.ts',
      'evalite.config.ts',
      'offline-guard.mjs',
      'guard-setup.ts',
      'run-offline.mjs',
      '../../../pnpm-lock.yaml',
    ].map(async (path) => {
      const bytes = await readFile(new URL(`../${path}`, import.meta.url));
      return { path, sha256: digest(bytes), bytes: bytes.byteLength };
    }),
  );
  const ledger = await readBudgetLedger(
    budgetLedgerPath(join(input.directory, 'simulated-ledger'), input.runId, 'classification'),
  );
  const outcomes = await Promise.all(
    fixture.cases.map(async (item) => {
      const taskBytes = await optional(join(input.directory, 'outcomes', `${item.id}.task.json`));
      const scorerBytes = await optional(
        join(input.directory, 'outcomes', `${item.id}.scorer.json`),
      );
      const task = taskBytes ? TaskAuditSchema.parse(JSON.parse(taskBytes.toString())) : null;
      const scorer = scorerBytes
        ? ScorerAuditSchema.parse(JSON.parse(scorerBytes.toString()))
        : null;
      if (
        (task && task.caseId !== item.id) ||
        (scorer &&
          (scorer.caseId !== item.id ||
            scorer.metadata.outcomeId !== task?.outcomeId ||
            scorer.metadata.attemptId !== task?.receipt.attemptId))
      )
        throw new Error('Audit case references mismatch');
      return {
        caseId: item.id,
        outcomeId: task?.outcomeId ?? `outcome:${item.id}:1`,
        taskStatus: task?.status ?? 'not-recorded',
        scorerStatus: scorer?.status ?? 'not-run',
        score: scorer?.score ?? 0,
        receipt: task?.receipt ?? null,
        traces: task?.traces ?? [],
      };
    }),
  );
  return ManifestSchema.parse({
    schemaVersion: 1,
    kind: 'offline-evalite-compatibility',
    runId: input.runId,
    referenceTime: REFERENCE_TIME,
    simulation: true,
    mode: input.mode,
    engine: {
      name: 'evalite',
      version: EVALITE_VERSION,
      sdkVersion: SDK_VERSION,
      vitestVersion: input.vitestVersion,
      nodeVersion: input.nodeVersion,
      pnpmVersion: input.pnpmVersion,
      exitCode: input.exitCode,
      signal: input.signal,
    },
    versions: {
      taxonomy: TAXONOMY_VERSION,
      rules: RULES_VERSION,
      rulesDigest: RULES_DIGEST,
      classificationInput: INPUT_VERSION,
      classificationPrompt: SONNET_CLASSIFICATION_VERSION,
      task: TASK_VERSION,
      scorer: SCORER_VERSION,
    },
    settings,
    settingsHash: digest(stableJson(settings)),
    dataset: {
      id: fixture.datasetId,
      split: fixture.split,
      seed: fixture.seed,
      fixtures: [
        {
          path: 'fixtures/sdk-cases.json',
          sha256: digest(fixtureBytes),
          bytes: fixtureBytes.byteLength,
        },
      ],
      caseIds: fixture.cases.map((c) => c.id),
    },
    policy: {
      qualityThresholdsApproved: false,
      modelAcceptanceClaimed: false,
      compatibilityThreshold: 100,
      trials: 1,
      sourceNetworkCalls: 0,
      modelNetworkCalls: 0,
      tracing: 'manual-sdk-result-observer',
      generatedCodeExecuted: false,
    },
    offlineGuard: guardBytes ? JSON.parse(guardBytes.toString()) : null,
    implementation,
    frameworkExport: rawExport ? { sha256: digest(rawExport), bytes: rawExport.byteLength } : null,
    outcomes,
    denominator: fixture.cases.length,
    simulatedLedger: ledger,
    exposureNanoUsd: ledger ? String(exposureNanoUsd(ledger)) : '0',
  });
}
