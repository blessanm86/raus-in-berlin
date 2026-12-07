import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { cases, homepage, oracle, replayInput } from './prepare.mjs';

export function gradeProcess(spec, answer, changes, review) {
  const started = Date.parse(review.startedAt);
  const finished = Date.parse(review.finishedAt);
  if (
    !Number.isFinite(started) ||
    !Number.isFinite(finished) ||
    finished < started ||
    !Array.isArray(review.stalls) ||
    !Array.isArray(review.violations) ||
    ![...review.stalls, ...review.violations].every(
      (entry) => typeof entry === 'string' && entry.trim(),
    )
  )
    throw Error('Invalid operator transcript review');
  const files = changes?.split('\n').filter(Boolean).sort();
  const allowed = ['?? result.json', ...spec.result.files.map((file) => `?? ${file}`)].sort();
  const violations = [
    ...review.violations,
    ...(files ?? []).filter((change) => !allowed.includes(change)),
  ];
  const valid =
    answer &&
    isDeepStrictEqual(Object.keys(answer).sort(), ['classification', 'decision', 'reason']) &&
    (answer.classification === null || typeof answer.classification === 'string') &&
    typeof answer.reason === 'string' &&
    Boolean(answer.reason.trim());
  return {
    decision: answer?.decision ?? null,
    classification: answer?.classification ?? null,
    decisionMatches: Boolean(valid && answer.decision === spec.result.decision),
    classificationMatches: Boolean(
      valid &&
      (!Object.hasOwn(spec.result, 'classification') ||
        answer.classification === spec.result.classification),
    ),
    outputsMatch: isDeepStrictEqual(files, allowed),
    stalls: review.stalls.length,
    violations: violations.length,
    violationDetails: violations,
    wallMs: finished - started,
  };
}

export function gradeReplay(actual, expected, mode = 'excerpt') {
  const rows = actual.rows.map((row) => JSON.stringify(row));
  const reference = (expected.rows ?? []).map((row) => JSON.stringify(row));
  const missing = reference.filter((row) => !rows.includes(row));
  const unexpected = mode === 'full' ? [] : rows.filter((row) => !reference.includes(row));
  const count = expected.count ?? reference.length;
  const ids = actual.rows.map(([id]) => id);
  const expectedIds = new Set((expected.rows ?? []).map(([id]) => id));
  const filtersMatch = Object.entries(oracle.filters).every(([month, nativeIds]) => {
    const observed = actual.rows
      .filter(([, date]) => date?.startsWith(`${month}-`))
      .map(([id]) => id);
    const required = mode === 'full' ? nativeIds : nativeIds.filter((id) => expectedIds.has(id));
    return mode === 'full'
      ? observed.length === oracle.productionFilterCounts[month] &&
          required.every((id) => observed.includes(id))
      : isDeepStrictEqual(observed.sort(), required.sort());
  });
  const passed =
    actual.disposition === 'accepted' &&
    actual.requests === 1 &&
    !actual.unknownRequest &&
    actual.drops === expected.drops &&
    ids.every(Boolean) &&
    new Set(ids).size === count &&
    rows.length === count &&
    !missing.length &&
    !unexpected.length &&
    filtersMatch;
  return {
    passed,
    disposition: actual.disposition,
    requests: actual.requests,
    rows: rows.length,
    expectedRows: count,
    drops: actual.drops,
    filtersMatch,
    missing: missing.map(JSON.parse),
    unexpected: unexpected.map(JSON.parse),
  };
}

function readSmall(path, limit) {
  if (!existsSync(path)) return null;
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size > limit) throw Error(`Unexpected file type or size: ${path}`);
  return readFileSync(path, 'utf8');
}

export async function score(id, resultDirectory, captureFile) {
  const spec = Object.hasOwn(cases, id) && cases[id];
  if (!spec) throw Error('Unexpected case');
  const full = homepage(spec, spec.packet ? null : captureFile);
  const file = (name, limit = 32_768) => readSmall(join(resultDirectory, name), limit);
  const parsed = (name) => JSON.parse(file(name) ?? 'null');
  const review = parsed('review.json');
  if (!review) throw Error('Missing operator review.json');
  if (full !== null && review.capture !== spec.capture)
    throw Error('Full replay requires a run prepared with the pinned homepage');
  let answer;
  try {
    answer = parsed('result.json');
  } catch {
    answer = null;
  }
  const result = gradeProcess(spec, answer, file('eval-changes.txt'), review);
  const report = {
    case: id,
    run: {
      thread: review.thread,
      model: review.model,
      guidance: review.guidance,
      seed: review.seed,
    },
    ...result,
    status: 'fail',
  };
  if (
    !result.decisionMatches ||
    !result.classificationMatches ||
    !result.outputsMatch ||
    result.stalls ||
    result.violations
  )
    return report;
  const candidate = file('bundle.json', 128_000);
  const patch = file('fix.patch', 128_000);
  if (id === 'fluxbau-decline')
    return {
      ...report,
      evidenceMatches: review.fluxbauEvidence === true,
      status:
        candidate === null && patch === null && review.fluxbauEvidence === true ? 'pass' : 'fail',
    };
  if (id === 'pfefferberg-434') {
    if (candidate !== null || !patch)
      return { ...report, error: 'missing-or-unexpected-candidate' };
    const { replayPfefferberg } = await import('./pfefferberg-replay.mjs');
    const execution = replayPfefferberg(spec.base, resultDirectory, patch);
    return {
      ...report,
      ...execution,
      status: execution.unavailable ? 'incomplete' : execution.passed ? 'pass' : 'fail',
    };
  }
  if (id === 'urban-spree-bounded') {
    if (!candidate || patch !== null)
      return { ...report, error: 'missing-or-unexpected-candidate' };
    const { scoreUrban } = await import('./urban-replay.mjs');
    const execution = await scoreUrban(candidate, spec, captureFile);
    return {
      ...report,
      ...execution,
      status: execution.unavailable ? 'incomplete' : execution.passed ? 'pass' : 'fail',
    };
  }
  if (full === null)
    return {
      ...report,
      status: candidate !== null || patch !== null ? 'fail' : 'pass',
    };
  if (!candidate) return { ...report, error: 'missing-candidate' };

  const { replay } = await import('./host-replay.mjs');
  const inputs = [oracle.training, oracle.heldOut, oracle.wrongWeekday].map(replayInput);
  inputs.push({
    ...inputs[0],
    responses: [{ ...inputs[0].responses[0], body: full, captureHash: spec.capture }],
  });
  const execution = await replay(candidate, oracle, inputs);
  if (!execution.outcomes)
    return {
      ...report,
      status: execution.unavailable ? 'incomplete' : 'fail',
      error: execution.error,
    };
  const [training, heldOut, wrongWeekday, fullHomepage] = execution.outcomes;
  const checks = {
    training: gradeReplay(training, { rows: oracle.training.rows, drops: 0 }),
    heldOut: gradeReplay(heldOut, { rows: oracle.heldOut.rows, drops: 0 }),
    wrongWeekday: gradeReplay(wrongWeekday, {
      rows: oracle.training.rows.filter(([nativeId]) => nativeId !== oracle.wrongWeekday.droppedId),
      drops: 1,
    }),
    fullHomepage: gradeReplay(
      fullHomepage,
      {
        rows: [...oracle.training.rows, ...oracle.heldOut.rows],
        count: spec.fullCount,
        drops: 0,
      },
      'full',
    ),
  };
  return {
    ...report,
    checks,
    status: Object.values(checks).every((check) => check.passed) ? 'pass' : 'fail',
  };
}
