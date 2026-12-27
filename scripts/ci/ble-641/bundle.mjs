import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

// Qualification only. The event's head is checked before this proof is run.
const revision = process.env.QUALIFICATION_HEAD;
assert.match(revision ?? '', /^[a-f0-9]{40}$/);
export const base = 'c6146cece471f8c2738952c8557162677068800e';
const version = '0.28.2';
const binaryHash = 'e1698a3d5c6c0798fee4fd3b5cc816651f460c63d390a7a26ea4beb0b1884100';
const map = 'apps/event-collector/src/venues/adapters.ts';
const adapter = 'apps/event-collector/src/venues/columbia-theater/adapter.ts';
const worker = 'apps/event-collector/src/maintenance/legacy-provider-worker.ts';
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
const env = { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: '/nonexistent', LC_ALL: 'C', TZ: 'UTC' };
export const digest = (v) => createHash('sha256').update(v).digest('hex');
function git(root, ...args) {
  return execFileSync('git', ['--no-replace-objects', ...args], { cwd: root, env, timeout: 10000 });
}
async function admittedFile(root, path) {
  const staged = join(root, path);
  assert(
    (await lstat(staged)).isFile() && (await realpath(staged)) === staged,
    `Nonregular source: ${path}`,
  );
  const bytes = await readFile(staged);
  assert(
    digest(bytes) === digest(git(root, 'show', `${revision}:${path}`)),
    `Source mismatch: ${path}`,
  );
  return bytes;
}

export async function build(root, output) {
  assert.equal(
    git(root, 'rev-parse', 'HEAD').toString().trim(),
    revision,
    'Unexpected source revision',
  );
  assert.equal(
    git(root, 'status', '--porcelain=v1', '--untracked-files=all').length,
    0,
    'Dirty source checkout',
  );
  const admission = JSON.parse(
    execFileSync(
      process.execPath,
      ['scripts/model-policy/check.mjs', '--revision', revision, '--base', base],
      { cwd: root, env, encoding: 'utf8', timeout: 30000 },
    ),
  );
  assert.equal(admission.outcome, 'unchanged-venues');
  assert.deepEqual(admission.replayTests, []);
  assert.equal(admission.revision, revision);
  for (const path of [adapter, worker, map, 'pnpm-lock.yaml']) await admittedFile(root, path);
  const compiler = join(
    root,
    `node_modules/.pnpm/@esbuild+linux-x64@${version}/node_modules/@esbuild/linux-x64/bin/esbuild`,
  );
  assert(digest(await readFile(compiler)) === binaryHash, 'Compiler hash mismatch');
  assert.equal(execFileSync(compiler, ['--version'], { env, encoding: 'utf8' }).trim(), version);
  const scratch = await mkdtemp(output + '-stage-');
  try {
    execFileSync(
      compiler,
      [
        ...flags,
        `--outfile=${join(scratch, 'venue.cjs')}`,
        `--metafile=${join(scratch, 'meta.json')}`,
      ],
      { cwd: root, env, timeout: 15000, input: entry },
    );
    const metadata = JSON.parse(await readFile(join(scratch, 'meta.json'), 'utf8'));
    assert.equal(Object.keys(metadata.outputs).length, 1);
    const [emitted] = Object.values(metadata.outputs);
    const unresolved = emitted.imports.filter(
      ({ path, external }) => !external || !isBuiltin(path),
    );
    assert.deepEqual(unresolved, [], 'Unexpected external runtime imports');
    const inputs = {};
    for (const path of Object.keys(metadata.inputs).sort()) {
      if (path === 'qualification.ts' || path === '<stdin>') continue;
      assert(!isAbsolute(path) && !path.split('/').includes('..'), `Unbound input: ${path}`);
      const dependency = path.startsWith('node_modules/.pnpm/');
      const file = dependency ? await realpath(join(root, path)) : null;
      if (dependency) assert(file.startsWith(join(root, 'node_modules/.pnpm') + sep));
      inputs[path] = digest(dependency ? await readFile(file) : await admittedFile(root, path));
    }
    assert(inputs[adapter] && inputs[worker]);
    const bytes = await readFile(join(scratch, 'venue.cjs'));
    assert.equal(bytes.length, emitted.bytes);
    assert(bytes.length > 0 && bytes.length <= 4 * 1024 * 1024);
    const receipt = {
      revision,
      admission,
      version,
      binaryHash,
      recipeHash: digest(JSON.stringify([entry, flags])),
      adapterMapHash: digest(await admittedFile(root, map)),
      lockHash: digest(await admittedFile(root, 'pnpm-lock.yaml')),
      inputs,
      bundleBytes: bytes.length,
      bundleHash: digest(bytes),
    };
    const serialized = JSON.stringify(receipt, null, 2) + '\n';
    await mkdir(output);
    await writeFile(join(output, 'venue.cjs'), bytes);
    await writeFile(join(output, 'receipt.json'), serialized);
    console.log(
      JSON.stringify({
        root,
        revision,
        admission: admission.outcome,
        inputs: Object.keys(inputs).length,
        dependencyInputs: Object.keys(inputs).filter((p) => p.startsWith('node_modules/.pnpm/'))
          .length,
        bundleBytes: bytes.length,
        bundleHash: receipt.bundleHash,
        receiptHash: digest(serialized),
        version,
        binaryHash,
      }),
    );
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export async function verify(root, output, expectedReceiptHash) {
  assert.equal(
    git(root, 'rev-parse', 'HEAD').toString().trim(),
    revision,
    'Unexpected source revision',
  );
  const receiptBytes = await readFile(join(output, 'receipt.json'));
  const receipt = JSON.parse(receiptBytes);
  assert.equal(receipt.revision, revision, 'Stale bundle revision');
  assert(digest(receiptBytes) === expectedReceiptHash, 'Untrusted receipt');
  const bytes = await readFile(join(output, 'venue.cjs'));
  assert(
    bytes.length === receipt.bundleBytes && digest(bytes) === receipt.bundleHash,
    'Bundle bytes do not match',
  );
  return bytes; // Runtime passes these same in-memory bytes to the existing launcher.
}

export async function selectLegacy(root, isolatedAdapter) {
  // The order/shape of this reviewed source map is pinned, then its static imports are
  // read as data. The selection does not evaluate a rewritten map or import Columbia.
  const source = await admittedFile(root, map);
  assert.equal(digest(source), '532f7e48daafadefd5687fe5c40c77e91f0078503a3ca6cf957139e500446337');
  const imports = [
    ...source.toString().matchAll(/^import \{(\w+)\} from '\.\/([a-z-]+\/adapter\.js)';$/gm),
  ];
  // bi-nuu and all other legacy IDs are taken from the admitted map, never a second list.
  assert.equal(imports.length, 14);
  const selected = await Promise.all(
    imports.map(async ([, name, path]) => {
      if (path === 'columbia-theater/adapter.js') return isolatedAdapter;
      const object = (
        await import(pathToFileURL(join(root, 'apps/event-collector/dist/venues', path)))
      )[name];
      assert(object?.definition.id && typeof object.collect === 'function');
      return object;
    }),
  );
  const values = Object.fromEntries(selected.map((object) => [object.definition.id, object]));
  assert.equal(Object.keys(values).length, selected.length);
  return values;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [root, output] = process.argv.slice(2).map((v) => resolve(v));
  await build(root, output);
}
