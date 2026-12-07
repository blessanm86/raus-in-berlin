import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { TaxonomyTagsSchema } from '../../packages/events/dist/index.js';
import {
  applyExplicitLabelRules,
  eligibleClassificationLabels,
  RULES_DIGEST,
} from '../../apps/event-collector/dist/events/classification/cache.js';

const heads = ['eventTypes', 'musicGenres'];
const defaultDataset = new URL('development.json', import.meta.url);
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const print = (value) => console.log(JSON.stringify(value, null, 2));
const check = (condition, message) => {
  if (!condition) throw new Error(message);
};
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value) => typeof value === 'string' && value.trim().length > 0;
const blank = () => ({ eventTypes: [], musicGenres: [] });
const ratio = (n, d) => (d ? n / d : null);
const tags = (raw, context) => {
  const result = TaxonomyTagsSchema.safeParse(raw);
  check(result.success, `${context}: invalid taxonomy tags`);
  const parsed = result.data;
  check(
    parsed.eventTypes.length < 2 || !parsed.eventTypes.includes('other'),
    `${context}: Other cannot coexist with a specific type`,
  );
  return parsed;
};

function dataset(path) {
  const bytes = readFileSync(path);
  const data = JSON.parse(bytes);
  check(
    data.schemaVersion === 1 &&
      ['development', 'holdout'].includes(data.split) &&
      text(data.review),
    'Invalid dataset metadata',
  );
  check(Array.isArray(data.cases) && data.cases.length > 0, 'Dataset needs cases');
  const ids = new Set(),
    groups = new Set();
  const cases = data.cases.map((row) => {
    check(
      [row.id, row.group, row.venue, row.gap].every(text) &&
        !ids.has(row.id) &&
        !groups.has(row.group),
      'Case IDs and groups must be unique',
    );
    ids.add(row.id);
    groups.add(row.group);
    const { ruleTags, unresolvedHeads } = applyExplicitLabelRules(row.input);
    const rules = tags(
      Object.fromEntries(heads.map((h) => [h, ruleTags[h].map((t) => t.id)])),
      `${row.id} rules`,
    );
    const source = tags(row.source, `${row.id} source reference`);
    const visible = tags(row.visible, `${row.id} visible reference`);
    check(
      heads.every((h) => visible[h].every((t) => source[h].includes(t))),
      `${row.id}: visible reference must be a subset of source reference`,
    );
    return { ...row, source, visible, rules, unresolvedHeads };
  });
  return { datasetSha256: sha256(bytes), rulesDigest: RULES_DIGEST, split: data.split, cases };
}

function candidate(path, data) {
  const raw = read(path);
  check(
    raw.schemaVersion === 1 &&
      raw.datasetSha256 === data.datasetSha256 &&
      raw.rulesDigest === data.rulesDigest,
    'Candidate dataset or rules fingerprint mismatch',
  );
  check(
    text(raw.name) &&
      object(raw.predictions) &&
      Object.keys(raw.predictions).length === data.cases.length,
    'Candidate needs a name and one outcome per case',
  );
  check(
    raw.run?.kind === 'deterministic' ||
      (raw.run?.kind === 'model' &&
        object(raw.run.settings) &&
        ['model', 'provider', 'promptVersion'].every((k) => text(raw.run[k]))),
    'Candidate needs deterministic or exact model run provenance',
  );
  const rows = data.cases.map((row) => {
    const p = Object.hasOwn(raw.predictions, row.id) && raw.predictions[row.id];
    check(
      object(p) && ['ok', 'failed', 'skipped'].includes(p.status),
      `${row.id}: missing or invalid outcome`,
    );
    const additions = p.status === 'ok' ? tags(p.additions, row.id) : blank();
    check(
      p.status === 'ok' || !Object.hasOwn(p, 'additions'),
      `${row.id}: failed/skipped outcome cannot add tags`,
    );
    for (const h of heads) {
      check(
        additions[h].every((t) => !row.rules[h].includes(t)),
        `${row.id}: provide only new tags`,
      );
      check(
        row.unresolvedHeads.includes(h) || additions[h].length === 0,
        `${row.id}: cannot add tags to a resolved field`,
      );
    }
    const output = tags(
      Object.fromEntries(heads.map((h) => [h, [...row.rules[h], ...additions[h]]])),
      `${row.id} combined output`,
    );
    const measured = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
    check(
      p.costUsd === null || measured(p.costUsd),
      `${row.id}: costUsd must be a nonnegative number or null`,
    );
    check(
      p.latencyMs === null || measured(p.latencyMs),
      `${row.id}: latencyMs must be a nonnegative number or null`,
    );
    check(
      p.status !== 'skipped' || (p.costUsd === 0 && p.latencyMs === null),
      `${row.id}: skipped requests cannot report usage`,
    );
    check(
      raw.run.kind !== 'deterministic' || p.costUsd === 0,
      `${row.id}: a deterministic candidate cannot report model charges`,
    );
    return {
      ...row,
      output,
      additions,
      status: p.status,
      costUsd: p.costUsd,
      latencyMs: p.latencyMs,
    };
  });
  return { name: raw.name, run: raw.run, rows };
}

