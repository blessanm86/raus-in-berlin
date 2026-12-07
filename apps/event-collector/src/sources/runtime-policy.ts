import { z } from 'zod';
/** Invocation-wide physical HTTP ceilings; provider crawl budgets remain independently narrower. */
export const SourceRuntimePolicySchema = z.strictObject({
  maxRequests: z.number().int().min(1).max(50_000),
  runTimeoutMs: z.number().int().min(1).max(7_200_000),
});
export type SourceRuntimePolicy = Readonly<z.infer<typeof SourceRuntimePolicySchema>>;
export const DEFAULT_SOURCE_RUNTIME: SourceRuntimePolicy = Object.freeze({
  maxRequests: 1000,
  runTimeoutMs: 300_000,
});
export function sourceRuntimePolicy(request: {
  sourceMaxRequests?: number | undefined;
  sourceRunTimeoutMs?: number | undefined;
}): SourceRuntimePolicy {
  return Object.freeze(
    SourceRuntimePolicySchema.parse({
      maxRequests: request.sourceMaxRequests ?? DEFAULT_SOURCE_RUNTIME.maxRequests,
      runTimeoutMs: request.sourceRunTimeoutMs ?? DEFAULT_SOURCE_RUNTIME.runTimeoutMs,
    }),
  );
}
/** Stricli scalar parser: no coercion of empty, fractional, exponent, hexadecimal or whitespace input. */
export function decimalSourceLimit(value: string): number {
  if (!/^[1-9]\d*$/.test(value)) throw new Error('Expected a positive decimal integer');
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw new Error('Expected a safe integer');
  return parsed;
}
