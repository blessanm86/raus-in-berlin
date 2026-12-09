import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  githubComparison,
  githubJson,
  pullRequestRevision,
  requireGitHubStatus,
} from './check.mjs';

const workflow = '.github/workflows/web-deploy.yml';
const context = 'Venue replay / exact head';
const sha = /^[a-f0-9]{40}$/;
const id = (value) => Number.isSafeInteger(value) && value > 0;
const passed = (item) => item?.status === 'completed' && item.conclusion === 'success';

/** Reconcile a GitHub delivery with live PR and Actions metadata; never read artifacts or logs. */
export async function reportReplayStatus({
  event,
  eventName,
  ref,
  trustedRevision,
  repository,
  token,
  fetcher = fetch,
  compare = githubComparison,
}) {
  assert(['workflow_run', 'workflow_dispatch'].includes(eventName), 'Unexpected reporter event');
  const manual = eventName === 'workflow_dispatch';
  const subject = event.workflow_run;
  assert.match(repository, /^[\w.-]+\/[\w.-]+$/);
  if (
    !manual &&
    (event.action !== 'completed' || subject?.event !== 'pull_request' || subject.path !== workflow)
  )
    return;
  assert.equal(event.repository?.full_name, repository);
  const revision = manual ? event.inputs?.head_sha : subject.head_sha;
  assert.match(revision, sha, 'A full lowercase PR head SHA is required');
  let number;
  if (manual) {
    assert.equal(ref, 'refs/heads/main', 'Recovery must be dispatched from main');
    assert.match(trustedRevision, sha, 'Invalid trusted main SHA');
    const input = event.inputs.pr_number;
    assert.match(input, /^[1-9][0-9]*$/, 'Invalid PR number');
    number = Number(input);
    assert(id(number), 'Invalid PR number');
  } else {
    assert.equal(subject.repository?.full_name, repository);
    assert(
      id(subject.id) && id(subject.workflow_id) && id(subject.head_repository?.id),
      'Invalid validation delivery',
    );
  }
  const read = (path) => githubJson(`repos/${repository}/${path}`, token, fetcher);
  const openAtHead = async () => {
    const prs = await read(`commits/${revision}/pulls?per_page=100`);
    assert(Array.isArray(prs) && prs.length < 100, 'Incomplete PR associations');
    return prs.filter(
      (pr) =>
        pr.state === 'open' &&
        pr.base?.ref === 'main' &&
        pr.base.repo?.full_name === repository &&
        pr.head?.sha === revision,
    );
  };
  async function requireCurrentMain(base) {
    const current = await read('git/ref/heads/main');
    assert(
      current.ref === 'refs/heads/main' &&
        current.object?.type === 'commit' &&
        current.object.sha === base &&
        base === trustedRevision,
      'PR base or dispatch no longer matches current main',
    );
  }
  const matches = await openAtHead();
  if (manual)
    assert(matches.length === 1 && matches[0].number === number, 'No unique open PR at that head');
  if (matches.length !== 1) return;
  const [pr] = matches;
  assert(id(pr.number), 'Invalid PR number');
  const base = pr.base.sha;
  pullRequestRevision({ repository: event.repository, pull_request: pr }, repository);
  if (manual) await requireCurrentMain(base);
  const belongsToPR = (run) =>
    run.event === 'pull_request' &&
    run.path === workflow &&
    (manual ? id(run.workflow_id) : run.workflow_id === subject.workflow_id) &&
    run.head_sha === revision &&
    run.repository?.full_name === repository &&
    id(run.head_repository?.id) &&
    run.head_repository?.id === pr.head.repo?.id &&
    run.head_branch === pr.head.ref &&
    Array.isArray(run.pull_requests) &&
    (!run.pull_requests.length || run.pull_requests.some((link) => link.number === pr.number));
  if (!manual && !belongsToPR(subject)) return;

  async function latestRun() {
    const result = await read(
      `actions/workflows/web-deploy.yml/runs?event=pull_request&head_sha=${revision}&per_page=100`,
    );
    const runs = result.workflow_runs;
    assert(
      Array.isArray(runs) && result.total_count === runs.length && runs.length < 100,
      'Incomplete validation runs',
    );
    const run = runs.filter(belongsToPR).sort((a, b) => b.id - a.id)[0];
    assert(
      run && id(run.id) && (manual || run.id >= subject.id) && id(run.run_attempt),
      'Current validation attempt unavailable',
    );
    if (manual) {
      const [link] = run.pull_requests;
      assert(
        run.pull_requests.length === 1 &&
          link.number === number &&
          link.head?.sha === revision &&
          link.base?.ref === 'main' &&
          link.base.sha === base,
        'Current validation run is not bound to the requested PR, head and base',
      );
    }
    return run;
  }

  const run = await latestRun();
  if (manual) assert.equal(run.status, 'completed', 'Wait for the current native PR attempt');
  let state = 'pending',
    message = 'Waiting for current web validation',
    failure;
  if (run.status === 'completed') {
    try {
      assert(passed(run), 'Web workflow did not pass');
      // Step names can carry proof only if the workflow matches the exact trusted base.
      const [before, after] = await Promise.all(
        [base, revision].map((ref) => read(`contents/${workflow}?ref=${ref}`)),
      );
      const sameWorkflow =
        before.type === 'file' &&
        after.type === 'file' &&
        sha.test(before.sha) &&
        before.sha === after.sha;
      let mode;
      let jobs;
      function requireJob(jobName) {
        const matching = jobs.filter((job) => job.name === jobName);
        const [job] = matching;
        assert(
          matching.length === 1 &&
            passed(job) &&
            job.head_sha === revision &&
            job.run_id === run.id &&
            job.run_attempt === run.run_attempt,
          `No passing ${jobName} in the current attempt`,
        );
        return job;
      }
      function requireSteps(jobName, ...stepNames) {
        const job = requireJob(jobName);
        for (const name of stepNames) {
          const steps = job.steps.filter((step) => step.name === name);
          assert(steps.length === 1 && passed(steps[0]), `Required step did not pass: ${name}`);
        }
      }
      const admission = `Enforce trusted venue admission (${base})`;
      if (sameWorkflow) {
        const result = await read(
          `actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`,
        );
        jobs = result.jobs;
        assert(
          Array.isArray(jobs) && result.total_count === jobs.length && jobs.length < 100,
          'Incomplete validation jobs',
        );
        const lane = requireJob('Select validation lanes');
        const markers = lane.steps.filter(({ name }) =>
          name.startsWith('Trusted venue replay mode ('),
        );
        // A PR admission run on an older policy cannot stand in for this reporter's policy.
        if (trustedRevision === base && markers.length) {
          const passing = markers.filter(passed);
          mode = /^Trusted venue replay mode \((none|focused|legacy)\)$/.exec(
            passing[0]?.name,
          )?.[1];
          assert(passing.length === 1 && mode, 'Invalid trusted replay mode');
          requireSteps('Select validation lanes', admission);
        }
      }
      if (!mode) {
        // Older runs and workflow edits cannot supply a trusted marker.
        const replayTests = new Set();
        const outcome = await compare({ repository, base, revision, replayTests });
        mode = replayTests.size
          ? 'focused'
          : outcome === 'reviewed-legacy-transition'
            ? 'legacy'
            : 'none';
      }
      const needsReplay = mode !== 'none';
      if (manual || needsReplay) {
        assert(sameWorkflow, 'Replay workflow differs from the trusted base');
        requireSteps('Select validation lanes', admission);
        if (needsReplay)
          requireSteps(
            'Node checks',
            'Run events and collector tests',
            ...(mode === 'focused' ? ['Run required venue replay'] : []),
          );
      }
      message = needsReplay ? 'Required venue replay passed' : 'No venue replay required';
      state = 'success';
    } catch (error) {
      // Manual recovery restores missing proof, never replaces a status on refusal.
      if (manual) throw error;
      state = 'failure';
      message = 'Venue replay not verified';
      failure = error;
    }
  }

  // An old delivery cannot certify a new head, base or attempt. GitHub statuses are
  // commit-scoped, so never post for an ambiguous association or use a branch ref.
  const [current, latest] = await Promise.all([openAtHead(), latestRun()]);
  if (
    current.length !== 1 ||
    current[0].number !== pr.number ||
    current[0].base.sha !== base ||
    current[0].head.ref !== pr.head.ref ||
    current[0].head.repo?.id !== pr.head.repo.id ||
    latest.id !== run.id ||
    latest.run_attempt !== run.run_attempt ||
    latest.status !== run.status ||
    latest.conclusion !== run.conclusion
  ) {
    assert(!manual, 'PR or validation attempt changed during recovery');
    return;
  }
  if (manual) await requireCurrentMain(base);
  const target_url = `https://github.com/${repository}/actions/runs/${run.id}/attempts/${run.run_attempt}`;
  const response = await fetcher(
    `https://api.github.com/repos/${repository}/statuses/${revision}`,
    {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        context,
        state,
        target_url,
        description: `${message} (PR #${pr.number}, base ${base})`,
      }),
    },
  );
  requireGitHubStatus(
    response,
    response.status === 201,
    `Could not publish venue replay status (HTTP ${response.status})`,
  );
  console.log(`${context}: ${state} for PR #${pr.number} at ${revision}; ${target_url}`);
  if (failure) throw failure;
  return state;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const event = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8'));
  let requests = 0;
  try {
    await reportReplayStatus({
      event,
      eventName: process.env.GITHUB_EVENT_NAME,
      ref: process.env.GITHUB_REF,
      trustedRevision: process.env.GITHUB_SHA,
      repository: process.env.GITHUB_REPOSITORY,
      token: process.env.GH_TOKEN,
      fetcher: (...args) => {
        requests++;
        return fetch(...args);
      },
    });
  } finally {
    console.log(`Venue replay GitHub REST requests: ${requests}`);
  }
}
