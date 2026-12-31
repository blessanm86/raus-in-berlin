// Chooses which Web checks and deployment lanes a change needs.
// Unknown inputs run full validation; production always packages fresh data.
import { execFileSync } from 'node:child_process';
import { appendFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { readPublicRelease } from './public-homepage.mjs';

export const LANES = ['browser', 'node', 'tooling'];
const all = (reason) => ({ browser: true, node: true, tooling: true, reasons: [reason] });

// First matching rule wins. `lanes: 'all'` forces every lane.
const RULES = [
  [/^\.github\//, 'all'],
  [/^scripts\/ci\//, 'all'],
  [
    /^(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|nx\.json|mise\.toml|vitest\.config\.mts|vercel\.json|\.vercelignore|\.gitattributes|tsconfig[^/]*\.json)$/,
    'all',
  ],
  [/^(tests|fixtures|schemas|config)\//, 'all'],
  [/^packages\/events\//, 'all'],
  [/^apps\/web\//, ['browser']],
  [/^apps\/event-collector\//, ['node', 'tooling']],
  // The web build and static packaging import or read these root scripts.
  [/^scripts\/(static-programme|prepare-vercel-output)(\.test)?\.mjs$/, ['browser', 'node']],
  [/^scripts\//, ['node', 'tooling']],
  [/^evals\//, ['tooling']],
  // Skill-eval grading reads the skill and the model/venue-worker docs.
  [/^\.agents\/skills\//, ['tooling']],
  [/^docs\/event-collector\//, ['tooling']],
  [/^(docs\/|\.agents\/|\.amp\/)/, []],
  [/^[^/]+\.md$/, []],
  [/^\.gitignore$/, []],
];
// Nx projects whose affected status selects a lane (dependency propagation).
const PROJECT_LANES = {
  '@raus-in-berlin/web': ['browser'],
  '@raus-in-berlin/event-collector': ['node'],
  '@raus-in-berlin/events': ['browser', 'node'],
  'root-scripts': ['node'],
  evals: ['tooling'],
};

/** Pure lane decision. `files` are repository paths changed between base and head. */
export function selectLanes({ event, files, affectedProjects }) {
  if (event !== 'pull_request' && event !== 'push')
    return all(`${event || 'unknown'} event runs every lane`);
  if (!Array.isArray(files) || !Array.isArray(affectedProjects))
    return all('change set unavailable');
  if (files.length === 0) return all('empty change set');
  const lanes = new Set(),
    reasons = [];
  for (const file of files) {
    const rule = RULES.find(([pattern]) => pattern.test(file));
    if (!rule) return all(`unclassified path ${file}`);
    if (rule[1] === 'all') return all(`${file} affects every lane`);
    rule[1].forEach((lane) => lanes.add(lane));
  }
  for (const project of affectedProjects) {
    const mapped = PROJECT_LANES[project];
    if (!mapped) return all(`unmapped Nx project ${project}`);
    mapped.forEach((lane) => lanes.add(lane));
  }
  for (const lane of LANES) reasons.push(`${lane}: ${lanes.has(lane) ? 'selected' : 'not needed'}`);
  return {
    browser: lanes.has('browser'),
    node: lanes.has('node'),
    tooling: lanes.has('tooling'),
    reasons,
  };
}

function changeSet(base, head, event) {
  const run = (cmd, args) =>
    execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (event === 'push') run('git', ['merge-base', '--is-ancestor', base, head]);
  // --no-renames lists both the old and new path of a move; -z keeps unusual paths unquoted.
  const files = run('git', ['diff', '--name-only', '--no-renames', '-z', `${base}...${head}`])
    .split('\0')
    .filter(Boolean);
  const affectedProjects = JSON.parse(
    run('pnpm', [
      'exec',
      'nx',
      'show',
      'projects',
      '--affected',
      `--base=${base}`,
      `--head=${head}`,
      '--json',
    ]),
  );
  return { files, affectedProjects };
}

// BLE-357: a main push whose tree is identical to a passing same-repo PR head
// reuses that run's validation results, never its deployment artifact.
const REUSE_WINDOW_MS = 24 * 60 * 60 * 1000;
const REUSABLE = {
  browser: 'Browser checks',
  node: 'Node checks',
  tooling: 'Tooling checks',
};

function matchingRun({ tree, repository, now, runs }) {
  return runs.find(
    (run) =>
      run.event === 'pull_request' &&
      run.status === 'completed' &&
      run.conclusion === 'success' &&
      run.head_repository?.full_name === repository &&
      run.head_commit?.tree_id === tree &&
      now - Date.parse(run.updated_at) <= REUSE_WINDOW_MS &&
      now >= Date.parse(run.updated_at),
  );
}

/** Pure: which lanes a push may skip, given PR runs (newest first) and the chosen run's jobs. */
export function selectReuse({ tree, repository, now, runs, jobsFor }) {
  const none = (reason) => ({
    browser: false,
    node: false,
    tooling: false,
    runId: null,
    reason,
  });
  if (!/^[a-f0-9]{40}$/.test(tree ?? '')) return none('current tree unknown');
  const match = matchingRun({ tree, repository, now, runs });
  if (!match) return none('no passing same-repo PR run with this tree in the last 24 h');
  const jobs = jobsFor(match.id);
  const passed = (name) =>
    jobs.filter((job) => job.name === name).length === 1 &&
    jobs.find((job) => job.name === name).conclusion === 'success';
  if (!passed('Web validation'))
    return none(`PR run ${match.id} has no single passing Web validation job`);
  return {
    browser: passed(REUSABLE.browser),
    node: passed(REUSABLE.node),
    tooling: passed(REUSABLE.tooling),
    runId: match.id,
    reason: `identical tree passed in PR run ${match.id}`,
  };
}

async function github(path, token) {
  const response = await fetch(`https://api.github.com/${path}`, {
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' },
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error(`GitHub API ${response.status}`);
  return response.json();
}

async function reuseForPush({ repository, token, head }) {
  const tree = execFileSync('git', ['rev-parse', `${head}^{tree}`], { encoding: 'utf8' }).trim();
  const now = Date.now();
  const since = new Date(now - REUSE_WINDOW_MS).toISOString();
  const { workflow_runs: runs } = await github(
    `repos/${repository}/actions/workflows/web-deploy.yml/runs?event=pull_request&status=success&created=%3E%3D${since}&per_page=100`,
    token,
  );
  const candidate = matchingRun({ tree, repository, now, runs });
  const jobs = candidate
    ? (
        await github(
          `repos/${repository}/actions/runs/${candidate.id}/attempts/${candidate.run_attempt}/jobs?per_page=100`,
          token,
        )
      ).jobs
    : [];
  return selectReuse({ tree, repository, now, runs, jobsFor: () => jobs });
}

export function releaseLanes({ event, ref, decision, reuse, dataOnly }) {
  const production = ref === 'refs/heads/main' && event !== 'pull_request';
  if (production && event === 'workflow_dispatch' && dataOnly)
    return {
      browser: false,
      node: false,
      tooling: false,
      release: true,
      reasons: ['data-only dispatch: build and verify the fresh R2 artifact without test lanes'],
    };
  const release = production && decision.browser;
  if (production && event === 'push' && reuse) {
    const reused = LANES.filter((lane) => decision[lane] && reuse[lane]);
    decision = {
      ...decision,
      ...Object.fromEntries(reused.map((lane) => [lane, false])),
      reasons: [...decision.reasons, `main push reuse: ${reuse.reason}`],
    };
  }
  return { ...decision, release };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {
    EVENT_NAME: event,
    BASE_SHA: base,
    HEAD_SHA: head,
    GITHUB_OUTPUT: output,
    GITHUB_STEP_SUMMARY: summary,
    GITHUB_REF: ref,
    GITHUB_REPOSITORY: repository,
    GH_TOKEN: token,
    DATA_ONLY: dataOnly,
  } = process.env;
  let decision, reuse;
  let compared = false;
  try {
    if (event === 'pull_request' || event === 'push') {
      if (![base, head].every((sha) => /^[a-f0-9]{40}$/.test(sha ?? '') && sha !== '0'.repeat(40)))
        throw new Error('missing or invalid comparison revision');
      decision = selectLanes({ event, ...changeSet(base, head, event) });
      compared = true;
    } else decision = selectLanes({ event });
  } catch (error) {
    decision = all(`selector failed (${error.message.split('\n')[0]}); running every lane`);
  }
  if (event === 'push' && ref === 'refs/heads/main' && compared && !decision.browser) {
    // A newer collector or docs push can supersede an upload without itself
    // changing the web tree. Use the live SHA only to add checks and a release.
    const { sha: live, reason } = await readPublicRelease(8_000);
    try {
      if (!live) decision.reasons.push(`release carry-forward unavailable: ${reason}`);
      else if (live !== base && live !== head) {
        const history = execFileSync('git', ['rev-list', '--first-parent', base], {
          encoding: 'utf8',
          maxBuffer: 16 * 1024 * 1024,
        }).split('\n');
        if (history.includes(live)) {
          const changes = changeSet(live, base, event);
          const outstanding = changes.files.length ? selectLanes({ event, ...changes }) : {};
          if (outstanding.browser) {
            for (const lane of LANES) decision[lane] ||= outstanding[lane];
            decision.reasons = [
              `outstanding web changes after live release ${live}; validating current main ${head}`,
            ];
          }
        } else decision.reasons.push('live release is not on the push base first-parent history');
      }
    } catch (error) {
      decision.reasons.push(`release carry-forward unavailable (${error.message.split('\n')[0]})`);
    }
  }
  if (
    event === 'push' &&
    ref === 'refs/heads/main' &&
    compared &&
    LANES.some((lane) => decision[lane])
  ) {
    try {
      reuse = await reuseForPush({ repository, token, head });
    } catch (error) {
      reuse = { reason: `reuse lookup failed (${error.message.split('\n')[0]})` };
    }
  }
  decision = releaseLanes({ event, ref, decision, reuse, dataOnly: dataOnly === 'true' });
  const lanes = [...LANES, 'release'];
  decision.reasons.push(
    `Running fresh: ${lanes.filter((lane) => decision[lane]).join(', ') || 'none'}`,
  );
  const lines = lanes.map((lane) => `${lane}=${decision[lane]}`);
  if (output) await appendFile(output, lines.join('\n') + '\n');
  if (summary)
    await appendFile(
      summary,
      `### Validation lanes\n\n${decision.reasons.map((r) => `- ${r}`).join('\n')}\n`,
    );
  console.log(JSON.stringify(decision));
}
