/** Opt-in offline fault proofs. No arguments/--list never writes or runs tests. */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { createWriteStream, renameSync, writeFileSync } from 'node:fs';
import { access, lstat, mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const outputRoot = join(root, '.local/ci/fault-probes');
const journalPath = join(outputRoot, 'active.json');
const controls = 'apps/web/src/components/filters/ProgrammeFilterControls.tsx';
const unitName =
  'OR within facets, AND between facets, independent genres, normalized search and overlap';
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const regexEscape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const story = (name, symptom) => ({ kind: 'story', name, symptom });
const independent = (symptom) => story('Independent Type And Genre', symptom);
const faults = [
  {
    id: 'unnamed-close',
    file: controls,
    from: 'aria-label={`Cancel ${label.toLowerCase()} changes`}',
    to: 'aria-label=""',
    targets: [story('Venues Open', 'button-name')],
  },
  {
    id: 'clear-focus',
    file: controls,
    from: "?.querySelector<HTMLButtonElement>('.fp-apply')\n                  ?.focus({ preventScroll: true });",
    to: "?.querySelector<HTMLButtonElement>('.fp-apply')\n                  ?.blur();",
    targets: [independent('clear action returns focus to Apply|toHaveFocus')],
  },
  {
    id: 'apply-unchanged',
    file: controls,
    from: 'onChange({ ...state, [key]: draft[key] });',
    to: 'onChange(state);',
    targets: [independent('toHaveTextContent[\\s\\S]*\\^3 events\\$[\\s\\S]*10 events')],
  },
  {
    id: 'cancel-commits',
    file: controls,
    from: 'setOpen(next ? key : undefined);',
    to: 'if (!next) onChange({ ...state, [key]: draft[key] }); setOpen(next ? key : undefined);',
    targets: [
      story(
        'Multiple Venues And Cancel',
        'toBeChecked|toHaveTextContent[\\s\\S]*\\^10 events\\$[\\s\\S]*7 events',
      ),
    ],
  },
  {
    id: 'clear-other-facet',
    file: controls,
    from: 'onChange({ ...state, [key]: draft[key] });',
    to: "onChange({ ...state, [key]: draft[key], ...(key === 'types' && !draft[key].length ? { genres: [] } : {}) });",
    targets: [independent('toHaveTextContent[\\s\\S]*\\^3 events\\$[\\s\\S]*10 events')],
  },
  {
    id: 'genre-uses-type',
    file: 'apps/web/src/lib/filter-state.ts',
    from: 'record.genres.some((id) => state.genres.includes(id))',
    to: 'record.types.some((id) => state.genres.includes(id))',
    targets: [
      { kind: 'unit', name: unitName, symptom: 'ERR_ASSERTION|AssertionError' },
      independent('toHaveTextContent[\\s\\S]*\\^Show 3 events\\$[\\s\\S]*Show 0 events'),
    ],
  },
  {
    id: 'inventory-omission',
    file: 'apps/web/src/lib/saved-programme.ts',
    from: 'addProgrammeFile(programme.index)',
    to: 'addProgrammeFile(programme.index.slice(0, -1))',
    targets: [
      {
        kind: 'build',
        name: 'complete public inventory',
        symptom: 'Initial and later payloads must match the validated public projection',
      },
    ],
  },
];

const invalidFailure =
  /Test timed out|Hook timed out|TimeoutError|ERR_MODULE_NOT_FOUND|Cannot find module|Failed to resolve import|Transform failed|SyntaxError|No test files found|No tests found|Unhandled Error/i;
let activeChild;
let journalForChild;
let forceKillTimer;
let interrupted = false;
function stopChild() {
  if (!activeChild) return;
  const child = activeChild;
  const kill = (signal) => {
    try {
      process.kill(-child.pid, signal);
    } catch {}
  };
  kill('SIGTERM');
  clearTimeout(forceKillTimer);
  forceKillTimer = setTimeout(() => kill('SIGKILL'), 5000);
}

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
function unchangedHead(sha) {
  assert.equal(git('rev-parse', 'HEAD'), sha, 'Candidate commit changed during fault proofs');
}
function cleanCandidate() {
  const branch = git('symbolic-ref', '--short', 'HEAD');
  assert(!['main', 'master'].includes(branch), 'Use a committed feature worktree, never main');
  assert.notEqual(
    resolve(root, git('rev-parse', '--git-dir')),
    resolve(root, git('rev-parse', '--git-common-dir')),
    'Use an isolated Git worktree',
  );
  assert.equal(
    git('status', '--porcelain', '--untracked-files=normal'),
    '',
    'Commit the candidate and preserve a clean worktree before running probes',
  );
  return git('rev-parse', 'HEAD');
}
async function toolchain() {
  assert.notEqual(process.platform, 'win32', 'Fault recovery requires POSIX process groups');
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  assert.equal(process.versions.node, pkg.engines.node, 'Use the repository-pinned Node version');
  assert.equal(
    execFileSync('pnpm', ['--version'], { cwd: root, encoding: 'utf8' }).trim(),
    pkg.packageManager.slice('pnpm@'.length),
    'Use the repository-pinned pnpm version',
  );
}
async function sourceWrite(file, bytes, expectedHash) {
  const temporary = join(outputRoot, `source-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, bytes, { flag: 'wx', mode: (await lstat(file)).mode & 0o777 });
    assert.equal(
      digest(await readFile(file)),
      expectedHash,
      'Source changed before atomic replacement',
    );
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}
function replaceOnce(bytes, fault) {
  const source = bytes.toString('utf8');
  assert.equal(
    source.split(fault.from).length - 1,
    1,
    `Expected exactly one ${fault.id} mutation anchor`,
  );
  return Buffer.from(source.replace(fault.from, fault.to));
}

// Gate execution until the child's process group is recorded for hard-kill recovery.
const gatedCommand = `
  import { spawn } from 'node:child_process';
  process.stdin.once('data', () => {
    const child = spawn(process.argv[1], process.argv.slice(2), { stdio: ['ignore', 'inherit', 'inherit'] });
    child.on('error', error => { console.error(error); process.exitCode = 1; });
    child.on('exit', (code, signal) => { if (signal) console.error('Command signal:', signal); process.exitCode = code ?? 1; });
  });
`;
function rememberGroup(pid) {
  if (!journalForChild) return;
  journalForChild.childGroup = pid;
  const temporary = `${journalPath}.next-${process.pid}`;
  writeFileSync(temporary, JSON.stringify(journalForChild, null, 2), { flag: 'w' });
  renameSync(temporary, journalPath);
}
async function command(binary, args, log, timeout = 120000) {
  const started = Date.now();
  const stream = createWriteStream(log, { flags: 'wx' });
  let timedOut = false,
    outputLimit = false,
    written = 0;
  return await new Promise((accept, reject) => {
    const child = spawn(
      process.execPath,
      ['--input-type=module', '-e', gatedCommand, binary, ...args],
      {
        cwd: root,
        env: {
          ...process.env,
          CI: 'true',
          NX_DAEMON: 'false',
          NX_NO_CLOUD: 'true',
          FORCE_COLOR: '0',
          NO_COLOR: '1',
        },
        detached: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    activeChild = child;
    let launchError, streamError;
    stream.once('error', (error) => {
      streamError = error;
      stopChild();
    });
    child.stdin.on('error', () => {});
    child.once('spawn', () => {
      try {
        rememberGroup(child.pid);
        child.stdin.end('run');
      } catch (error) {
        launchError = error;
        stopChild();
      }
    });
    const collect = (chunk) => {
      if (streamError) return;
      written += chunk.length;
      if (written > 8 * 1024 * 1024) {
        if (!outputLimit) {
          outputLimit = true;
          stopChild();
        }
        return;
      }
      stream.write(chunk);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    const timer = setTimeout(() => {
      timedOut = true;
      stopChild();
    }, timeout);
    child.once('error', (error) => {
      clearTimeout(timer);
      clearTimeout(forceKillTimer);
      activeChild = undefined;
      stream.end(() => reject(error));
    });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      clearTimeout(forceKillTimer);
      activeChild = undefined;
      if (streamError) {
        reject(streamError);
        return;
      }
      stream.end(() =>
        launchError
          ? reject(launchError)
          : accept({
              binary,
              args,
              code,
              signal,
              timedOut,
              outputLimit,
              milliseconds: Date.now() - started,
              log,
            }),
      );
    });
  });
}
function completed(result, restoring = false) {
  assert(
    !result.timedOut && !result.outputLimit && !result.signal && (restoring || !interrupted),
    'Probe interrupted, timed out or exceeded output limit; no coverage claim',
  );
}
async function targetRun(target, dir, label, expectedFailure, restoring = false) {
  const prefix = join(dir, label);
  if (target.kind === 'build') {
    const build = await command(
      'pnpm',
      [
        'exec',
        'nx',
        'run',
        '@raus-in-berlin/web:build',
        '--skip-nx-cache',
        '--output-style=static',
      ],
      `${prefix}-build.log`,
    );
    completed(build, restoring);
    assert.equal(
      build.code,
      0,
      'Build must pass; a compile failure does not prove inventory protection',
    );
    const result = await command(
      process.execPath,
      ['apps/web/scripts/verify-build.mjs'],
      `${prefix}-verify.log`,
    );
    completed(result, restoring);
    const text = await readFile(result.log, 'utf8');
    assert(
      !invalidFailure.test(text),
      'Infrastructure/import/timeout failure is not a valid fault proof',
    );
    assert.equal(
      result.code === 0,
      !expectedFailure,
      `Unexpected ${label} inventory-check outcome`,
    );
    if (expectedFailure)
      assert(
        new RegExp(target.symptom, 'i').test(text),
        'Inventory fault failed for an unexpected reason',
      );
    else
      assert(
        text.includes('Real-data homepage:'),
        'Inventory positive control did not reach the full programme assertion',
      );
    return { target: target.name, build, result, outcome: expectedFailure ? 'detected' : 'passed' };
  }
  const report = `${prefix}.json`;
  const args =
    target.kind === 'story'
      ? [
          '--filter',
          '@raus-in-berlin/web',
          'exec',
          'vitest',
          'run',
          '--config',
          'vitest.storybook.config.ts',
          'FilterConcepts.stories.tsx',
          '--project',
          '*dark-320*',
          '--testNamePattern',
          `^${regexEscape(target.name)}$`,
          '--reporter=json',
          `--outputFile=${report}`,
        ]
      : [
          '--test',
          '--test-reporter=tap',
          '--test-name-pattern',
          `^${regexEscape(target.name)}$`,
          'apps/web/scripts/filter-state.test.mjs',
        ];
  const result = await command(
    target.kind === 'story' ? 'pnpm' : process.execPath,
    args,
    `${prefix}.log`,
  );
  completed(result);
  const text = (await readFile(result.log, 'utf8')).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
  assert(
    !invalidFailure.test(text),
    'Infrastructure/import/timeout failure is not a valid fault proof',
  );
  assert.equal(result.code === 0, !expectedFailure, `Unexpected ${label} target outcome`);
  let failureText = text;
  if (target.kind === 'story') {
    const json = JSON.parse(await readFile(report, 'utf8'));
    const matches = json.testResults
      .flatMap((file) => file.assertionResults)
      .filter((test) => test.title === target.name || test.fullName === target.name);
    assert.equal(
      matches.length,
      1,
      'Expected exactly one named story; zero/extra selections cannot prove coverage',
    );
    assert.equal(
      matches[0].status,
      expectedFailure ? 'failed' : 'passed',
      'Named story did not have the expected assertion outcome',
    );
    failureText += '\n' + (matches[0].failureMessages ?? []).join('\n');
    assert(
      !invalidFailure.test(failureText),
      'Named story failed from infrastructure rather than its intended assertion',
    );
  } else {
    assert(
      new RegExp(
        `^\\s*${expectedFailure ? 'not ok' : 'ok'} \\d+ - ${regexEscape(target.name)}\\s*$`,
        'm',
      ).test(text),
      'Expected named unit test was not executed',
    );
  }
  if (expectedFailure) {
    assert(
      new RegExp(target.symptom, 'i').test(failureText),
      'Fault failed without its intended assertion/axe signature',
    );
    if (target.kind === 'story' && target.symptom !== 'button-name')
      assert(
        /AssertionError|expect\(/i.test(failureText),
        'Named story did not report an assertion failure',
      );
  }
  return { target: target.name, result, outcome: expectedFailure ? 'detected' : 'passed' };
}

async function restore(journal, dir) {
  assert.equal(journal.version, 1, 'Unsupported fault journal');
  assert.equal(journal.workspace, root, 'Journal belongs to another worktree');
  unchangedHead(journal.sha);
  const fault = faults.find((item) => item.id === journal.id);
  assert(fault && fault.file === journal.file, 'Unrecognized journal source target');
  const original = Buffer.from(journal.originalBase64, 'base64');
  assert.equal(digest(original), journal.originalHash, 'Backup hash mismatch');
  assert.equal(
    digest(execFileSync('git', ['show', `${journal.sha}:${fault.file}`], { cwd: root })),
    journal.originalHash,
    'Backup is not the committed candidate source',
  );
  assert.equal(
    digest(replaceOnce(original, fault)),
    journal.mutatedHash,
    'Journal mutation hash mismatch',
  );
  const file = join(root, fault.file);
  assert(
    (await lstat(file)).isFile() && !(await lstat(file)).isSymbolicLink(),
    'Refusing to restore a replaced/symlink source',
  );
  const current = digest(await readFile(file));
  assert(
    [journal.originalHash, journal.mutatedHash].includes(current),
    'Source changed beyond this probe; refusing to overwrite it',
  );
  if (current !== journal.originalHash) await sourceWrite(file, original, journal.mutatedHash);
  assert.equal(digest(await readFile(file)), journal.originalHash, 'Source restoration failed');
  journalForChild = journal;
  if (fault.targets.some((target) => target.kind === 'build')) {
    // A restored source is insufficient if dist still contains the omitted event.
    await targetRun(fault.targets[0], dir, 'restored-artifact', false, true);
  }
  await rm(journalPath);
  journalForChild = undefined;
}
async function runFault(fault, sha, dir) {
  unchangedHead(sha);
  assert.equal(cleanCandidate(), sha);
  const file = join(root, fault.file);
  assert((await lstat(file)).isFile() && !(await lstat(file)).isSymbolicLink());
  const original = await readFile(file),
    mutated = replaceOnce(original, fault);
  assert.equal(
    digest(execFileSync('git', ['show', `${sha}:${fault.file}`], { cwd: root })),
    digest(original),
  );
  const result = {
    id: fault.id,
    source: fault.file,
    sha,
    originalHash: digest(original),
    mutatedHash: digest(mutated),
    controls: [],
    faults: [],
  };
  for (const [index, target] of fault.targets.entries())
    result.controls.push(await targetRun(target, dir, `control-${index}`, false));
  assert(!interrupted, 'Interrupted before mutation');
  unchangedHead(sha);
  assert.equal(cleanCandidate(), sha);
  assert.equal(
    digest(await readFile(file)),
    result.originalHash,
    'Source changed during positive control',
  );
  const journal = {
    version: 1,
    workspace: root,
    pid: process.pid,
    sha,
    id: fault.id,
    file: fault.file,
    originalHash: result.originalHash,
    mutatedHash: result.mutatedHash,
    originalBase64: original.toString('base64'),
  };
  let handle;
  try {
    handle = await open(journalPath, 'wx');
    await handle.writeFile(JSON.stringify(journal, null, 2));
    await handle.sync();
    await handle.close();
    handle = undefined;
    journalForChild = journal;
    await sourceWrite(file, mutated, result.originalHash);
    for (const [index, target] of fault.targets.entries())
      result.faults.push(await targetRun(target, dir, `fault-${index}`, true));
  } finally {
    if (handle) await handle.close();
    // Only the process that acquired this journal may restore/remove it.
    if (await exists(journalPath)) {
      const saved = JSON.parse(await readFile(journalPath, 'utf8'));
      if (saved.pid === process.pid && saved.id === fault.id) await restore(journal, dir);
    }
  }
  assert.equal(digest(await readFile(file)), result.originalHash);
  assert.equal(cleanCandidate(), sha);
  await writeFile(join(dir, 'result.json'), JSON.stringify({ ...result, restored: true }, null, 2));
  return result;
}

async function main(args) {
  if (!args.length || (args.length === 1 && args[0] === '--list')) {
    console.log(
      JSON.stringify(
        faults.map(({ id, file, targets }) => ({
          id,
          file,
          targets: targets.map(({ name, kind, symptom }) => ({
            name,
            kind,
            expectedFailure: symptom,
          })),
        })),
        null,
        2,
      ),
    );
    return;
  }
  assert(
    ['--run', '--recover'].includes(args[0]) && args.length <= 2,
    'Usage: test-faults.mjs [--list | --run [all|ID] | --recover [active.json]]',
  );
  await toolchain();
  await mkdir(outputRoot, { recursive: true });
  assert.equal(
    execFileSync('git', ['check-ignore', '.local/ci/fault-probes'], {
      cwd: root,
      encoding: 'utf8',
    }).trim(),
    '.local/ci/fault-probes',
    'Evidence must remain ignored',
  );
  process.on('SIGINT', () => {
    interrupted = true;
    stopChild();
  });
  process.on('SIGTERM', () => {
    interrupted = true;
    stopChild();
  });
  if (args[0] === '--recover') {
    assert(
      !args[1] || resolve(args[1]) === journalPath,
      'Recover only this worktree’s active journal',
    );
    const journal = JSON.parse(await readFile(journalPath, 'utf8'));
    assert(Number.isInteger(journal.pid) && journal.pid > 1, 'Invalid journal owner');
    try {
      process.kill(journal.pid, 0);
      throw Error('Journal owner is still running; refusing concurrent recovery');
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
    if (journal.childGroup !== undefined) {
      assert(
        Number.isInteger(journal.childGroup) && journal.childGroup > 1,
        'Invalid recorded child group',
      );
      try {
        process.kill(-journal.childGroup, 0);
        throw Error(
          `Probe process group ${journal.childGroup} is still active; let it finish or stop it, then retry recovery`,
        );
      } catch (error) {
        if (error.code !== 'ESRCH') throw error;
      }
    }
    const dir = join(outputRoot, `recovery-${Date.now()}`);
    await mkdir(dir);
    await restore(journal, dir);
    console.log(
      'Committed source and any generated artifact restored; inspect git status before continuing.',
    );
    return;
  }
  assert(
    !(await exists(journalPath)),
    'Unfinished fault journal exists; inspect and use --recover before any new probe',
  );
  const selected =
    !args[1] || args[1] === 'all' ? faults : faults.filter((item) => item.id === args[1]);
  assert(selected.length, 'Unknown fault ID; use --list');
  const sha = cleanCandidate();
  const run = join(
    outputRoot,
    `${new Date().toISOString().replaceAll(':', '-')}-${randomUUID().slice(0, 8)}`,
  );
  await mkdir(run);
  const summary = { sha, node: process.versions.node, results: [] };
  try {
    for (const fault of selected) {
      const dir = join(run, fault.id);
      await mkdir(dir);
      summary.results.push(await runFault(fault, sha, dir));
      console.log(`${fault.id}: positive control passed, intended fault detected, source restored`);
    }
  } finally {
    await writeFile(join(run, 'summary.json'), JSON.stringify(summary, null, 2));
  }
  console.log(`Fault evidence: ${run}`);
}
await main(process.argv.slice(2)).catch((error) => {
  console.error(error.stack ?? error);
  process.exitCode = interrupted ? 130 : 1;
});
