import { createHash, randomUUID } from 'node:crypto';
import { dirname, resolve, join } from 'node:path';
import { open, readFile, rename, rm } from 'node:fs/promises';
import { z } from 'zod';
import { ModelSettingsSchema } from './openrouter.js';
import type { AttemptGate, AttemptIdentity, AttemptRequest, AttemptResult } from './openrouter.js';
import { stableJson, withMasterWriter } from '../storage/master.js';

export const CLASSIFICATION_CAP_NANO_USD = '5000000000';
const nano = z.string().regex(/^(0|[1-9][0-9]*)$/);
const hash = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const purpose = z.enum([
  'classification',
  'parser-generation',
  'parser-repair',
  'venue-development',
  'legacy-repair',
]);
export const PricingPolicySchema = z
  .strictObject({
    id: z.string().min(1),
    model: z.string().min(1),
    providers: z.array(z.string().min(1)).min(1),
    inputNanoUsdPerToken: nano,
    outputNanoUsdPerToken: nano,
    fixedNanoUsd: nano,
    maxInputTokens: z.number().int().positive(),
    maxOutputTokens: z.number().int().positive(),
    inputTokensPerWireByte: z.number().int().positive(),
    inputProtocolOverheadTokens: z.number().int().nonnegative(),
    tokenBoundEvidence: z.string().min(1),
    pricingEvidence: z.string().min(1),
    reviewedBy: z.string().min(1),
    reviewedAt: z.iso.datetime(),
    validUntil: z.iso.datetime(),
    allChargesIncluded: z.literal(true),
    outputCapIncludesReasoning: z.literal(true),
  })
  .refine(
    (p) => Date.parse(p.reviewedAt) < Date.parse(p.validUntil),
    'Pricing review must precede expiry',
  );
export type PricingPolicy = z.infer<typeof PricingPolicySchema>;
const IdentitySchema = z.strictObject({
  attemptId: z.string().min(1),
  workId: z.string().min(1),
  requestBodyBytes: z.number().int().positive(),
  operation: purpose,
  promptVersion: z.string().min(1),
  promptHash: sha,
  schemaHash: sha.nullable(),
  settingsHash: sha,
  settings: ModelSettingsSchema,
});
const MetadataSchema = z.strictObject({
  generationId: z.string().nullable(),
  responseModel: z.string().nullable(),
  actualProvider: z.string().nullable(),
  usage: z.record(z.string(), z.json()).nullable(),
  costUsd: z.number().nonnegative().nullable(),
  routingMetadata: z.json(),
  statusCode: z.number().int().nullable(),
  retryAfter: z.string().nullable(),
});
const SettlementSchema = z.strictObject({
  charge: z.enum(['known', 'unknown', 'not-dispatched']),
  ok: z.boolean(),
  error: z.string().nullable(),
  metadata: MetadataSchema,
});
const ReservationSchema = z.strictObject({
  id: z.uuid(),
  identity: IdentitySchema,
  reservedNanoUsd: nano,
  knownNanoUsd: nano.nullable(),
  state: z.enum(['reserved', 'unknown', 'settled', 'not-dispatched']),
  pricingPolicyId: z.string().min(1),
  createdAt: z.iso.datetime(),
  settlement: SettlementSchema.nullable(),
});
export const BudgetLedgerSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    revision: z.number().int().positive(),
    runId: z.string().min(1),
    purpose,
    capNanoUsd: nano,
    pricing: z.array(PricingPolicySchema).min(1),
    createdAt: z.iso.datetime(),
    blockedReason: z.string().nullable(),
    attempts: z.array(ReservationSchema),
  })
  .superRefine((l, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
    if (l.purpose === 'classification' && l.capNanoUsd !== CLASSIFICATION_CAP_NANO_USD)
      fail('Classification invocation cap is exactly $5');
    if (BigInt(l.capNanoUsd) <= 0n) fail('Budget must be positive');
    if (
      new Set(l.attempts.map((a) => a.id)).size !== l.attempts.length ||
      new Set(l.attempts.map((a) => a.identity.attemptId)).size !== l.attempts.length
    )
      fail('Duplicate reservation or attempt ID');
    if (new Set(l.pricing.map((p) => p.id)).size !== l.pricing.length)
      fail('Duplicate pricing policy');
    for (const a of l.attempts) {
      if (a.identity.operation !== l.purpose) fail('Cross-purpose attempt');
      if (hash(stableJson(a.identity.settings)) !== a.identity.settingsHash)
        fail('Settings hash mismatch');
      if (!l.pricing.some((p) => p.id === a.pricingPolicyId)) fail('Unknown pricing policy');
      try {
        const computed = reservationBound(a.identity, l.pricing, new Date(a.createdAt));
        if (
          computed.policy.id !== a.pricingPolicyId ||
          String(computed.reserved) !== a.reservedNanoUsd
        )
          fail('Reservation bound mismatch');
      } catch {
        fail('Reservation does not have a valid reviewed bound');
      }
      if (
        a.knownNanoUsd !== null &&
        BigInt(a.knownNanoUsd) > BigInt(a.reservedNanoUsd) &&
        l.blockedReason === null
      )
        fail('A reservation overrun must remain blocked');
      if (
        a.state === 'settled' &&
        (a.settlement?.metadata.costUsd === null ||
          a.settlement?.metadata.costUsd === undefined ||
          String(usdToNanoCeil(a.settlement.metadata.costUsd)) !== a.knownNanoUsd)
      )
        fail('Known billed amount mismatch');
      if ((a.state === 'reserved') !== (a.settlement === null))
        fail('Reservation settlement state mismatch');
      if ((a.state === 'settled') !== (a.knownNanoUsd !== null))
        fail('Known charge state mismatch');
      if (a.settlement && a.state !== 'settled' && a.settlement.metadata.costUsd !== null)
        fail('Unsettled charge cannot discard reported cost');
      if (
        a.state === 'not-dispatched' &&
        (a.settlement?.metadata.statusCode !== null ||
          a.settlement?.metadata.generationId !== null ||
          a.settlement?.metadata.usage !== null)
      )
        fail('Unattempted reservation cannot contain response metadata');
      if (
        a.settlement &&
        ((a.state === 'settled' && a.settlement.charge !== 'known') ||
          (a.state === 'unknown' && a.settlement.charge !== 'unknown') ||
          (a.state === 'not-dispatched' && a.settlement.charge !== 'not-dispatched'))
      )
        fail('Charge state mismatch');
    }
    if (exposureNanoUsd(l) > BigInt(l.capNanoUsd) && l.blockedReason === null)
      fail('Overexposure must block further spending');
  });
