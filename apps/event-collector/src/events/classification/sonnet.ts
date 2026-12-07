import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  ClassificationSchema,
  EventTypeSchema,
  MusicGenreSchema,
  InstantSchema,
  NonEmptyTextSchema,
  EVENT_TYPES,
  MUSIC_GENRES,
} from '@raus-in-berlin/events';
import type { Classification } from '@raus-in-berlin/events';
import { createOpenRouterAdapter, ModelSettingsSchema } from '../../models/openrouter.js';
import type { AttemptGate, AttemptResult, ModelSettings } from '../../models/openrouter.js';
import type { Fetcher } from '@openrouter/sdk/lib/http.js';
import { attemptWithRetries, BudgetDenied } from '../../models/budget.js';
import type { RetryOptions } from '../../models/budget.js';
import { stableJson } from '../../storage/master.js';
import {
  applyExplicitLabelRules,
  RULES_DIGEST,
  INPUT_VERSION,
  classificationEventTypeUnionValid,
  classificationGroundingCorpus,
  classificationSemanticSettings,
  eligibleClassificationLabels,
  normalizeClassificationText,
  planClassification,
  prepareClassificationInput,
  validatedClassificationHit,
} from './cache.js';
import type { ClassificationContext, ClassificationHead, ClassificationInput } from './cache.js';
import { SONNET_PROMPT_VERSION, SONNET_SYSTEM_PROMPT } from './prompts/sonnet-tags-v1.js';
export const SONNET_MODEL = 'anthropic/claude-sonnet-5.5';
export const SONNET_PROVIDER = 'Anthropic';
const heads: ClassificationHead[] = ['eventTypes', 'musicGenres'];
const head = z.enum(heads);
const excerpt = NonEmptyTextSchema;
export const SimplifiedClassificationSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    eventTypes: z.array(z.strictObject({ id: EventTypeSchema, evidence: z.array(excerpt).min(1) })),
    musicGenres: z.array(
      z.strictObject({ id: MusicGenreSchema, evidence: z.array(excerpt).min(1) }),
    ),
    abstainedHeads: z.array(head),
  })
  .superRefine((v, ctx) => {
    for (const h of heads) {
      if (new Set(v[h].map((t) => t.id)).size !== v[h].length)
        ctx.addIssue({ code: 'custom', message: `Duplicate ${h} tags` });
      if (v.abstainedHeads.includes(h) && v[h].length > 0)
        ctx.addIssue({ code: 'custom', message: 'Cannot emit tags and abstain for the same head' });
      for (const tag of v[h])
        if (new Set(tag.evidence).size !== tag.evidence.length)
          ctx.addIssue({ code: 'custom', message: 'Duplicate evidence excerpt' });
    }
    if (new Set(v.abstainedHeads).size !== v.abstainedHeads.length)
      ctx.addIssue({ code: 'custom', message: 'Duplicate abstention head' });
    if (v.eventTypes.length > 1 && v.eventTypes.some((t) => t.id === 'other'))
      ctx.addIssue({ code: 'custom', message: 'Other is an exclusive fallback' });
  });
