import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repository = 'blessanm86/raus-in-berlin';
const cwd = fileURLToPath(new URL('../..', import.meta.url));
const run = (command, ...args) =>
  execFileSync(command, args, { cwd, encoding: 'utf8', timeout: 120_000 }).trim();
const git = (...args) => run('git', ...args);
const gh = (...args) => run('gh', ...args);
const api = (path) => JSON.parse(gh('api', `repos/${repository}/${path}`));
const passed = (item) => item?.status === 'completed' && item.conclusion === 'success';

export function pendingCollection(request = api) {
  // Dispatchers run on PR branches. Check them first, then the main runs they create.
  for (const workflow of ['collector-recollect.yml', 'collector.yml']) {
    const branch = workflow === 'collector.yml' ? '&branch=main' : '';
    for (let page = 1; ; page++) {
      const { workflow_runs: runs, total_count } = request(
        `actions/workflows/${workflow}/runs?exclude_pull_requests=true&per_page=30&page=${page}${branch}`,
      );
      const pending = runs.find((run) => run.status !== 'completed');
      if (pending) return pending;
      if (page * 30 >= total_count) break;
      assert(runs.length, 'Incomplete collector workflow history');
    }
  }
}

export function shouldRebase({ fork, main, head, mergeable }, directory = cwd) {
  if (fork === main) return false;
  if (mergeable === false) return true;
  const paths = (commit) =>
    execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', `${fork}..${commit}`], {
      cwd: directory,
      encoding: 'utf8',
    })
      .split('\0')
      .filter(Boolean);
  const changedOnMain = new Set(paths(main));
  return paths(head).some((path) => changedOnMain.has(path));
}

export function replayMatches({ replay, web, repository, base, head, number, needsReplay }) {
  const description = needsReplay ? 'Required venue replay passed' : 'No venue replay required';
  return (
    passed(web) &&
    web.head_sha === head &&
    replay?.state === 'success' &&
    replay.description === `${description} (PR #${number}, base ${base})` &&
    replay.target_url ===
      `https://github.com/${repository}/actions/runs/${web.id}/attempts/${web.run_attempt}`
  );
}

