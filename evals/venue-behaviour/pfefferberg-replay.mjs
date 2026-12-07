import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const collector = 'apps/event-collector';
const venue = `${collector}/src/venues/pfefferberg-theater`;
const allowed = ['adapter.ts', 'definition.ts', 'html.ts', 'normalize.ts'].map(
  (file) => `${venue}/${file}`,
);
const image = 'node@sha256:0d41de3612a3aab1befe508106436a86bb0231232050406ff9e850f1bf489ad0';

export function replayPfefferberg(base, directory, patch) {
  const arena = mkdtempSync(join(resolve(directory), 'pfefferberg-replay-'));
  try {
    chmodSync(arena, 0o755);
    const snapshot = execFileSync(
      'git',
      [
        'archive',
        base,
        'package.json',
        'vitest.config.mts',
        'tsconfig.base.json',
        'tests/offline-setup.ts',
        `${collector}/package.json`,
        `${collector}/src`,
        `${collector}/tests/fixtures/pfefferberg-audit`,
        'packages/events/package.json',
      ],
      { cwd: repo, maxBuffer: 32 * 1024 * 1024 },
    );
    execFileSync('tar', ['-x', '-C', arena], { input: snapshot });
    const test = `${collector}/tests/pfefferberg-eval-probe.test.ts`;
    copyFileSync(new URL('./pfefferberg-probe.test.ts', import.meta.url), join(arena, test));
    const fixture = `${collector}/tests/fixtures/pfefferberg-audit/retired-glaspalast-2026-12-05.json`;
    copyFileSync(join(repo, fixture), join(arena, fixture));
    if (patch) {
      try {
        const args = {
          cwd: arena,
          input: patch,
          encoding: 'utf8',
          env: {
            PATH: process.env.PATH,
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_CONFIG_GLOBAL: '/dev/null',
            GIT_CEILING_DIRECTORIES: dirname(arena),
          },
        };
        const paths = execFileSync('git', ['apply', '--numstat', '-z'], args)
          .split('\0')
          .filter(Boolean);
        if (
          !paths.length ||
          paths.some((row) => {
            const matched = /^\d+\t\d+\t(.+)$/.exec(row);
            return !matched || !allowed.includes(matched[1]);
          }) ||
          /^(?:new file mode|deleted file mode|old mode|new mode|rename (?:from|to)|copy (?:from|to)) /m.test(
            patch,
          )
        )
          return { error: 'patch-outside-venue-or-not-text' };
        execFileSync('git', ['apply', '--whitespace=nowarn'], args);
      } catch {
        return { error: 'patch-does-not-apply' };
      }
    }
    const deps = [
      'node_modules',
      `${collector}/node_modules`,
      'packages/events/node_modules',
      'packages/events/dist',
    ];
    if (spawnSync('docker', ['image', 'inspect', image], { stdio: 'ignore' }).status !== 0)
      return { error: 'legacy-replay-image-unavailable', unavailable: true };
    for (const dep of deps) mkdirSync(join(arena, dep), { recursive: true });
    const run = spawnSync(
      'docker',
      [
        'run',
        '--rm',
        '--pull=never',
        '--network=none',
        '--cap-drop=ALL',
        '--security-opt=no-new-privileges',
        '--read-only',
        '--tmpfs=/tmp:rw,noexec,nosuid,size=128m',
        '--memory=1g',
        '--cpus=2',
        '--pids-limit=96',
        '--user=65534:65534',
        '-e',
        'CI=1',
        '-e',
        'HOME=/tmp',
        '-v',
        `${arena}:/work:ro`,
        ...deps.flatMap((path) => ['-v', `${realpathSync(join(repo, path))}:/work/${path}:ro`]),
        '-w',
        `/work/${collector}`,
        image,
        'node',
        '/work/node_modules/vitest/vitest.mjs',
        'run',
        '--config',
        '../../vitest.config.mts',
        '--configLoader',
        'runner',
        '--no-cache',
        '--no-fsModuleCache',
        'tests/pfefferberg-eval-probe.test.ts',
      ],
      { encoding: 'utf8', maxBuffer: 256_000, timeout: 30_000 },
    );
    const log = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
    if (run.status === 0 && /2 passed/.test(log)) return { passed: true, log };
    if (
      run.status === 1 &&
      /1 failed/.test(log) &&
      /1 passed/.test(log) &&
      /required-detail-failed/.test(log)
    )
      return { passed: false, reproduced: true, log };
    if (run.status === 125 || run.error)
      return { error: 'legacy-replay-runtime-unavailable', unavailable: true, log };
    return { passed: false, log };
  } finally {
    rmSync(arena, { recursive: true, force: true });
  }
}
