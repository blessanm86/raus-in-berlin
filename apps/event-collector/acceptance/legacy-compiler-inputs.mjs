import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { canonical, digest } from '../dist/maintenance/venue-data.js';

const MAX_BYTES = 8 * 1024 * 1024;
const order = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
const contained = (path) => path !== '..' && !path.startsWith('../') && !isAbsolute(path);
const textDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export async function collectLegacyCompilerInputs(root, snapshot, entry, compilerVersion) {
  const workspace = await realpath(snapshot);
  const installed = await realpath(root);
  const tsc = join(installed, 'node_modules/.bin/tsc');
  assert.equal(
    execFileSync(tsc, ['--version'], { encoding: 'utf8', timeout: 5_000 }).trim(),
    'Version ' + compilerVersion,
  );
  const paths = execFileSync(
    tsc,
    [
      '--ignoreConfig',
      '--listFilesOnly',
      '--module',
      'NodeNext',
      '--target',
      'ES2023',
      '--types',
      'node',
      entry,
    ],
    {
      cwd: workspace,
      encoding: 'utf8',
      timeout: 15_000,
      maxBuffer: 524_288,
    },
  )
    .trim()
    .split(/\r?\n/);
  assert(
    paths.length > 0 && paths.length <= 1024 && paths.every(isAbsolute),
    'Invalid baseline compiler file list',
  );

  const files = new Map();
  const directories = new Map();
  let bytes = 0;
  async function addFile(physical, path) {
    if (files.has(path)) return;
    const info = await stat(physical);
    assert(
      info.isFile() && info.size <= 524_288 && bytes + info.size <= MAX_BYTES,
      'Compiler input exceeds staging bounds',
    );
    const content = await readFile(physical);
    assert.equal(content.length, info.size, 'Compiler input changed while being read');
    bytes += content.length;
    files.set(path, { path, text: textDecoder.decode(content) });
    for (let parent = dirname(path); parent !== '.'; parent = dirname(parent)) {
      if (!directories.has(parent)) {
        const base = physical.slice(0, -path.length);
        directories.set(parent, join(base, parent));
      }
    }
  }
  function workspacePath(physical) {
    const local = relative(workspace, physical);
    if (contained(local)) return local;
    const path = relative(installed, physical);
    assert(contained(path), 'Compiler input is outside the trusted snapshot and installation');
    return path;
  }

  const expected = [];
  for (const path of paths) {
    const physical = await realpath(path);
    const identity = workspacePath(physical);
    if (
      /^node_modules\/\.pnpm\/@typescript\+typescript-[^/]+\/node_modules\/@typescript\/typescript-[^/]+\/lib\/lib\.[^/]+\.d\.ts$/.test(
        identity,
      )
    ) {
      expected.push('compiler/' + identity.split('/').at(-1));
      continue;
    }
    await addFile(physical, identity);
    expected.push('workspace/' + identity);
  }

  // Package boundaries and exports can influence resolution even when a file is not returned by --listFilesOnly.
  for (const [directory, physical] of [...directories]) {
    const manifest = join(physical, 'package.json');
    try {
      await addFile(manifest, directory + '/package.json');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  await addFile(join(workspace, 'package.json'), 'package.json');

  async function packageLinks(physical, path, links) {
    let entries;
    try {
      entries = await readdir(physical, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    for (const item of entries) {
      const name = item.name;
      if (name.startsWith('.')) continue;
      const child = join(physical, name);
      const location = path + '/' + name;
      if (item.isDirectory() && name.startsWith('@')) await packageLinks(child, location, links);
      if (!item.isSymbolicLink()) continue;
      const target = workspacePath(await realpath(child));
      if (directories.has(target)) links.push({ path: location, target });
    }
  }
  const links = [];
  const moduleDirs = new Set([
    'node_modules',
    'node_modules/.pnpm/node_modules',
    'apps/event-collector/node_modules',
    'packages/events/node_modules',
  ]);
  for (const path of directories.keys()) {
    if (/^node_modules\/\.pnpm\/[^/]+\/node_modules$/.test(path)) moduleDirs.add(path);
  }
  for (const path of moduleDirs) await packageLinks(join(installed, path), path, links);

  const sortedFiles = [...files.values()].sort(order);
  links.sort(order);
  expected.sort();
  const dependencyManifestHash = digest(
    canonical({
      files: sortedFiles
        .filter((file) => !file.path.endsWith('.ts') || file.path.endsWith('.d.ts'))
        .map(({ path, text }) => ({ path, sha256: digest(text) })),
      links,
      expected,
    }),
  );
  return { files: sortedFiles, links, expected, entry, bytes, dependencyManifestHash };
}
