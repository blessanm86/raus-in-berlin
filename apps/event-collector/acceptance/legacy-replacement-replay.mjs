import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstat, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { assertLegacyRuntimeImportsUnchanged } from '../dist/maintenance/legacy-replay.js';
import {
  LegacyReplacementBaselineSchema,
  planLegacyReplacement,
  verifyLegacyGitBaseline,
} from '../dist/maintenance/legacy-replacement.js';
import {
  LegacyWorkerAttemptReceiptSchema,
  verifyLegacyWorkerAttempt,
} from '../dist/maintenance/legacy-worker-receipt.js';
import { recordSyntheticLegacyAttempt } from './legacy-worker-receipt.mjs';
import { collectLegacyCompilerInputs } from './legacy-compiler-inputs.mjs';
import { COMPILER_VERSION } from '../dist/maintenance/compiler-pin.js';
import { canonical, digest, gitBlobSha } from '../dist/maintenance/venue-data.js';

const target = 'apps/event-collector/src/venues/gretchen/adapter.ts';
const expectedDependencyManifest =
  'def68629a6b88ff8b82f479c4e8b6a9970fc5bd6010e0cd2f563f2c9e3f27cfe';
const expectedBaselineCompilerManifest =
  '1d576c5e3d26ffbb62cde64571256f3326b6e81e02abd46d0167386e9e2ec652';
const manifests = [
  'package.json',
  'apps/event-collector/package.json',
  'packages/events/package.json',
];
const links = ['node_modules', 'apps/event-collector/node_modules', 'packages/events/node_modules'];

