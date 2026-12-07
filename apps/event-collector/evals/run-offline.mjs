import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { ModeSchema } from './lib/contracts.ts';
import { exportManifest } from './lib/export.ts';
import { EVALITE_VERSION, SDK_VERSION } from './lib/task.ts';
const cwd = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const mode = ModeSchema.parse(process.argv[2] ?? 'pass');
if (process.argv.length > 4)
  throw new Error(
    'Usage: run-offline.mjs [pass|threshold-fail|task-fail|scorer-fail] [output-root]',
  );
const outputRoot = resolve(
  process.argv[3] ?? join(cwd, '../../../.local/event-collector/evalite/offline'),
);
await mkdir(outputRoot, { recursive: true });
const directory = await mkdtemp(join(outputRoot, 'run-'));
const evaliteDirectory = dirname(require.resolve('evalite'));
const installed = JSON.parse(await readFile(join(evaliteDirectory, '../package.json'), 'utf8'));
if (installed.version !== EVALITE_VERSION) throw new Error('Evalite pin mismatch');
const sdkDirectory = dirname(require.resolve('@openrouter/sdk'));
const sdk = JSON.parse(await readFile(join(sdkDirectory, '../package.json'), 'utf8'));
if (sdk.version !== SDK_VERSION) throw new Error('SDK pin mismatch');
const vitest = JSON.parse(await readFile(require.resolve('vitest/package.json'), 'utf8'));
const runId = `run:evalite-offline-${randomUUID()}`;
const emptyEnv = join(directory, 'empty.env');
await writeFile(emptyEnv, '', { flag: 'wx', mode: 0o600 });
const guard = join(cwd, 'offline-guard.mjs');
// Explicit environment: no inherited credentials, endpoint overrides, preload hooks or .env discovery.
const env = {
  PATH: process.env.PATH ?? '',
  TMPDIR: process.env.TMPDIR ?? '/tmp',
  CI: '1',
  NO_COLOR: '1',
  TERM: 'dumb',
  BLE40_MODE: mode,
  BLE40_OUTPUT_DIRECTORY: directory,
  BLE40_RUN_ID: runId,
  DOTENV_CONFIG_PATH: emptyEnv,
  DOTENV_CONFIG_QUIET: 'true',
  NODE_OPTIONS: `--import=${pathToFileURL(guard).href}`,
};
const child = spawn(
  process.execPath,
  [
    join(evaliteDirectory, 'bin.js'),
    'run',
    'spike.eval.ts',
    '--threshold',
    '100',
    '--outputPath',
    join(directory, 'evalite.json'),
    '--hideTable',
  ],
  { cwd, env, detached: true, stdio: ['ignore', 'inherit', 'inherit'] },
);
let timedOut = false;
const timer = setTimeout(() => {
  timedOut = true;
  if (child.pid) process.kill(-child.pid, 'SIGKILL');
}, 30000);
const result = await new Promise((resolveExit, reject) => {
  child.on('error', reject);
  child.on('exit', (code, signal) => resolveExit({ code, signal }));
});
clearTimeout(timer);
const manifest = await exportManifest({
  directory,
  runId,
  mode,
  exitCode: result.code,
  signal: result.signal,
  vitestVersion: vitest.version,
  nodeVersion: process.versions.node,
  pnpmVersion: require('../../../package.json').engines.pnpm,
});
await writeFile(join(directory, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', {
  flag: 'wx',
  mode: 0o600,
});
console.log(
  JSON.stringify({
    manifest: join(directory, 'manifest.json'),
    engineExitCode: result.code,
    mode,
    timedOut,
  }),
);
process.exitCode =
  result.code === 0 &&
  !timedOut &&
  manifest.offlineGuard !== null &&
  manifest.frameworkExport !== null &&
  manifest.outcomes.every(
    (o) => o.taskStatus === 'success' && o.scorerStatus === 'success' && o.score === 1,
  )
    ? 0
    : 1;
