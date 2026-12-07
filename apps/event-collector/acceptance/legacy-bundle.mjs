import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export function legacyBundleBuilder(root, directory, entry) {
  const esbuild = join(root, 'node_modules/.pnpm/esbuild@0.28.2/node_modules/esbuild/bin/esbuild');
  assert.equal(execFileSync(esbuild, ['--version'], { encoding: 'utf8' }).trim(), '0.28.2');
  return async function build(checkout, label) {
    const output = join(directory, label + '.cjs');
    const metafile = join(directory, label + '.json');
    execFileSync(
      esbuild,
      [
        entry,
        '--bundle',
        '--platform=node',
        '--format=cjs',
        '--target=node24',
        '--minify',
        '--keep-names',
        '--legal-comments=none',
        '--tsconfig-raw={"compilerOptions":{"target":"ES2023","useDefineForClassFields":true}}',
        '--alias:@raus-in-berlin/events=./packages/events/src/index.ts',
        '--outfile=' + output,
        '--metafile=' + metafile,
        '--log-level=error',
      ],
      { cwd: checkout, stdio: 'pipe', timeout: 15_000 },
    );
    const stats = await lstat(output);
    assert(stats.isFile() && stats.size < 4 * 1024 * 1024);
    return {
      bundle: await readFile(output),
      metadata: JSON.parse(await readFile(metafile, 'utf8')),
    };
  };
}
