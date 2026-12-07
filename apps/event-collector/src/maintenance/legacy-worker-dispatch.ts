import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  createDurableAttemptGate,
  BudgetLedgerSchema,
  exposureNanoUsd,
  readBudgetLedger,
} from '../models/budget.js';
import { createOpenRouterAdapter } from '../models/openrouter.js';
import type { CollectionSignals } from '../observability/signals.js';
import { createMaintenanceStore } from './candidates.js';
import { planLegacyReplacement, verifyLegacyGitBaseline } from './legacy-replacement.js';
import {
  LegacyRepairIterationSchema,
  LegacyWorkerApprovalSchema,
  LegacyWorkerAttemptReceiptSchema,
  prepareLegacyWorkerAttempt,
  type LegacyRepairIteration,
} from './legacy-worker-receipt.js';
import { canonical, digest } from './venue-data.js';

type Fetcher = NonNullable<Parameters<typeof createOpenRouterAdapter>[0]['fetcher']>;

/** Run a single approved attempt. A durable reservation survives failed calls and restarts. */
export async function dispatchLegacyRepair(
  options: {
    checkout: string;
    evidenceDirectory: string;
    approval: unknown;
    approvalHash: string;
    baseline: unknown;
    apiKey: string;
    fetcher?: Fetcher;
    signals?: CollectionSignals;
    incidentId?: string;
    spendExpiresAt?: string;
  },
  iteration?: LegacyRepairIteration,
) {
  const { approval, baseline, request, runId } = prepareLegacyWorkerAttempt(
    options.approval,
    options.baseline,
    iteration,
  );
  if (digest(canonical(approval)) !== options.approvalHash)
    throw new Error('Legacy repair approval hash mismatch');
  if (approval.origin !== (options.fetcher ? 'synthetic' : 'model-output')) {
    throw new Error('Legacy repair execution origin does not match the approved origin');
  }
  const deadline = Math.min(
    Date.parse(approval.validUntil),
    Date.parse(options.spendExpiresAt ?? approval.validUntil),
  );
  const now = Date.now();
  if (!Number.isFinite(deadline) || now < Date.parse(approval.requestedAt) || now >= deadline)
    throw new Error('Legacy repair approval is outside its validity window');
  verifyLegacyGitBaseline(options.checkout, baseline);

  const store = createMaintenanceStore(join(options.evidenceDirectory, 'evidence'));
  const approvalHash = await store.save(LegacyWorkerApprovalSchema, approval);
  const iterationHash = iteration && (await store.save(LegacyRepairIterationSchema, iteration));
  const gate = createDurableAttemptGate({
    ledgerDirectory: join(options.evidenceDirectory, 'ledgers'),
    runId,
    purpose: 'legacy-repair',
    parserCapNanoUsd: approval.capNanoUsd,
    pricing: approval.pricing,
  });
  let rawResponseHash: string | undefined;
  let receivedAt: string | undefined;
  let rejectedWithoutInference = false;
  const worker = createOpenRouterAdapter({
    apiKey: options.apiKey,
    signals: options.signals,
    incidentId: options.incidentId,
    maxConcurrent: 1,
    gateTimeoutMs: 5_000,
    observerTimeoutMs: 5_000,
    ...(options.fetcher ? { fetcher: options.fetcher } : {}),
    gate: {
      async authorize(identity) {
        if (Date.now() >= deadline)
          throw new Error('Legacy repair approval expired before reservation');
        if (iteration) {
          const prior = await readBudgetLedger(gate.ledgerPath);
          const attempts = prior?.attempts ?? [];
          if (
            attempts.length !== iteration.number - 1 ||
            attempts.some(
              (row, i) => row.state !== 'settled' || row.identity.attemptId !== `${runId}:${i + 1}`,
            )
          ) {
            throw new Error('Repair iteration requires settled earlier attempts in order');
          }
        }
        const reservation = await gate.authorize(identity);
        await store.put(await readFile(gate.ledgerPath));
        return {
          ...reservation,
          dispatchNotAfter: new Date(
            Math.min(deadline, Date.parse(reservation.dispatchNotAfter ?? approval.validUntil)),
          ).toISOString(),
        };
      },
      settle: (result) =>
        gate.settle(
          rejectedWithoutInference && result.charge === 'unknown' && result.responseEvidenceRecorded
            ? { ...result, charge: 'known', metadata: { ...result.metadata, costUsd: 0 } }
            : result,
        ),
    },
    async captureResponse(body, status) {
      if (options.spendExpiresAt && status >= 400 && status < 600) {
        try {
          const value: unknown = JSON.parse(body);
          rejectedWithoutInference =
            typeof value === 'object' &&
            value !== null &&
            Object.keys(value).length === 1 &&
            'error' in value &&
            typeof value.error === 'object' &&
            value.error !== null &&
            !Array.isArray(value.error);
        } catch {
          // An incomplete or malformed response keeps its reservation.
        }
      }
      receivedAt = new Date().toISOString();
      rawResponseHash = await store.put(body);
    },
  });

  const result = await worker.attempt({
    ...request,
    signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())),
  });
  const ledgerBytes = await readFile(gate.ledgerPath);
  const ledgerHash = await store.put(ledgerBytes);
  const ledger = BudgetLedgerSchema.parse(JSON.parse(ledgerBytes.toString('utf8')));
  const attempt = ledger.attempts.find((row) => row.id === result.reservationId);
  const accounting = {
    runId,
    approvalHash,
    ledgerHash,
    rawResponseHash: rawResponseHash ?? null,
    charge: attempt?.settlement?.charge ?? result.charge,
    generationId: result.metadata.generationId,
    knownNanoUsd: attempt?.knownNanoUsd ?? null,
  };

  if (
    !result.ok ||
    result.text === null ||
    !result.responseEvidenceRecorded ||
    !result.settlementRecorded ||
    !rawResponseHash ||
    !receivedAt ||
    Date.parse(receivedAt) >= deadline ||
    result.metadata.statusCode !== 200 ||
    result.metadata.responseModel !== request.settings.model ||
    result.metadata.actualProvider !== request.settings.allowedProviders[0] ||
    ledger.blockedReason ||
    ledger.attempts.length !== (iteration?.number ?? 1) ||
    attempt?.state !== 'settled' ||
    attempt.settlement?.charge !== 'known' ||
    exposureNanoUsd(ledger) > BigInt(approval.capNanoUsd)
  ) {
    return {
      ...accounting,
      status: 'blocked' as const,
      reason: result.error ?? 'route-evidence-or-settlement',
    };
  }

  const artifactBytes = Buffer.from(result.text, 'utf8');
  const artifactHash = digest(artifactBytes);
  try {
    planLegacyReplacement({
      checkout: options.checkout,
      baseline,
      artifactBytes,
      approvedArtifactHash: artifactHash,
    });
  } catch {
    return {
      ...accounting,
      status: 'blocked' as const,
      reason: 'artifact-does-not-match-baseline',
    };
  }
  const attemptReceiptHash = await store.save(LegacyWorkerAttemptReceiptSchema, {
    schemaVersion: 1,
    origin: approval.origin,
    approvalHash,
    reservationId: result.reservationId,
    rawResponseHash,
    rawOutputHash: await store.put(artifactBytes),
    ledgerHash,
    receivedAt,
    ...(iterationHash ? { iterationHash } : {}),
  });
  return {
    ...accounting,
    status: 'recorded' as const,
    artifactHash,
    attemptReceiptHash,
    productionEligible: false as const,
  };
}
