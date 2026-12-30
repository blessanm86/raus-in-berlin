import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';
import type { Fetcher } from '@openrouter/sdk/lib/http.js';
import { digest } from '../../src/maintenance/candidates.js';
import {
  emptyGeneratedRepairJournal,
  generatedRepairJournalKey,
  type GeneratedRepairJournalStore,
  liveGeneratedRepairJournalKey,
} from '../../src/maintenance/generated-repair-budget.js';
import type { BudgetLedger } from '../../src/models/budget.js';

const model = 'anthropic/claude-sonnet-5.6';
export const syntheticRepairPricing = {
  id: 'synthetic-repair-only',
  model,
  providers: ['Anthropic'],
  fixedNanoUsd: '1250000000',
  inputNanoUsdPerToken: '0',
  outputNanoUsdPerToken: '0',
  maxInputTokens: 65_536,
  maxOutputTokens: 8192,
  inputTokensPerWireByte: 1,
  inputProtocolOverheadTokens: 64,
  tokenBoundEvidence: 'Synthetic fixture',
  pricingEvidence: 'Synthetic fixed amount, not a tariff',
  reviewedBy: 'offline-test',
  reviewedAt: '2026-01-01T00:00:00Z',
  validUntil: '2099-01-01T00:00:00Z',
  allChargesIncluded: true as const,
  outputCapIncludesReasoning: true as const,
};

export function fakeRepairJournal(
  initial: string | null = emptyGeneratedRepairJournal,
  expectedKey:
    | typeof generatedRepairJournalKey
    | typeof liveGeneratedRepairJournalKey = generatedRepairJournalKey,
) {
  type Journal = { incidents: { ledger: BudgetLedger }[] };
  const { privateR2Store } = createRequire(import.meta.url)(
    '../../../../scripts/checkpoints/r2.mjs',
  );
  const state = {
    bytes: initial === null ? null : Buffer.from(initial),
    reads: 0,
    writes: 0,
    conflicts: 0,
    beforeRead: undefined as undefined | (() => Promise<void>),
    beforeWrite: undefined as undefined | ((journal: Journal) => void),
    afterWrite: undefined as undefined | ((journal: Journal) => void),
  };
  const tag = (bytes: Buffer) => `"${digest(bytes)}"`;
  const error = (httpStatusCode: number) =>
    Object.assign(new Error('Synthetic R2 error'), { $metadata: { httpStatusCode } });
  return {
    state,
    ledgers: (): BudgetLedger[] =>
      (JSON.parse(state.bytes!.toString()) as Journal).incidents.map(({ ledger }) => ledger),
    runner: (): GeneratedRepairJournalStore =>
      privateR2Store({
        bucket: 'synthetic',
        client: {
          async send({
            constructor,
            input,
          }: {
            constructor: { name: string };
            input: { Key: string; IfMatch?: string; Body: Buffer };
          }) {
            assert.equal(input.Key, expectedKey);
            if (constructor.name === 'GetObjectCommand') {
              const snapshot = state.bytes;
              state.reads++;
              await state.beforeRead?.();
              if (snapshot === null) throw error(404);
              return {
                ETag: tag(snapshot),
                ContentLength: snapshot.length,
                Body: Readable.from([snapshot]),
              };
            }
            assert.equal(constructor.name, 'PutObjectCommand');
            assert(input.IfMatch);
            if (state.bytes === null || input.IfMatch !== tag(state.bytes)) {
              state.conflicts++;
              throw error(412);
            }
            const journal = JSON.parse(input.Body.toString()) as Journal;
            state.beforeWrite?.(journal);
            state.bytes = Buffer.from(input.Body);
            state.writes++;
            state.afterWrite?.(journal);
            return { ETag: tag(state.bytes) };
          },
        },
      }),
  };
}

export function fakeRepairTransport(
  options: {
    expectedKey?: string;
    parser?: string;
    cost?: number | null;
    account?: number | null;
    accountUsage?: number;
    keyRemaining?: number | null;
    keyReset?: string;
    managementKey?: boolean;
    provider?: string;
    responseModel?: string;
    complete?: () => Response;
    onCompletion?: (body: Record<string, unknown>) => Promise<void> | void;
  } = {},
) {
  const calls: string[] = [];
  const fetcher: Fetcher = async (input) => {
    assert(input instanceof Request);
    const url = new URL(input.url);
    assert.equal(url.origin, 'https://openrouter.ai');
    assert.equal(
      input.headers.get('authorization'),
      `Bearer ${options.expectedKey ?? 'dummy-generated-repair-simulation'}`,
    );
    calls.push(url.pathname);
    switch (url.pathname) {
      case '/api/v1/credits':
        assert.equal(input.method, 'GET');
        return options.account === null
          ? Response.json(
              { error: { code: 403, message: 'fixture access denied' } },
              { status: 403 },
            )
          : Response.json({
              data: {
                total_credits: options.account ?? 200,
                total_usage: options.accountUsage ?? 0,
              },
            });
      case '/api/v1/key':
        assert.equal(input.method, 'GET');
        return Response.json({
          data: {
            allowed_data_regions: ['global'],
            byok_usage: 0,
            byok_usage_daily: 0,
            byok_usage_monthly: 0,
            byok_usage_weekly: 0,
            creator_user_id: null,
            free_model_daily_requests: { limit: 0, remaining: 0, used: 0 },
            include_byok_in_limit: true,
            is_free_tier: false,
            is_management_key: options.managementKey ?? false,
            is_provisioning_key: false,
            label: 'synthetic-repair',
            limit: options.keyRemaining === null ? null : 200,
            limit_remaining: options.keyRemaining === null ? null : (options.keyRemaining ?? 200),
            limit_reset: options.keyReset ?? null,
            organization_id: null,
            rate_limit: { interval: '', note: '', requests: -1 },
            usage: 0,
            usage_daily: 0,
            usage_monthly: 0,
            usage_weekly: 0,
            workspace_id: null,
          },
        });
      case '/api/v1/chat/completions': {
        assert.equal(input.method, 'POST');
        const body = (await input.json()) as Record<string, unknown>;
        assert.equal(body.model, model);
        assert.deepEqual(body.provider, {
          only: ['Anthropic'],
          order: ['Anthropic'],
          allow_fallbacks: false,
          require_parameters: true,
        });
        await options.onCompletion?.(body);
        if (options.complete) return options.complete();
        return Response.json({
          id: 'gen-synthetic-repair',
          model: options.responseModel ?? model,
          provider: options.provider ?? 'Anthropic',
          object: 'chat.completion',
          created: 1,
          system_fingerprint: null,
          choices: [
            {
              index: 0,
              finish_reason: 'stop',
              message: {
                role: 'assistant',
                content: JSON.stringify({
                  schemaVersion: 1,
                  language: 'javascript-module',
                  code: options.parser ?? 'export function transition() {}',
                }),
              },
            },
          ],
          usage: {
            prompt_tokens: 5,
            completion_tokens: 9,
            total_tokens: 14,
            ...(options.cost === null ? {} : { cost: options.cost ?? 0.25 }),
          },
        });
      }
      default:
        throw new Error('Unexpected synthetic SDK endpoint');
    }
  };
  return { calls, fetcher };
}
