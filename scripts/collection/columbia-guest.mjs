import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import pin from './columbia-guest-pin.json' with { type: 'json' };

const collector = 'apps/event-collector';
const adapter = `${collector}/src/venues/columbia-theater/adapter.ts`;
const maintenance = `${collector}/src/maintenance`;
const worker = `${maintenance}/legacy-provider-worker.ts`;
const entry = `import { columbiaTheaterAdapter } from './${adapter}';
import { runLegacyProviderWorker } from './${worker}';
runLegacyProviderWorker(columbiaTheaterAdapter).catch(() => { process.exitCode = 1; process.stdin.pause(); });`;
const flags = [
  '--bundle',
  '--format=cjs',
  '--platform=node',
  '--target=node24',
  '--minify',
  '--keep-names',
  '--log-level=error',
  '--legal-comments=none',
  '--sourcefile=qualification.ts',
  '--alias:@raus-in-berlin/events=./packages/events/src/index.ts',
];
const configuration = [
  `${collector}/package.json`,
  `${collector}/src/venues/adapters.ts`,
  `${collector}/tsconfig.json`,
  'package.json',
  'packages/events/package.json',
  'packages/events/tsconfig.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'tsconfig.base.json',
  'tsconfig.json',
];
const runtime = [
  `${maintenance}/isolation.ts`,
  `${maintenance}/legacy-provider-isolation.ts`,
  `${maintenance}/legacy-provider.ts`,
];
const env = { PATH: '/usr/bin:/bin', HOME: '/nonexistent', GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C' };
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const identity = (value) => digest(JSON.stringify(value));

// Reconstruct the resolved graph with a pinned compiler. Never read the input list or any
// expected digest from the supplied artifact, and never evaluate the registry or guest here.
async function materialize(checkout, revision) {
  assert.match(revision ?? '', /^[a-f0-9]{40}$/, 'Expected a full checkout revision');
  assert.equal(process.platform + '/' + process.arch, 'linux/x64', 'Unsupported build platform');
  assert.equal(process.version, pin.hostNode, 'Unexpected host Node version');
  assert.equal(identity([entry, flags]), pin.recipe, 'Columbia bundle recipe drift');
  const cwd = await realpath(checkout);
  const git = (...args) =>
    execFileSync('git', ['--no-replace-objects', ...args], { cwd, env, timeout: 10000 });
  assert.equal(
    git('rev-parse', '--show-toplevel').toString().trim(),
    cwd,
    'Expected checkout root',
  );
  assert.equal(
    git('rev-parse', 'HEAD').toString().trim(),
    revision,
    'Unexpected checkout revision',
  );
  assert.equal(git('status', '--porcelain', '--untracked-files=all').length, 0, 'Dirty checkout');

  const store = 'node_modules/.pnpm/';
  const compiler = `${store}@esbuild+linux-x64@${pin.esbuild.version}/node_modules/@esbuild/linux-x64/bin/esbuild`;
  const tracked = new Set(
    git('ls-tree', '-rz', revision)
      .toString()
      .split('\0')
      .filter((line) => line.startsWith('100644 blob ') || line.startsWith('100755 blob '))
      .map((line) => line.slice(line.indexOf('\t') + 1)),
  );
  async function fileHash(path) {
    assert(!isAbsolute(path) && !path.split('/').includes('..'), `Unbound input: ${path}`);
    const dep = path.startsWith(store);
    const file = join(cwd, path);
    assert(
      (await lstat(file)).isFile() && (await realpath(file)) === file,
      `Nonregular input: ${path}`,
    );
    const hash = digest(await readFile(file));
    if (!dep) {
      assert(tracked.has(path), `Untracked input: ${path}`);
      assert.equal(hash, digest(git('show', `${revision}:${path}`)), `Source mismatch: ${path}`);
    }
    return hash;
  }
  const fingerprint = async (paths) =>
    identity(await Promise.all(paths.map(async (path) => [path, await fileHash(path)])));
  assert.equal(await fingerprint(runtime), pin.runtime, 'Columbia launcher/runtime drift');
  assert.equal(
    await fingerprint(configuration),
    pin.configuration,
    'Columbia build configuration drift',
  );
  assert.equal(await fileHash(compiler), pin.esbuild.sha256, 'Unexpected esbuild binary');

  const scratch = await mkdtemp(join(tmpdir(), 'columbia-bundle-'));
  try {
    const outfile = join(scratch, 'venue.cjs');
    const metafile = join(scratch, 'inputs.json');
    execFileSync(
      join(cwd, compiler),
      [...flags, `--outfile=${outfile}`, `--metafile=${metafile}`],
      {
        cwd,
        env,
        timeout: 15000,
        input: entry,
      },
    );
    const graph = JSON.parse(await readFile(metafile, 'utf8'));
    const outputs = Object.values(graph.outputs);
    assert.equal(outputs.length, 1, 'Expected one self-contained guest');
    assert(
      outputs[0].imports.every(({ path, external }) => external && isBuiltin(path)),
      'Unexpected runtime import',
    );
    const inputs = Object.keys(graph.inputs)
      .filter((path) => path !== 'qualification.ts')
      .sort();
    assert(
      inputs.includes(adapter) && inputs.includes(worker),
      'Missing Columbia guest entry modules',
    );
    assert.equal(
      await fingerprint(inputs),
      pin.inputs,
      'Columbia source or dependency graph drift',
    );
    const bytes = await readFile(outfile);
    assert.equal(bytes.length, pin.bundle.bytes, 'Columbia bundle size drift');
    assert.equal(digest(bytes), pin.bundle.sha256, 'Columbia bundle digest drift');
    return bytes;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export async function buildColumbiaGuest(checkout, revision, output) {
  const bytes = await materialize(checkout, revision);
  await mkdir(output);
  await writeFile(join(output, 'venue.cjs'), bytes, { flag: 'wx' });
  await writeFile(join(output, 'receipt.json'), JSON.stringify({ revision }) + '\n', {
    flag: 'wx',
  });
}

async function readArtifact(path, limit) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    assert((await file.stat()).isFile(), 'Expected a regular artifact file');
    const buffer = Buffer.alloc(limit + 1);
    const { bytesRead } = await file.read(buffer);
    assert(bytesRead <= limit, 'Oversized Columbia artifact');
    return buffer.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

/** Call from a trusted checkout of this module and its pin. Pass only returned bytes to the launcher. */
export async function verifyColumbiaGuest(checkout, revision, output) {
  const receipt = JSON.parse((await readArtifact(join(output, 'receipt.json'), 256)).toString());
  assert.deepEqual(receipt, { revision }, 'Stale or invalid Columbia bundle receipt');
  const bytes = await readArtifact(join(output, 'venue.cjs'), pin.bundle.bytes);
  assert.equal(bytes.length, pin.bundle.bytes, 'Unexpected Columbia artifact size');
  assert.equal(digest(bytes), pin.bundle.sha256, 'Untrusted Columbia artifact bytes');
  await materialize(checkout, revision);
  return bytes;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [action, checkout, revision, output] = process.argv.slice(2);
  assert(
    (action === 'build' || action === 'verify') && checkout && revision && output,
    'Usage: columbia-guest.mjs build|verify CHECKOUT REVISION OUTPUT',
  );
  await (action === 'build' ? buildColumbiaGuest : verifyColumbiaGuest)(checkout, revision, output);
  console.log(JSON.stringify({ action, revision, bundle: pin.bundle }));
}
