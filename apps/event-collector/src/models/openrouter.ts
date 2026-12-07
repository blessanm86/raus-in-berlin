import { createHash } from 'node:crypto';
import { OpenRouter } from '@openrouter/sdk';
import { chatRequestToJSON } from '@openrouter/sdk/models/chatrequest.js';
import type { ChatRequest } from '@openrouter/sdk/models/chatrequest.js';
import { HTTPClient } from '@openrouter/sdk/lib/http.js';
import type { Fetcher } from '@openrouter/sdk/lib/http.js';
import { z } from 'zod';
import { stableJson } from '../storage/master.js';
import type { CollectionSignals, EndModelCall } from '../observability/signals.js';

export const ModelSettingsSchema = z.strictObject({
  model: z.string().min(1),
  allowedProviders: z.array(z.string().min(1)).min(1),
  reasoningEffort: z.enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']),
  temperature: z.number().min(0).max(2).optional(),
  maxOutputTokens: z.number().int().positive(),
  outputTokenParameter: z.enum(['max_completion_tokens', 'max_tokens']).optional(),
  timeoutMs: z.number().int().positive().max(300_000),
  maxPromptBytes: z.number().int().positive(),
  maxResponseBytes: z.number().int().positive(),
});
export type ModelSettings = z.infer<typeof ModelSettingsSchema>;
export interface AttemptIdentity {
  attemptId: string;
  workId: string;
  requestBodyBytes: number;
  operation:
    | 'classification'
    | 'parser-generation'
    | 'parser-repair'
    | 'venue-development'
    | 'legacy-repair';
  promptVersion: string;
  promptHash: string;
  schemaHash: string | null;
  settingsHash: string;
  settings: Readonly<ModelSettings>;
}
export interface AttemptMetadata {
  generationId: string | null;
  responseModel: string | null;
  actualProvider: string | null;
  usage: Record<string, unknown> | null;
  costUsd: number | null;
  routingMetadata: unknown;
  statusCode: number | null;
  retryAfter: string | null;
}
export interface AttemptResult<T> {
  identity: AttemptIdentity;
  reservationId: string;
  ok: boolean;
  value: T | null;
  text: string | null;
  error:
    | 'cancelled'
    | 'timeout'
    | 'rate-limit'
    | 'http'
    | 'transport'
    | 'invalid-json'
    | 'invalid-output'
    | 'sdk-response'
    | 'response-limit'
    | 'authorization-expired'
    | null;
  charge: 'known' | 'unknown' | 'not-dispatched';
  metadata: AttemptMetadata;
  settlementRecorded: boolean;
  observerFailed: boolean;
  responseEvidenceRecorded?: boolean;
}
/** Durable reservation/settlement seam: use createDurableAttemptGate; no permissive default. */
export interface AttemptGate {
  authorize(
    identity: AttemptIdentity,
  ): Promise<{ reservationId: string; dispatchNotAfter?: string }>;
  settle(result: AttemptResult<unknown>): Promise<void>;
}
export interface AttemptRequest<T> {
  attemptId: string;
  workId?: string;
  operation: AttemptIdentity['operation'];
  promptVersion: string;
  system: string;
  input: string;
  settings: ModelSettings;
  output:
    { kind: 'json'; name: string; schema: z.ZodType<T> } | { kind: 'text'; schema: z.ZodType<T> };
  signal?: AbortSignal;
}
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const object = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
function metadataFrom(body: unknown, metadata: AttemptMetadata) {
  const envelope = object(body);
  if (!envelope) return;
  const usage = object(envelope.usage);
  metadata.generationId = typeof envelope.id === 'string' ? envelope.id : null;
  metadata.responseModel = typeof envelope.model === 'string' ? envelope.model : null;
  metadata.actualProvider = typeof envelope.provider === 'string' ? envelope.provider : null;
  metadata.routingMetadata = envelope.openrouter_metadata ?? null;
  metadata.usage = usage;
  const cost = usage?.cost;
  metadata.costUsd = typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : null;
}
function freezeTree<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freezeTree(child);
    Object.freeze(value);
  }
  return value;
}
async function boundedHook<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new Error('Callback deadline exceeded; durable reservation state may be unresolved'),
        ),
      timeoutMs,
    );
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
class ResponseLimit extends Error {}
async function boundedBody(
  response: Response,
  maximum: number,
  signal: AbortSignal,
): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      length += value.byteLength;
      if (length > maximum) throw new ResponseLimit();
      chunks.push(value);
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  } finally {
    await reader.cancel().catch(() => {});
  }
}
/** Single physical attempt through the real SDK; retry/concurrency budgets belong above it. */
export function createOpenRouterAdapter(options: {
  apiKey: string;
  gate: AttemptGate;
  fetcher?: Fetcher;
  maxConcurrent: number;
  captureResponse?: (body: string, status: number) => void | Promise<void>;
  observerTimeoutMs?: number;
  gateTimeoutMs?: number;
  observer?: (result: AttemptResult<unknown>) => void | Promise<void>;
  signals?: CollectionSignals | undefined;
  incidentId?: string | undefined;
}) {
  if (!options.apiKey.trim()) throw new Error('An explicit API key is required');
  if (!Number.isSafeInteger(options.maxConcurrent) || options.maxConcurrent < 1)
    throw new Error('Invalid model concurrency bound');
  const observerTimeoutMs = options.observerTimeoutMs ?? 250;
  const gateTimeoutMs = options.gateTimeoutMs ?? 1000;
  if (
    ![observerTimeoutMs, gateTimeoutMs].every(
      (n) => Number.isSafeInteger(n) && n > 0 && n <= 300_000,
    )
  )
    throw new Error('Invalid callback deadline');
  let active = 0;
  return {
    async attempt<T>(request: AttemptRequest<T>): Promise<AttemptResult<T>> {
      if (active >= options.maxConcurrent)
        throw new Error('Model adapter concurrency bound reached');
      request = {
        ...request,
        output: { ...request.output, schema: request.output.schema.clone() },
      };
      const settings = ModelSettingsSchema.parse(structuredClone(request.settings));
      Object.freeze(settings.allowedProviders);
      Object.freeze(settings);
      if (!request.attemptId || !request.promptVersion)
        throw new Error('Attempt ID and prompt version are required');
      if (
        Buffer.byteLength(request.system) + Buffer.byteLength(request.input) >
        settings.maxPromptBytes
      )
        throw new Error('Model prompt exceeds byte limit');
      const jsonSchema =
        request.output.kind === 'json' ? z.toJSONSchema(request.output.schema) : null;
      if (request.output.kind === 'json' && !/^[A-Za-z0-9_-]{1,64}$/.test(request.output.name))
        throw new Error('Invalid structured output name');
      const chatRequest: ChatRequest = {
        model: settings.model,
        stream: false,
        messages: [
          { role: 'system', content: request.system },
          { role: 'user', content: request.input },
        ],
        provider: {
          only: [...settings.allowedProviders],
          order: [...settings.allowedProviders],
          allowFallbacks: false,
          requireParameters: true,
        },
        reasoning: { effort: settings.reasoningEffort },
        ...(settings.temperature === undefined ? {} : { temperature: settings.temperature }),
        ...(settings.outputTokenParameter === 'max_tokens'
          ? { maxTokens: settings.maxOutputTokens }
          : { maxCompletionTokens: settings.maxOutputTokens }),
        responseFormat:
          request.output.kind === 'json'
            ? {
                type: 'json_schema',
                jsonSchema: { name: request.output.name, strict: true, schema: jsonSchema! },
              }
            : { type: 'text' },
      };
      const identity: AttemptIdentity = Object.freeze({
        attemptId: request.attemptId,
        workId: request.workId ?? request.attemptId,
        requestBodyBytes: Buffer.byteLength(chatRequestToJSON(chatRequest)),
        operation: request.operation,
        promptVersion: request.promptVersion,
        promptHash: hash(stableJson([request.system, request.input])),
        schemaHash: jsonSchema === null ? null : hash(stableJson(jsonSchema)),
        settingsHash: hash(stableJson(settings)),
        settings,
      });
      active++;
      let dispatched = false;
      let timedOut = false;
      let responseTooLarge = false;
      let authorizationExpired = false;
      const metadata: AttemptMetadata = {
        generationId: null,
        responseModel: null,
        actualProvider: null,
        usage: null,
        costUsd: null,
        routingMetadata: null,
        statusCode: null,
        retryAfter: null,
      };
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      let endModelCall: EndModelCall | undefined;
      const cancel = () => controller.abort();
      let receipt: { reservationId: string; dispatchNotAfter?: string };
      try {
        receipt = await boundedHook(options.gate.authorize(identity), gateTimeoutMs);
        if (!receipt.reservationId) throw new Error('Reservation gate did not authorize dispatch');
      } catch (e) {
        active--;
        throw e;
      }
      const result: AttemptResult<T> = {
        identity,
        reservationId: receipt.reservationId,
        ok: false,
        value: null,
        text: null,
        error: null,
        charge: 'not-dispatched',
        metadata,
        settlementRecorded: false,
        observerFailed: false,
      };
      try {
        if (request.signal?.aborted) controller.abort();
        request.signal?.addEventListener('abort', cancel, { once: true });
        timer = setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, settings.timeoutMs);
        const fetcher: Fetcher = async (input, init) => {
          controller.signal.throwIfAborted();
          if (
            receipt.dispatchNotAfter !== undefined &&
            (!Number.isFinite(Date.parse(receipt.dispatchNotAfter)) ||
              Date.now() >= Date.parse(receipt.dispatchNotAfter))
          ) {
            authorizationExpired = true;
            throw new Error('Reservation pricing review expired before dispatch');
          }
          if (dispatched) throw new Error('SDK attempted a second physical dispatch');
          const target = input instanceof Request ? input.url : String(input);
          if (target !== 'https://openrouter.ai/api/v1/chat/completions') {
            throw new Error('Unexpected model transport endpoint');
          }
          dispatched = true;
          try {
            endModelCall = options.signals?.startOpenRouterCall?.({
              requestModel: settings.model,
              incidentId: options.incidentId,
              attemptId: identity.attemptId,
            });
          } catch {
            /* Telemetry cannot prevent a reserved dispatch. */
          }
          const response = await (options.fetcher ?? globalThis.fetch)(input, {
            ...init,
            redirect: 'error',
          });
          controller.signal.throwIfAborted();
          metadata.statusCode = response.status;
          metadata.retryAfter = response.headers.get('retry-after');
          let text;
          try {
            text = await boundedBody(response, settings.maxResponseBytes, controller.signal);
          } catch (e) {
            responseTooLarge = e instanceof ResponseLimit;
            throw e;
          }
          try {
            metadataFrom(JSON.parse(text), metadata);
          } catch {
            /* SDK reports malformed envelopes. */
          }
          if (options.captureResponse) {
            result.responseEvidenceRecorded = false;
            await boundedHook(
              Promise.resolve(options.captureResponse(text, response.status)),
              observerTimeoutMs,
            );
            result.responseEvidenceRecorded = true;
          }
          return new Response(text, {
            status: response.status,
            statusText: response.statusText,
            headers: response.headers,
          });
        };
        const sdk = new OpenRouter({
          apiKey: options.apiKey,
          serverURL: 'https://openrouter.ai/api/v1',
          retryConfig: { strategy: 'none' },
          timeoutMs: settings.timeoutMs,
          httpClient: new HTTPClient({ fetcher }),
        });
        const call = sdk.chat.send(
          { xOpenRouterMetadata: 'enabled', chatRequest },
          {
            retries: { strategy: 'none' },
            timeoutMs: settings.timeoutMs,
            signal: controller.signal,
          },
        );
        let abortListener: (() => void) | undefined;
        const aborted = new Promise<never>((_, reject) => {
          abortListener = () => reject(new Error('Attempt aborted'));
          if (controller.signal.aborted) abortListener();
          else controller.signal.addEventListener('abort', abortListener, { once: true });
        });
        let response;
        try {
          response = await Promise.race([call, aborted]);
        } finally {
          if (abortListener) controller.signal.removeEventListener('abort', abortListener);
        }
        if (!('choices' in response)) {
          result.error = 'sdk-response';
        } else {
          const choice = response.choices[0];
          const text = choice?.message.content;
          if (typeof text !== 'string' || choice?.finishReason !== 'stop')
            result.error = 'invalid-output';
          else {
            result.text = text;
            let value: unknown = text;
            if (request.output.kind === 'json') {
              try {
                value = JSON.parse(text);
              } catch {
                result.error = 'invalid-json';
              }
            }
            if (result.error === null) {
              const parsed = request.output.schema.safeParse(value);
              if (!parsed.success) result.error = 'invalid-output';
              else {
                result.value = parsed.data;
                result.ok = true;
              }
            }
          }
        }
      } catch (e) {
        result.error = authorizationExpired
          ? 'authorization-expired'
          : timedOut
            ? 'timeout'
            : controller.signal.aborted
              ? 'cancelled'
              : responseTooLarge
                ? 'response-limit'
                : metadata.statusCode === 429
                  ? 'rate-limit'
                  : metadata.statusCode !== null && metadata.statusCode >= 400
                    ? 'http'
                    : metadata.statusCode !== null
                      ? 'sdk-response'
                      : 'transport';
      } finally {
        if (timer) clearTimeout(timer);
        request.signal?.removeEventListener('abort', cancel);
        try {
          endModelCall?.({
            ok: result.ok,
            responseModel: metadata.responseModel,
            inputTokens: metadata.usage?.prompt_tokens,
            outputTokens: metadata.usage?.completion_tokens,
            costUsd: metadata.costUsd,
          });
        } catch {
          /* Telemetry cannot interfere with accounting. */
        }
        result.metadata = freezeTree(structuredClone(metadata));
        result.charge =
          result.metadata.costUsd !== null ? 'known' : dispatched ? 'unknown' : 'not-dispatched';
        // SDK error messages can contain request headers; expose normalized codes only.
        try {
          await boundedHook(options.gate.settle(structuredClone(result)), gateTimeoutMs);
          result.settlementRecorded = true;
        } catch {
          /* Caller must persist/reconcile this unresolved attempt. */
        }
        try {
          await boundedHook(
            Promise.resolve(options.observer?.(structuredClone(result))),
            observerTimeoutMs,
          );
        } catch {
          result.observerFailed = true;
        }
        active--;
      }
      return result;
    },
  };
}