function measure(rows, head, reference) {
  let matched = 0,
    wrong = 0,
    missed = 0,
    correctAdditions = 0,
    wrongAdditions = 0,
    addedOnUnknown = 0,
    exact = 0,
    empty = 0;
  for (const row of rows) {
    const gold = row[reference][head],
      result = row.output[head];
    const hit = result.filter((t) => gold.includes(t)).length;
    const addedHit = row.additions[head].filter((t) => gold.includes(t)).length;
    matched += hit;
    wrong += result.length - hit;
    missed += gold.length - hit;
    correctAdditions += addedHit;
    wrongAdditions += row.additions[head].length - addedHit;
    addedOnUnknown += Number(gold.length === 0 && row.additions[head].length > 0);
    exact += Number(hit === result.length && hit === gold.length);
    empty += Number(result.length === 0);
  }
  return {
    matched,
    wrong,
    missed,
    precision: ratio(matched, matched + wrong),
    recall: ratio(matched, matched + missed),
    correctAdditions,
    wrongAdditions,
    additionPrecision: ratio(correctAdditions, correctAdditions + wrongAdditions),
    addedOnUnknown,
    exact,
    empty,
    abstained: rows.filter(
      (r) =>
        r.status === 'ok' && r.unresolvedHeads.includes(head) && r.additions[head].length === 0,
    ).length,
  };
}

function score({ name, run, rows }) {
  const slices = new Map([['all', rows]]);
  for (const row of rows)
    for (const slice of [`venue:${row.venue}`, `gap:${row.gap}`]) {
      if (!slices.has(slice)) slices.set(slice, []);
      slices.get(slice).push(row);
    }
  const attempts = run.kind === 'model' ? rows.filter((r) => r.status !== 'skipped') : [];
  const measuredLatency = attempts
    .map((r) => r.latencyMs)
    .filter((v) => v !== null)
    .sort((a, b) => a - b);
  const knownCostUsd = attempts.reduce((total, r) => total + (r.costUsd ?? 0), 0);
  const unknownCostAttempts = attempts.filter((r) => r.costUsd === null).length;
  const totalCostUsd = unknownCostAttempts ? null : knownCostUsd;
  const bySlice = Object.fromEntries(
    [...slices].map(([slice, selected]) => [
      slice,
      {
        cases: selected.length,
        outcomes: Object.fromEntries(
          ['ok', 'failed', 'skipped'].map((status) => [
            status,
            selected.filter((r) => r.status === status).length,
          ]),
        ),
        noNewTags: selected.filter(
          (r) => r.status === 'ok' && heads.every((h) => r.additions[h].length === 0),
        ).length,
        ...Object.fromEntries(
          ['visible', 'source'].map((ref) => [
            ref,
            Object.fromEntries(heads.map((h) => [h, measure(selected, h, ref)])),
          ]),
        ),
      },
    ]),
  );
  const correct = heads.reduce((sum, h) => sum + bySlice.all.visible[h].correctAdditions, 0);
  return {
    name,
    run,
    bySlice,
    usage: {
      attempts: attempts.length,
      knownCostUsd,
      unknownCostAttempts,
      totalCostUsd,
      costPerCorrectAdditionUsd: totalCostUsd === null ? null : ratio(totalCostUsd, correct),
      latencySamples: measuredLatency.length,
      p50Ms: measuredLatency[Math.ceil(measuredLatency.length * 0.5) - 1] ?? null,
      p95Ms: measuredLatency[Math.ceil(measuredLatency.length * 0.95) - 1] ?? null,
    },
    disagreements: rows.flatMap((r) => {
      const differences = Object.fromEntries(
        heads.map((h) => [
          h,
          {
            wrong: r.output[h].filter((t) => !r.visible[h].includes(t)),
            missed: r.visible[h].filter((t) => !r.output[h].includes(t)),
          },
        ]),
      );
      return r.status !== 'failed' &&
        heads.every((h) => !differences[h].wrong.length && !differences[h].missed.length)
        ? []
        : [{ id: r.id, status: r.status, ...differences }];
    }),
  };
}

try {
  const [command, path = defaultDataset, ...candidates] = process.argv.slice(2);
  check(
    command === 'score' || (command === 'inputs' && !candidates.length),
    'Usage: node evals/classification/evaluate.mjs <inputs|score> [dataset.json] [candidate.json ...]',
  );
  const { cases, ...metadata } = dataset(path);
  if (command === 'inputs') {
    print({
      ...metadata,
      cases: cases.map((r) => ({
        id: r.id,
        input: {
          title: r.input.title,
          description: r.input.description,
          sourceLabels: eligibleClassificationLabels(r.input.sourceLabels),
        },
        rules: r.rules,
        unresolvedHeads: r.unresolvedHeads,
      })),
    });
  } else {
    const baseline = {
      name: 'Explicit rules',
      run: { kind: 'deterministic' },
      rows: cases.map((r) => ({ ...r, output: r.rules, additions: blank(), status: 'skipped' })),
    };
    print({
      ...metadata,
      scorecards: [baseline, ...candidates.map((p) => candidate(p, { ...metadata, cases }))].map(
        score,
      ),
    });
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
