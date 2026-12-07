import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { COMPILER_VERSION } from '../dist/maintenance/compiler-pin.js';
import {
  createLegacySavedGraphIsolation,
  IsolationConfigSchema,
  LEGACY_SAVED_GRAPH_CAPTURE_BYTES,
} from '../dist/maintenance/isolation.js';
import { legacyBundleBuilder } from './legacy-bundle.mjs';
import { canonical, digest, gitBlobSha } from '../dist/maintenance/venue-data.js';
import { planLegacyReplacement } from '../dist/maintenance/legacy-replacement.js';
import { assertLegacyRuntimeImportsUnchanged } from '../dist/maintenance/legacy-replay.js';
import { collectLegacyCompilerInputs } from './legacy-compiler-inputs.mjs';

const [configPath, compilerDirectory, evidenceDirectory, ...extra] = process.argv.slice(2);
assert(
  configPath && compilerDirectory && evidenceDirectory && !extra.length,
  'Provide RUNTIME_JSON COMPILER_DIR PRIVATCLUB_EVIDENCE_DIRECTORY',
);
const root = fileURLToPath(new URL('../../../', import.meta.url));
const commit = 'acae4793b0139be2c0f135b332dc230985f47382';
const tree = 'feda4a2a7a980664b1efa64873eb272a4ef4580b';
const entry = 'apps/event-collector/acceptance/legacy-saved-graph-entry.ts';
const target = 'apps/event-collector/src/venues/privatclub/adapter.ts';
const oraclePin = 'a7b93d577884dd90725f22e4b55f19f6d2d13e1c1430858aae496c0ca0006f65';
const sidecars = [
  [
    'a21192e6-7220-4183-8a8e-36f1b1a4937c.json',
    'd3140af610c326034d8f4f2bc2dd3d591ec2718bda72801a16b14c40073bffca',
  ],
  [
    '33dd4b67-960e-4421-9bec-7d0983c9a255.json',
    'cbd6a18bb0bcea14789dec39cc37fa67fe2b9c88f2c6999561d19111cc334927',
  ],
];
const pins = {
  bundle: '51901b681bde03765c4135a19026af2e255ffc4f6a28ff65ae0880ba7b686585',
  inventory: '443e5c46373e3807d21b0068d3e8f4cf27d9b833920979b5f154b91f303dfbd6',
  compilerDependencies: 'b42ff618c2c93355ad03373d723c32684f333612fe945c62f12396d158266258',
  compilerSources: '91c49ce484459afefa0b3d61c8b2be1b7eb63e88f37219aa7fcae0ee1046b85c',
};
const gitEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
);
const gitAt = (cwd, ...args) =>
  execFileSync('git', args, {
    cwd,
    env: { ...gitEnv, GIT_NO_REPLACE_OBJECTS: '1' },
    timeout: 15_000,
    maxBuffer: 16 * 1024 * 1024,
  });
const git = (...args) => gitAt(root, ...args);
assert.equal(
  git('rev-parse', commit + '^{tree}')
    .toString()
    .trim(),
  tree,
);
const installedLockHash = digest(
  git('show', 'b933d5d02ad9d7172c55607e87f9bc28840a168b:pnpm-lock.yaml'),
);
assert.equal(
  digest(await readFile(join(root, 'pnpm-lock.yaml'))),
  installedLockHash,
  'Installed lockfile differs',
);

async function pinnedFile(directory, name, hash, maxBytes) {
  const path = join(directory, name);
  const stat = await lstat(path);
  assert(
    stat.isFile() && stat.size > 0 && stat.size <= maxBytes,
    'Replay input exceeds file bounds',
  );
  const bytes = await readFile(path);
  assert.equal(bytes.length, stat.size);
  assert.equal(digest(bytes), hash, 'Replay input differs from its pin');
  return bytes;
}

