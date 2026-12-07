import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  ClassificationSchema,
  SourceLabelSchema,
  NonEmptyTextSchema,
  InstantSchema,
  TAXONOMY_VERSION,
  EVENT_TYPES,
  MUSIC_GENRES,
} from '@raus-in-berlin/events';
import type {
  Classification,
  SourceLabel,
  EventFacts,
  EventType,
  MusicGenre,
} from '@raus-in-berlin/events';
import { ModelSettingsSchema } from '../../models/openrouter.js';
import { stableJson } from '../../storage/master.js';
import {
  FIELD_HEADS,
  TYPE_LABELS,
  GENRE_LABELS,
  RULES_VERSION,
  INPUT_VERSION,
} from './rules-v1.js';
export { RULES_VERSION, INPUT_VERSION } from './rules-v1.js';
export type ClassificationInput = Pick<EventFacts, 'title' | 'description' | 'sourceLabels'>;
export type ClassificationHead = 'eventTypes' | 'musicGenres';
const heads: ClassificationHead[] = ['eventTypes', 'musicGenres'];
const ContextSchema = z.strictObject({
  language: NonEmptyTextSchema.nullable(),
  promptVersion: NonEmptyTextSchema,
  modelSettings: ModelSettingsSchema,
});
export type ClassificationContext = z.infer<typeof ContextSchema>;
const hash = (v: unknown) => createHash('sha256').update(stableJson(v)).digest('hex');
export const RULES_DIGEST = hash({
  INPUT_VERSION,
  RULES_VERSION,
  FIELD_HEADS,
  TYPE_LABELS,
  GENRE_LABELS,
  separators: 'comma;semicolon;slash;space-ampersand-space;plus',
});
export const normalizeClassificationText = (text: string) =>
  text.normalize('NFC').replace(/\s+/gu, ' ').trim();
