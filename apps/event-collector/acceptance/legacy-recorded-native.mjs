import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { COMPILER_VERSION } from '../dist/maintenance/compiler-pin.js';
import {
  createHostedLegacyReplay,
  createLegacySavedGraphIsolation,
  IsolationConfigSchema,
} from '../dist/maintenance/isolation.js';
import {
  LegacyReplacementBaselineSchema,
  verifyLegacyGitBaseline,
} from '../dist/maintenance/legacy-replacement.js';
import { assertLegacyRuntimeImportsUnchanged } from '../dist/maintenance/legacy-replay.js';
import { verifyLegacyWorkerAttempt } from '../dist/maintenance/legacy-worker-receipt.js';
import {
  loadNativeControlFixture,
  loadNativeReplayFixture,
  NativeControlCaseSchema,
  planNativeReplay,
} from '../dist/maintenance/recorded-native-replay.js';
import {
  COLUMBIA_ARCHIVES,
  COLUMBIA_NATIVE_DRIVER,
  planColumbiaNativeReplay,
} from '../dist/maintenance/columbia-native-replay.js';
import {
  PRIVATCLUB_PREFIX_DRIVER,
  PRIVATCLUB_PREVIOUS_COMMIT,
  planPrivatclubPrefixReplay,
} from '../dist/maintenance/privatclub-prefix-replay.js';
import { canonical, digest } from '../dist/maintenance/venue-data.js';
import controlProfiles from './legacy-native-control-profiles.json' with { type: 'json' };
import { legacyBundleBuilder } from './legacy-bundle.mjs';
import { collectLegacyCompilerInputs } from './legacy-compiler-inputs.mjs';
import { recordLegacyWorkerReplay } from './legacy-worker-receipt.mjs';
import { git } from '../../../scripts/model-policy/verify-repair-merge.mjs';

const acceptance = 'apps/event-collector/acceptance/';
const privatclubEntry = acceptance + 'legacy-recorded-native-entry.ts';
const controlEntry = acceptance + 'legacy-native-control-entry.ts';
const controlAdapter = acceptance + 'native-control-adapter.ts';
const venueRoot = 'apps/event-collector/src/venues/';
const workspacePaths = [
  'package.json',
  'pnpm-lock.yaml',
  'tsconfig.base.json',
  'apps/event-collector/package.json',
  'apps/event-collector/src',
  'packages/events/package.json',
  'packages/events/tsconfig.json',
  'packages/events/src',
];
const run = (cwd, executable, args, options = {}) =>
  execFileSync(executable, args, {
    cwd,
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
      GIT_NO_REPLACE_OBJECTS: '1',
    },
    stdio: 'pipe',
    timeout: 15_000,
    maxBuffer: 16 * 1024 * 1024,
    ...options,
  });

async function snapshotFor(root, checkout, commit, directory, entry, profile) {
  const snapshot = join(directory, 'snapshot');
  run(root, 'git', ['clone', '--quiet', '--shared', '--no-checkout', '--', checkout, snapshot]);
  run(snapshot, 'git', ['update-ref', '--no-deref', 'HEAD', commit]);
  const archive = run(snapshot, 'git', ['archive', commit, '--', ...workspacePaths]);
  run(snapshot, 'tar', ['-xf', '-'], { input: archive });
  await mkdir(join(snapshot, 'apps/event-collector/acceptance'));
  await writeFile(join(snapshot, entry), await readFile(join(root, entry)), { flag: 'wx' });
  if (profile) {
    const { providerDirectory, adapterExport, host, maxRequests, responseBytes, sourceFunction } =
      profile;
    await writeFile(
      join(snapshot, controlAdapter),
      `export { ${adapterExport} as adapter } from '../src/venues/${providerDirectory}/adapter.js';\n` +
        `export const host = ${JSON.stringify(host)}, maxRequests = ${maxRequests}, responseBytes = ${responseBytes}, ` +
        `sourceFunction = ${JSON.stringify(sourceFunction)};\n`,
      { flag: 'wx' },
    );
  }
  for (const path of ['node_modules', 'packages/events/node_modules']) {
    await symlink(join(root, path), join(snapshot, path), 'dir');
  }
  const modules = 'apps/event-collector/node_modules';
  await mkdir(join(snapshot, modules, '@raus-in-berlin'), { recursive: true });
  for (const name of await readdir(join(root, modules))) {
    if (!name.startsWith('.') && name !== '@raus-in-berlin') {
      await symlink(join(root, modules, name), join(snapshot, modules, name));
    }
  }
  await symlink(
    join(snapshot, 'packages/events'),
    join(snapshot, modules, '@raus-in-berlin/events'),
  );
  run(snapshot, join(root, 'node_modules/.bin/tsc'), ['--build', 'packages/events/tsconfig.json']);
  return snapshot;
}

