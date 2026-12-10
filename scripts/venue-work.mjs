import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  generated,
  policyOwner,
  slug as venueSlug,
  validatePolicy,
  venueCatalogPath,
  venuePolicyPath,
} from './model-policy/layout.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const collector = join(root, 'apps/event-collector');
const scratch = join(root, '.local/event-collector/venue-work');
const [command, slug, ...flags] = process.argv.slice(2);
const legacy = flags.includes('--legacy');
const usage = `pnpm venue:${command} <slug>${command === 'accept' ? ' [--legacy] [--live]' : ''}`;
const readJson = async (path) => JSON.parse(await readFile(path, 'utf8'));
const json = (value) => JSON.stringify(value, null, 2) + '\n';
let step = 'arguments';
let evidence;

try {
  if (slug === '--help' && !flags.length) console.log(usage);
  else {
    assert(venueSlug.test(slug ?? ''), usage);
    assert(
      !flags.length ||
        (command === 'accept' &&
          flags.length === new Set(flags).size &&
          flags.every((flag) => flag === '--legacy' || flag === '--live')),
      usage,
    );
    const draft = join(scratch, slug);
    const fixture = `tests/fixtures/${slug}/programme-v1-replay.json`;
    if (command === 'new') {
      step = 'scaffold';
      await scaffold(draft, fixture);
      console.log(
        `Created ${relative(root, draft)} and the replay suite/test under apps/event-collector/tests. See the draft README.md.`,
      );
    } else {
      step = 'typecheck';
      const check = spawnSync(
        'pnpm',
        ['exec', 'nx', 'run', '@raus-in-berlin/event-collector:typecheck', '--output-style=static'],
        {
          cwd: root,
          encoding: 'utf8',
        },
      );
      if (check.error) throw check.error;
      if (check.status !== 0)
        throw Error(`Collector typecheck failed\n${check.stdout}${check.stderr}`);

      step = 'inputs';
      const { generatedProviders } =
        await import('../apps/event-collector/dist/generated-venues/index.js');
      const { createGeneratedAdapter, generatedVenueRegistry, combineGeneratedRegistry } =
        await import('../apps/event-collector/dist/maintenance/venue-runtime.js');
      const { VenueBundleResponseSchema } =
        await import('../apps/event-collector/dist/maintenance/venue-contract.js');
      const { venueAcceptance } =
        await import('../apps/event-collector/acceptance/venue-acceptance.ts');
      const policyFile = join(root, venuePolicyPath(slug));
      const entry = generatedProviders.find((row) => row.slug === slug && row.active);
      let history = [];
      if (legacy) {
        assert(
          !generatedProviders.some((row) => row.slug === slug) &&
            !existsSync(join(root, generated, slug)),
          'Existing generated history requires the reviewed successor path',
        );
        assert(
          existsSync(join(collector, 'src', 'venues', slug, 'definition.ts')),
          'Legacy acceptance requires the incumbent definition before retirement',
        );
        if (existsSync(policyFile)) {
          history = validatePolicy(await readJson(policyFile)).transitions;
          assert(
            history.length &&
              history.every((transition) => policyOwner(transition) === slug) &&
              !history.some((transition) => transition.packages?.length),
            'Legacy acceptance requires an incumbent-only policy shard',
          );
        }
      }
      let installed;
      if (entry) installed = await entry.load();
      else {
        assert(
          !existsSync(join(root, generated, slug)) && (legacy || !existsSync(policyFile)),
          'Existing venue history requires the reviewed successor path',
        );
        const bundle = VenueBundleResponseSchema.parse({
          ...(await readJson(join(draft, 'bundle.json'))),
          parser: {
            language: 'javascript-module',
            code: await readFile(join(draft, 'parser.mjs'), 'utf8'),
          },
        });
        assert.equal(bundle.slug, slug, 'Draft bundle slug does not match');
        assert(
          bundle.format === 'row-facts-v2' && bundle.registryVersion === undefined,
          'New venue installs require row-facts-v2 without a predecessor registry version',
        );
        assert(
          existsSync(join(collector, 'tests', `${slug}-generated-replay.test.ts`)),
          'New venue installs require an installed replay test',
        );
        installed = {
          bundle,
          registry: generatedVenueRegistry(bundle),
          adapter: createGeneratedAdapter(bundle),
        };
      }
      const { defaultRegistry } = await import('../apps/event-collector/dist/cli/config.js');
      const { additiveRegistryChange, projectLegacyCutover } =
        await import('./checkpoints/registry-delta.mjs');
      const current = await defaultRegistry();
      const cutover = legacy
        ? projectLegacyCutover(current, installed.registry, installed.bundle.providerId)
        : null;
      if (legacy) {
        const { productionAdapters } =
          await import('../apps/event-collector/dist/venues/registry.js');
        assert(
          installed.bundle.providerId === `provider:${slug}` &&
            productionAdapters[installed.bundle.providerId] &&
            cutover,
          'Expected an exact version-only cutover of this venue’s legacy registry graph',
        );
      }
      const planFile = join(draft, 'acceptance.json');
      const plan = await readJson(
        existsSync(planFile) ? planFile : join(collector, 'acceptance/fixtures', `${slug}.json`),
      );
      const fixturePath = legacy
        ? `tests/fixtures/${slug}/legacy-parity.json`
        : installed.adapter.definition.fixturePaths[0];
      assert(
        fixturePath?.startsWith(`tests/fixtures/${slug}/`),
        'Set the replay suite in provider.fixturePaths',
      );
      const fixtureBytes = await readFile(join(collector, fixturePath), 'utf8');
      let cases = JSON.parse(fixtureBytes);
      if (legacy) {
        assert(
          Array.isArray(cases) &&
            cases.length &&
            cases.every((row) => /^[a-f0-9]{64}$/.test(row?.expectedLegacyOutputSha256 ?? '')),
          'Legacy parity requires recorded incumbent output hashes',
        );
        cases = cases.map(({ expectedLegacyOutputSha256: _hash, ...row }) => row);
      }
      assert(
        !Array.isArray(cases) ||
          !cases.some((row) => row?.input === null || row?.expected === null),
        `Fill the replay suite at apps/event-collector/${fixturePath}: replace each null input and expected value.`,
      );
      // Outside the draft so repeated invocations never share master, captures or reports.
      await mkdir(scratch, { recursive: true });
      evidence = await mkdtemp(join(scratch, `${slug}-run-`));
      let compilation;
      if (!entry) {
        step = 'strict compile';
        compilation = await compileDraft(installed.bundle);
      }
      const report = await venueAcceptance({
        installed,
        cases,
        plan,
        evidence,
        live: flags.includes('--live'),
        setStep: (name) => (step = name),
      });

      step = 'registry delta';
      const before = entry
        ? Object.fromEntries(
            Object.entries(current).map(([key, value]) => [
              key,
              Array.isArray(value)
                ? value.filter((row) => !installed.registry[key].some(({ id }) => id === row.id))
                : value,
            ]),
          )
        : current;
      const registry =
        cutover?.registry ??
        additiveRegistryChange(
          before,
          entry ? current : combineGeneratedRegistry(current, [installed.bundle]),
          new Set([installed.bundle.providerId]),
        );
      assert.deepEqual(
        registry?.providerIds,
        [installed.bundle.providerId],
        'Expected only this venue’s registry change',
      );
      let install;
      if (!entry) {
        step = 'stage install';
        const { collect: _collect, native: _native, ...offline } = report;
        install = await stageInstall(installed.bundle, registry, {
          fixturePath,
          fixtureBytes,
          plan,
          compilation,
          offline,
          cutover,
          history,
        });
      }
      console.log(
        JSON.stringify({
          result: 'pass',
          slug,
          evidence: relative(root, evidence),
          ...report,
          registry,
          ...(install && { install }),
        }),
      );
    }
  }
} catch (error) {
  console.error(
    JSON.stringify({
      result: 'fail',
      slug,
      step,
      ...(evidence && { evidence: relative(root, evidence) }),
      error: error instanceof Error ? error.message : String(error),
    }),
  );
  process.exitCode = 1;
}

