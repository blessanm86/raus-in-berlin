import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { Fetcher } from '@openrouter/sdk/lib/http.js';
import { createOpenRouterAdapter } from '../src/models/openrouter.js';
import type { AttemptGate, AttemptRequest, ModelSettings } from '../src/models/openrouter.js';
const settings: ModelSettings = {
  model: 'anthropic/claude-sonnet-5.5',
  allowedProviders: ['Anthropic'],
  reasoningEffort: 'medium',
  temperature: 0,
  maxOutputTokens: 256,
  timeoutMs: 1000,
  maxPromptBytes: 4096,
  maxResponseBytes: 4096,
};
const schema = z
  .strictObject({ tag: z.enum(['concert', 'unknown']), evidence: z.string().min(1) })
  .refine((v) => v.evidence === 'published concert', 'Evidence must occur in source');
const request = (): AttemptRequest<z.infer<typeof schema>> => ({
  attemptId: 'attempt:fixture',
  operation: 'classification',
  promptVersion: 'test-v1',
  system: 'Classify explicit labels.',
  input: 'published concert',
  settings: structuredClone(settings),
  output: { kind: 'json', name: 'classification', schema },
});
const wire = (content = '{"tag":"concert","evidence":"published concert"}') => ({
  id: 'gen-fixture',
  model: settings.model,
  provider: 'Anthropic',
  object: 'chat.completion',
  created: 1,
  system_fingerprint: null,
  choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
  usage: {
    prompt_tokens: 12,
    completion_tokens: 7,
    total_tokens: 19,
    cost: 0.025,
    completion_tokens_details: { reasoning_tokens: 2 },
    cost_details: {
      upstream_inference_cost: 0.02,
      upstream_inference_prompt_cost: 0.01,
      upstream_inference_completions_cost: 0.01,
    },
  },
});
const response = (content?: string) => Response.json(wire(content));
function gate(): AttemptGate & {
  authorize: ReturnType<typeof vi.fn>;
  settle: ReturnType<typeof vi.fn>;
} {
  return {
    authorize: vi.fn(async () => ({ reservationId: 'reservation:fixture' })),
    settle: vi.fn(async () => {}),
  };
}
function adapter(
  fetcher: ReturnType<typeof vi.fn<Fetcher>> = vi.fn<Fetcher>(async () => response()),
  reservation = gate(),
) {
  return {
    model: createOpenRouterAdapter({
      apiKey: 'dummy-offline-key',
      fetcher,
      gate: reservation,
      maxConcurrent: 1,
    }),
    fetcher,
    reservation,
  };
}
describe('official pinned OpenRouter SDK using fake HTTP only', () => {
  it('serializes exact routing/reasoning/JSON schema settings and validates returned structured data', async () => {
    const { model, fetcher, reservation } = adapter();
    const result = await model.attempt(request());
    expect(result.ok).toBe(true);
    expect(result.value).toEqual({ tag: 'concert', evidence: 'published concert' });
    expect(result.charge).toBe('known');
    expect(result.metadata).toMatchObject({
      generationId: 'gen-fixture',
      responseModel: settings.model,
      actualProvider: 'Anthropic',
      costUsd: 0.025,
      statusCode: 200,
      usage: { prompt_tokens: 12, completion_tokens: 7, total_tokens: 19 },
    });
    expect(result.settlementRecorded).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const outgoing = fetcher.mock.calls[0]![0] as unknown as Request;
    expect(outgoing.url).toBe('https://openrouter.ai/api/v1/chat/completions');
    const body = (await outgoing.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      model: settings.model,
      stream: false,
      max_completion_tokens: 256,
      temperature: 0,
      reasoning: { effort: 'medium' },
      provider: {
        only: ['Anthropic'],
        order: ['Anthropic'],
        allow_fallbacks: false,
        require_parameters: true,
      },
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: 'classification',
          strict: true,
          schema: { type: 'object', additionalProperties: false },
        },
      },
    });
    expect(body.messages).toEqual([
      { role: 'system', content: 'Classify explicit labels.' },
      { role: 'user', content: 'published concert' },
    ]);
    expect(reservation.authorize).toHaveBeenCalledTimes(1);
    expect(reservation.settle).toHaveBeenCalledWith(
      expect.objectContaining({
        charge: 'known',
        metadata: expect.objectContaining({ costUsd: 0.025 }),
      }),
    );
  });
  it.each([
    ['not JSON', 'invalid-json'],
    ['{"tag":"made-up","evidence":"published concert"}', 'invalid-output'],
    ['{"tag":"concert","evidence":"invented evidence"}', 'invalid-output'],
  ])('retains billed metadata when output fails: %s', async (content, error) => {
    const { model } = adapter(vi.fn(async () => response(content)));
    const result = await model.attempt(request());
    expect(result.ok).toBe(false);
    expect(result.error).toBe(error);
    expect(result.charge).toBe('known');
    expect(result.metadata.costUsd).toBe(0.025);
    expect(result.metadata.generationId).toBe('gen-fixture');
  });
  it('retains billing metadata even when the SDK rejects the response envelope', async () => {
    const body = { ...wire(), choices: 'invalid-sdk-envelope' };
    const { model } = adapter(vi.fn(async () => Response.json(body)));
    const result = await model.attempt(request());
    expect(result.ok).toBe(false);
    expect(result.error).toBe('sdk-response');
    expect(result.metadata.generationId).toBe('gen-fixture');
    expect(result.charge).toBe('known');
  });
  it('supports bounded parser artifact text without executing it', async () => {
    const { model } = adapter(
      vi.fn(async () => response('export function parse() { return []; }')),
    );
    const result = await model.attempt({
      ...request(),
      operation: 'parser-generation',
      output: { kind: 'text', schema: z.string().startsWith('export function') },
    });
    expect(result.ok).toBe(true);
    expect(result.value).toContain('export function');
    expect(result.identity.schemaHash).toBeNull();
  });
  it.each([429, 500, 503])(
    'never retries SDK HTTP status %i and retains unknown charge',
    async (status) => {
      const { model, fetcher } = adapter(
        vi.fn(async () =>
          Response.json(
            { error: { code: status, message: 'mock failure' } },
            { status, headers: { 'retry-after': '12' } },
          ),
        ),
      );
      const result = await model.attempt(request());
      expect(result.error).toBe(status === 429 ? 'rate-limit' : 'http');
      expect(result.charge).toBe('unknown');
      expect(result.metadata.retryAfter).toBe('12');
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );
  it('never retries a connection failure or marks a lost response free', async () => {
    const { model, fetcher } = adapter(
      vi.fn(async () => {
        throw new TypeError('fetch failed');
      }),
    );
    const result = await model.attempt(request());
    expect(result.error).toBe('transport');
    expect(result.charge).toBe('unknown');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('bounds a hung transport attempt and preserves its unknown reservation charge', async () => {
    const { model, fetcher } = adapter(vi.fn(() => new Promise<Response>(() => {})));
    const input = request();
    input.settings.timeoutMs = 15;
    const result = await model.attempt(input);
    expect(result.error).toBe('timeout');
    expect(result.charge).toBe('unknown');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('handles cancellation before dispatch without a physical request', async () => {
    const { model, fetcher } = adapter();
    const controller = new AbortController();
    controller.abort();
    const result = await model.attempt({ ...request(), signal: controller.signal });
    expect(result.error).toBe('cancelled');
    expect(result.charge).toBe('not-dispatched');
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('handles cancellation after dispatch as an unknown charge', async () => {
    const { model, fetcher } = adapter(vi.fn(() => new Promise<Response>(() => {})));
    const controller = new AbortController();
    const promise = model.attempt({ ...request(), signal: controller.signal });
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    controller.abort();
    expect(await promise).toMatchObject({ error: 'cancelled', charge: 'unknown' });
  });
  it('requires authorization before dispatch and refuses concurrency overflow', async () => {
    let unblock: (() => void) | undefined;
    const reservation = gate();
    reservation.authorize.mockImplementation(
      () =>
        new Promise((resolve) => {
          unblock = () => resolve({ reservationId: 'reservation:held' });
        }),
    );
    const { model, fetcher } = adapter(
      vi.fn(async () => response()),
      reservation,
    );
    const first = model.attempt(request());
    expect(fetcher).not.toHaveBeenCalled();
    await expect(model.attempt(request())).rejects.toThrow(/concurrency/);
    unblock!();
    expect((await first).ok).toBe(true);
  });
  it('does not dispatch when reservation is denied and recovers the concurrency slot', async () => {
    const reservation = gate();
    reservation.authorize.mockRejectedValueOnce(new Error('No budget'));
    const { model, fetcher } = adapter(
      vi.fn(async () => response()),
      reservation,
    );
    await expect(model.attempt(request())).rejects.toThrow(/No budget/);
    expect(fetcher).not.toHaveBeenCalled();
    expect((await model.attempt(request())).ok).toBe(true);
  });
  it('retains results on settlement failure and isolates observer errors', async () => {
    const reservation = gate();
    reservation.settle.mockRejectedValue(new Error('disk failure'));
    const observer = vi.fn(() => {
      throw new Error('trace offline');
    });
    const model = createOpenRouterAdapter({
      apiKey: 'dummy-offline-key',
      fetcher: vi.fn(async () => response()),
      gate: reservation,
      maxConcurrent: 1,
      observer,
    });
    const result = await model.attempt(request());
    expect(result.ok).toBe(true);
    expect(result.metadata.costUsd).toBe(0.025);
    expect(result.settlementRecorded).toBe(false);
    expect(result.observerFailed).toBe(true);
  });
  it('rejects prompt/response byte overflows', async () => {
    const { model, fetcher } = adapter();
    const input = request();
    input.settings.maxPromptBytes = 1;
    await expect(model.attempt(input)).rejects.toThrow(/prompt/);
    expect(fetcher).not.toHaveBeenCalled();
    input.settings.maxPromptBytes = 4096;
    input.settings.maxResponseBytes = 1;
    expect(await model.attempt(input)).toMatchObject({
      error: 'response-limit',
      charge: 'unknown',
    });
  });
  it('freezes settings and prompts for an authorized physical attempt despite caller mutation', async () => {
    const input = request();
    const reservation = gate();
    reservation.authorize.mockImplementation(async () => {
      input.system = 'mutated';
      input.input = 'mutated';
      input.settings.model = 'other/model';
      input.settings.allowedProviders.push('Other');
      return { reservationId: 'reservation:frozen' };
    });
    const { model, fetcher } = adapter(
      vi.fn(async () => response()),
      reservation,
    );
    const result = await model.attempt(input);
    expect(result.identity.settings.model).toBe(settings.model);
    const outgoing = fetcher.mock.calls[0]![0] as unknown as Request;
    expect(await outgoing.json()).toMatchObject({
      model: settings.model,
      messages: [
        { role: 'system', content: 'Classify explicit labels.' },
        { role: 'user', content: 'published concert' },
      ],
    });
  });
});
it.each([0, null])(
  'distinguishes a reported zero cost from missing/unknown cost: %s',
  async (cost) => {
    const body = wire();
    body.usage.cost = cost as unknown as number;
    const { model } = adapter(vi.fn(async () => Response.json(body)));
    const result = await model.attempt(request());
    expect(result.ok).toBe(true);
    expect(result.charge).toBe(cost === 0 ? 'known' : 'unknown');
    expect(result.metadata.costUsd).toBe(cost);
  },
);
it('rejects truncated output while keeping billing and generation identifiers', async () => {
  const body = wire();
  body.choices[0]!.finish_reason = 'length';
  const { model } = adapter(vi.fn(async () => Response.json(body)));
  expect(await model.attempt(request())).toMatchObject({
    ok: false,
    error: 'invalid-output',
    charge: 'known',
    metadata: { costUsd: 0.025, generationId: 'gen-fixture' },
  });
});
it('records invalid envelope JSON conservatively without retrying', async () => {
  const { model, fetcher } = adapter(
    vi.fn(async () => new Response('{bad', { headers: { 'content-type': 'application/json' } })),
  );
  expect(await model.attempt(request())).toMatchObject({
    ok: false,
    error: 'sdk-response',
    charge: 'unknown',
    metadata: { costUsd: null, generationId: null },
  });
  expect(fetcher).toHaveBeenCalledTimes(1);
});
it('does not mutate a timed-out receipt when a noncooperative transport later resolves', async () => {
  let resolveFetch: ((value: Response) => void) | undefined;
  const { model, reservation } = adapter(
    vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    ),
  );
  const input = request();
  input.settings.timeoutMs = 15;
  const result = await model.attempt(input);
  const captured = structuredClone(result);
  const settled = structuredClone(reservation.settle.mock.calls[0]![0]);
  resolveFetch!(response());
  await new Promise<void>((resolve) => setTimeout(resolve, 5));
  expect(result).toEqual(captured);
  expect(reservation.settle.mock.calls[0]![0]).toEqual(settled);
  expect(Object.isFrozen(result.metadata)).toBe(true);
  expect(reservation.settle).toHaveBeenCalledTimes(1);
});
it('bounds hung observers and releases concurrency without altering settlement', async () => {
  const reservation = gate();
  const model = createOpenRouterAdapter({
    apiKey: 'dummy-offline-key',
    fetcher: vi.fn(async () => response()),
    gate: reservation,
    maxConcurrent: 1,
    observerTimeoutMs: 10,
    observer: () => new Promise<void>(() => {}),
  });
  const first = await model.attempt(request());
  expect(first).toMatchObject({ ok: true, settlementRecorded: true, observerFailed: true });
  expect((await model.attempt(request())).ok).toBe(true);
  expect(reservation.settle).toHaveBeenCalledTimes(2);
});
it('bounds an unresolved settlement without treating its durable reservation as free', async () => {
  const reservation = gate();
  reservation.settle.mockImplementation(() => new Promise<void>(() => {}));
  const model = createOpenRouterAdapter({
    apiKey: 'dummy-offline-key',
    fetcher: vi.fn(async () => response()),
    gate: reservation,
    maxConcurrent: 1,
    gateTimeoutMs: 10,
  });
  const result = await model.attempt(request());
  expect(result).toMatchObject({
    ok: true,
    settlementRecorded: false,
    charge: 'known',
    reservationId: 'reservation:fixture',
  });
  expect(result.metadata.costUsd).toBe(0.025);
});
it('a timed-out authorization never dispatches even if the durable reservation later completes', async () => {
  let authorize: ((value: { reservationId: string }) => void) | undefined;
  const reservation = gate();
  reservation.authorize.mockImplementation(
    () =>
      new Promise((resolve) => {
        authorize = resolve;
      }),
  );
  const fetcher = vi.fn(async () => response());
  const model = createOpenRouterAdapter({
    apiKey: 'dummy-offline-key',
    fetcher,
    gate: reservation,
    maxConcurrent: 1,
    gateTimeoutMs: 10,
  });
  await expect(model.attempt(request())).rejects.toThrow(
    /durable reservation state may be unresolved/,
  );
  authorize!({ reservationId: 'reservation:late' });
  await Promise.resolve();
  expect(fetcher).not.toHaveBeenCalled();
  expect(reservation.settle).not.toHaveBeenCalled();
});