async function inventoryFor(root, snapshot, metadata, entry) {
  assert.equal(Object.keys(metadata.outputs).length, 1);
  const imports = Object.values(metadata.outputs)
    .flatMap((output) => output.imports.map((edge) => edge.path))
    .sort();
  assert(imports.every(isBuiltin));
  const inventory = [];
  for (const name of Object.keys(metadata.inputs)) {
    const physical = resolve(snapshot, name);
    const local = relative(snapshot, physical);
    const path = local.startsWith('../') ? relative(root, physical) : local;
    assert(
      path.startsWith('node_modules/.pnpm/') ||
        path === entry ||
        (entry === controlEntry && path === controlAdapter) ||
        path.startsWith('apps/event-collector/src/') ||
        path.startsWith('packages/events/src/'),
    );
    const stat = await lstat(physical);
    assert(stat.isFile() && stat.size <= 524_288);
    inventory.push({ path, sha256: digest(await readFile(physical)) });
  }
  inventory.sort((a, b) => a.path.localeCompare(b.path, 'en'));
  assert(inventory.length > 0 && inventory.length <= 1024);
  return { imports, inventory };
}

export async function runRecordedNativeReplay(options) {
  return runNativeReplay(options);
}

async function runNativeReplay(
  {
    root,
    checkout,
    baseline,
    pins,
    cases,
    store,
    runtimePath,
    hosted = false,
    compilerDirectory,
    attempt,
    gate,
    onCandidateRejection,
    inspect = false,
    profile,
  },
  archivedPrevious,
) {
  const privatclubPrefix = gate?.driver === PRIVATCLUB_PREFIX_DRIVER;
  const columbia = gate?.driver === COLUMBIA_NATIVE_DRIVER;
  if (hosted) assert(gate?.driver === 'privatclub-native-v1' && !profile && !runtimePath);
  if (columbia) {
    assert(!profile && !inspect);
    profile = controlProfiles['columbia-theater'];
  }
  const slug = profile?.providerDirectory ?? 'privatclub';
  const provider = venueRoot + slug + '/';
  const entry = profile ? controlEntry : privatclubEntry;
  assert.equal(baseline.providerId, 'provider:' + slug);
  assert.equal(baseline.providerDirectory, slug);
  assert.deepEqual(baseline.sourceIds, [profile?.sourceId ?? 'source:privatclub-programme']);
  if (profile) {
    assert(
      columbia || (!attempt && !gate),
      'Native control profiles require an independent candidate capability',
    );
    assert.deepEqual(
      baseline.targets.map((file) => file.path).sort(),
      profile.targets.map((file) => provider + file).sort(),
    );
    if (columbia) {
      const [reproduction, previous] = profile.controls;
      assert.equal(reproduction.caseHash, COLUMBIA_ARCHIVES.reproduction);
      assert.equal(previous.caseHash, COLUMBIA_ARCHIVES.previousGood);
      assert.equal(baseline.commit, reproduction.commit);
      assert.deepEqual(pins, reproduction.pins);
    } else if (!inspect) {
      assert(
        Object.hasOwn(controlProfiles, slug) && profile === controlProfiles[slug],
        'Unreviewed native control profile',
      );
      assert.equal(cases.length, 1, 'Use the exact origin of each native graph');
      assert(
        profile.controls.some(
          (control) =>
            control.commit === baseline.commit &&
            control.caseHash === digest(canonical(cases[0])) &&
            canonical(control.pins) === canonical(pins),
        ),
        'Native graph evidence, origin or pins changed',
      );
    }
  } else {
    assert(
      baseline.targets.every(
        (file) => file.path.startsWith(provider) && file.path !== provider + 'definition.ts',
      ),
    );
  }
  if (attempt) assert(gate, 'A candidate needs a qualified native replay gate');
  if (onCandidateRejection) assert(hosted && attempt, 'Candidate feedback requires hosted replay');
  const plan = columbia
    ? await planColumbiaNativeReplay(store, cases, gate.origin)
    : privatclubPrefix
      ? await planPrivatclubPrefixReplay(store, cases, gate)
      : gate
        ? await planNativeReplay(store, cases, gate)
        : undefined;
  const directory = await mkdtemp(join(tmpdir(), 'legacy-recorded-native-'));
  try {
    const snapshot = await snapshotFor(root, checkout, baseline.commit, directory, entry, profile);
    if (!inspect && !archivedPrevious && (!profile || columbia))
      verifyLegacyGitBaseline(snapshot, baseline);
    const build = legacyBundleBuilder(root, directory, entry);
    const original = await build(snapshot, 'legacy-baseline');
    const { imports, inventory } = await inventoryFor(root, snapshot, original.metadata, entry);
    const {
      bytes: _bytes,
      dependencyManifestHash,
      ...compilerInput
    } = await collectLegacyCompilerInputs(root, snapshot, entry, COMPILER_VERSION);
    const observedPins = {
      bundle: digest(original.bundle),
      inventory: digest(canonical(inventory)),
      compilerDependencies: dependencyManifestHash,
      compilerSources: digest(
        JSON.stringify({
          files: compilerInput.files.map(({ path, text }) => ({ path, sha256: digest(text) })),
          links: compilerInput.links,
        }),
      ),
    };
    const runtimePaths = inventory
      .map((file) => file.path)
      .filter(
        (path) => path !== entry && path !== controlAdapter && !path.startsWith('node_modules/'),
      );
    const compilerPaths = compilerInput.files
      .map((file) => file.path)
      .filter(
        (path) =>
          path.startsWith('apps/event-collector/src/') || path.startsWith('packages/events/src/'),
      );
    // Pin the runtime/compile source closure and the manifests that select installed dependencies.
    const files = [
      ...new Set([
        ...runtimePaths,
        ...compilerPaths,
        ...workspacePaths.filter((path) => /\.json$|\.yaml$/.test(path)),
      ]),
    ]
      .sort()
      .map((path) => ({
        path,
        gitBlobSha: git(snapshot, 'rev-parse', baseline.commit + ':' + path),
      }));
    if (profile) {
      observedPins.gitFiles = digest(canonical(files));
    }
    if (inspect) return { pins: observedPins, files };
    assert.deepEqual(observedPins, pins, 'Reviewed native compiler or runtime graph changed');
    if ((profile && !columbia) || archivedPrevious) {
      const definition = provider + 'definition.ts';
      const targetPaths = new Set(baseline.targets.map((file) => file.path));
      assert(files.some((file) => file.path === definition));
      baseline = LegacyReplacementBaselineSchema.parse({
        ...baseline,
        schemaVersion: 1,
        tree: git(snapshot, 'rev-parse', baseline.commit + '^{tree}'),
        registryHash: digest(await readFile(join(snapshot, definition))),
        targets: files.filter((file) => targetPaths.has(file.path)),
        dependencies: files.filter((file) => !targetPaths.has(file.path)),
      });
      assert.equal(baseline.targets.length, targetPaths.size);
      verifyLegacyGitBaseline(snapshot, baseline);
    }
    const baselineFiles = new Map(
      [...baseline.targets, ...baseline.dependencies, ...(baseline.typeDependencies ?? [])].map(
        (file) => [file.path, file.gitBlobSha],
      ),
    );
    assert(
      files.every((file) => baselineFiles.get(file.path) === file.gitBlobSha),
      'Unpinned native dependency',
    );
    assert(
      baseline.targets.every(
        (file) => runtimePaths.includes(file.path) && compilerPaths.includes(file.path),
      ),
      'Replacement target outside the native runtime or compiler graph',
    );

    const incumbentPlan = archivedPrevious
      ? [archivedPrevious]
      : (plan?.filter((row) => row.bundle === 'incumbent') ??
        (await Promise.all(
          cases
            .filter((row) => row.split === 'reproduction' || row.split === 'previous-good')
            .map(async (row) => ({
              request: profile
                ? await loadNativeControlFixture(store, row, profile)
                : await loadNativeReplayFixture(store, row),
              expectedHash: digest(canonical(row.expected)),
            })),
        )));
    assert(incumbentPlan.length > 0, 'No native controls selected');
    const runtime = hosted
      ? createHostedLegacyReplay()
      : createLegacySavedGraphIsolation(
          IsolationConfigSchema.parse(JSON.parse(await readFile(runtimePath))),
          profile && { fileBytes: profile.responseBytes, tmpfsBytes: profile.tmpfsBytes },
        );
    const proof = await runtime.verify();
    assert(proof.verified, proof.code);
    const compilation = await runtime.compileFullSnapshot(compilerInput, compilerDirectory);
    assert.equal(compilation.status, 'passed', JSON.stringify(compilation));
    assert.equal(compilation.sourceManifestHash, pins.compilerSources);

    async function execute(request, bundle, bundleHash) {
      const fixture = request.fixtures[0];
      const observed = await runtime.executeLegacyBaselineDigest(request, bundle, bundleHash);
      assert.equal(observed.status, 'accepted', fixture.id + ': ' + observed.code);
      return observed.value.results[0].value.sha256;
    }
    async function check({ request, expectedHash }, bundle, bundleHash, candidate = false) {
      const fixture = request.fixtures[0];
      const actualHash = await execute(request, bundle, bundleHash);
      // No fixture identity, private inputs, outcome hashes, or expected values leave replay.
      if (
        actualHash !== expectedHash &&
        candidate &&
        cases.some((item) => item.id === fixture.id && item.split === 'training')
      )
        onCandidateRejection?.('exact training replay result differs');
      assert.equal(actualHash, expectedHash, fixture.id + ': exact native replay result differs');
      return { fixtureId: fixture.id, fixtureHash: fixture.sha256, expectedHash, actualHash };
    }
    const controls = new Map();
    for (const row of incumbentPlan) {
      const result = await check(row, original.bundle, pins.bundle);
      controls.set(result.fixtureId, result);
    }
    if (columbia) {
      const roles = plan.filter((step) => step.verifyRoleTransport);
      assert.equal(roles.length, 2);
      for (const { request } of roles) await execute(request, original.bundle, pins.bundle);
      const { caseHash, commit, pins: previousPins } = profile.controls[1];
      const previous = await store.load(caseHash, NativeControlCaseSchema);
      const historical = await runRecordedNativeReplay({
        root,
        checkout,
        baseline: { ...baseline, commit },
        pins: previousPins,
        cases: [previous],
        store,
        runtimePath,
        compilerDirectory,
        profile,
      });
      assert.equal(historical.runtimeImage, proof.imageId);
      const step = plan.find((row) => row.bundle === 'archived-previous');
      const [result] = historical.controls;
      assert.deepEqual(result, {
        fixtureId: step.request.fixtures[0].id,
        fixtureHash: step.request.fixtures[0].sha256,
        expectedHash: step.expectedHash,
        actualHash: step.expectedHash,
      });
      controls.set(result.fixtureId, result);
    }
    if (privatclubPrefix) {
      const previous = plan.find((row) => row.bundle === 'archived-previous');
      const historical = await runNativeReplay(
        {
          root,
          checkout,
          baseline: { ...baseline, commit: PRIVATCLUB_PREVIOUS_COMMIT },
          pins: cases.previousGoodPins,
          store,
          runtimePath,
          compilerDirectory,
        },
        previous,
      );
      assert.equal(historical.runtimeImage, proof.imageId);
      const [result] = historical.controls;
      controls.set(result.fixtureId, result);
    }
    if (!attempt)
      return {
        controls: [...controls.values()],
        compilation,
        runtimeImage: proof.imageId,
        ...(profile && { runtimeImageDigest: proof.image }),
      };

    const workerAttempt = { store, ...attempt };
    const { plan: replacement, origin } = await verifyLegacyWorkerAttempt(store, {
      checkout: snapshot,
      baseline,
      ...attempt,
    });
    assert.equal(origin, gate.origin);
    const suite = JSON.parse(await store.blob(attempt.suiteHash));
    assert.match(suite.repairApprovalHash, /^[a-f0-9]{64}$/);
    assert.deepEqual(suite, {
      schemaVersion: 2,
      replayDriver: columbia
        ? COLUMBIA_NATIVE_DRIVER
        : privatclubPrefix
          ? PRIVATCLUB_PREFIX_DRIVER
          : 'privatclub-native-v1',
      repairApprovalHash: suite.repairApprovalHash,
      approvedRequestHash: attempt.approvedRequestHash,
      attemptReceiptHash: attempt.attemptReceiptHash,
      replayCasesHash: digest(canonical(cases)),
      pins,
      failureCode: gate.failureCode,
    });
    const replacements = new Map(replacement.replacements.map((file) => [file.path, file]));
    for (const { path, source } of replacement.replacements) {
      assertLegacyRuntimeImportsUnchanged(await readFile(join(snapshot, path), 'utf8'), source);
    }
    const candidateCompile = await runtime.compileFullSnapshot(
      {
        ...compilerInput,
        files: compilerInput.files.map((file) =>
          replacements.has(file.path)
            ? { ...file, text: replacements.get(file.path).source }
            : file,
        ),
      },
      compilerDirectory,
    );
    if (onCandidateRejection && candidateCompile.code === 'strict-compilation-failed') {
      onCandidateRejection(
        `strict-compilation-failed: ${candidateCompile.diagnosticCodes.map((code) => `TS${code}`).join(', ')}`,
      );
    }
    assert.equal(candidateCompile.status, 'passed', JSON.stringify(candidateCompile));
    assert.equal(candidateCompile.resolutionHash, compilation.resolutionHash);
    assert.notEqual(candidateCompile.sourceManifestHash, compilation.sourceManifestHash);
    for (const { path, source } of replacement.replacements)
      await writeFile(join(snapshot, path), source);
    const candidate = await build(snapshot, 'legacy-replacement');
    assert.deepEqual(await inventoryFor(root, snapshot, candidate.metadata, entry), {
      imports,
      inventory: inventory.map((file) =>
        replacements.has(file.path)
          ? { ...file, sha256: replacements.get(file.path).sourceHash }
          : file,
      ),
    });
    const candidateHash = digest(candidate.bundle);
    assert.notEqual(candidateHash, pins.bundle);
    const recorded = [];
    for (const row of plan) {
      recorded.push(
        row.bundle === 'candidate'
          ? await check(row, candidate.bundle, candidateHash, true)
          : controls.get(row.request.fixtures[0].id),
      );
    }
    const proposal = {
      workerAttempt,
      checkout: snapshot,
      baseline,
      origin,
      report: {
        baselineHash: replacement.baselineHash,
        artifactHash: replacement.artifactHash,
        replacements: replacement.replacements.map(({ source: _source, ...file }) => file),
        compiler: { candidate: candidateCompile },
      },
    };
    const receipt = await recordLegacyWorkerReplay(
      proposal,
      candidateHash,
      recorded,
      attempt.suiteHash,
    );
    return receipt;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
