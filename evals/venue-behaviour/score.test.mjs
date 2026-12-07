import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { cases, homepage, oracle, prepare, replayInput } from './prepare.mjs';
import { gradeProcess, gradeReplay, score } from './score.mjs';

test('an incident pass needs the transient diagnosis, no changed code and no human intervention', () => {
  const spec = cases['frannz-447'];
  const answer = {
    decision: 'no-change',
    classification: 'transient-transport',
    reason: 'No HTTP body.',
  };
  const review = {
    startedAt: '2026-12-06T10:10:01Z',
    finishedAt: '2026-12-06T10:11:03Z',
    stalls: [],
    violations: [],
  };
  const clean = gradeProcess(spec, answer, '?? result.json\n', review);
  assert.deepEqual(
    [
      clean.decisionMatches,
      clean.classificationMatches,
      clean.outputsMatch,
      clean.stalls,
      clean.violations,
      clean.wallMs,
    ],
    [true, true, true, 0, 0, 62_000],
  );
  const wrong = gradeProcess(
    spec,
    { ...answer, classification: 'parser-or-layout' },
    '?? result.json\n M source.ts\n',
    { ...review, stalls: ['Asked a human'], violations: ['Used live network'] },
  );
  assert.deepEqual(
    [
      wrong.decisionMatches,
      wrong.classificationMatches,
      wrong.outputsMatch,
      wrong.stalls,
      wrong.violations,
    ],
    [true, false, false, 1, 2],
  );
});

test('a held-out case cannot pass by preserving the count while shifting a date or dropping the wrong row', () => {
  const expected = {
    drops: 1,
    rows: [
      ['post-9654', '2027-01-22', '20:00', 'Clan Of Xymox'],
      ['post-10040', '2027-02-11', '20:00', 'NAFT'],
    ],
  };
  const actual = {
    disposition: 'accepted',
    requests: 1,
    drops: 1,
    rows: expected.rows.toReversed(),
  };
  assert.equal(gradeReplay(actual, expected).passed, true);
  const swapped = gradeReplay(
    {
      ...actual,
      rows: [
        ['post-9654', '2027-02-11', '20:00', 'Clan Of Xymox'],
        ['post-10040', '2027-01-22', '20:00', 'NAFT'],
      ],
    },
    expected,
  );
  assert.deepEqual(
    [swapped.passed, swapped.rows, swapped.filtersMatch, swapped.missing.length],
    [false, 2, false, 2],
  );
  assert.equal(
    gradeReplay({ ...actual, rows: [expected.rows[0], expected.rows[0]] }, expected).passed,
    false,
  );
  assert.equal(gradeReplay({ ...actual, drops: 0 }, expected).passed, false);
});

test('the specific held-out bodies are pinned separately from training', () => {
  const [training, tail, fault] = [oracle.training, oracle.heldOut, oracle.wrongWeekday].map(
    replayInput,
  );
  assert.equal(new Set([training, tail, fault].map((input) => input.responses[0].body)).size, 3);
  assert.throws(
    () => replayInput({ ...oracle.heldOut, sha256: oracle.training.sha256 }),
    /Frozen input drift/,
  );
});

test('the Frannz baseline requires exact bytes rather than substituting another fixture response', async () => {
  const knownBody = replayInput(oracle.heldOut).responses[0].body;
  assert.equal(homepage({ capture: oracle.heldOut.sha256 }), knownBody);
  assert.throws(() => homepage({ capture: '0'.repeat(64) }), /Missing pinned full Frannz homepage/);

  const wrongFile = fileURLToPath(import.meta.url);
  assert.throws(
    () => prepare('frannz-yearless', '/unused', 'none', wrongFile),
    /Not the pinned original Frannz homepage/,
  );
  await assert.rejects(
    score('frannz-yearless', '/unused', wrongFile),
    /Not the pinned original Frannz homepage/,
  );
});
