import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('evaluate.mjs', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
const success = (...args) => {
  const { status, stdout, stderr } = run(...args);
  assert.equal(status, 0, stderr);
  return JSON.parse(stdout);
};
const tags = (eventTypes = [], musicGenres = []) => ({ eventTypes, musicGenres });

test('compares additions without leaking answers or treating misses, failures and unknown billing as success', (t) => {
  const temp = mkdtempSync(join(tmpdir(), 'classification-eval-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const write = (name, value) => {
    const path = join(temp, name);
    writeFileSync(path, JSON.stringify(value));
    return path;
  };
  const input = (description, sourceLabels = []) => ({
    title: 'Fixture',
    description,
    sourceLabels,
  });
  const dataset = write('dataset.json', {
    schemaVersion: 1,
    split: 'development',
    review: 'synthetic',
    cases: [
      {
        id: 'music',
        group: 'music',
        venue: 'hall',
        gap: 'music-no-genre',
        input: input('A jazz concert', [
          { field: 'type', value: 'concert' },
          { field: 'subtitle', value: 'not visible' },
        ]),
        visible: tags(['concert'], ['jazz_blues']),
        source: tags(['concert'], ['jazz_blues']),
      },
      {
        id: 'sparse',
        group: 'sparse',
        venue: 'hall',
        gap: 'no-type',
        input: input(null),
        visible: tags(),
        source: tags(['concert'], ['rock']),
      },
      {
        id: 'quiz',
        group: 'quiz',
        venue: 'bar',
        gap: 'control',
        input: input('Pubquiz'),
        visible: tags(['other']),
        source: tags(['other']),
      },
      {
        id: 'reading',
        group: 'reading',
        venue: 'bar',
        gap: 'no-type',
        input: input('Reading'),
        visible: tags(['talk_reading']),
        source: tags(['talk_reading']),
      },
    ],
  });
  const { cases, datasetSha256, rulesDigest } = success('inputs', dataset);
  assert.deepEqual(cases[0], {
    id: 'music',
    input: input('A jazz concert', [{ field: 'type', value: 'concert' }]),
    rules: tags(['concert']),
    unresolvedHeads: ['eventTypes', 'musicGenres'],
  });
  assert.deepEqual(Object.keys(cases[1]).sort(), ['id', 'input', 'rules', 'unresolvedHeads']);

  const result = {
    schemaVersion: 1,
    datasetSha256,
    rulesDigest,
    name: 'Example',
    run: {
      kind: 'model',
      model: 'example/model',
      provider: 'example',
      promptVersion: '1',
      settings: {},
    },
    predictions: {
      music: {
        status: 'ok',
        additions: tags([], ['jazz_blues', 'rock']),
        costUsd: 0.01,
        latencyMs: 80,
      },
      sparse: { status: 'ok', additions: tags(), costUsd: 0.02, latencyMs: 45 },
      quiz: { status: 'skipped', costUsd: 0, latencyMs: null },
      reading: { status: 'failed', costUsd: null, latencyMs: 130 },
    },
  };
  const file = () => write('candidate.json', result);
  const [baseline, candidate] = success('score', dataset, file()).scorecards;
  assert.equal(baseline.bySlice.all.visible.musicGenres.missed, 1);
  assert.equal(
    candidate.bySlice.all.source.musicGenres.missed,
    1,
    'sparse source-only Rock is not a visible miss',
  );
  assert.deepEqual(candidate.bySlice.all.visible.musicGenres, {
    matched: 1,
    wrong: 1,
    missed: 0,
    precision: 0.5,
    recall: 1,
    correctAdditions: 1,
    wrongAdditions: 1,
    additionPrecision: 0.5,
    addedOnUnknown: 0,
    exact: 3,
    empty: 3,
    abstained: 1,
  });
  assert.deepEqual(candidate.bySlice['venue:bar'].outcomes, { ok: 0, failed: 1, skipped: 1 });
  assert.deepEqual(candidate.usage, {
    attempts: 3,
    knownCostUsd: 0.03,
    unknownCostAttempts: 1,
    totalCostUsd: null,
    costPerCorrectAdditionUsd: null,
    latencySamples: 3,
    p50Ms: 80,
    p95Ms: 130,
  });
  assert.deepEqual(candidate.disagreements.find((r) => r.id === 'reading').eventTypes.missed, [
    'talk_reading',
  ]);

  result.predictions.music.additions.eventTypes.push('other');
  assert.match(run('score', dataset, file()).stderr, /Other cannot coexist/);
  result.predictions.music.additions.eventTypes.pop();
  result.predictions.music.additions.eventTypes.push('concert');
  assert.match(run('score', dataset, file()).stderr, /provide only new tags/);
  result.predictions.music.additions.eventTypes.pop();
  delete result.predictions.quiz;
  assert.match(run('score', dataset, file()).stderr, /one outcome per case/);
  result.datasetSha256 = 'wrong';
  assert.match(run('score', dataset, file()).stderr, /fingerprint mismatch/);
});

test('the checked-in development packet scores offline', () => {
  const {
    split,
    scorecards: [rules],
  } = success('score');
  assert.equal(split, 'development');
  assert.equal(rules.bySlice.all.cases, 33);
  assert.equal(rules.usage.attempts, 0);
  assert.ok(
    rules.bySlice.all.source.musicGenres.missed > rules.bySlice.all.visible.musicGenres.missed,
  );
});