const retained = JSON.parse(
  await pinnedFile(evidenceDirectory, 'previous-good.json', oraclePin, 1024 * 1024),
);
assert.equal(retained.archiveArtifactId, 14501768709);
assert.equal(retained.observations, 112);
assert.equal(retained.acceptedMasterFacts.length, 112);
assert.deepEqual(retained.sourceOutcome.observations, retained.acceptedMasterFacts);
const captures = join(evidenceDirectory, 'captures');
const responses = await Promise.all(
  sidecars.map(async ([name, pin]) => {
    const provenance = JSON.parse(await pinnedFile(captures, name, pin, 4096));
    assert.equal(provenance.runId, retained.sourceRunId);
    assert.equal(provenance.attempts, 1);
    assert.match(provenance.sha256, /^[a-f0-9]{64}$/);
    const body = await pinnedFile(
      captures,
      provenance.sha256,
      provenance.sha256,
      LEGACY_SAVED_GRAPH_CAPTURE_BYTES,
    );
    assert.equal(body.length, provenance.bytes);
    return { ...provenance, body: body.toString('base64') };
  }),
);
assert.equal(responses.length, retained.requests);
assert.deepEqual(
  responses.map((response) => response.sha256).sort(),
  [...retained.captureHashes].sort(),
);
const expected = {
  requests: ['https://privatclub-berlin.de/', 'https://privatclub-berlin.de/events/2/'],
  captureHashes: [...retained.captureHashes].sort(),
  providerId: retained.providerId,
  disposition: retained.disposition,
  health: 'healthy',
  acceptedPartitions: 1,
  sourceOutcome: retained.sourceOutcome,
};
const runtime = createLegacySavedGraphIsolation(
  IsolationConfigSchema.parse(JSON.parse(await readFile(configPath))),
);
const directory = await mkdtemp(join(tmpdir(), 'legacy-saved-graph-'));
try {
  const snapshot = join(directory, 'snapshot');
  git('clone', '--quiet', '--shared', '--no-checkout', '--', root, snapshot);
  gitAt(snapshot, 'update-ref', '--no-deref', 'HEAD', commit);
  const paths = [
    'package.json',
    'tsconfig.base.json',
    'apps/event-collector/package.json',
    'packages/events/package.json',
    'packages/events/tsconfig.json',
    'apps/event-collector/src/venues/privatclub',
    'apps/event-collector/src/sources',
    'apps/event-collector/src/observability',
    'apps/event-collector/src/events',
    'apps/event-collector/src/parsing',
    'packages/events/src',
  ];
  const archive = git('archive', commit, '--', ...paths);
  execFileSync('tar', ['-xf', '-', '-C', snapshot], { input: archive, timeout: 15_000 });
  await mkdir(join(snapshot, 'apps/event-collector/acceptance'));
  await writeFile(join(snapshot, entry), await readFile(join(root, entry)), { flag: 'wx' });
  for (const path of ['node_modules', 'packages/events/node_modules']) {
    await symlink(join(root, path), join(snapshot, path), 'dir');
  }

  const appModules = 'apps/event-collector/node_modules';
  await mkdir(join(snapshot, appModules, '@raus-in-berlin'), { recursive: true });
  for (const name of await readdir(join(root, appModules))) {
    if (name.startsWith('.') || name === '@raus-in-berlin') continue;
    await symlink(join(root, appModules, name), join(snapshot, appModules, name));
  }
  await symlink(
    join(snapshot, 'packages/events'),
    join(snapshot, appModules, '@raus-in-berlin/events'),
  );
  execFileSync(join(root, 'node_modules/.bin/tsc'), ['--build', 'packages/events/tsconfig.json'], {
    cwd: snapshot,
    timeout: 15_000,
    stdio: 'pipe',
  });

  const build = legacyBundleBuilder(root, directory, entry);
  const {
    bundle,
    metadata: { inputs, outputs },
  } = await build(snapshot, 'legacy-baseline');
  assert.equal(Object.keys(outputs).length, 1);
  assert(
    Object.values(outputs).every((output) => output.imports.every((edge) => isBuiltin(edge.path))),
  );
  async function runtimeInventory(inputs) {
    const inventory = [];
    for (const name of Object.keys(inputs)) {
      const physical = resolve(snapshot, name);
      const local = relative(snapshot, physical);
      const path = local.startsWith('../') ? relative(root, physical) : local;
      assert(
        path.startsWith('node_modules/.pnpm/') ||
          paths.some((prefix) => path.startsWith(prefix + '/')) ||
          path === entry,
        'Unapproved runtime input ' + path,
      );
      inventory.push({ path, sha256: digest(await readFile(physical)) });
    }
    inventory.sort((a, b) => a.path.localeCompare(b.path, 'en'));
    return inventory;
  }
  const inventory = await runtimeInventory(inputs);
  const workspace = inventory.filter(
    ({ path }) => path !== entry && !path.startsWith('node_modules/'),
  );
  const blob = (path) => ({
    path,
    gitBlobSha: git('rev-parse', commit + ':' + path)
      .toString()
      .trim(),
  });
  const definition = 'apps/event-collector/src/venues/privatclub/definition.ts';
  const baseline = {
    schemaVersion: 1,
    providerId: 'provider:privatclub',
    sourceIds: ['source:privatclub-programme'],
    providerDirectory: 'privatclub',
    registryHash: digest(git('show', commit + ':' + definition)),
    commit,
    tree,
    targets: [blob(target)],
    dependencies: workspace.filter((file) => file.path !== target).map((file) => blob(file.path)),
  };
  const { bytes, dependencyManifestHash, ...compilerInput } = await collectLegacyCompilerInputs(
    root,
    snapshot,
    entry,
    COMPILER_VERSION,
  );
  const observedPins = {
    bundle: digest(bundle),
    inventory: digest(canonical(inventory)),
    compilerDependencies: dependencyManifestHash,
    compilerSources: digest(
      JSON.stringify({
        files: compilerInput.files.map(({ path, text }) => ({ path, sha256: digest(text) })),
        links: compilerInput.links,
      }),
    ),
  };
  assert.deepEqual(observedPins, pins, 'Reviewed compiler or runtime graph differs');

  const proof = await runtime.verify();
  assert(proof.verified, proof.code);
  const compiler = await runtime.compileFullSnapshot(compilerInput, compilerDirectory);
  assert.equal(compiler.status, 'passed', JSON.stringify(compiler));
  assert.equal(compiler.sourceManifestHash, observedPins.compilerSources);
  const originalSource = await readFile(join(snapshot, target), 'utf8');
  const targetBlob = baseline.targets[0].gitBlobSha;
  assert.equal(gitBlobSha(originalSource), targetBlob);
  const withTarget = (source) => ({
    ...compilerInput,
    files: compilerInput.files.map((file) =>
      file.path === target ? { ...file, text: source } : file,
    ),
  });
  function preflight(path, beforeGitBlobSha, source) {
    const artifactBytes = Buffer.from(
      JSON.stringify({
        schemaVersion: 1,
        format: 'legacy-typescript-replacement-v1',
        providerId: baseline.providerId,
        baselineHash: digest(canonical(baseline)),
        replacements: [{ path, beforeGitBlobSha, source }],
      }),
    );
    const plan = planLegacyReplacement({
      checkout: snapshot,
      baseline,
      artifactBytes,
      approvedArtifactHash: digest(artifactBytes),
    });
    assertLegacyRuntimeImportsUnchanged(originalSource, plan.replacements[0].source);
    return plan;
  }
  // Exercise the installer with a synthetic, behavior-preserving replacement.
  const source = originalSource + '\nObject.freeze(privatclubAdapter);\n';
  const plan = preflight(target, targetBlob, source);
  assert.throws(
    () => preflight(definition, blob(definition).gitBlobSha, source),
    /duplicate, unowned, or differs/,
  );
  assert.throws(() => preflight(target, '0'.repeat(40), source), /duplicate, unowned, or differs/);
  assert.throws(
    () => preflight(target, targetBlob, source + "\nimport 'node:fs';\n"),
    /changes the approved runtime import graph/,
  );
  const compiledCandidate = await runtime.compileFullSnapshot(
    withTarget(source),
    compilerDirectory,
  );
  assert.equal(compiledCandidate.status, 'passed', JSON.stringify(compiledCandidate));
  assert.equal(compiledCandidate.resolutionHash, compiler.resolutionHash);
  assert.notEqual(compiledCandidate.sourceManifestHash, compiler.sourceManifestHash);
  const wrongType = await runtime.compileFullSnapshot(
    withTarget(originalSource + '\nconst qualificationTypeError: string = 1;\n'),
    compilerDirectory,
  );
  assert.equal(wrongType.code, 'strict-compilation-failed', JSON.stringify(wrongType));
  assert.deepEqual(wrongType.diagnosticCodes, [2322]);
  const drift = await runtime.compileFullSnapshot(
    {
      ...compilerInput,
      expected: compilerInput.expected.filter((path) => path !== 'workspace/' + target),
    },
    compilerDirectory,
  );
  assert.equal(drift.code, 'compiler-closure-mismatch');

  const code = "export {parse} from './legacy-baseline.cjs';";
  function request(id, graph) {
    const body = JSON.stringify({
      runId: retained.sourceRunId,
      referenceTime: retained.sourceOutcome.startedAt,
      scope: retained.scope,
      responses: graph,
    });
    return {
      schemaVersion: 1,
      artifact: { language: 'javascript-module', code, sha256: digest(code) },
      fixtures: [{ id, body, sha256: digest(body) }],
    };
  }
  const good = request('previous-good', responses);
  const execute = (input) => runtime.executeLegacyBaselineDigest(input, bundle, pins.bundle);
  const match = await execute(good);
  assert.equal(match.status, 'accepted', match.code);
  const actualHash = match.value.results[0].value.sha256;
  const expectedHash = digest(canonical(expected));
  assert.equal(
    actualHash,
    expectedHash,
    'Previous-good outcome differs from the independent retained result',
  );
  const controls = {};
  for (const [id, graph, rejection] of [
    ['wrong-order', [...responses].reverse(), 'request-mismatch'],
    ['missing-response', responses.slice(0, 1), 'missing-response'],
    ['extra-response', [...responses, responses[1]], 'unconsumed-response'],
    [
      'wrong-accept',
      [{ ...responses[0], requestAccept: 'application/json' }, responses[1]],
      'request-mismatch',
    ],
    ['wrong-bytes', [{ ...responses[0], body: responses[1].body }, responses[1]], 'body-mismatch'],
  ]) {
    const result = await execute(request(id, graph));
    assert.equal(result.status, 'accepted', result.code);
    const hash = result.value.results[0].value.sha256;
    assert.equal(hash, digest(canonical({ rejected: rejection })), id);
    assert.notEqual(hash, expectedHash);
    controls[id] = rejection;
  }
  assert.deepEqual(
    await runtime.executeLegacyBaselineDigest(good, Buffer.from('drift'), pins.bundle),
    { status: 'rejected', code: 'baseline-bundle-pin-mismatch' },
  );
  const wrongOracle = {
    ...expected,
    sourceOutcome: {
      ...expected.sourceOutcome,
      observations: expected.sourceOutcome.observations.slice(1),
    },
  };
  assert.notEqual(actualHash, digest(canonical(wrongOracle)));
  await writeFile(join(snapshot, target), plan.replacements[0].source);
  const candidate = await build(snapshot, 'synthetic-replacement');
  assert.deepEqual(
    await runtimeInventory(candidate.metadata.inputs),
    inventory.map((file) =>
      file.path === target ? { ...file, sha256: plan.replacements[0].sourceHash } : file,
    ),
  );
  const imports = (metadata) => Object.values(metadata.outputs).flatMap((output) => output.imports);
  assert.deepEqual(imports(candidate.metadata), imports({ outputs }));
  const candidateHash = digest(candidate.bundle);
  assert.notEqual(candidateHash, pins.bundle);
  const replayedCandidate = await runtime.executeLegacyBaselineDigest(
    good,
    candidate.bundle,
    candidateHash,
  );
  assert.deepEqual(replayedCandidate, match);
  console.log(
    JSON.stringify(
      {
        commit,
        tree,
        oraclePin,
        installedLockHash,
        pins: observedPins,
        compilerBytes: bytes,
        compiler,
        syntheticCandidate: {
          baselineHash: plan.baselineHash,
          artifactHash: plan.artifactHash,
          bundleHash: candidateHash,
          compiler: compiledCandidate,
        },
        runtimeImage: proof.imageId,
        probeHashes: proof.probeHashes,
        actualHash,
        expectedHash,
        controls: {
          ...controls,
          wrongType: wrongType.diagnosticCodes,
          drift: drift.code,
          wrongTarget: 'rejected',
          wrongBlob: 'rejected',
          addedImport: 'rejected',
        },
        productionEligible: false,
      },
      null,
      2,
    ),
  );
} finally {
  await rm(directory, { recursive: true, force: true });
}