const key = (text: string) => normalizeClassificationText(text).toLowerCase();
const sourceInput = z.strictObject({
  title: NonEmptyTextSchema,
  description: NonEmptyTextSchema.nullable(),
  sourceLabels: SourceLabelSchema.array(),
});
function lookup<T>(map: Readonly<Record<string, T>>, name: string): T | undefined {
  return Object.hasOwn(map, name) ? map[name] : undefined;
}
function allowedHeads(field: string): readonly ClassificationHead[] | null {
  return lookup(FIELD_HEADS as Record<string, readonly ClassificationHead[]>, key(field)) ?? null;
}
export function classificationSemanticSettings(settings: ClassificationContext['modelSettings']) {
  return {
    model: settings.model,
    allowedProviders: settings.allowedProviders,
    reasoningEffort: settings.reasoningEffort,
    temperature: settings.temperature,
    maxOutputTokens: settings.maxOutputTokens,
  };
}
export function prepareClassificationInput(
  input: ClassificationInput,
  rawContext: ClassificationContext,
) {
  const context = ContextSchema.parse(rawContext);
  const original = sourceInput.parse({
    title: input.title,
    description: input.description,
    sourceLabels: input.sourceLabels,
  });
  const labels = original.sourceLabels.map((l) => ({
    field: key(l.field),
    value: normalizeClassificationText(l.value),
  }));
  const canonicalLabels = [...new Map(labels.map((l) => [stableJson(l), l])).values()].sort(
    (a, b) => (stableJson(a) < stableJson(b) ? -1 : stableJson(a) > stableJson(b) ? 1 : 0),
  );
  const normalized = {
    title: normalizeClassificationText(original.title),
    description:
      original.description === null ? null : normalizeClassificationText(original.description),
    sourceLabels: canonicalLabels,
    language: context.language,
  };
  const settings = context.modelSettings;
  // Transport limits/clocks do not change an already validated semantic classification.
  const semanticSettings = classificationSemanticSettings(settings);
  const inputHash = hash({
    inputVersion: INPUT_VERSION,
    normalized,
    taxonomyVersion: TAXONOMY_VERSION,
    taxonomy: { eventTypes: EVENT_TYPES, musicGenres: MUSIC_GENRES },
    rulesVersion: RULES_VERSION,
    rulesDigest: RULES_DIGEST,
    promptVersion: context.promptVersion,
    semanticSettings,
  });
  return { normalized, originalSourceLabels: original.sourceLabels, context, inputHash };
}
export function applyExplicitLabelRules(input: ClassificationInput) {
  const original = sourceInput.parse({
    title: input.title,
    description: input.description,
    sourceLabels: input.sourceLabels,
  });
  const types = new Map<EventType, Set<string>>();
  const genres = new Map<MusicGenre, Set<string>>();
  const unmapped: { label: SourceLabel; token: string; heads: ClassificationHead[] }[] = [];
  function classify(label: SourceLabel, token: string, scope: readonly ClassificationHead[]) {
    const normalized = key(token);
    const eventIds = scope.includes('eventTypes') ? (lookup(TYPE_LABELS, normalized) ?? []) : [];
    const genreIds = scope.includes('musicGenres') ? (lookup(GENRE_LABELS, normalized) ?? []) : [];
    for (const id of eventIds) {
      if (!types.has(id)) types.set(id, new Set());
      types.get(id)!.add(token);
    }
    for (const id of genreIds) {
      if (!genres.has(id)) genres.set(id, new Set());
      genres.get(id)!.add(token);
    }
    if (eventIds.length + genreIds.length === 0) unmapped.push({ label, token, heads: [...scope] });
  }
  for (const label of original.sourceLabels) {
    const value = normalizeClassificationText(label.value);
    const scope = allowedHeads(label.field);
    if (scope === null) {
      unmapped.push({ label, token: value, heads: [...heads] });
      continue;
    }
    // Recognize reviewed whole compounds before splitting; never split hyphens or R&B.
    if (
      (scope.includes('eventTypes') && lookup(TYPE_LABELS, key(value))) ||
      (scope.includes('musicGenres') && lookup(GENRE_LABELS, key(value)))
    )
      classify(label, value, scope);
    else
      for (const token of value
        .split(/[,;/+]|\s+&\s+/u)
        .map(normalizeClassificationText)
        .filter(Boolean))
        classify(label, token, scope);
  }
  if (types.size > 1) types.delete('other'); // Exclusive fallback, never an extra specific type.
  const entries = <T extends string>(values: Map<T, Set<string>>) =>
    [...values]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([id, evidence]) => ({ id, evidence: [...evidence].sort() }));
  const ruleTags = { eventTypes: entries(types), musicGenres: entries(genres) };
  const unresolvedHeads = heads.filter(
    (head) => ruleTags[head].length === 0 || unmapped.some((u) => u.heads.includes(head)),
  );
  return { ruleTags, unresolvedHeads, unmapped, originalSourceLabels: original.sourceLabels };
}
export function eligibleClassificationLabels(labels: { field: string; value: string }[]) {
  return labels.filter((l) => allowedHeads(l.field) !== null);
}
export function classificationGroundingCorpus(
  input: ReturnType<typeof prepareClassificationInput>['normalized'],
) {
  return [
    input.title,
    input.description,
    ...eligibleClassificationLabels(input.sourceLabels).map((l) => l.value),
  ].filter((v): v is string => v !== null);
}
export function classificationEventTypeUnionValid(
  rules: Classification['ruleTags']['eventTypes'],
  model: Classification['ruleTags']['eventTypes'],
) {
  const ids = new Set([...rules, ...model].map((tag) => tag.id));
  return !(ids.has('other') && ids.size > 1);
}
function sameSet(a: string[], b: string[]) {
  return a.length === b.length && [...a].sort().every((value, i) => value === [...b].sort()[i]);
}
/** A cache hit proves shape/versions/literal grounding; it is not human semantic approval. */
export function validatedClassificationHit(
  input: ClassificationInput,
  context: ClassificationContext,
  candidate: unknown,
): Classification | null {
  const prepared = prepareClassificationInput(input, context);
  const parsed = ClassificationSchema.safeParse(candidate);
  if (!parsed.success) return null;
  const record = parsed.data;
  if (
    record.validationState !== 'validated' ||
    record.inputHash !== prepared.inputHash ||
    record.rulesVersion !== RULES_VERSION ||
    record.taxonomyVersion !== TAXONOMY_VERSION ||
    record.language !== prepared.context.language
  )
    return null;
  if (
    record.validatedAt === null ||
    Date.parse(record.validatedAt) > Date.parse(record.updatedAt) ||
    (record.model !== null &&
      Date.parse(record.model.classifiedAt) > Date.parse(record.validatedAt))
  )
    return null;
  const rules = applyExplicitLabelRules(input);
  if (stableJson(record.ruleTags) !== stableJson(rules.ruleTags)) return null;
  if (record.model === null)
    return rules.unresolvedHeads.length === 0 && record.unresolvedHeads.length === 0
      ? record
      : null;
  const model = record.model;
  if (!classificationEventTypeUnionValid(record.ruleTags.eventTypes, model.tags.eventTypes))
    return null;
  if (
    model.promptVersion !== prepared.context.promptVersion ||
    model.modelId !== prepared.context.modelSettings.model ||
    !prepared.context.modelSettings.allowedProviders.includes(model.provider)
  )
    return null;
  // Never accept a venue-wide or unknown-field label as model grounding.
  const corpus = classificationGroundingCorpus(prepared.normalized);
  for (const head of heads) {
    const needsModel = rules.unresolvedHeads.includes(head);
    const abstained = model.abstainedHeads.includes(head);
    if (!needsModel && (model.tags[head].length > 0 || abstained)) return null;
    if (
      needsModel &&
      ((model.tags[head].length === 0 && !abstained) || (model.tags[head].length > 0 && abstained))
    )
      return null;
    for (const tag of model.tags[head])
      for (const excerpt of tag.evidence) {
        if (
          normalizeClassificationText(excerpt) !== excerpt ||
          !corpus.some((text) => text.includes(excerpt))
        )
          return null;
      }
  }
  return sameSet(record.unresolvedHeads, model.abstainedHeads) ? record : null;
}
/** Pure proposal for the authoritative occurrence.classification record; no cache file or side effects. */
export function planClassification(
  input: ClassificationInput,
  context: ClassificationContext,
  options: { now: string; existing?: unknown },
) {
  const now = InstantSchema.parse(options.now);
  const prepared = prepareClassificationInput(input, context);
  const rules = applyExplicitLabelRules(input);
  const hit =
    options.existing === undefined
      ? null
      : validatedClassificationHit(input, context, options.existing);
  if (hit !== null)
    return {
      cacheHit: true,
      classification: hit,
      rules,
      input: prepared.normalized,
      modelNeeded: [] as ClassificationHead[],
    };
  const complete = rules.unresolvedHeads.length === 0;
  const classification = ClassificationSchema.parse({
    schemaVersion: 1,
    taxonomyVersion: TAXONOMY_VERSION,
    rulesVersion: RULES_VERSION,
    inputHash: prepared.inputHash,
    language: prepared.context.language,
    ruleTags: rules.ruleTags,
    model: null,
    unresolvedHeads: rules.unresolvedHeads,
    validationState: complete ? 'validated' : 'pending',
    validatedAt: complete ? now : null,
    updatedAt: now,
  });
  return {
    cacheHit: false,
    classification,
    rules,
    input: prepared.normalized,
    modelNeeded: rules.unresolvedHeads,
  };
}
