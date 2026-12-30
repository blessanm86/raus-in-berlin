import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  BudgetDenied,
  type BudgetLedger,
  BudgetLedgerSchema,
  exposureNanoUsd,
  type PricingPolicy,
  reservationBound,
  usdToNanoCeil,
} from '../models/budget.js';
import type { AttemptGate } from '../models/openrouter.js';
import { canonical } from './candidates.js';

const purpose = 'parser-repair';
const incidentCap = '5000000000';
const monthCap = 40_000_000_000n;
const maxBytes = 2 * 1024 * 1024;
const maxAttempts = 5;
export const generatedRepairJournalKey = 'generated-repair-simulation/v1/journal.json';
export const liveGeneratedRepairJournalKey = 'generated-repair/v1/journal.json';
// Provision separately with create-if-absent. The author must never bootstrap a missing journal.
export const emptyGeneratedRepairJournal = canonical({ schemaVersion: 1, incidents: [] });

/** The write capability exposed by privateR2Store. False means a definite CAS conflict. */
export interface GeneratedRepairJournalStore {
  get(key: string, maxBytes: number): Promise<{ bytes: Buffer; etag: string } | null>;
  compareAndSwap(key: string, bytes: Buffer, etag: string): Promise<boolean>;
}

const journalSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    incidents: z.array(
      z.strictObject({
        suiteHash: z.string().regex(/^[a-f0-9]{64}$/),
        ledger: BudgetLedgerSchema.refine(
          ({ runId, purpose: kind, capNanoUsd, attempts }) =>
            /^generated-repair:[a-f0-9]{64}$/.test(runId) &&
            kind === purpose &&
            capNanoUsd === incidentCap &&
            attempts.length > 0 &&
            attempts.every(
              ({ identity }) =>
                /^\d+$/.test(identity.attemptId.slice(runId.length + 1)) &&
                identity.attemptId.startsWith(`${runId}:`) &&
                identity.workId === identity.attemptId &&
                identity.promptHash === attempts[0]!.identity.promptHash,
            ) &&
            attempts.filter(({ state }) => state !== 'not-dispatched').length <= maxAttempts,
        ),
      }),
    ),
  })
  .refine(
    ({ incidents }) =>
      new Set(incidents.map(({ ledger }) => ledger.runId)).size === incidents.length,
  );

