import { mkdtemp, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { ClassificationSchema } from '@raus-in-berlin/events';
import type {
  ClassificationInput,
  ClassificationContext,
} from '../src/events/classification/cache.js';
import {
  applyExplicitLabelRules,
  prepareClassificationInput,
  planClassification,
  validatedClassificationHit,
} from '../src/events/classification/cache.js';
import { GENRE_LABELS } from '../src/events/classification/rules-v1.js';
const now = '2026-10-18T19:00:00Z';
const context = (): ClassificationContext => ({
  language: 'de',
  promptVersion: 'classification-test-v1',
  modelSettings: {
    model: 'anthropic/claude-sonnet-5.5',
    allowedProviders: ['Anthropic'],
    reasoningEffort: 'medium',
    temperature: 0,
    maxOutputTokens: 256,
    timeoutMs: 1000,
    maxPromptBytes: 4096,
    maxResponseBytes: 4096,
  },
});
const facts = (
  labels: { field: string; value: string }[] = [
    { field: 'category', value: 'Concert' },
    { field: 'genre', value: 'Rock' },
  ],
): ClassificationInput => ({
  title: 'Explicit programme',
  description: 'published concert, strange music',
  sourceLabels: structuredClone(labels),
});
it.each([
  ['indie-rock', ['indie_alternative', 'rock']],
  ['indie-pop', ['indie_alternative', 'pop']],
  ['alternative-rock', ['indie_alternative', 'rock']],
  ['post-punk', ['punk_hardcore']],
  ['post-rock', ['rock']],
  ['punkrock', ['punk_hardcore', 'rock']],
  ['pop-punk', ['pop', 'punk_hardcore']],
  ['metalcore', ['metal', 'punk_hardcore']],
  ['grunge', ['indie_alternative']],
  ['shoegaze', ['indie_alternative']],
  ['new wave', ['indie_alternative']],
  ['synth-pop', ['electronic', 'pop']],
  ['indietronica', ['electronic', 'indie_alternative']],
  ['hip-hop', ['hip_hop']],
  ['R&B/Soul', ['rnb_soul']],
  ['Jazz/Blues', ['jazz_blues']],
  ['afrobeat', ['folk_world']],
  ['New Classical Guitar', ['classical']],
])('maps only reviewed literal genre labels, preserving compound tags: %s', (value, expected) => {
  const rule = applyExplicitLabelRules(facts([{ field: 'genre', value }]));
  expect(rule.ruleTags.musicGenres.map((t) => t.id)).toEqual(expected);
  expect(rule.originalSourceLabels).toEqual([{ field: 'genre', value }]);
});
it.each([
  'Singer-songwriter',
  'Acoustic',
  'Instrumental',
  'Piano',
  'Strings',
  'Choir',
  '1990s',
  'Music',
  'Party',
  'Live',
  'Queen',
  'Rock biography',
  '__proto__',
  'constructor',
])('does not invent a genre from %s', (value) => {
  expect(applyExplicitLabelRules(facts([{ field: 'genre', value }])).ruleTags.musicGenres).toEqual(
    [],
  );
});
it('does not use venue labels, biographies, title terms or hidden metadata as rule inference', () => {
  const input = {
    ...facts([{ field: 'venue_genre', value: 'Metal' }]),
    title: 'Jazz punk legends Queen',
    description: 'Piano, metal biography and historical rock scene',
    venueGenre: 'Rock',
    gold: ['metal'],
  };
  const result = applyExplicitLabelRules(input);
  expect(result.ruleTags).toEqual({ eventTypes: [], musicGenres: [] });
  expect(result.unresolvedHeads).toEqual(['eventTypes', 'musicGenres']);
});
it('keeps mapped tags and unknown-head state when an explicit label contains unmapped material', () => {
  const input = facts([
    { field: 'category', value: 'Konzert' },
    { field: 'genre', value: 'Rock / Singer-songwriter; Jazz + Ambient' },
  ]);
  const result = applyExplicitLabelRules(input);
  expect(result.ruleTags.musicGenres.map((t) => t.id)).toEqual([
    'electronic',
    'jazz_blues',
    'rock',
  ]);
  expect(result.unresolvedHeads).toEqual(['musicGenres']);
  expect(result.unmapped[0]!.token).toBe('Singer-songwriter');
  expect(result.originalSourceLabels).toEqual(input.sourceLabels);
});
it('maps explicit mixed programme labels and treats other as exclusive fallback', () => {
  const mixed = applyExplicitLabelRules(
    facts([{ field: 'category', value: 'Concert & Live podcast' }]),
  );
  expect(mixed.ruleTags.eventTypes.map((t) => t.id)).toEqual(['concert', 'talk_reading']);
  const fallback = applyExplicitLabelRules(
    facts([{ field: 'category', value: 'Festival / Concert' }]),
  );
  expect(fallback.ruleTags.eventTypes.map((t) => t.id)).toEqual(['concert']);
});
it('normalizes equivalent Unicode/whitespace and label order without changing original source labels', () => {
  const input = facts();
  input.title = 'Cafe\u0301  programme\r\n';
  const equivalent = facts([...input.sourceLabels].reverse());
  equivalent.title = 'Café programme';
  expect(prepareClassificationInput(input, context()).inputHash).toBe(
    prepareClassificationInput(equivalent, context()).inputHash,
  );
  const original = structuredClone(input);
  planClassification(input, context(), { now });
  expect(input).toEqual(original);
});
it('stores complete rule results as validated authoritative records and reuses them without timestamp churn', () => {
  const input = facts();
  const first = planClassification(input, context(), { now });
  expect(first.cacheHit).toBe(false);
  expect(first.modelNeeded).toEqual([]);
  expect(first.classification.validationState).toBe('validated');
  const again = planClassification(input, context(), {
    now: '2026-10-19T00:00:00Z',
    existing: first.classification,
  });
  expect(again.cacheHit).toBe(true);
  expect(again.classification).toEqual(first.classification);
  expect(again.modelNeeded).toEqual([]);
});
it('partial rules remain pending with known tags preserved and are not a validated cache hit', () => {
  const input = facts([
    { field: 'category', value: 'Concert' },
    { field: 'genre', value: 'Rock / Futurewave' },
  ]);
  const plan = planClassification(input, context(), { now });
  expect(plan.classification.validationState).toBe('pending');
  expect(plan.modelNeeded).toEqual(['musicGenres']);
  expect(plan.classification.ruleTags.musicGenres).toHaveLength(1);
  expect(validatedClassificationHit(input, context(), plan.classification)).toBeNull();
});
it('ignores collection timestamps, lifecycle/date/location/URL metadata and transport timeout changes', () => {
  const input = facts();
  const cached = planClassification(input, context(), { now }).classification;
  const enriched = {
    ...input,
    lastConfirmedAt: '2099-01-01T00:00:00Z',
    lifecycle: 'cancelled',
    localDate: '2030-01-01',
    venueGenre: 'Metal',
    eventUrl: 'https://example.invalid/new',
    locationId: 'changed',
  };
  const changedTransport = context();
  changedTransport.modelSettings.timeoutMs = 2000;
  changedTransport.modelSettings.maxResponseBytes = 5000;
  expect(validatedClassificationHit(enriched, changedTransport, cached)).not.toBeNull();
});
it.each(['title', 'description', 'sourceLabels'] as const)(
  'invalidates cache when relevant source %s changes',
  (field) => {
    const input = facts();
    const cached = planClassification(input, context(), { now }).classification;
    const changed = facts();
    if (field === 'sourceLabels') changed.sourceLabels.push({ field: 'genre', value: 'Jazz' });
    else changed[field] = 'Different literal input';
    expect(validatedClassificationHit(changed, context(), cached)).toBeNull();
  },
);
it.each(['language', 'prompt', 'model', 'provider', 'reasoning', 'temperature', 'tokens'])(
  'invalidates cache when semantic context changes: %s',
  (field) => {
    const input = facts();
    const cached = planClassification(input, context(), { now }).classification;
    const next = context();
    if (field === 'language') next.language = null;
    if (field === 'prompt') next.promptVersion = 'next';
    if (field === 'model') next.modelSettings.model = 'different/model';
    if (field === 'provider') next.modelSettings.allowedProviders = ['Different'];
    if (field === 'reasoning') next.modelSettings.reasoningEffort = 'high';
    if (field === 'temperature') next.modelSettings.temperature = 1;
    if (field === 'tokens') next.modelSettings.maxOutputTokens = 512;
    expect(validatedClassificationHit(input, next, cached)).toBeNull();
  },
);
it.each([
  'rulesVersion',
  'taxonomyVersion',
  'inputHash',
  'rulesEvidence',
  'validationState',
  'extra',
])('rejects stale, unvalidated or malformed cache records: %s', (field) => {
  const input = facts();
  const cached = planClassification(input, context(), { now }).classification;
  const changed = structuredClone(cached) as unknown as Record<string, unknown>;
  if (field === 'rulesVersion') changed.rulesVersion = 'old-rules';
  if (field === 'taxonomyVersion') changed.taxonomyVersion = 999;
  if (field === 'inputHash') changed.inputHash = 'a'.repeat(64);
  if (field === 'rulesEvidence')
    changed.ruleTags = { eventTypes: [{ id: 'concert', evidence: ['invented'] }], musicGenres: [] };
  if (field === 'validationState') {
    changed.validationState = 'pending';
    changed.validatedAt = null;
  }
  if (field === 'extra') changed.cacheSettings = 'permissive extra field';
  expect(validatedClassificationHit(input, context(), changed)).toBeNull();
});
function modeledRecord(input: ClassificationInput) {
  const record = planClassification(input, context(), { now }).classification;
  return ClassificationSchema.parse({
    ...record,
    model: {
      tags: {
        eventTypes: [],
        musicGenres: [{ id: 'indie_alternative', evidence: ['strange music'] }],
      },
      abstainedHeads: [],
      promptVersion: context().promptVersion,
      modelId: context().modelSettings.model,
      provider: 'Anthropic',
      classifiedAt: now,
    },
    unresolvedHeads: [],
    validationState: 'validated',
    validatedAt: now,
  });
}
it('reuses fully versioned model output only with literal normalized input grounding and consistent heads', () => {
  const input = facts([{ field: 'category', value: 'Concert' }]);
  const record = modeledRecord(input);
  expect(validatedClassificationHit(input, context(), record)).not.toBeNull();
  const wrong = structuredClone(record);
  wrong.model!.tags.musicGenres[0]!.evidence = ['invented inference'];
  expect(validatedClassificationHit(input, context(), wrong)).toBeNull();
  const unresolved = structuredClone(record);
  unresolved.unresolvedHeads = ['musicGenres'];
  expect(validatedClassificationHit(input, context(), unresolved)).toBeNull();
});
it('does not ground cached model tags from an ignored venue-wide label', () => {
  const input = facts([
    { field: 'category', value: 'Concert' },
    { field: 'venue_genre', value: 'Metal' },
  ]);
  const record = modeledRecord(input);
  record.model!.tags.musicGenres = [{ id: 'metal', evidence: ['Metal'] }];
  expect(validatedClassificationHit(input, context(), record)).toBeNull();
});
it('retains a validated abstention as explicitly unknown and avoids another model request', () => {
  const input = facts([{ field: 'category', value: 'Concert' }]);
  const record = modeledRecord(input);
  record.model!.tags.musicGenres = [];
  record.model!.abstainedHeads = ['musicGenres'];
  record.unresolvedHeads = ['musicGenres'];
  const plan = planClassification(input, context(), { now, existing: record });
  expect(plan.cacheHit).toBe(true);
  expect(plan.classification.unresolvedHeads).toEqual(['musicGenres']);
  expect(plan.modelNeeded).toEqual([]);
});

it('keeps reviewed catalogs immutable at runtime', () => {
  expect(Object.isFrozen(GENRE_LABELS)).toBe(true);
  expect(Object.isFrozen(GENRE_LABELS['metalcore'])).toBe(true);
  expect(() => {
    (GENRE_LABELS as Record<string, string[]>).invented = ['rock'];
  }).toThrow();
});
it('literal compound rule evidence is grounded without substring inference', () => {
  const input = facts([
    { field: 'category', value: 'Concert' },
    { field: 'genre', value: 'Indie-Rock / Pop-Punk' },
  ]);
  const result = applyExplicitLabelRules(input);
  expect(result.ruleTags.musicGenres.map((t) => t.id)).toEqual([
    'indie_alternative',
    'pop',
    'punk_hardcore',
    'rock',
  ]);
  for (const tag of result.ruleTags.musicGenres)
    for (const excerpt of tag.evidence) expect(input.sourceLabels[1]!.value).toContain(excerpt);
  expect(result.unresolvedHeads).toEqual([]);
});
it('dry-run rules/cache planning leaves existing master/cache/ledger/run state and paths unchanged', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'classification-plan-'));
  try {
    for (const path of ['master.json', 'cache.json', 'ledger.json', 'run.json'])
      await writeFile(join(dir, path), 'unchanged durable state');
    const paths = await readdir(dir);
    const before = await Promise.all(paths.map((path) => readFile(join(dir, path))));
    const initial = planClassification(facts(), context(), { now });
    expect(
      planClassification(facts(), context(), { now, existing: initial.classification }).cacheHit,
    ).toBe(true);
    expect(await readdir(dir)).toEqual(paths);
    expect(await Promise.all(paths.map((path) => readFile(join(dir, path))))).toEqual(before);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