async function main(args) {
  const [number] = args;
  assert(
    args.length === 1 && /^[1-9]\d*$/.test(number),
    'Usage: pnpm venue:ship <reviewed PR number>',
  );
  assert.equal(git('status', '--porcelain'), '', 'Commit or remove working tree changes first');
  const branch = git('symbolic-ref', '--short', 'HEAD');
  assert(branch !== 'main', 'Use the PR worktree, not main');
  const remoteRef = `refs/heads/${branch}`;
  for (const options of [[], ['--push']])
    assert.match(
      git('remote', 'get-url', ...options, 'origin'),
      /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)blessanm86\/raus-in-berlin(?:\.git)?$/,
      'origin must be the project repository',
    );
  const pull = () => api(`pulls/${number}`);
  const checkPR = (pr) =>
    assert(
      pr.state === 'open' &&
        !pr.draft &&
        pr.base.ref === 'main' &&
        pr.base.repo.full_name === repository &&
        pr.head.repo?.full_name === repository &&
        pr.head.ref === branch,
      'Expected an open, non-draft same-repository PR for this branch into main',
    );
  const pr = pull();
  checkPR(pr);
  git('fetch', 'origin', 'refs/heads/main:refs/remotes/origin/main', remoteRef);
  const mainHead = git('rev-parse', 'refs/remotes/origin/main^{commit}');
  assert.equal(api('git/ref/heads/main').object.sha, mainHead, 'Main advanced during fetch');
  assert.equal(
    git('ls-remote', 'origin', remoteRef).split(/\s/)[0],
    pr.head.sha,
    'PR head changed during fetch',
  );
  git('merge-base', '--is-ancestor', pr.head.sha, 'HEAD');
  const fork = git('merge-base', mainHead, 'HEAD');
  const rebase = shouldRebase({ fork, main: mainHead, head: 'HEAD', mergeable: pr.mergeable });
  if (rebase) {
    console.log(`Rebasing ${branch} on ${mainHead}`);
    git('rebase', mainHead);
  }
  const head = git('rev-parse', 'HEAD^{commit}');
  const comparisonBase = rebase ? mainHead : fork;
  assert(git('diff', '--name-only', `${comparisonBase}..${head}`), 'Nothing to ship');
  const policyRequiresReplay = (base) => {
    const policy = JSON.parse(
      run(process.execPath, 'scripts/model-policy/check.mjs', '--revision', head, '--base', base),
    );
    assert(policy.revision === head && policy.base === base, 'Unexpected local policy result');
    return policy.replayTests.length > 0 || policy.outcome === 'reviewed-legacy-transition';
  };
  const needsReplay = policyRequiresReplay(comparisonBase);
  if (head !== pr.head.sha) {
    git(
      'push',
      ...(rebase ? [`--force-with-lease=${remoteRef}:${pr.head.sha}`] : []),
      'origin',
      `${head}:${remoteRef}`,
    );
    console.log(`Pushed ${branch} at ${head}`);
  }
  console.log(`Waiting for checks for PR #${number} at ${head} (merge base ${comparisonBase})`);

  const deadline = Date.now() + 45 * 60_000;
  let awaitingPush = head !== pr.head.sha;
  while (Date.now() < deadline) {
    const current = pull();
    checkPR(current);
    if (awaitingPush && current.head.sha === pr.head.sha) {
      await setTimeout(2_000);
      continue;
    }
    awaitingPush = false;
    assert.equal(current.head.sha, head, 'PR head changed; inspect the new head before shipping');
    assert.notEqual(current.mergeable, false, 'GitHub reports a conflict; re-run venue:ship');
    const checks = JSON.parse(
      gh('pr', 'checks', number, '--repo', repository, '--json', 'name,state,bucket'),
    );
    const failing = checks.filter((check) => ['fail', 'cancel'].includes(check.bucket));
    assert(!failing.length, `Checks did not pass: ${failing.map(({ name }) => name).join(', ')}`);
    const required = ['Venue model policy', 'Web validation'];
    if (
      required.every((name) =>
        checks.some((check) => check.name === name && check.bucket === 'pass'),
      ) &&
      checks.every((check) => ['pass', 'skipping'].includes(check.bucket))
    ) {
      const { statuses } = api(`commits/${head}/status`);
      const replay = statuses.find(({ context }) => context === 'Venue replay / exact head');
      const { workflow_runs: runs } = api(
        `actions/workflows/web-deploy.yml/runs?event=pull_request&head_sha=${head}&per_page=100`,
      );
      const web = runs
        .filter(
          (candidate) =>
            candidate.head_repository?.full_name === repository &&
            candidate.head_branch === branch &&
            (!candidate.pull_requests.length ||
              candidate.pull_requests.some((link) => link.number === Number(number))),
        )
        .sort((a, b) => b.id - a.id)[0];
      // GitHub can advance the PR API's base without re-running checks. Bind to the
      // base that the exact-head reporter and trusted native job actually validated.
      const base = /, base ([a-f0-9]{40})\)$/.exec(replay?.description)?.[1];
      if (replay?.state === 'success' && base) {
        git('merge-base', '--is-ancestor', comparisonBase, base);
        git('merge-base', '--is-ancestor', base, mainHead);
        const replayRequired = base === comparisonBase ? needsReplay : policyRequiresReplay(base);
        assert(
          replayMatches({
            replay,
            web,
            repository,
            base,
            head,
            number,
            needsReplay: replayRequired,
          }),
          'Exact-head replay does not bind the expected PR, base and native attempt',
        );
        const { jobs } = api(
          `actions/runs/${web.id}/attempts/${web.run_attempt}/jobs?per_page=100`,
        );
        const lane = jobs.find(({ name }) => name === 'Select validation lanes');
        assert(
          passed(lane) &&
            lane.steps.some(
              (step) => step.name === `Enforce trusted venue admission (${base})` && passed(step),
            ),
          'Native check did not pass against the validated base',
        );
        const pending = pendingCollection();
        if (pending) {
          console.log(`Waiting for ${pending.status} collection: ${pending.html_url}`);
          await setTimeout(60_000);
          continue;
        }
        const final = pull();
        checkPR(final);
        assert(
          final.head.sha === head && api('git/ref/heads/main').object.sha === mainHead,
          'Base or head changed before merge',
        );
        assert.notEqual(final.mergeable, false, 'GitHub reports a conflict; re-run venue:ship');
        if (final.mergeable !== true) {
          await setTimeout(2_000);
          continue;
        }
        gh('pr', 'merge', number, '--repo', repository, '--squash', '--match-head-commit', head);
        const merged = pull();
        assert(merged.merged && merged.merge_commit_sha, 'Merge not confirmed; inspect the PR');
        console.log(`Merged ${merged.html_url} at ${merged.merge_commit_sha}`);
        return;
      }
      if (replay && replay.state !== 'pending')
        throw Error(
          'Exact-head replay is stale or does not bind the expected PR, base and native attempt',
        );
    }
    await setTimeout(15_000);
  }
  throw Error('Timed out waiting for exact-head checks; PR not merged');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  main(process.argv.slice(2)).catch((error) => {
    console.error(`Venue ship stopped: ${error.message}`);
    process.exitCode = 1;
  });