async function compileDraft(bundle) {
  const { createHostedVenueIsolation, matchesVenueCompiler } =
    await import('../apps/event-collector/dist/maintenance/isolation.js');
  const { digest } = await import('../apps/event-collector/dist/maintenance/venue-data.js');
  const tsRequire = createRequire(import.meta.resolve('typescript/package.json'));
  const compiler = join(
    dirname(tsRequire.resolve('@typescript/typescript-linux-x64/package.json')),
    'lib',
  );
  const isolate = createHostedVenueIsolation();
  const proof = await isolate.verify();
  assert(
    proof.verified && proof.probes.length && proof.probes.every((p) => p.cleanupConfirmed),
    `Strict compilation requires verified isolation: ${proof.code}`,
  );
  const compilation = await isolate.compileTransition(
    { ...bundle.parser, sha256: digest(bundle.parser.code) },
    compiler,
    undefined,
    (diagnostics) => process.stderr.write(diagnostics),
  );
  assert(
    compilation.status === 'passed' &&
      matchesVenueCompiler(proof.image, proof.architecture, compilation.compilerFilesHash),
    `Draft strict compilation did not pass: ${compilation.code}`,
  );
  return compilation;
}

async function stageInstall(
  bundle,
  registry,
  { fixturePath, fixtureBytes, plan, compilation, offline, cutover, history },
) {
  const { GeneratedCatalogSchema, installationFiles } =
    await import('../apps/event-collector/dist/maintenance/venue-install.js');
  const { canonical, digest } =
    await import('../apps/event-collector/dist/maintenance/venue-data.js');
  const { venueEngineHash } =
    await import('../apps/event-collector/dist/maintenance/venue-engine.js');
  const { generatedRuntimeContractHash } =
    await import('../apps/event-collector/dist/maintenance/venue-runtime.js');
  const { version, providerId } = bundle;
  const bundleHash = digest(canonical(bundle));
  const replayEvidence = canonical({
    bundleHash,
    engineHash: venueEngineHash(),
    runtimeContractHash: generatedRuntimeContractHash(),
    fixturePath,
    fixtureHash: digest(fixtureBytes),
    plan,
    compilation,
    acceptance: offline,
    ...(cutover && { legacyPredecessor: cutover.predecessor }),
  });
  const replayEvidenceHash = digest(replayEvidence);
  // This binds the bytes for review; the command itself cannot attest to reviewer approval.
  const review = canonical({ slug, version, providerId, bundleHash, replayEvidenceHash, registry });
  const promotionHash = digest(review);
  const rows = GeneratedCatalogSchema.parse([
    { slug, version, providerId, promotionHash, active: true },
  ]);
  const files = {
    ...installationFiles(bundle, promotionHash),
    [venueCatalogPath(slug)]: json({ rows }),
    [venuePolicyPath(slug)]: json({
      schemaVersion: 2,
      transitions: [
        ...history,
        {
          origin: 'agent',
          packages: [{ slug, version, bundleHash, promotionHash, replayEvidenceHash }],
          ...(cutover && { retiresLegacy: slug, legacyParityHash: digest(fixtureBytes) }),
        },
      ],
    }),
    ...(cutover && {
      [`scripts/checkpoints/legacy-predecessors/${slug}.json`]: json({
        promotionHash,
        registry: cutover.predecessor,
      }),
    }),
  };
  await writeFile(join(evidence, 'replay-evidence.json'), replayEvidence);
  await writeFile(join(evidence, 'review.json'), review);
  const directory = join(evidence, 'install');
  const temporary = await mkdtemp(join(evidence, '.install-'));
  try {
    for (const [file, contents] of Object.entries(files)) {
      const path = join(temporary, file);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, contents, { flag: 'wx' });
    }
    await rename(temporary, directory);
  } catch (error) {
    await rm(temporary, { recursive: true, force: true });
    throw error;
  }
  return {
    directory: relative(root, directory),
    files: Object.keys(files),
    promotionHash,
    replayEvidenceHash,
  };
}

