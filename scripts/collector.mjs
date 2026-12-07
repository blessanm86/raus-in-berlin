import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const build = spawnSync(
  'pnpm',
  ['exec', 'nx', 'run', '@raus-in-berlin/event-collector:build', '--output-style=static'],
  { cwd: root, stdio: 'inherit' },
);
if (build.status !== 0) process.exitCode = 1;
else {
  const args = process.argv.slice(2);
  if (args[0] === '--') args.shift();
  const child = spawnSync(
    process.execPath,
    [fileURLToPath(new URL('../apps/event-collector/dist/cli/main.js', import.meta.url)), ...args],
    { cwd: root, stdio: 'inherit' },
  );
  process.exitCode = child.status ?? 1;
}