export async function prepareLegacyReplacementReplay({
  directory,
  root,
  commit,
  tree,
  inventory,
  pinned,
  build,
  external,
  runtime,
  compilerDirectory,
  recorded,
  preflightBaseline,
}) {
  const original = preflightBaseline ?? recorded?.baseline;
  const snapshot = join(directory, 'snapshot');
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
  );
  const git = (cwd, ...args) =>
    execFileSync('git', args, {
      cwd,
      env: { ...env, GIT_NO_REPLACE_OBJECTS: '1' },
      timeout: 15_000,
      stdio: 'pipe',
    });
  git(root, 'clone', '--quiet', '--shared', '--no-checkout', '--', root, snapshot);
  const checkedBaseline = original ? LegacyReplacementBaselineSchema.parse(original) : undefined;
  git(snapshot, 'update-ref', '--no-deref', 'HEAD', checkedBaseline?.commit ?? commit);

  const workspace = inventory.filter((file) => !file.path.startsWith('node_modules/.pnpm/'));
  for (const file of workspace) {
    const content = file.path.startsWith('apps/event-collector/acceptance/')
      ? await readFile(join(root, file.path))
      : pinned(file.path);
    assert.equal(digest(content), file.sha256);
    const path = join(snapshot, file.path);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content, { flag: 'wx' });
  }
  for (const path of manifests) await writeFile(join(snapshot, path), pinned(path), { flag: 'wx' });
  for (const path of links) await symlink(join(root, path), join(snapshot, path), 'dir');

  const before = pinned(target).toString('utf8');
  const pin = (path) => ({ path, gitBlobSha: gitBlobSha(pinned(path)) });
  const syntheticBaseline = {
    schemaVersion: 1,
    providerId: 'provider:gretchen',
    sourceIds: ['source:gretchen-programme'],
    providerDirectory: 'gretchen',
    registryHash: digest(pinned('apps/event-collector/src/venues/gretchen/definition.ts')),
    commit,
    tree,
    targets: [pin(target)],
    dependencies: workspace
      .filter(
        (file) => file.path !== target && !file.path.startsWith('apps/event-collector/acceptance/'),
      )
      .map((file) => pin(file.path)),
  };
  const baseline = checkedBaseline ?? LegacyReplacementBaselineSchema.parse(syntheticBaseline);
  assert.equal(
    baseline.providerId,
    syntheticBaseline.providerId,
    'Recorded baseline provider differs',
  );
  assert.equal(baseline.providerDirectory, syntheticBaseline.providerDirectory);
  assert.deepEqual(baseline.sourceIds, syntheticBaseline.sourceIds);
  assert.equal(baseline.registryHash, syntheticBaseline.registryHash);
  for (const file of baseline.targets) {
    assert(
      workspace.some((entry) => entry.path === file.path),
      'Recorded replacement target is outside the runtime graph',
    );
  }
  const baselineHash = digest(canonical(baseline));
  if (preflightBaseline) {
    verifyLegacyGitBaseline(snapshot, baseline);
    const {
      dependencyManifestHash,
      bytes: _bytes,
      ...compilerInput
    } = await collectLegacyCompilerInputs(
      root,
      snapshot,
      'apps/event-collector/acceptance/legacy-baseline-entry.ts',
      COMPILER_VERSION,
    );
    assert.equal(dependencyManifestHash, expectedDependencyManifest);
    const compilation = await runtime.compileFullSnapshot(compilerInput, compilerDirectory);
    assert.equal(compilation.status, 'passed');
    assert.equal(compilation.sourceManifestHash, expectedBaselineCompilerManifest);
    return null;
  }
  function replacement(source) {
    const artifactBytes = Buffer.from(
      JSON.stringify({
        schemaVersion: 1,
        format: 'legacy-typescript-replacement-v1',
        providerId: baseline.providerId,
        baselineHash,
        replacements: [{ path: target, beforeGitBlobSha: gitBlobSha(before), source }],
      }),
    );
    const plan = planLegacyReplacement({
      checkout: snapshot,
      baseline,
      artifactBytes,
      approvedArtifactHash: digest(artifactBytes),
    });
    const [file] = plan.replacements;
    assertLegacyRuntimeImportsUnchanged(before, file.source);
    return { ...plan, artifactBytes };
  }
  let workerAttempt;
  if (recorded) {
    workerAttempt = recorded;
  } else {
    assert.throws(
      () =>
        replacement(
          before +
            "\
import 'node:fs';\
",
        ),
      /changes the approved runtime import graph/,
    );
    assert.throws(
      () =>
        replacement(
          before +
            "\
void import('node:fs');\
",
        ),
      /dynamic module loading/,
    );
    // Generate a fixture through the SDK with an injected offline response.
    workerAttempt = await recordSyntheticLegacyAttempt(
      directory,
      baseline,
      replacement(
        before +
          '\
Object.freeze(gretchenAdapter);\
',
      ),
    );
    workerAttempt.attemptReceiptHash = await workerAttempt.store.save(
      LegacyWorkerAttemptReceiptSchema,
      workerAttempt.receipt,
    );
  }
  const { plan: candidate, origin } = await verifyLegacyWorkerAttempt(workerAttempt.store, {
    checkout: snapshot,
    baseline,
    approvedRequestHash: workerAttempt.approvedRequestHash,
    attemptReceiptHash: workerAttempt.attemptReceiptHash,
  });
  for (const file of candidate.replacements) {
    assertLegacyRuntimeImportsUnchanged(pinned(file.path).toString('utf8'), file.source);
  }
  const { bytes, dependencyManifestHash, ...compilerInput } = await collectLegacyCompilerInputs(
    root,
    snapshot,
    'apps/event-collector/acceptance/legacy-baseline-entry.ts',
    COMPILER_VERSION,
  );
  assert.equal(
    dependencyManifestHash,
    expectedDependencyManifest,
    'Compiler dependency manifest changed',
  );
  const originalCompile = await runtime.compileFullSnapshot(compilerInput, compilerDirectory);
  assert.equal(originalCompile.status, 'passed', JSON.stringify(originalCompile));

  assert.equal(
    originalCompile.sourceManifestHash,
    expectedBaselineCompilerManifest,
    'Baseline compiler bytes changed',
  );

  const replacements = new Map(candidate.replacements.map((file) => [file.path, file]));
  const overlay = (files) => ({
    ...compilerInput,
    files: compilerInput.files.map((file) =>
      files.has(file.path) ? { ...file, text: files.get(file.path) } : file,
    ),
  });
  for (const file of candidate.replacements) {
    assert(
      compilerInput.files.some(
        (source) => source.path === file.path && source.text === pinned(file.path).toString('utf8'),
      ),
      'Replacement target absent from compiler graph',
    );
  }
  const checked = await runtime.compileFullSnapshot(
    overlay(new Map(candidate.replacements.map((file) => [file.path, file.source]))),
    compilerDirectory,
  );
  assert.equal(checked.status, 'passed', JSON.stringify(checked));
  assert.equal(
    checked.resolutionHash,
    originalCompile.resolutionHash,
    'Candidate TypeScript resolution changed',
  );
  assert.notEqual(checked.sourceManifestHash, originalCompile.sourceManifestHash);
  let controls;
  if (!recorded) {
    const invalid = await runtime.compileFullSnapshot(
      overlay(
        new Map([
          [
            target,
            before +
              '\
const qualificationTypeError: string = 1;\
',
          ],
        ]),
      ),
      compilerDirectory,
    );
    assert.equal(invalid.code, 'strict-compilation-failed', JSON.stringify(invalid));
    assert.deepEqual(invalid.diagnosticCodes, [2322]);
    const drift = await runtime.compileFullSnapshot(
      {
        ...compilerInput,
        expected: compilerInput.expected.filter((path) => path !== 'workspace/' + target),
      },
      compilerDirectory,
    );
    assert.equal(drift.code, 'compiler-closure-mismatch');
    await assert.rejects(
      runtime.compileFullSnapshot(
        {
          ...compilerInput,
          links: [...compilerInput.links, { path: 'node_modules/escape', target: '../outside' }],
        },
        compilerDirectory,
      ),
    );
    controls = {
      extraImport: 'rejected',
      dynamicImport: 'rejected',
      invalidType: 'TS2322',
      resolutionDrift: drift.code,
      pathEscape: 'rejected',
    };
  }

  for (const file of candidate.replacements)
    await writeFile(join(snapshot, file.path), file.source);
  const built = await build(snapshot, 'legacy-replacement');
  assert.equal(Object.keys(built.metadata.outputs).length, 1);
  const actualExternal = [
    ...new Set(
      Object.values(built.metadata.outputs).flatMap((output) =>
        output.imports.map((edge) => edge.path),
      ),
    ),
  ].sort();
  assert.deepEqual(actualExternal, external, 'Candidate external dependencies changed');
  const originalInputs = new Map(inventory.map((file) => [file.path, file.sha256]));
  for (const [name, input] of Object.entries(built.metadata.inputs)) {
    const physical = resolve(snapshot, name);
    const path = relative(snapshot, physical);
    const identity = path.startsWith('../') ? relative(root, physical) : path;
    const expected = originalInputs.get(identity);
    const info = await lstat(physical);
    assert(expected && info.isFile() && info.size === input.bytes);
    assert.equal(
      digest(await readFile(physical)),
      replacements.get(identity)?.sourceHash ?? expected,
    );
    originalInputs.delete(identity);
  }
  assert.equal(originalInputs.size, 0, 'Candidate runtime input inventory changed');
  return {
    bundle: built.bundle,
    checkout: snapshot,
    baseline,
    workerAttempt,
    origin,
    report: {
      baselineHash,
      artifactHash: candidate.artifactHash,
      replacements: candidate.replacements.map(
        ({ path, beforeGitBlobSha, afterGitBlobSha, sourceHash }) => ({
          path,
          beforeGitBlobSha,
          afterGitBlobSha,
          sourceHash,
        }),
      ),
      compiler: {
        location: 'docker',
        bytes,
        dependencyManifestHash,
        baseline: originalCompile,
        candidate: checked,
      },
      ...(controls ? { controls } : {}),
    },
  };
}