async function scaffold(draft, fixture) {
  const version = `${slug}-programme-v1`,
    venueId = `venue:${slug}`,
    locationId = `location:${slug}`,
    providerId = `provider:${slug}`,
    sourceId = `source:${slug}-programme`,
    url = 'https://example.invalid/programme',
    name = 'TODO official venue name',
    terminationRule = 'TODO source-backed terminal evidence',
    emptyResultRule = 'TODO affirmative empty evidence';
  const bundle = {
    schemaVersion: 1,
    format: 'row-facts-v2',
    slug,
    version,
    providerId,
    registry: {
      schemaVersion: 1,
      venues: [
        {
          schemaVersion: 1,
          id: venueId,
          name,
          state: 'enabled',
          blockedReason: null,
          aliases: [],
          locationIds: [locationId],
          sourceUrls: [url],
        },
      ],
      locations: [
        {
          schemaVersion: 1,
          id: locationId,
          venueId,
          parentLocationId: null,
          name,
          address: null,
          aliases: [],
          sourceUrls: [url],
        },
      ],
      sources: [
        {
          schemaVersion: 1,
          id: sourceId,
          adapterVersion: version,
          allowedHosts: ['example.invalid'],
          discovery: 'feed',
          origin: 'venue-owned',
          delegationUrl: null,
          entryUrls: [url],
          servedLocationIds: [locationId],
          servedVenueIds: [venueId],
          terminationRule,
          emptyResultRule,
          venuePageUrl: url,
          maxRequests: 24,
          maxDurationMs: 90000,
        },
      ],
      providers: [
        {
          schemaVersion: 1,
          id: providerId,
          venueId,
          locationIds: [locationId],
          sourceIds: [sourceId],
          state: 'enabled',
          blockedReason: null,
          acceptanceUnit: 'whole-provider',
          coverageContractVersion: version,
          fixturePaths: [fixture],
        },
      ],
    },
    contract: {
      schemaVersion: 1,
      providerId,
      initialState: null,
      stateBytes: 16384,
      sources: [
        {
          sourceId,
          entryRepresentation: 'html',
          requiredFields: ['title', 'date', 'venue location', 'event URL'],
          detailTriggers: [],
          terminationRule,
          emptyResultRule,
        },
      ],
    },
  };
  const files = new Map([
    [join(draft, 'bundle.json'), json(bundle)],
    [
      join(draft, 'parser.mjs'),
      `/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */\nexport function transition(input, helpers) {\n  throw new Error('TODO venue parser');\n}\n`,
    ],
    [
      join(draft, 'acceptance.json'),
      json({
        seedCase: 'training',
        change: {
          response: 0,
          before: 'TODO exact unique source text',
          after: 'TODO changed source text',
          occurrenceKey: 'TODO occurrence key',
          title: 'TODO expected changed title',
        },
      }),
    ],
    [
      join(collector, fixture),
      json(
        ['training', 'held-out', 'changed-layout', 'previous-good'].map((id) => ({
          id,
          input: null,
          expected: null,
        })),
      ),
    ],
    [
      join(collector, 'tests', `${slug}-generated-replay.test.ts`),
      `import { existsSync, readFileSync } from 'node:fs';\nimport { expect, it } from 'vitest';\nimport { replayCases } from '../acceptance/venue-acceptance.js';\nimport { generatedProviders } from '../src/generated-venues/index.js';\n\nit.skipIf(!process.env.GITHUB_ACTIONS && !existsSync('/var/run/docker.sock'))(\n  'replays the installed ${slug} programme',\n  async () => {\n    const entry = generatedProviders.find((row) => row.slug === '${slug}' && row.active);\n    expect(entry, 'active generated installation').toBeDefined();\n    const cases: unknown = JSON.parse(readFileSync(new URL('./${fixture.replace('tests/', '')}', import.meta.url), 'utf8'));\n    await replayCases(await entry!.load(), cases);\n  },\n  180_000,\n);\n`,
    ],
    [
      join(draft, 'README.md'),
      `# ${slug} acceptance draft\n\nEdit bundle.json and parser.mjs with the official registry, coverage and pure transition. Fill ${fixture} (collector-relative) with independent ReplayInputSchema and SourceOutcomeSchema values for every case. In acceptance.json, name a nonempty successful seed and one exact, unique title-changing replacement in a numbered (zero-based) response body. Name the expected unchanged occurrence key and new title. See the committed 8MM Bar replay suite and acceptance plan for examples.\n\nRun \`pnpm venue:accept ${slug}\` for offline verification. Use \`--live\` only for an authorized native GET run; it keeps original captures and reports in a fresh local directory.\n\nReview the staged files and bound evidence named in the pass output, then copy only the listed install files to their repo-relative paths. Include the replay test and safe fixtures in the same PR. Acceptance does not activate anything or replace exact-head replay.\n`,
    ],
  ]);
  assert(
    !existsSync(join(root, generated, slug)) &&
      !existsSync(join(root, venuePolicyPath(slug))) &&
      !existsSync(draft),
    'Venue already exists; nothing overwritten',
  );
  for (const path of files.keys())
    assert(!existsSync(path), `File already exists: ${relative(root, path)}`);
  for (const [path, contents] of files) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, contents, { flag: 'wx' });
  }
}