export type BudgetLedger = z.infer<typeof BudgetLedgerSchema>;
export class BudgetDenied extends Error {}
export function exposureNanoUsd(ledger: Pick<BudgetLedger, 'attempts'>): bigint {
  return ledger.attempts.reduce(
    (total, a) =>
      total +
      (a.state === 'not-dispatched'
        ? 0n
        : a.state === 'settled'
          ? BigInt(a.knownNanoUsd!)
          : BigInt(a.reservedNanoUsd)),
    0n,
  );
}
/** Exact decimal/exponent conversion of reported JS-number representation, rounded upward. */
export function usdToNanoCeil(value: number): bigint {
  if (!Number.isFinite(value) || value < 0) throw new BudgetDenied('Invalid reported USD');
  const [coefficient = '', exponent = '0'] = String(value).toLowerCase().split('e');
  const [whole = '', fraction = ''] = coefficient.split('.');
  const integer = BigInt(whole + fraction);
  const scale = Number(exponent) - fraction.length + 9;
  if (scale >= 0) return integer * 10n ** BigInt(scale);
  const denominator = 10n ** BigInt(-scale);
  return (integer + denominator - 1n) / denominator;
}
export function reservationBound(identity: AttemptIdentity, pricing: PricingPolicy[], now: Date) {
  const matches = pricing.filter(
    (p) =>
      p.model === identity.settings.model &&
      identity.settings.allowedProviders.every((provider) => p.providers.includes(provider)) &&
      Date.parse(p.reviewedAt) <= now.getTime() &&
      now.getTime() < Date.parse(p.validUntil),
  );
  if (matches.length !== 1)
    throw new BudgetDenied(
      'Exactly one reviewed, unexpired model/provider pricing bound is required',
    );
  const policy = matches[0]!;
  const inputTokens =
    BigInt(identity.requestBodyBytes) * BigInt(policy.inputTokensPerWireByte) +
    BigInt(policy.inputProtocolOverheadTokens);
  if (
    inputTokens > BigInt(policy.maxInputTokens) ||
    identity.settings.maxOutputTokens > policy.maxOutputTokens
  )
    throw new BudgetDenied('Request exceeds reviewed token/pricing bound');
  const reserved =
    inputTokens * BigInt(policy.inputNanoUsdPerToken) +
    BigInt(identity.settings.maxOutputTokens) * BigInt(policy.outputNanoUsdPerToken) +
    BigInt(policy.fixedNanoUsd);
  if (reserved <= 0n)
    throw new BudgetDenied('An explicit positive conservative reservation is required');
  return { reserved, policy };
}
async function bytes(path: string): Promise<Buffer | null> {
  try {
    return await readFile(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}
const parse = (b: Buffer) =>
  BudgetLedgerSchema.parse(
    JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(b)),
  );
export async function readBudgetLedger(path: string): Promise<BudgetLedger | null> {
  const b = await bytes(path);
  return b === null ? null : parse(b);
}
async function flushDirectory(path: string) {
  const file = await open(path, 'r');
  try {
    await file.sync();
  } finally {
    await file.close();
  }
}
async function writeExclusive(path: string, data: Buffer) {
  const file = await open(path, 'wx', 0o600);
  try {
    await file.writeFile(data);
    await file.sync();
  } finally {
    await file.close();
  }
}
export interface BudgetRunOptions {
  ledgerDirectory: string;
  runId: string;
  purpose: z.infer<typeof purpose>;
  parserCapNanoUsd?: string;
  pricing: PricingPolicy[];
  clock?: () => Date;
}
export function budgetLedgerPath(
  directory: string,
  runId: string,
  operation: BudgetRunOptions['purpose'],
) {
  return join(resolve(directory), `${hash(stableJson([runId, operation]))}.json`);
}
export function createDurableAttemptGate(
  options: BudgetRunOptions,
): AttemptGate & { readonly ledgerPath: string } {
  options = { ...options, pricing: structuredClone(options.pricing) };
  const pricing = options.pricing.map((p) => PricingPolicySchema.parse(structuredClone(p)));
  if (pricing.length === 0) throw new BudgetDenied('Reviewed pricing is required');
  const cap =
    options.purpose === 'classification'
      ? CLASSIFICATION_CAP_NANO_USD
      : nano.parse(options.parserCapNanoUsd);
  if (
    BigInt(cap) <= 0n ||
    (options.purpose === 'classification' && options.parserCapNanoUsd !== undefined)
  )
    throw new BudgetDenied('Parser budgets must be explicit and separate');
  // Keep production ledgers in ignored local state, never in historical benchmark files.
  const path = budgetLedgerPath(
    options.ledgerDirectory,
    z.string().min(1).parse(options.runId),
    purpose.parse(options.purpose),
  );
  if (path.split('/').includes('agent-research') || path.split('/').includes('benchmark'))
    throw new BudgetDenied('Historical research ledgers cannot be used for production');
  const now = () => options.clock?.() ?? new Date();
  async function mutate<T>(action: (ledger: BudgetLedger) => T): Promise<T> {
    return withMasterWriter(path, async (writer) => {
      const previous = await bytes(path);
      const ledger: BudgetLedger =
        previous === null
          ? {
              schemaVersion: 1,
              revision: 0,
              runId: options.runId,
              purpose: options.purpose,
              capNanoUsd: cap,
              pricing,
              createdAt: now().toISOString(),
              blockedReason: null,
              attempts: [],
            }
          : parse(previous);
      if (
        ledger.runId !== options.runId ||
        ledger.purpose !== options.purpose ||
        ledger.capNanoUsd !== cap ||
        stableJson(ledger.pricing) !== stableJson(pricing)
      )
        throw new BudgetDenied('Existing run/purpose/pricing cannot be reset or changed');
      const result = action(ledger);
      ledger.revision++;
      const valid = BudgetLedgerSchema.parse(ledger);
      const staged = `${path}.${randomUUID()}.tmp`;
      try {
        await writeExclusive(staged, Buffer.from(stableJson(valid)));
        const checked = await readFile(staged);
        parse(checked);
        if (!checked.equals(Buffer.from(stableJson(valid))))
          throw new BudgetDenied('Staged ledger changed');
        if (previous !== null) {
          const archive = `${path}.backup-${hash(previous)}.json`;
          try {
            await writeExclusive(archive, previous);
          } catch (e) {
            if (
              (e as NodeJS.ErrnoException).code !== 'EEXIST' ||
              !(await readFile(archive)).equals(previous)
            )
              throw e;
            const retained = await open(archive, 'r');
            try {
              await retained.sync();
            } finally {
              await retained.close();
            }
          }
        }
        await flushDirectory(dirname(path));
        await writer.assertOwnership();
        const latest = await bytes(path);
        if ((latest === null ? null : hash(latest)) !== (previous === null ? null : hash(previous)))
          throw new BudgetDenied('Ledger changed before commit');
        await rename(staged, path);
        await flushDirectory(dirname(path));
      } finally {
        await rm(staged, { force: true });
      }
      return result;
    });
  }
  return {
    ledgerPath: path,
    async authorize(rawIdentity) {
      const identity = IdentitySchema.parse(structuredClone(rawIdentity));
      if (
        identity.operation !== options.purpose ||
        identity.settingsHash !== hash(stableJson(identity.settings))
      )
        throw new BudgetDenied('Attempt purpose/settings mismatch');
      const bound = reservationBound(identity, pricing, now());
      return mutate((ledger) => {
        if (ledger.blockedReason !== null) throw new BudgetDenied('Budget run is blocked');
        if (ledger.attempts.some((a) => a.identity.attemptId === identity.attemptId))
          throw new BudgetDenied(
            'Attempt ID already reserved; inspect durable receipt instead of dispatching again',
          );
        const group = ledger.attempts.filter((a) => a.identity.workId === identity.workId);
        if (group.length > 0) {
          if (
            group.length >= 3 ||
            !retryPermitted(group[group.length - 1]!.settlement) ||
            group.some((a) => a.state === 'reserved')
          )
            throw new BudgetDenied('Retry group is pending, complete or exhausted');
          if (
            group.filter((a) => malformed(a.settlement?.error ?? null)).length >= 2 ||
            group.filter((a) => transient(a.settlement)).length >= 3
          )
            throw new BudgetDenied('Retry category limit exhausted');
          if (
            group.some(
              (a) =>
                a.identity.promptHash !== identity.promptHash ||
                a.identity.settingsHash !== identity.settingsHash ||
                a.identity.schemaHash !== identity.schemaHash,
            )
          )
            throw new BudgetDenied('Retry work identity changed');
        }
        if (exposureNanoUsd(ledger) + bound.reserved > BigInt(ledger.capNanoUsd))
          throw new BudgetDenied('Run budget exhausted');
        const id = randomUUID();
        ledger.attempts.push({
          id,
          identity,
          reservedNanoUsd: String(bound.reserved),
          knownNanoUsd: null,
          state: 'reserved',
          pricingPolicyId: bound.policy.id,
          createdAt: now().toISOString(),
          settlement: null,
        });
        return { reservationId: id, dispatchNotAfter: bound.policy.validUntil };
      });
    },
    async settle(result) {
      const settlement = SettlementSchema.parse({
        charge: result.charge,
        ok: result.ok,
        error: result.error,
        metadata: result.metadata,
      });
      let overrun = false;
      await mutate((ledger) => {
        const attempt = ledger.attempts.find(
          (a) =>
            a.id === result.reservationId && a.identity.attemptId === result.identity.attemptId,
        );
        if (!attempt || stableJson(attempt.identity) !== stableJson(result.identity))
          throw new BudgetDenied('Reservation receipt identity mismatch');
        if (attempt.settlement !== null) {
          if (stableJson(attempt.settlement) === stableJson(settlement)) return;
          throw new BudgetDenied('Conflicting settlement; explicit investigation required');
        }
        if (settlement.charge === 'known') {
          if (settlement.metadata.costUsd === null)
            throw new BudgetDenied('Known charge requires reported cost');
          attempt.knownNanoUsd = String(usdToNanoCeil(settlement.metadata.costUsd));
          attempt.state = 'settled';
          overrun = BigInt(attempt.knownNanoUsd) > BigInt(attempt.reservedNanoUsd);
          if (overrun)
            ledger.blockedReason =
              'Reported charge exceeded reviewed conservative reservation; investigate pricing before any more dispatch';
        } else {
          if (settlement.metadata.costUsd !== null)
            throw new BudgetDenied('Unknown/free settlement cannot discard a reported cost');
          if (
            settlement.charge === 'not-dispatched' &&
            (settlement.metadata.statusCode !== null ||
              settlement.metadata.generationId !== null ||
              settlement.metadata.usage !== null)
          )
            throw new BudgetDenied('Received response metadata cannot be settled as unattempted');
          attempt.state = settlement.charge === 'unknown' ? 'unknown' : 'not-dispatched';
        }
        const policy = ledger.pricing.find((p) => p.id === attempt.pricingPolicyId)!;
        const maximumInput =
          BigInt(attempt.identity.requestBodyBytes) * BigInt(policy.inputTokensPerWireByte) +
          BigInt(policy.inputProtocolOverheadTokens);
        const inputUsage = settlement.metadata.usage?.prompt_tokens;
        const outputUsage = settlement.metadata.usage?.completion_tokens;
        if (
          (typeof inputUsage === 'number' &&
            (!Number.isSafeInteger(inputUsage) ||
              inputUsage < 0 ||
              BigInt(inputUsage) > maximumInput)) ||
          (typeof outputUsage === 'number' &&
            (!Number.isSafeInteger(outputUsage) ||
              outputUsage < 0 ||
              outputUsage > attempt.identity.settings.maxOutputTokens))
        ) {
          overrun = true;
          ledger.blockedReason =
            'Reported token usage violated the reviewed bound; investigate before any more dispatch';
        }
        attempt.settlement = settlement;
      });
      if (overrun)
        throw new BudgetDenied(
          'Actual charge or usage overran reviewed reservation; recorded and run blocked',
        );
    },
  };
}
const malformed = (error: string | null) =>
  ['invalid-json', 'invalid-output', 'sdk-response'].includes(error ?? '');
const transient = (
  s: { error: string | null; metadata: { statusCode: number | null } } | null | undefined,
) =>
  !!s &&
  (['timeout', 'transport', 'rate-limit'].includes(s.error ?? '') ||
    (s.error === 'http' && (s.metadata.statusCode ?? 0) >= 500));
const retryPermitted = (s: z.infer<typeof SettlementSchema> | null | undefined) =>
  !!s && !s.ok && (malformed(s.error) || transient(s));
export interface RetryOptions {
  maxElapsedMs?: number;
  maxDelayMs?: number;
  clock?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
}
/** Three separately reserved attempts, bounded total duration and server-aware transient delay. */
export async function attemptWithRetries<T>(
  adapter: { attempt(request: AttemptRequest<T>): Promise<AttemptResult<T>> },
  request: AttemptRequest<T>,
  options: RetryOptions = {},
) {
  const maxElapsedMs = options.maxElapsedMs ?? 300_000;
  const maxDelayMs = options.maxDelayMs ?? 30_000;
  if (![maxElapsedMs, maxDelayMs].every((n) => Number.isSafeInteger(n) && n > 0 && n <= 300_000))
    throw new BudgetDenied('Invalid retry duration bound');
  const clock = options.clock ?? Date.now;
  const started = clock();
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), maxElapsedMs);
  const signal = request.signal ? AbortSignal.any([request.signal, stop.signal]) : stop.signal;
  const results: AttemptResult<T>[] = [];
  let transientRetries = 0;
  let malformedRetries = 0;
  try {
    for (let number = 1; number <= 3; number++) {
      if (signal.aborted || clock() - started >= maxElapsedMs) break;
      const result = await adapter.attempt({
        ...request,
        signal,
        workId: request.workId ?? request.attemptId,
        attemptId: `${request.attemptId}:${number}`,
      });
      results.push(result);
      if (result.ok || !result.settlementRecorded || number === 3) break;
      let delay = 0;
      if (malformed(result.error)) {
        if (malformedRetries++ >= 1) break;
      } else if (transient({ error: result.error, metadata: result.metadata })) {
        if (transientRetries++ >= 2) break;
        const header = result.metadata.retryAfter;
        const seconds =
          header !== null && /^\d+(?:\.\d+)?$/.test(header) ? Number(header) * 1000 : NaN;
        const date = header === null ? NaN : Date.parse(header) - clock();
        delay = Math.max(
          0,
          Number.isFinite(seconds)
            ? seconds
            : Number.isFinite(date)
              ? date
              : 250 * 2 ** (transientRetries - 1),
        );
        if (delay > maxDelayMs) break;
      } else break;
      if (delay >= maxElapsedMs - (clock() - started)) break;
      if (delay > 0) {
        let sleepTimer: ReturnType<typeof setTimeout> | undefined;
        let onAbort: (() => void) | undefined;
        const aborted = new Promise<void>((resolve) => {
          onAbort = () => resolve();
          if (signal.aborted) resolve();
          else signal.addEventListener('abort', onAbort, { once: true });
        });
        try {
          await Promise.race([
            options.sleep
              ? options.sleep(delay)
              : new Promise<void>((resolve) => {
                  sleepTimer = setTimeout(resolve, delay);
                }),
            aborted,
          ]);
        } finally {
          if (sleepTimer) clearTimeout(sleepTimer);
          if (onAbort) signal.removeEventListener('abort', onAbort);
        }
      }
    }
  } finally {
    clearTimeout(timer);
  }
  return results;
}
