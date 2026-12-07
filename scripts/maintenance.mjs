import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
// No generation child exists during this build.
const build = spawnSync(
  'pnpm',
  ['exec', 'nx', 'run', '@raus-in-berlin/event-collector:build', '--output-style=static'],
  { cwd: root, stdio: 'inherit' },
);
if (build.status !== 0) process.exitCode = 1;
else {
  const args = process.argv.slice(2);
  if (args[0] === '--') args.shift();
  const child = spawn(
    process.execPath,
    [
      fileURLToPath(
        new URL('../apps/event-collector/dist/maintenance/command.js', import.meta.url),
      ),
      ...args,
    ],
    { cwd: root, stdio: 'inherit' },
  );
  // Keep the wrapper alive until the child finishes its own bounded cancellation/cleanup.
  const interrupt = () => child.kill('SIGINT'),
    terminate = () => child.kill('SIGTERM');
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', terminate);
  const remove = () => {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', terminate);
  };
  child.on('error', () => {
    remove();
    process.stderr.write('Maintenance process could not start.\n');
    process.exitCode = 1;
  });
  child.on('close', (code, signal) => {
    remove();
    process.exitCode = code ?? (signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : 1);
  });
}