export function createGeneratedRepairBudget(options: {
  store: GeneratedRepairJournalStore;
  journalKey: typeof generatedRepairJournalKey | typeof liveGeneratedRepairJournalKey;
  runId: string;
  suiteHash: string;
  pricing: PricingPolicy;
  expires: number;
  now: () => Date;
  availableFunds: () => Promise<{ account: bigint; repairKey: bigint; expires: number }>;
}): AttemptGate & { snapshot(): string } {
  let committed: string | undefined;

  // Both authorization and settlement update the same object. A reservation never
  // depends on a second write (including the immutable evidence copy) to become visible.
  async function mutate<T>(
    action: (ledger: BudgetLedger, incidents: BudgetLedger[]) => T | Promise<T>,
  ): Promise<T> {
    for (let retry = 0; retry < 8; retry++) {
      const previous = await options.store.get(options.journalKey, maxBytes);
      if (!previous) throw new BudgetDenied('Shared repair journal is missing');
      if (!/^"[^"\r\n]+"$/.test(previous.etag) || previous.bytes.length > maxBytes)
        throw new BudgetDenied('Shared repair journal read is invalid');
      const journal = journalSchema.parse(
        JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(previous.bytes)),
      );
      const existing = journal.incidents.find(({ ledger }) => ledger.runId === options.runId);
      const ledger: BudgetLedger = existing?.ledger ?? {
        schemaVersion: 1,
        revision: 0,
        runId: options.runId,
        purpose,
        capNanoUsd: incidentCap,
        pricing: [options.pricing],
        createdAt: options.now().toISOString(),
        blockedReason: null,
        attempts: [],
      };
      if (
        existing &&
        (existing.suiteHash !== options.suiteHash ||
          canonical(ledger.pricing) !== canonical([options.pricing]))
      )
        throw new BudgetDenied('Repair suite or pricing changed');
      const result = await action(
        ledger,
        journal.incidents.map((entry) => entry.ledger),
      );
      ledger.revision++;
      if (!existing) journal.incidents.push({ suiteHash: options.suiteHash, ledger });
      const bytes = Buffer.from(canonical(journalSchema.parse(journal)));
      if (bytes.length > maxBytes) throw new BudgetDenied('Shared repair journal is full');
      // Ambiguous errors propagate. Never retry an unacknowledged reservation or dispatch from it.
      const applied = await options.store.compareAndSwap(options.journalKey, bytes, previous.etag);
      if (applied === true) {
        committed = canonical(ledger);
        return result;
      }
      if (applied !== false) throw new BudgetDenied('Invalid repair journal acknowledgement');
    }
    throw new BudgetDenied('Shared repair journal contention');
  }

  return {
    async authorize(identity) {
      let funds: Awaited<ReturnType<typeof options.availableFunds>> | undefined;
      return mutate(async (ledger, incidents) => {
        const observedAt = options.now();
        const month = observedAt.toISOString().slice(0, 7);
        const nextMonth = Date.UTC(observedAt.getUTCFullYear(), observedAt.getUTCMonth() + 1, 1);
        if (incidents.some(({ blockedReason }) => blockedReason !== null))
          throw new BudgetDenied('Shared repair journal needs attention');
        if (ledger.attempts.some((row) => row.identity.attemptId === identity.attemptId))
          throw new BudgetDenied('Duplicate repair delivery');
        if (ledger.attempts.some((row) => row.identity.promptHash !== identity.promptHash))
          throw new BudgetDenied('Approved repair evidence changed');
        const dispatched = ledger.attempts.filter(({ state }) => state !== 'not-dispatched');
        if (dispatched.length >= maxAttempts)
          throw new BudgetDenied('Incident attempt limit exhausted');
        // The latest three dispatches cannot be classified until the prior dispatch has settled.
        if (dispatched.some(({ state }) => state === 'reserved'))
          throw new BudgetDenied('Prior repair settlement is unconfirmed');
        const recent = dispatched
          .slice(-3)
          .map(
            ({ settlement }) =>
              settlement &&
              !settlement.ok &&
              canonical([settlement.error, settlement.metadata.statusCode]),
          );
        if (recent.length === 3 && recent[0] && recent.every((failure) => failure === recent[0]))
          throw new BudgetDenied('Identical repair failure limit exhausted');

        const bound = reservationBound(identity, [options.pricing], observedAt);
        if (exposureNanoUsd(ledger) + bound.reserved > BigInt(incidentCap))
          throw new BudgetDenied('Incident budget exhausted');
        const rows = incidents.flatMap(({ attempts }) => attempts);
        const monthExposure = exposureNanoUsd({
          attempts: rows.filter(({ createdAt }) => createdAt.startsWith(month)),
        });
        if (monthExposure + bound.reserved > monthCap)
          throw new BudgetDenied('UTC month budget exhausted');
        // Snapshots do not show which settlements they include. Conservatively debit all exposure.
        const localFunds = exposureNanoUsd({ attempts: rows });
        funds ??= await options.availableFunds();
        if (localFunds + bound.reserved > funds.account)
          throw new BudgetDenied('Account credit unavailable');
        if (localFunds + bound.reserved > funds.repairKey)
          throw new BudgetDenied('Repair key headroom unavailable');
        const dispatchNotAfter = Math.min(
          options.expires,
          nextMonth,
          Date.parse(bound.policy.validUntil),
          funds.expires,
        );
        const reservedAt = options.now();
        if (reservedAt.getTime() >= dispatchNotAfter || reservedAt < observedAt)
          throw new BudgetDenied('Repair authorization expired or clock moved backwards');
        const id = randomUUID();
        ledger.attempts.push({
          id,
          identity,
          reservedNanoUsd: String(bound.reserved),
          knownNanoUsd: null,
          state: 'reserved',
          pricingPolicyId: bound.policy.id,
          createdAt: reservedAt.toISOString(),
          settlement: null,
        });
        return { reservationId: id, dispatchNotAfter: new Date(dispatchNotAfter).toISOString() };
      });
    },
    async settle({ reservationId, identity, charge, ok, error, metadata }) {
      const overrun = await mutate((ledger) => {
        const row = ledger.attempts.find(({ id }) => id === reservationId);
        if (!row || canonical(row.identity) !== canonical(identity) || row.state !== 'reserved')
          throw new BudgetDenied('Repair settlement does not match a pending reservation');
        row.settlement = BudgetLedgerSchema.shape.attempts.element.shape.settlement.parse({
          charge,
          ok,
          error,
          metadata,
        });
        row.state = charge === 'known' ? 'settled' : charge;
        if (charge === 'known') {
          if (metadata.costUsd === null)
            throw new BudgetDenied('Known charge requires reported cost');
          row.knownNanoUsd = String(usdToNanoCeil(metadata.costUsd));
        }
        const maxInput =
          BigInt(identity.requestBodyBytes) * BigInt(options.pricing.inputTokensPerWireByte) +
          BigInt(options.pricing.inputProtocolOverheadTokens);
        const exceeded = (usage: unknown, maximum: bigint) =>
          typeof usage === 'number' &&
          (!Number.isSafeInteger(usage) || usage < 0 || BigInt(usage) > maximum);
        if (
          (row.knownNanoUsd !== null && BigInt(row.knownNanoUsd) > BigInt(row.reservedNanoUsd)) ||
          exceeded(metadata.usage?.prompt_tokens, maxInput) ||
          exceeded(metadata.usage?.completion_tokens, BigInt(identity.settings.maxOutputTokens))
        ) {
          ledger.blockedReason = 'Actual repair charge or usage exceeded the reviewed bound';
          return true;
        }
        return false;
      });
      if (overrun) throw new BudgetDenied('Repair budget overrun recorded');
    },
    snapshot() {
      if (committed === undefined)
        throw new BudgetDenied('Repair has no committed journal snapshot');
      return committed;
    },
  };
}