export type SimplifiedClassification = z.infer<typeof SimplifiedClassificationSchema>;
const digest = (v: unknown) => createHash('sha256').update(stableJson(v)).digest('hex');
export const SONNET_CONTRACT_DIGEST = digest({
  rulesDigest: RULES_DIGEST,
  inputVersion: INPUT_VERSION,
  prompt: SONNET_SYSTEM_PROMPT,
  version: SONNET_PROMPT_VERSION,
  schema: z.toJSONSchema(SimplifiedClassificationSchema),
  grounding: 'single-normalized-title-description-reviewed-label-v1',
  headPolicy: 'requested-only-tags-or-explicit-abstention-and-exclusive-known-rule-union-v2',
});
export const SONNET_CLASSIFICATION_VERSION = `${SONNET_PROMPT_VERSION}:${SONNET_CONTRACT_DIGEST}`;
const evidenceReview = z.strictObject({
  reviewer: NonEmptyTextSchema,
  reviewedAt: InstantSchema,
  evidenceRef: NonEmptyTextSchema,
});
/** Caller-supplied review evidence. No production acceptance artifact is shipped or inferred here. */
export const ClassificationAcceptanceSchema = z.strictObject({
  schemaVersion: z.literal(1),
  contractDigest: z.literal(SONNET_CONTRACT_DIGEST),
  promptVersion: z.literal(SONNET_CLASSIFICATION_VERSION),
  model: z.literal(SONNET_MODEL),
  provider: z.literal(SONNET_PROVIDER),
  reasoningEffort: z.literal('medium'),
  semanticSettingsHash: z.string().regex(/^[a-f0-9]{64}$/),
  humanReview: evidenceReview,
  paidCanary: evidenceReview,
});
export function classificationAcceptanceSettingsHash(settings: ModelSettings) {
  return digest(classificationSemanticSettings(ModelSettingsSchema.parse(settings)));
}
export function classificationResponseSchema(
  input: ClassificationInput,
  context: ClassificationContext,
  requested: ClassificationHead[],
) {
  const prepared = prepareClassificationInput(input, context);
  const corpus = classificationGroundingCorpus(prepared.normalized);
  const rules = applyExplicitLabelRules(input);
  return SimplifiedClassificationSchema.superRefine((v, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
    if (!classificationEventTypeUnionValid(rules.ruleTags.eventTypes, v.eventTypes))
      fail(
        'Other conflicts with a specific supported rule/model event type; abstain instead of overriding rules',
      );
    for (const h of heads) {
      const tags = v[h];
      const abstained = v.abstainedHeads.includes(h);
      if (!requested.includes(h) && (tags.length > 0 || abstained))
        fail('Response attempts to replace an unrequested rule head');
      if (requested.includes(h) && tags.length === 0 && !abstained)
        fail('Requested head needs supported tags or explicit abstention');
      for (const tag of tags)
        for (const evidence of tag.evidence) {
          if (
            normalizeClassificationText(evidence) !== evidence ||
            !corpus.some((text) => text.includes(evidence))
          )
            fail('Evidence is not a literal excerpt of one eligible normalized input value');
        }
    }
  });
}
export function buildClassificationPrompt(
  input: ClassificationInput,
  context: ClassificationContext,
  requestedHeads: ClassificationHead[],
) {
  const prepared = prepareClassificationInput(input, context);
  const rules = applyExplicitLabelRules(input);
  return {
    system: SONNET_SYSTEM_PROMPT,
    input: stableJson({
      event: {
        ...prepared.normalized,
        sourceLabels: eligibleClassificationLabels(prepared.normalized.sourceLabels),
      },
      requestedHeads,
      knownRuleTags: rules.ruleTags,
      taxonomy: { eventTypes: EVENT_TYPES, musicGenres: MUSIC_GENRES },
    }),
  };
}
export interface SonnetClassificationResult {
  classification: Classification;
  status: 'rules' | 'cache' | 'model' | 'pending' | 'dry-run';
  attempts: AttemptResult<SimplifiedClassification>[];
  diagnostics: { code: string; message: string }[];
  modelNeeded: ClassificationHead[];
  unresolvedHeads: ClassificationHead[];
}
export function createSonnetClassificationService(options: {
  settings: ModelSettings;
  clock: () => string;
  apiKey?: string;
  gate?: AttemptGate;
  contractAcceptance?: unknown;
  fetcher?: Fetcher;
  maxConcurrent: number;
  retryOptions?: RetryOptions;
}) {
  options = {
    ...options,
    settings: ModelSettingsSchema.parse(structuredClone(options.settings)),
    contractAcceptance:
      options.contractAcceptance === undefined
        ? undefined
        : structuredClone(options.contractAcceptance),
    ...(options.retryOptions ? { retryOptions: { ...options.retryOptions } } : {}),
  };
  const routeApproved =
    options.settings.model === SONNET_MODEL &&
    options.settings.reasoningEffort === 'medium' &&
    options.settings.allowedProviders.length === 1 &&
    options.settings.allowedProviders[0] === SONNET_PROVIDER;
  const acceptance = ClassificationAcceptanceSchema.safeParse(options.contractAcceptance);
  const acceptanceMatches =
    routeApproved &&
    acceptance.success &&
    acceptance.data.semanticSettingsHash === classificationAcceptanceSettingsHash(options.settings);
  let adapter: ReturnType<typeof createOpenRouterAdapter> | undefined;
  return {
    async classify(
      input: ClassificationInput,
      request: {
        language: string | null;
        workId: string;
        existing?: unknown;
        dryRun?: boolean;
        signal?: AbortSignal;
      },
    ): Promise<SonnetClassificationResult> {
      input = {
        title: input.title,
        description: input.description,
        sourceLabels: structuredClone(input.sourceLabels),
      };
      request = { ...request };
      const now = InstantSchema.parse(options.clock());
      const contractAccepted =
        acceptanceMatches &&
        acceptance.success &&
        Date.parse(acceptance.data.humanReview.reviewedAt) <= Date.parse(now) &&
        Date.parse(acceptance.data.paidCanary.reviewedAt) <= Date.parse(now);
      const context: ClassificationContext = {
        language: request.language,
        promptVersion: SONNET_CLASSIFICATION_VERSION,
        modelSettings: options.settings,
      };
      const old = ClassificationSchema.safeParse(request.existing);
      // Unapproved model fixtures cannot become production-accepted merely by appearing in cache.
      const existing =
        old.success && (old.data.model === null || contractAccepted) ? old.data : undefined;
      const plan = planClassification(input, context, { now, existing });
      const attempts: AttemptResult<SimplifiedClassification>[] = [];
      const result: SonnetClassificationResult = {
        classification: plan.classification,
        status: plan.cacheHit ? 'cache' : plan.modelNeeded.length === 0 ? 'rules' : 'pending',
        attempts,
        diagnostics: [],
        modelNeeded: plan.modelNeeded,
        unresolvedHeads: [...plan.classification.unresolvedHeads],
      };
      if (plan.cacheHit || plan.modelNeeded.length === 0) return result;
      const pending = (code: string, message: string) => {
        result.diagnostics.push({ code, message });
        return result;
      };
      if (request.dryRun) {
        result.status = 'dry-run';
        return pending(
          'dry-run',
          'Unresolved heads require model work; dry-run performs no API or durable accounting writes.',
        );
      }
      if (!routeApproved)
        return pending(
          'route-not-approved',
          'Classification requires exact Sonnet 5.5, Anthropic-only routing and medium reasoning.',
        );
      if (!contractAccepted)
        return pending(
          'contract-unapproved',
          'Matching human review and paid-canary acceptance evidence for this exact contract/settings has not been supplied.',
        );
      if (!options.apiKey?.trim())
        return pending(
          'missing-api-key',
          'No explicit model credential was supplied; known rule tags remain pending.',
        );
      if (!options.gate)
        return pending(
          'missing-budget-gate',
          'A shared invocation classification budget gate is required before any model dispatch.',
        );
      if (!request.workId.trim())
        return pending(
          'missing-work-id',
          'A stable caller correlation ID is required; financial grouping uses the full semantic input fingerprint.',
        );
      const schema = classificationResponseSchema(input, context, plan.modelNeeded);
      const prompt = buildClassificationPrompt(input, context, plan.modelNeeded);
      const workId = `classification:${plan.classification.inputHash}`;
      try {
        if (!adapter)
          adapter = createOpenRouterAdapter({
            apiKey: options.apiKey,
            gate: options.gate,
            maxConcurrent: options.maxConcurrent,
            ...(options.fetcher ? { fetcher: options.fetcher } : {}),
          });
        await attemptWithRetries(
          {
            attempt: async (attempt) => {
              const outcome = await adapter!.attempt(attempt);
              attempts.push(outcome);
              return outcome;
            },
          },
          {
            attemptId: workId,
            workId,
            operation: 'classification',
            promptVersion: SONNET_CLASSIFICATION_VERSION,
            ...prompt,
            settings: options.settings,
            output: { kind: 'json', name: 'event_classification_v1', schema },
            ...(request.signal ? { signal: request.signal } : {}),
          },
          options.retryOptions,
        );
      } catch (e) {
        return pending(
          e instanceof BudgetDenied ? 'budget-unavailable' : 'classification-unavailable',
          'Model work stopped before another authorized dispatch; the event, rule tags and prior attempt receipts are preserved.',
        );
      }
      const last = attempts.at(-1);
      if (!last)
        return pending(
          'cancelled',
          'No model attempt completed before cancellation or retry deadline.',
        );
      if (!last.settlementRecorded)
        return pending(
          'accounting-unrecorded',
          'Durable settlement is unresolved; no further model retry or validated promotion is allowed.',
        );
      if (!last.ok || last.value === null)
        return pending(
          'model-failed',
          'Model attempts failed validation or transport; the event and supported rule tags remain pending.',
        );
      if (
        last.metadata.responseModel !== SONNET_MODEL ||
        last.metadata.actualProvider !== SONNET_PROVIDER
      )
        return pending(
          'route-unverified',
          'The response did not identify the exact accepted model and provider; its charge is retained.',
        );
      if (last.charge === 'unknown')
        result.diagnostics.push({
          code: 'charge-unknown',
          message:
            'Validated output retains an unknown-cost reservation; accounting reconciliation is still required.',
        });
      try {
        const completedAt = InstantSchema.parse(options.clock());
        const candidate = ClassificationSchema.parse({
          ...plan.classification,
          model: {
            tags: { eventTypes: last.value.eventTypes, musicGenres: last.value.musicGenres },
            abstainedHeads: last.value.abstainedHeads,
            promptVersion: SONNET_CLASSIFICATION_VERSION,
            modelId: last.metadata.responseModel,
            provider: last.metadata.actualProvider,
            classifiedAt: completedAt,
          },
          unresolvedHeads: last.value.abstainedHeads,
          validationState: 'validated',
          validatedAt: completedAt,
          updatedAt: completedAt,
        });
        if (validatedClassificationHit(input, context, candidate) === null)
          return pending(
            'classification-invalid',
            'The generated proposal failed the authoritative classification/cache contract.',
          );
        result.classification = candidate;
        result.status = 'model';
        result.modelNeeded = [];
        result.unresolvedHeads = [...candidate.unresolvedHeads];
        return result;
      } catch {
        return pending(
          'classification-invalid',
          'The final classification proposal could not be validated; all event facts and billed attempt receipts are retained.',
        );
      }
    },
  };
}
