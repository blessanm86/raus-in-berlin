import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { assessVenueTree, canonical, policyPath } from './admission.mjs';
import { localComparison } from './check.mjs';
import { compareEngineReplays } from './engine-comparison.mjs';
import { readPolicy } from './layout.mjs';
import { reportReplayStatus } from './replay-status.mjs';

const collector = 'apps/event-collector';
const legacy = `${collector}/src/venues`,
  generated = `${collector}/src/generated-venues`;
const adapter = (name) => `${legacy}/${name}/adapter.ts`;
const h = (value) => createHash('sha256').update(value).digest('hex');
const records = new Map();
function tree(paths) {
  const entries = Object.entries(paths).map(([path, source]) => {
    const sha = createHash('sha1')
      .update(`blob ${Buffer.byteLength(source)}\0`)
      .update(source)
      .digest('hex');
    records.set(sha, Buffer.from(source));
    return { path, type: 'blob', mode: '100644', sha };
  });
  return {
    truncated: false,
    tree: [
      ...entries,
      ...[legacy, generated].map((path) => ({
        path,
        type: 'tree',
        mode: '040000',
        sha: 'f'.repeat(40),
      })),
    ],
  };
}
const policy = (...transitions) => JSON.stringify({ schemaVersion: 2, transitions });
const templatePath = `${collector}/src/maintenance/generated-adapter-template.json`;
const templateBytes = readFileSync(new URL(`../../${templatePath}`, import.meta.url), 'utf8');
const template = JSON.parse(templateBytes).join('\n');
const base = {
  [policyPath]: policy(),
  [adapter('alpha')]: 'old alpha',
  [adapter('beta')]: 'old beta',
  [adapter('gamma')]: 'old gamma',
  [`${generated}/catalog.json`]: '[]',
  [templatePath]: templateBytes,
};
const compare = (head, initial = base) =>
  assessVenueTree(tree(head), tree(initial), (sha) => records.get(sha));
const evidence = {
  origin: 'coordinator',
  replayEvidenceHash: h('replayed'),
  reviewHash: h('reviewed'),
};
const fallback = {
  ...evidence,
  change: 'fallback',
  incidentId: 'BLE-1',
  failedWorkerAttemptHashes: [h('failure 1'), h('failure 2')],
};

test('admits two labelled provider changes together, without pins, but not changes to affected or shared replay evidence', async () => {
  const transition = {
    ...evidence,
    change: 'behavior-preserving',
    providerDirectories: ['alpha', 'beta'],
  };
  const head = {
    ...base,
    [adapter('alpha')]: 'new alpha',
    [adapter('beta')]: 'new beta',
    [policyPath]: policy(transition),
    [`${collector}/src/maintenance/shared.ts`]: 'new helper',
    [`${collector}/tests/gamma-adapter.test.ts`]: 'unrelated',
  };
  assert.equal(await compare(head), 'reviewed-legacy-transition');
  for (const path of [
    `${collector}/tests/alpha.test.ts`,
    `${collector}/tests/fixtures/beta/response.html`,
    `agent-research/provider-audits/beta-adapter-replay-2026-01-01.json`,
    `${collector}/acceptance/legacy-recorded-suites.mjs`,
    `${collector}/tests/helpers/shared.ts`,
  ]) {
    await assert.rejects(
      compare({ ...head, [path]: 'changed expectation' }),
      /also modifies tests, fixtures or replay expectations/,
    );
  }
  await assert.rejects(compare({ ...head, [adapter('gamma')]: 'undeclared' }), /lacks same-PR/);
  await assert.rejects(
    compare({ ...head, [policyPath]: policy({ ...transition, origin: undefined }) }),
    /origin/,
  );
  await assert.rejects(
    compare({ ...head, [policyPath]: policy({ ...transition, origin: 'model-output' }) }),
    /Only coordinator/,
  );
  await assert.rejects(
    compare({ ...base, [policyPath]: policy(transition) }),
    /Unused provider scope/,
  );
  await assert.rejects(compare({ ...head, [policyPath]: policy() }, head), /history cannot change/);
  const removed = { ...head };
  delete removed[adapter('beta')];
  await assert.rejects(compare(removed), /Only existing regular/);
});

test('legacy worker repairs require receipts and bind replacement bytes to reviewed evidence', async () => {
  const path = adapter('alpha'),
    next = 'exact repaired TypeScript';
  const worker = {
    origin: 'model-output',
    ...Object.fromEntries(
      [
        'baselineHash',
        'artifactHash',
        'replayEvidenceHash',
        'reviewHash',
        'attemptReceiptHash',
      ].map((key) => [key, h(key)]),
    ),
    providerDirectories: ['alpha'],
    replacements: [{ path, sourceHash: h(next) }],
  };
  const candidate = (transition) => ({ ...base, [path]: next, [policyPath]: policy(transition) });
  assert.equal(await compare(candidate(worker)), 'reviewed-legacy-transition');
  const coordinator = { ...worker, ...fallback, attemptReceiptHash: undefined };
  await assert.rejects(compare(candidate(coordinator)), /Use agent admission/);
  await assert.rejects(
    compare({ ...candidate(worker), [path]: 'unreviewed code' }),
    /Repaired bytes differ/,
  );
  await assert.rejects(
    compare(candidate({ ...worker, attemptReceiptHash: undefined })),
    /Missing legacy worker attempt receipt/,
  );
  const definition = `${legacy}/alpha/definition.ts`,
    baseline = { ...base, [definition]: 'old definition' };
  await assert.rejects(
    compare(
      {
        ...candidate({
          ...worker,
          replacements: [
            ...worker.replacements,
            { path: definition, sourceHash: h('new definition') },
          ],
        }),
        [definition]: 'new definition',
      },
      baseline,
    ),
    /reviewed registry delta/,
  );
});

const agentLegacyReplay = 'tests/alpha-adapter.test.ts';
const agentLegacyFixture = 'tests/fixtures/alpha/reproduction.html';
const agentLegacy = {
  ...base,
  [adapter('alpha')]: 'agent fix',
  [`${collector}/${agentLegacyReplay}`]: 'provider replay',
  [`${collector}/${agentLegacyFixture}`]: 'original failing markup',
  [policyPath]: policy({
    origin: 'agent',
    providerDirectories: ['alpha'],
    replacements: [{ path: adapter('alpha'), sourceHash: h('agent fix') }],
    replayTest: agentLegacyReplay,
    replayFixture: agentLegacyFixture,
  }),
};

test('agent legacy fix selects only the changed provider replay and requires its fixture', async () => {
  const replays = new Set();
  assert.equal(
    await assessVenueTree(tree(agentLegacy), tree(base), (sha) => records.get(sha), replays),
    'reviewed-legacy-transition',
  );
  assert.deepEqual([...replays], [agentLegacyReplay]);
  for (const [missing, reason] of [
    [agentLegacyReplay, /Missing committed provider replay/],
    [agentLegacyFixture, /Missing same-PR provider replay fixture/],
  ]) {
    const head = { ...agentLegacy, [`${collector}/tests/beta-adapter.test.ts`]: 'unrelated' };
    delete head[`${collector}/${missing}`];
    await assert.rejects(compare(head), reason);
  }
  await assert.rejects(
    compare(agentLegacy, {
      ...base,
      [`${collector}/${agentLegacyFixture}`]: 'original failing markup',
    }),
    /Missing same-PR provider replay fixture/,
  );
});

test('policy:entry updates only the pending legacy entry and produces admissible evidence', async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'venue-entry-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const write = (path, contents) => {
    const dest = join(cwd, path);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, contents);
  };
  const shard = 'scripts/model-policy/venues/pfefferberg-theater.json';
  const readPolicy = () => readFileSync(join(cwd, shard), 'utf8');
  git('init', '--quiet');
  git('config', 'user.name', 'Policy Fixture');
  git('config', 'user.email', 'policy@example.invalid');
  const source = adapter('pfefferberg-theater');
  const replay = 'tests/pfefferberg-acceptance.test.ts';
  const fixture = 'tests/fixtures/pfefferberg-status/unknown.html';
  const historical = { origin: 'agent', providerDirectories: ['pfefferberg-theater'] };
  const {
    [policyPath]: ignoredPolicy,
    [`${generated}/catalog.json`]: ignoredCatalog,
    ...splitBase
  } = base;
  for (const [path, content] of Object.entries({
    ...splitBase,
    [`${generated}/synthetic/v1/adapter.ts`]: 'preserve generated tree',
    [shard]: policy(historical),
    [source]: 'old adapter',
    [`${collector}/tests/pfefferberg-adapter.test.ts`]: 'unmodified alternate replay',
  }))
    write(path, content);
  git('add', '.');
  git('commit', '--quiet', '-m', 'Accepted base');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const generate = () =>
    spawnSync(
      process.execPath,
      [fileURLToPath(new URL('./entry.mjs', import.meta.url)), 'pfefferberg-theater'],
      { cwd, encoding: 'utf8' },
    );
  write(source, 'first repair');
  const missing = generate();
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /No same-PR replay fixture changed for pfefferberg-theater/);
  assert.equal(readPolicy(), policy(historical));

  write(`${collector}/${fixture}`, '<span>Unknown notice</span>');
  write(`${collector}/${replay}`, 'new provider replay');
  let result = generate();
  assert.equal(result.status, 0, result.stderr);
  const first = readPolicy();
  result = generate();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readPolicy(), first);
  write(source, 'reviewed repair');
  result = generate();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(readPolicy()).transitions, [
    historical,
    {
      ...historical,
      replacements: [{ path: source, sourceHash: h('reviewed repair') }],
      replayTest: replay,
      replayFixture: fixture,
    },
  ]);

  git('add', '.');
  git('commit', '--quiet', '-m', 'Legacy repair');
  const selected = new Set();
  assert.equal(
    await localComparison(git('rev-parse', 'origin/main'), git('rev-parse', 'HEAD'), cwd, selected),
    'reviewed-legacy-transition',
  );
  assert.deepEqual([...selected], [replay]);
});

function generatedInstallation(
  version = 'v1',
  runtimeCoreHash = h('core'),
  format = 'row-facts-v2',
  slug = 'synthetic',
) {
  const code = 'export function transition() { return {}; }\n';
  const providerId = `provider:${slug}`,
    row = {
      slug,
      version,
      providerId,
      promotionHash: h(`promotion ${slug} ${version}`),
      active: true,
    };
  const bundle = JSON.stringify({
    format,
    slug: row.slug,
    version: row.version,
    providerId,
    parser: { code },
    registry: {
      providers: [{ id: providerId, coverageContractVersion: version }],
      sources: [{ id: `source:${slug}`, adapterVersion: version }],
    },
  });
  const bundleHash = h(bundle);
  const receipt = JSON.stringify({
    kind: 'venue-worker',
    origin: 'model-output',
    status: 'ready-for-validation',
    accounting: { unknownHolds: 0 },
    bundleHash,
  });
  const pkg = {
    ...row,
    workerReportHash: h(receipt),
    replayEvidenceHash: h(`passing replay ${version}`),
    bundleHash,
  };
  const install = { origin: 'model-output', packages: [pkg] };
  const prefix = `${generated}/${slug}/${version}/`;
  const catalog = (active) => ({
    [`${generated}/catalog.json`]: JSON.stringify([{ ...row, active }]),
    [`${generated}/index.ts`]: `// Generated by the reviewed venue installer. Do not edit by hand.\nimport type {GeneratedRegistration} from '../maintenance/venue-runtime.js';\nexport const generatedProviders:GeneratedRegistration[] = [\n  {slug:"${slug}",version:"${version}",providerId:"${providerId}",active:${active},load:()=>import('./${slug}/${version}/adapter.js')},\n];\n`,
  });
  const replay = `${collector}/tests/${slug}-generated-replay.test.ts`;
  const helperClosureHash = h('helper closure');
  const head = {
    ...base,
    ...catalog(true),
    [policyPath]: policy(install),
    [prefix + 'adapter.ts']: template,
    [prefix + 'bundle.json']: `${bundle}\n`,
    [prefix + 'parser.mjs']: code,
    [prefix + 'worker-receipt.json']: receipt,
    [prefix + 'installation.json']: JSON.stringify({
      schemaVersion: 1,
      installer: 'venue-install-v1',
      bundleHash,
      promotionHash: row.promotionHash,
      engineHash: h('engine'),
      runtimeCoreHash,
      helperClosureHash,
      runtimeContractHash: h(JSON.stringify({ core: runtimeCoreHash, helperClosureHash })),
    }),
    [replay]: 'committed replay',
  };
  return { head, code, bundle, receipt, pkg, prefix, replay, catalog };
}

function agentGenerated() {
  const { head, pkg, prefix, replay } = generatedInstallation();
  delete head[prefix + 'worker-receipt.json'];
  const { workerReportHash, ...agentPackage } = pkg;
  head[policyPath] = policy({ origin: 'agent', packages: [agentPackage] });
  return { head, pkg, replay };
}

test('split metadata migration preserves accepted evidence and registrations without authorizing venue edits', async () => {
  const { head, prefix } = generatedInstallation();
  const policyShard = 'scripts/model-policy/venues/synthetic.json';
  const catalogShard = `${generated}/synthetic/catalog.json`;
  const {
    [policyPath]: evidence,
    [`${generated}/catalog.json`]: catalog,
    [`${generated}/index.ts`]: index,
    ...venueFiles
  } = head;
  const rows = JSON.parse(catalog);
  const migrated = {
    ...venueFiles,
    [policyShard]: evidence,
    [catalogShard]: JSON.stringify({ order: 0, rows }),
  };
  assert.equal(await compare(migrated, head), 'unchanged-venues');
  await assert.rejects(compare(venueFiles, head), /history cannot change/);
  await assert.rejects(
    compare(
      { ...migrated, [catalogShard]: JSON.stringify({ rows: [{ ...rows[0], active: false }] }) },
      head,
    ),
    /registrations or order changed/,
  );
  await assert.rejects(
    compare({ ...migrated, [prefix + 'parser.mjs']: 'changed parser' }, head),
    /cannot change venue code/,
  );
  await assert.rejects(
    compare({ ...migrated, [`${generated}/index.ts`]: index }, migrated),
    /cannot track a generated index/,
  );
  const { [policyShard]: accepted, ...withoutHistory } = migrated;
  await assert.rejects(compare(withoutHistory, migrated), /history cannot change/);
  await assert.rejects(
    compare({ ...withoutHistory, 'scripts/model-policy/venues/wrong.json': accepted }, migrated),
    /Invalid venue admission shard/,
  );
});

test('split history can grow beyond one shard but stays bounded across owners', async () => {
  const shards = new Map();
  const read = (path) => shards.get(path);
  for (const owner of ['alpha', 'beta']) {
    const entry = { providerDirectories: [owner] };
    shards.set(`scripts/model-policy/venues/${owner}.json`, policy(...Array(512).fill(entry)));
  }
  assert.equal((await readPolicy(shards, read)).transitions.length, 1024);
  shards.set('scripts/model-policy/venues/gamma.json', policy({ providerDirectories: ['gamma'] }));
  await assert.rejects(readPolicy(shards, read), /Too many venue admission transitions/);
});

test('split generated admission still binds the exact parser and requires replay', async () => {
  const { head, prefix, replay } = generatedInstallation();
  const splitBase = { ...base };
  delete splitBase[policyPath];
  delete splitBase[`${generated}/catalog.json`];
  const splitHead = {
    ...head,
    'scripts/model-policy/venues/synthetic.json': head[policyPath],
    [`${generated}/synthetic/catalog.json`]: JSON.stringify({
      rows: JSON.parse(head[`${generated}/catalog.json`]),
    }),
  };
  delete splitHead[policyPath];
  delete splitHead[`${generated}/catalog.json`];
  delete splitHead[`${generated}/index.ts`];
  const replays = new Set();
  assert.equal(
    await assessVenueTree(tree(splitHead), tree(splitBase), (sha) => records.get(sha), replays),
    'reviewed-generated-transition',
  );
  assert.deepEqual([...replays], ['tests/synthetic-generated-replay.test.ts']);
  await assert.rejects(
    compare({ ...splitHead, [prefix + 'parser.mjs']: 'changed parser' }, splitBase),
    /bundle or parser differs/,
  );
  delete splitHead[replay];
  await assert.rejects(compare(splitHead, splitBase), /Missing committed CI replay/);
});

test('agent generated creation requires a replay but no model receipt; worker origin still requires it', async () => {
  const { head, pkg, replay } = agentGenerated();
  assert.equal(await compare(head), 'reviewed-generated-transition');
  await assert.rejects(
    compare({ ...head, [policyPath]: policy({ origin: 'model-output', packages: [pkg] }) }),
    /Incomplete or mutable generated package.*worker-receipt/,
  );
  delete head[replay];
  await assert.rejects(compare(head), /Missing committed CI replay/);
});

function legacyRetirement({ addition = false } = {}) {
  const { head, pkg, replay } = agentGenerated();
  const policyShard = 'scripts/model-policy/venues/synthetic.json';
  const catalogShard = `${generated}/synthetic/catalog.json`;
  const fixture = `${collector}/tests/fixtures/synthetic/legacy-parity.json`;
  const predecessor = 'scripts/checkpoints/legacy-predecessors/synthetic.json';
  const parity = JSON.stringify([
    {
      input: { responses: [{ url: 'https://example.org/programme', body: '<p>Legacy event</p>' }] },
      expectedLegacyOutputSha256: h('legacy normalized event'),
    },
  ]);
  const imports = {
    definition: "import {syntheticRegistry} from './synthetic/definition.js';\n",
    adapter: "import {syntheticAdapter} from './synthetic/adapter.js';\n",
  };
  const two = `${legacy}/milestone-two-candidate.ts`;
  const three = `${legacy}/milestone-three-candidate.ts`;
  const baseRegistry = 'export const milestoneTwoBaseRegistry=combine([alphaRegistry]);\n';
  const additionRegistry = 'export const milestoneThreeAdditionRegistry=combine([betaRegistry]);\n';
  const baseAdapters = 'const baseAdapters={[alphaAdapter.definition.id]:alphaAdapter};\n';
  const additionAdapters =
    'export const milestoneThreeAdditionAdapters=Object.fromEntries([betaAdapter].map(a=>[a.definition.id,a]));\n';
  const definition = `${legacy}/synthetic/definition.ts`;
  const readme = `${legacy}/synthetic/README.md`;
  const initial = {
    ...base,
    [definition]: "const providers = [{ id: 'provider:synthetic' }];\n",
    [adapter('synthetic')]: 'legacy adapter',
    [readme]: 'legacy documentation',
    [two]: addition
      ? baseRegistry
      : imports.definition +
        'export const milestoneTwoBaseRegistry=combine([alphaRegistry,syntheticRegistry]);\n',
    [three]: addition
      ? imports.definition +
        imports.adapter +
        baseAdapters +
        'export const milestoneThreeAdditionRegistry=combine([syntheticRegistry,betaRegistry]);\n' +
        'export const milestoneThreeAdditionAdapters=Object.fromEntries([syntheticAdapter,betaAdapter].map(a=>[a.definition.id,a]));\n'
      : imports.adapter +
        'const baseAdapters={[alphaAdapter.definition.id]:alphaAdapter,[syntheticAdapter.definition.id]:syntheticAdapter};\n' +
        additionRegistry +
        additionAdapters,
  };
  const { workerReportHash, ...agentPackage } = pkg;
  const transition = {
    origin: 'agent',
    packages: [agentPackage],
    retiresLegacy: 'synthetic',
    legacyParityHash: h(parity),
  };
  const candidate = {
    ...head,
    [catalogShard]: JSON.stringify({ rows: JSON.parse(head[`${generated}/catalog.json`]) }),
    [policyShard]: policy(transition),
    [two]: baseRegistry,
    [three]: baseAdapters + additionRegistry + additionAdapters,
    [fixture]: parity,
    [predecessor]: JSON.stringify({
      promotionHash: agentPackage.promotionHash,
      registry: { providers: [{ id: 'provider:synthetic' }] },
    }),
  };
  delete initial[policyPath];
  delete initial[`${generated}/catalog.json`];
  delete candidate[policyPath];
  delete candidate[`${generated}/catalog.json`];
  delete candidate[`${generated}/index.ts`];
  return {
    initial,
    candidate,
    definition,
    readme,
    replay,
    fixture,
    predecessor,
    policyShard,
    transition,
    three,
  };
}

test('legacy retirement scopes a first active install to one complete directory and exact wiring', async () => {
  for (const addition of [false, true]) {
    const { initial, candidate } = legacyRetirement({ addition });
    const replays = new Set();
    assert.equal(
      await assessVenueTree(tree(candidate), tree(initial), (sha) => records.get(sha), replays),
      'reviewed-generated-transition',
    );
    assert.deepEqual([...replays], ['tests/synthetic-generated-replay.test.ts']);
  }
  const {
    initial,
    candidate,
    definition,
    readme,
    replay,
    fixture,
    predecessor,
    policyShard,
    transition,
    three,
  } = legacyRetirement();
  await assert.rejects(
    compare(candidate, {
      ...initial,
      [definition]: "const providers = [{ id: 'provider:other' }];\n",
    }),
    /same provider/,
  );
  const { retiresLegacy, ...install } = transition;
  const { [predecessor]: _predecessor, ...withoutPredecessor } = candidate;
  await assert.rejects(
    compare({ ...withoutPredecessor, [policyShard]: policy(install) }, initial),
    /Legacy venue change lacks/,
  );
  await assert.rejects(
    compare({ ...candidate, [readme]: initial[readme] }, initial),
    /entire regular venue directory/,
  );
  await assert.rejects(
    compare({ ...candidate, [three]: candidate[three] + 'runOtherCode();\n' }, initial),
    /Unexpected legacy retirement wiring/,
  );
  await assert.rejects(
    compare({ ...candidate, 'docs/unrelated.md': 'unrelated' }, initial),
    /changes files outside/,
  );
  await assert.rejects(compare({ ...candidate, [fixture]: '[]' }, initial), /fixture hash differs/);
  await assert.rejects(
    compare(
      {
        ...candidate,
        [fixture]: '[]',
        [policyShard]: policy({ ...transition, legacyParityHash: h('[]') }),
      },
      initial,
    ),
    /recorded inputs and legacy output hashes/,
  );
  const without = (path) =>
    Object.fromEntries(Object.entries(candidate).filter(([file]) => file !== path));
  await assert.rejects(compare(without(predecessor), initial), /Missing legacy predecessor/);
  await assert.rejects(
    compare({ ...initial, [predecessor]: candidate[predecessor] }, initial),
    /require a same-PR legacy retirement/,
  );
  const record = JSON.parse(candidate[predecessor]);
  await assert.rejects(
    compare(
      { ...candidate, [predecessor]: JSON.stringify({ ...record, promotionHash: h('wrong') }) },
      initial,
    ),
    /Legacy predecessor must match the retirement promotion and provider/,
  );
  await assert.rejects(
    compare(
      { ...candidate, [predecessor.replace('synthetic', 'other')]: candidate[predecessor] },
      initial,
    ),
    /changes files outside.*legacy-predecessors\/other/,
  );
  await assert.rejects(
    compare(without(adapter('beta')), initial),
    /changes files outside.*beta\/adapter/,
  );
  await assert.rejects(compare(without(fixture), initial), /same-PR legacy parity fixture/);
  await assert.rejects(compare(without(replay), initial), /same-PR installed retirement replay/);
});

test('legacy retirement validates relocated adapter wiring only when the trusted base has it', async () => {
  const adapters = `${legacy}/adapters.ts`;
  const split = (paths, three) => {
    const lines = paths[three].match(/[^\n]+\n/g);
    const wiring = (line) =>
      /\/adapter\.js';|^const baseAdapters=|^export const milestoneThreeAdditionAdapters=/.test(
        line,
      );
    return {
      ...paths,
      [three]: lines.filter((line) => !wiring(line)).join(''),
      [adapters]: lines.filter(wiring).join(''),
    };
  };
  for (const addition of [false, true]) {
    const { initial, candidate, three, replay } = legacyRetirement({ addition });
    const trusted = split(initial, three);
    const retired = split(candidate, three);
    const replays = new Set();
    assert.equal(
      await assessVenueTree(tree(retired), tree(trusted), (sha) => records.get(sha), replays),
      'reviewed-generated-transition',
    );
    assert.deepEqual([...replays], [replay.slice(collector.length + 1)]);
    await assert.rejects(
      compare(retired, initial),
      /Unexpected legacy retirement wiring|changes files outside/,
    );
    await assert.rejects(
      compare(candidate, trusted),
      /Expected regular file|Unexpected legacy retirement wiring/,
    );
    await assert.rejects(
      compare({ ...retired, [adapters]: retired[adapters] + 'runOtherCode();\n' }, trusted),
      /Unexpected legacy retirement wiring.*adapters\.ts/,
    );
  }
});

test('one PR adds and activates an exact generated bundle; rollback disables without rewriting it', async () => {
  const { head, code, bundle, receipt, pkg, prefix, replay, catalog } = generatedInstallation();
  const replays = new Set();
  assert.equal(
    await assessVenueTree(tree(head), tree(base), (sha) => records.get(sha), replays),
    'reviewed-generated-transition',
  );
  assert.deepEqual([...replays], ['tests/synthetic-generated-replay.test.ts']);
  await assert.rejects(
    compare(generatedInstallation('v1', h('core'), 'state-machine-v1').head),
    /requires row facts/,
  );
  for (const gate of ['tests/offline-setup.ts', '.github/workflows/web-main.yml']) {
    await assert.rejects(
      compare({ ...head, [gate]: 'changed runner' }),
      /admission cannot also change its CI gates/,
    );
  }
  assert.equal(
    await compare({ ...head, ...catalog(false) }, head),
    'reviewed-generated-transition',
  );
  await assert.rejects(
    compare({ ...head, ...catalog(false) }),
    /requires active same-PR admission/,
  );
  for (const [path, value, reason] of [
    [prefix + 'parser.mjs', `${code}// changed`, /differs from reviewed receipt/],
    [prefix + 'bundle.json', `${bundle} \n`, /differs from reviewed receipt/],
    [prefix + 'worker-receipt.json', `${receipt} `, /mismatched settled worker receipt/],
    [prefix + 'adapter.ts', `${template}\n// changed`, /trusted template/],
    [`${generated}/index.ts`, 'bypass runtime', /index does not match/],
    [policyPath, policy(), /same-PR admission/],
  ])
    await assert.rejects(compare({ ...head, [path]: value }), reason);
  const missingReplay = { ...head };
  delete missingReplay[replay];
  await assert.rejects(compare(missingReplay), /Missing committed CI replay/);
  await assert.rejects(
    compare({ ...head, [prefix + 'parser.mjs']: 'edit accepted bytes' }, head),
    /Unexpected generated file change/,
  );
  await assert.rejects(
    compare({
      ...head,
      [prefix + 'adapter.ts']: 'candidate wrapper',
      [templatePath]: '["candidate wrapper"]',
    }),
    /admission cannot also change its CI gates/,
  );
  const installation = JSON.parse(head[prefix + 'installation.json']);
  for (const helperClosureHash of [undefined, h('different helper closure')]) {
    await assert.rejects(
      compare({
        ...head,
        [prefix + 'installation.json']: JSON.stringify({ ...installation, helperClosureHash }),
      }),
      /metadata mismatch/,
    );
  }
  const coordinatorHead = { ...head };
  delete coordinatorHead[prefix + 'worker-receipt.json'];
  await assert.rejects(
    compare(
      {
        ...coordinatorHead,
        [policyPath]: policy({
          ...evidence,
          change: 'behavior-preserving',
          providerDirectories: ['synthetic'],
          packages: [pkg],
        }),
      },
      { ...base, [replay]: 'committed replay' },
    ),
    /cannot activate a new provider/,
  );
});

const parsingPath = `${collector}/src/parsing/nested/shared.ts`;
const civilTimePath = 'packages/events/src/civil-time.ts';
const archivedSeed = {
  slug: 'monarch',
  version: 'monarch-programme-v1',
  providerId: 'provider:monarch',
  active: false,
  promotionHash: '2448469c38441a32c1279cfaf1dab8e57950f40e988097032e499630c4f5f77b',
};
test('helper-only adds, edits and deletes require replay for every installed slug, including inactive installations', async () => {
  const { head, replay } = generatedInstallation();
  const catalogPath = `${generated}/catalog.json`;
  const [active] = JSON.parse(head[catalogPath]);
  const inactive = { ...active, slug: 'retired', providerId: 'provider:retired', active: false };
  const retiredReplay = `${collector}/tests/retired-generated-replay.test.ts`;
  const installed = {
    ...head,
    [catalogPath]: JSON.stringify([archivedSeed, active, inactive]),
    [retiredReplay]: 'committed replay',
    [civilTimePath]: 'old civil time',
  };
  const { [civilTimePath]: removed, ...deleted } = installed;
  for (const candidate of [
    { ...installed, [parsingPath]: 'new helper' },
    { ...installed, [civilTimePath]: 'edited' },
    deleted,
  ]) {
    const replays = new Set();
    assert.equal(
      await assessVenueTree(tree(candidate), tree(installed), (sha) => records.get(sha), replays),
      'unchanged-venues',
    );
    assert.deepEqual(
      [...replays],
      [replay.slice(collector.length + 1), 'tests/retired-generated-replay.test.ts'],
    );
  }
  const { [retiredReplay]: ignored, ...missingReplay } = installed;
  await assert.rejects(
    compare({ ...missingReplay, [parsingPath]: 'new helper' }, installed),
    /Missing committed CI replay for retired/,
  );
  const replays = new Set();
  await assessVenueTree(
    tree({ ...installed, [`${collector}/src/parsing-notes.ts`]: 'unrelated' }),
    tree(installed),
    (sha) => records.get(sha),
    replays,
  );
  assert.deepEqual([...replays], []);
});

function generatedReplacement(slug = 'synthetic') {
  const current = generatedInstallation('v1', h('core'), 'row-facts-v2', slug),
    next = generatedInstallation('v2', h('new core'), 'row-facts-v2', slug);
  const catalog = `${generated}/catalog.json`,
    index = `${generated}/index.ts`;
  const transitions = (pkg) =>
    policy(
      { origin: 'model-output', packages: [current.pkg] },
      { origin: 'model-output', packages: [pkg] },
    );
  const replacement = { ...next.pkg, replacesPromotionHash: current.pkg.promotionHash };
  const candidate = {
    ...current.head,
    ...Object.fromEntries(
      Object.entries(next.head).filter(([path]) => path.startsWith(next.prefix)),
    ),
    [catalog]: JSON.stringify([
      ...JSON.parse(current.catalog(false)[catalog]),
      ...JSON.parse(next.head[catalog]),
    ]),
    [index]: current
      .catalog(false)
      [index].replace('];\n', next.head[index].split('\n')[3] + '\n];\n'),
    [policyPath]: transitions(replacement),
  };
  return { candidate, current, next, replacement, transitions };
}

function agentGeneratedReplacement(slug = 'monarch') {
  const { candidate, current, next, replacement } = generatedReplacement(slug);
  const { workerReportHash, ...agentPackage } = replacement;
  const replayFixture = `tests/fixtures/${slug}/replacement.html`;
  const fixture = `${collector}/${replayFixture}`;
  const withEvidence = (pkg) =>
    policy(...JSON.parse(current.head[policyPath]).transitions, {
      origin: 'agent',
      packages: [pkg],
      replayFixture,
    });
  delete candidate[next.prefix + 'worker-receipt.json'];
  candidate[fixture] = '<h2>Changed layout</h2>';
  candidate[policyPath] = withEvidence(agentPackage);
  return {
    candidate,
    initial: current.head,
    fixture,
    replay: next.replay,
    agentPackage,
    withEvidence,
  };
}

test('trusted admission binds the settled repair even when the proposed hashes are recomputed', async () => {
  const { candidate, initial, fixture, replay, agentPackage } = agentGeneratedReplacement();
  const prefix = `${generated}/${agentPackage.slug}/${agentPackage.version}/`;
  const baseline = `${generated}/${agentPackage.slug}/v1/bundle.json`;
  const code = 'export function transition() { return { repaired: true }; }\n';
  const bundle = { ...JSON.parse(candidate[prefix + 'bundle.json']), parser: { code } };
  const bundleBytes = canonical(bundle);
  const report = {
    schemaVersion: 1,
    kind: 'settled-parser-repair',
    origin: 'model-output',
    charge: 'known',
    model: 'anthropic/claude-sonnet-5.6',
    provider: 'Anthropic',
    authorReceiptHash: h('private receipt'),
    approvalHash: h('approved request'),
    ledgerHash: h('settled ledger'),
    responseHash: h('OpenRouter envelope'),
    parserHash: h(code),
    baselineBundleHash: h(initial[baseline].trimEnd()),
    bundleHash: h(bundleBytes),
    replayEvidenceHash: agentPackage.replayEvidenceHash,
    replacesPromotionHash: agentPackage.replacesPromotionHash,
    fixtureHash: h(candidate[fixture]),
  };
  const catalog = `${generated}/catalog.json`;
  const propose = (overrides, isRepair = true) => {
    const receipt = canonical({ ...report, ...overrides }) + '\n';
    const workerReportHash = h(receipt);
    const promotionHash = h(canonical({ kind: report.kind, workerReportHash }));
    return {
      ...candidate,
      [catalog]: candidate[catalog].replace(agentPackage.promotionHash, promotionHash),
      [prefix + 'parser.mjs']: code,
      [prefix + 'bundle.json']: bundleBytes + '\n',
      [prefix + 'worker-receipt.json']: receipt,
      [prefix + 'installation.json']: JSON.stringify({
        ...JSON.parse(candidate[prefix + 'installation.json']),
        bundleHash: report.bundleHash,
        promotionHash,
      }),
      [policyPath]: policy(...JSON.parse(initial[policyPath]).transitions, {
        ...(isRepair && { kind: report.kind }),
        origin: 'model-output',
        replayFixture: fixture.slice(collector.length + 1),
        packages: [
          {
            slug: agentPackage.slug,
            version: agentPackage.version,
            bundleHash: report.bundleHash,
            promotionHash,
            workerReportHash,
            replayEvidenceHash: report.replayEvidenceHash,
            replacesPromotionHash: report.replacesPromotionHash,
          },
        ],
      }),
    };
  };
  const replays = new Set();
  assert.equal(
    await assessVenueTree(tree(propose({})), tree(initial), (sha) => records.get(sha), replays),
    'reviewed-generated-transition',
  );
  assert.deepEqual([...replays], [replay.slice(collector.length + 1)]);
  for (const wrong of [
    { origin: 'synthetic' },
    { charge: 'unknown' },
    { model: 'anthropic/claude-sonnet-5.5' },
    { provider: 'OpenRouter' },
    { parserHash: h('different authored code') },
    { fixtureHash: h('different fixture') },
    { replayEvidenceHash: h('different replay') },
    { baselineBundleHash: h('different predecessor') },
    { rawResponse: 'private bytes' },
  ])
    await assert.rejects(compare(propose(wrong), initial), /mismatched settled parser repair/);
  await assert.rejects(compare(propose({}, false), initial), /mismatched settled worker receipt/);
  await assert.rejects(
    compare(propose({ kind: 'venue-worker' }), initial),
    /mismatched settled parser repair/,
  );
});

test('split catalog admits a successor past 256 retained rows, up to 1024 total', async () => {
  const { initial, candidate } = agentGeneratedReplacement('synthetic');
  const split = (files, historyLength) => {
    const {
      [policyPath]: evidence,
      [`${generated}/catalog.json`]: catalog,
      [`${generated}/index.ts`]: index,
      ...venueFiles
    } = files;
    const rows = JSON.parse(catalog);
    const history = Array.from({ length: historyLength }, (_, i) => ({
      slug: 'synthetic',
      version: `archived-${i}`,
      providerId: 'provider:synthetic',
      promotionHash: h(`archived-${i}`),
      active: false,
    }));
    return {
      ...venueFiles,
      'scripts/model-policy/venues/synthetic.json': evidence,
      [`${generated}/synthetic/catalog.json`]: JSON.stringify({ rows: [...history, ...rows] }),
    };
  };
  // The predecessor is beyond the old limit; v2 disables it and appends one row.
  assert.equal(
    await compare(split(candidate, 1022), split(initial, 1022)),
    'reviewed-generated-transition',
  );
  await assert.rejects(
    compare(split(candidate, 1023), split(initial, 1023)),
    /Invalid generated venue catalog/,
  );
});

test('agent Monarch replacement requires exact predecessor, same-PR fixture, and venue-only scope', async () => {
  const { candidate, initial, fixture, replay, agentPackage, withEvidence } =
    agentGeneratedReplacement();
  const selected = new Set();
  assert.equal(
    await assessVenueTree(tree(candidate), tree(initial), (sha) => records.get(sha), selected),
    'reviewed-generated-transition',
  );
  assert.deepEqual([...selected], ['tests/monarch-generated-replay.test.ts']);
  await assert.rejects(
    compare(candidate, { ...initial, [fixture]: candidate[fixture] }),
    /Missing same-PR generated replay fixture/,
  );
  const { [replay]: removed, ...missingReplay } = candidate;
  await assert.rejects(compare(missingReplay, initial), /Missing committed CI replay for monarch/);
  await assert.rejects(
    compare(
      {
        ...candidate,
        [policyPath]: withEvidence({
          ...agentPackage,
          replacesPromotionHash: h('wrong predecessor'),
        }),
      },
      initial,
    ),
    /identify and retain the disabled generated predecessor/,
  );
  await assert.rejects(
    compare(
      { ...candidate, [`${collector}/src/maintenance/venue-runtime.ts`]: 'edited runtime' },
      initial,
    ),
    /cannot change installed replay evidence/,
  );
  await assert.rejects(
    compare({ ...candidate, [parsingPath]: 'edited shared helper' }, initial),
    /changes files outside monarch/,
  );
});

function agentEngineReplacement(slug = 'monarch') {
  const { candidate, initial, fixture, replay, agentPackage, withEvidence } =
    agentGeneratedReplacement(slug);
  const engine = `${collector}/src/maintenance/venue-engine.ts`;
  const { [fixture]: unused, ...head } = { ...candidate, [engine]: 'new caps' };
  const oldBundle = JSON.parse(initial[`${generated}/${slug}/v1/bundle.json`]);
  const prefix = `${generated}/${slug}/v2/`;
  const withBundle = (value) => {
    const bundle = JSON.stringify(value);
    const bundleHash = h(bundle);
    return {
      ...head,
      [prefix + 'bundle.json']: bundle + '\n',
      [prefix + 'parser.mjs']: value.parser.code,
      [prefix + 'installation.json']: JSON.stringify({
        ...JSON.parse(head[prefix + 'installation.json']),
        bundleHash,
      }),
      [policyPath]: withEvidence({ ...agentPackage, bundleHash }),
    };
  };
  const replacement = { ...oldBundle, version: 'v2', registryVersion: 'v1' };
  return {
    candidate,
    initial,
    fixture,
    replay,
    engine,
    withBundle,
    replacement,
    valid: withBundle(replacement),
  };
}

test('agent engine requalification requires the unchanged installed replay and parser', async () => {
  const { candidate, initial, fixture, replay, engine, withBundle, replacement, valid } =
    agentEngineReplacement();
  const selected = new Set();
  assert.equal(
    await assessVenueTree(tree(valid), tree(initial), (sha) => records.get(sha), selected),
    'reviewed-generated-transition',
  );
  assert.deepEqual([...selected], ['tests/monarch-generated-replay.test.ts']);
  for (const path of [fixture, replay])
    await assert.rejects(
      compare({ ...valid, [path]: 'changed expectation' }, initial),
      /cannot change installed replay evidence/,
    );
  await assert.rejects(
    compare({ ...valid, [parsingPath]: 'new helper' }, initial),
    /cannot also change its compiler/,
  );
  const { [engine]: unchanged, ...notEngineChange } = valid;
  await assert.rejects(
    compare({ ...notEngineChange, [fixture]: candidate[fixture] }, initial),
    /Only engine requalification/,
  );
  const code = 'export function transition() { return { changed: true }; }\n';
  for (const change of [
    { parser: { code } },
    { registry: { ...replacement.registry, sources: [] } },
    { registryVersion: 'v2' },
  ])
    await assert.rejects(
      compare(withBundle({ ...replacement, ...change }), initial),
      /must preserve the reviewed parser, source contract and registry/,
    );
});

test('hosted isolate changes require immutable requalification and allow scoped diagnostic wiring', async () => {
  const { initial, valid, engine, withBundle, replacement } = agentEngineReplacement();
  const hosted = `${collector}/src/maintenance/hosted-transition.ts`;
  const run = 'scripts/collection/run.mjs';
  const { [engine]: unchanged, ...successor } = valid;
  const candidate = { ...successor, [hosted]: 'new startup deadlines', [run]: 'report phase' };
  const selected = new Set();
  assert.equal(
    await assessVenueTree(tree(candidate), tree(initial), (sha) => records.get(sha), selected),
    'reviewed-generated-transition',
  );
  assert.deepEqual([...selected], ['tests/monarch-generated-replay.test.ts']);
  await assert.rejects(
    compare({ ...initial, [hosted]: candidate[hosted] }, initial),
    /requires a reviewed active replacement for: provider:monarch/,
  );
  const { [engine]: original, ...tampered } = withBundle({ ...replacement, registryVersion: 'v2' });
  await assert.rejects(
    compare({ ...candidate, ...tampered }, initial),
    /must preserve the reviewed parser, source contract and registry/,
  );
  await assert.rejects(
    compare({ ...candidate, 'scripts/collection/incidents.mjs': 'unrelated change' }, initial),
    /changes files outside monarch/,
  );
});

test('a parser declaration repin keeps all engine requalification gates without being a compiler binary change', async () => {
  const { initial, valid, replay, fixture } = agentEngineReplacement();
  const pin = `${collector}/src/maintenance/compiler-pin.ts`;
  const declarations = `${collector}/src/maintenance/transition-declarations.ts`;
  const manifest = (contract, compiler = '7.0.2') =>
    `export const COMPILER_VERSION = '${compiler}';\nexport const TRANSITION_CONTRACT_SHA256 = '${h(contract)}';\n`;
  const hosted = hostedNodeBump();
  const tools = Object.fromEntries(
    ['package.json', 'mise.toml', hosted.pins, hosted.scheduled, hosted.pr].map((path) => [
      path,
      hosted.initial[path],
    ]),
  );
  const base = { ...initial, ...tools, [pin]: manifest('old'), [declarations]: 'old declarations' };
  const next = { ...valid, ...tools, [pin]: manifest('new'), [declarations]: 'new declarations' };
  const selected = new Set();
  assert.equal(
    await assessVenueTree(tree(next), tree(base), (sha) => records.get(sha), selected),
    'reviewed-generated-transition',
  );
  assert.deepEqual([...selected], ['tests/monarch-generated-replay.test.ts']);
  for (const path of [replay, fixture])
    await assert.rejects(
      compare({ ...next, [path]: 'changed expectation' }, base),
      /cannot change installed replay evidence/,
    );
  await assert.rejects(
    compare({ ...base, [declarations]: next[declarations], [pin]: next[pin] }, base),
    /engine change requires a reviewed active replacement/,
  );
  await assert.rejects(
    compare({ ...next, [pin]: manifest('new', '7.0.3') }, base),
    /cannot also change its compiler/,
  );
  await assert.rejects(
    compare({ ...next, [declarations]: base[declarations] }, base),
    /cannot also change its compiler/,
  );
});

test('shared engine drift admits both active replacements but not an unrelated rollback or changed parser', async () => {
  const first = agentEngineReplacement();
  const second = agentEngineReplacement('second');
  const other = generatedInstallation('v1', h('core'), 'row-facts-v2', 'other');
  const catalog = `${generated}/catalog.json`,
    index = `${generated}/index.ts`;
  const combined = (base1, base2, new1 = base1, new2 = base2, unrelated = other.head) => ({
    ...unrelated,
    ...new1,
    ...new2,
    [policyPath]: policy(
      ...[base1, base2, other.head].flatMap((x) => JSON.parse(x[policyPath]).transitions),
      ...[new1, new2].flatMap((x, i) =>
        x === [base1, base2][i] ? [] : JSON.parse(x[policyPath]).transitions.slice(1),
      ),
    ),
    [catalog]: JSON.stringify([new1, new2, unrelated].flatMap((x) => JSON.parse(x[catalog]))),
    [index]: new1[index].replace(
      '];\n',
      [new2, unrelated].flatMap((x) => x[index].split('\n').slice(3, -2)).join('\n') + '\n];\n',
    ),
  });
  const initial = combined(first.initial, second.initial);
  const candidate = combined(first.initial, second.initial, first.valid, second.valid);
  // A third active registration also needs a replacement; it cannot be silently disabled.
  await assert.rejects(
    compare(candidate, initial),
    /requires a reviewed active replacement for: provider:other/,
  );
  const retired = { ...other.head, ...other.catalog(false) };
  const withRetired = (new1, new2) => combined(first.initial, second.initial, new1, new2, retired);
  const retiredBase = withRetired(first.initial, second.initial);
  const valid = withRetired(first.valid, second.valid);
  const selected = new Set();
  assert.equal(
    await assessVenueTree(tree(valid), tree(retiredBase), (sha) => records.get(sha), selected),
    'reviewed-generated-transition',
  );
  assert.deepEqual(
    [...selected],
    [
      'tests/monarch-generated-replay.test.ts',
      'tests/second-generated-replay.test.ts',
      'tests/other-generated-replay.test.ts',
    ],
  );
  await assert.rejects(
    compare(valid, initial),
    /cannot also change another generated registration/,
  );
  const changed = second.withBundle({
    ...second.replacement,
    parser: { code: 'export function transition() { return null; }\n' },
  });
  await assert.rejects(
    compare(withRetired(first.valid, changed), retiredBase),
    /must preserve the reviewed parser, source contract and registry/,
  );

  // Each recorded input binds its path as well as its bytes, including external fixtures.
  const groupBase = { ...retiredBase, [second.fixture]: 'fixture bytes' };
  const blobId = (input) =>
    createHash('sha1')
      .update(`blob ${Buffer.byteLength(input)}\0${input}`)
      .digest('hex');
  const baselineEntries = JSON.parse(retiredBase[policyPath]).transitions;
  const entries = JSON.parse(valid[policyPath]).transitions.slice(baselineEntries.length);
  const evidence = (head = valid) =>
    JSON.parse(head[policyPath])
      .transitions.slice(baselineEntries.length)
      .flatMap(({ packages }) => packages)
      .map((member) => ({
        ...member,
        replayInputsHash: h(
          JSON.stringify(
            (member.slug === 'second' ? [second.replay, second.fixture] : [first.replay]).map(
              (path) => [path, blobId(groupBase[path])],
            ),
          ),
        ),
        outputHash: h(`saved engine output for ${member.slug}`),
      }));
  const grouped = (packages) => ({
    origin: 'agent',
    kind: 'engine-requalification',
    packages,
    comparisonHash: h(canonical(packages)),
  });
  const groupedHead = (entry, head = valid) => ({
    ...head,
    [second.fixture]: groupBase[second.fixture],
    [policyPath]: policy(...baselineEntries, entry),
  });
  const group = grouped(evidence());
  // A Node upgrade must bind the same providers without admitting engine or fixture edits.
  const { initial: runtime, bumped, pins, scheduled, pr, hosted } = hostedNodeBump();
  const baseline = {
    ...runtime,
    ...groupBase,
    'vercel.json': '{"buildCommand":"npx --package=node@26.13.1 build"}',
  };
  const upgraded = {
    ...baseline,
    ...groupedHead({ ...group, kind: 'node-requalification' }),
    'vercel.json': '{"buildCommand":"npx --package=node@26.15.1 build"}',
    'package.json': bumped['package.json'].replace('26.13.2', '26.15.1'),
    'mise.toml': bumped['mise.toml'].replace('26.13.2', '26.15.1'),
    [pins]: hosted('26.15.1', '26.15.1', h('new image')),
  };
  delete upgraded[first.engine];
  const plan = {};
  assert.equal(
    await assessVenueTree(
      tree(upgraded),
      tree(baseline),
      (sha) => records.get(sha),
      new Set(),
      plan,
    ),
    'reviewed-node-requalification',
  );
  assert.deepEqual(
    plan.members.map((member) => member.slug),
    ['monarch', 'second'],
  );
  for (const target of ['26.13.0', '26.15.0', '27.0.0']) {
    const invalid = { ...upgraded };
    for (const file of ['package.json', 'mise.toml', pins])
      invalid[file] = invalid[file].replaceAll('26.15.1', target);
    await assert.rejects(compare(invalid, baseline), /forward, patched Node/);
  }
  await assert.rejects(
    compare({ ...upgraded, [first.engine]: 'changed' }, baseline),
    /forward, patched Node/,
  );
  await assert.rejects(
    compare({ ...upgraded, 'mise.toml': upgraded['mise.toml'] + 'extra = true' }, baseline),
    /Unrelated mise/,
  );
  await assert.rejects(
    compare({ ...upgraded, [second.fixture]: 'changed' }, baseline),
    /unrelated path/,
  );
  await assert.rejects(compare({ ...upgraded, [pr]: runtime[pr] + '\n' }, baseline), /CI gates/);
  await assert.rejects(compare({ ...upgraded, 'vercel.json': '{}' }, baseline), /Vercel build/);
  const auxiliary = runtime[pr].replaceAll(/node-version: '[\d.]+'/g, "node-version: '26.13.1'");
  assert.notEqual(auxiliary.replaceAll('26.13.1', '26.15.1'), auxiliary);
  assert.equal(
    await compare(
      {
        ...runtime,
        [pr]: auxiliary.replaceAll("node-version: '26.13.1'", "node-version: '26.15.1'"),
      },
      { ...runtime, [pr]: auxiliary },
    ),
    'unchanged-venues',
  );
  await assert.rejects(
    compare(
      { ...runtime, [scheduled]: runtime[scheduled] + workflowPinJob("node-version: '26.15.1'") },
      runtime,
    ),
    /reviewed active replacement/,
  );
  const comparison = {};
  assert.equal(
    await assessVenueTree(
      tree(groupedHead(group)),
      tree(groupBase),
      (sha) => records.get(sha),
      new Set(),
      comparison,
    ),
    'reviewed-engine-requalification',
  );
  assert.deepEqual(
    comparison.members,
    group.packages.map(({ slug, outputHash }) => ({
      slug,
      providerId: `provider:${slug}`,
      sourceIds: [`source:${slug}`],
      outputHash,
    })),
  );
  const { [first.engine]: unchangedEngine, ...runtimeGroup } = groupedHead(group);
  const runtimeOnlyGroup = {
    ...runtimeGroup,
    [`${collector}/src/maintenance/venue-runtime.ts`]: 'updated runtime',
    [`${collector}/tests/generated-response-clock.test.ts`]: 'focused clock regression',
  };
  const runtimeReplays = new Set();
  const runtimeComparison = {};
  assert.equal(
    await assessVenueTree(
      tree(runtimeOnlyGroup),
      tree(groupBase),
      (sha) => records.get(sha),
      runtimeReplays,
      runtimeComparison,
    ),
    'reviewed-engine-requalification',
  );
  assert.deepEqual(
    [...runtimeReplays],
    [
      'tests/monarch-generated-replay.test.ts',
      'tests/second-generated-replay.test.ts',
      'tests/other-generated-replay.test.ts',
    ],
  );
  assert.deepEqual(runtimeComparison, comparison);
  await assert.rejects(
    compare(
      { ...runtimeOnlyGroup, [`${collector}/tests/another-clock.test.ts`]: 'unrelated test' },
      groupBase,
    ),
    /unrelated path: .*another-clock\.test\.ts/,
  );
  await assert.rejects(
    compare(groupedHead(grouped(group.packages.slice(0, 1))), groupBase),
    /whole-engine/,
  );
  await assert.rejects(
    compare(
      groupedHead(grouped([group.packages[0], { ...group.packages[1], slug: 'other' }])),
      groupBase,
    ),
    /each active venue/,
  );
  await assert.rejects(
    compare(groupedHead({ ...group, comparisonHash: h('unrelated results') }), groupBase),
    /does not bind every member/,
  );
  await assert.rejects(
    compare(
      groupedHead({
        ...group,
        packages: [{ ...group.packages[0], replayInputsHash: h('old bytes') }, group.packages[1]],
      }),
      groupBase,
    ),
    /fixture evidence differs/,
  );
  await assert.rejects(
    compare({ ...groupedHead(group), [second.fixture]: 'new fixture' }, groupBase),
    /unrelated path/,
  );
  await assert.rejects(
    compare(
      { ...groupedHead(group), [`${collector}/src/maintenance/secret.ts`]: 'unrelated code' },
      groupBase,
    ),
    /unrelated path/,
  );
  const changedParser = withRetired(first.valid, changed);
  await assert.rejects(
    compare(groupedHead(grouped(evidence(changedParser)), changedParser), groupBase),
    /must preserve the reviewed parser/,
  );
  await assert.rejects(
    compare(
      groupedHead({ origin: 'agent', packages: entries.flatMap(({ packages }) => packages) }),
      groupBase,
    ),
    /must cover one generated installation/,
  );
});

test('engine comparison refuses changed, missing and self-attested replay output', () => {
  const graph = { config: { source: { id: 'source:test' } }, result: { title: 'Incumbent' } };
  const provider = {
    provider: { providerId: 'provider:test', sources: [{ sourceId: 'source:test' }] },
  };
  // The two canonical records in lexicographic order, with the complete graph first.
  const captured =
    '["{\\"config\\":{\\"source\\":{\\"id\\":\\"source:test\\"}},\\"result\\":{\\"title\\":\\"Incumbent\\"}}","{\\"provider\\":{\\"providerId\\":\\"provider:test\\",\\"sources\\":[{\\"sourceId\\":\\"source:test\\"}]}}"]';
  const members = [
    {
      slug: 'test',
      sourceIds: ['source:test'],
      providerId: 'provider:test',
      outputHash: h(captured),
    },
  ];
  compareEngineReplays(members, [graph, provider], [provider, graph]);
  assert.throws(
    () => compareEngineReplays(members, [graph, provider], [provider]),
    /Missing installed replay/,
  );
  assert.throws(
    () =>
      compareEngineReplays(
        members,
        [graph, provider],
        [{ ...graph, result: { title: 'Changed' } }, provider],
      ),
    /output differs/,
  );
  assert.throws(
    () => compareEngineReplays(members, [graph, provider], [graph, provider, provider]),
    /output differs/,
  );
  assert.throws(
    () =>
      compareEngineReplays(
        [{ ...members[0], outputHash: h('claimed') }],
        [graph, provider],
        [graph, provider],
      ),
    /does not match reviewed evidence/,
  );
});

function hostedNodeBump() {
  const { candidate, current, next, replacement, transitions } = generatedReplacement();
  const pins = `${collector}/src/maintenance/hosted-transition-pins.json`;
  const scheduled = '.github/workflows/collector.yml',
    pr = '.github/workflows/web-deploy.yml';
  const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
  const hosted = (hostNode, isolateNode, digest) =>
    JSON.stringify({ hostNode, isolateNode, image: `docker.io/library/node@sha256:${digest}` });
  const pkgFile = (version) =>
    JSON.stringify({ engines: { node: version }, scripts: { test: 'original' } });
  const mise = (version) =>
    `[tools]\nnode = "${version}"\n\n[settings]\nactivate_aggressive = true\n`;
  const initial = {
    ...current.head,
    [scheduled]: read(scheduled),
    [pr]: read(pr),
    'package.json': pkgFile('26.13.1'),
    'mise.toml': mise('26.13.1'),
    [pins]: hosted('26.13.1', '26.13.1', h('old image')),
  };
  const bumped = {
    ...initial,
    'package.json': pkgFile('26.13.2'),
    'mise.toml': mise('26.13.2'),
    [pins]: hosted('26.13.2', '26.13.2', h('new image')),
  };
  return {
    initial,
    bumped,
    candidate: { ...bumped, ...candidate },
    current,
    next,
    pins,
    scheduled,
    pr,
    hosted,
    replacement,
    transitions,
  };
}

const workflowPinJob = (pin) =>
  `\n  auxiliary-job:\n    runs-on: ubuntu-24.04\n    steps:\n      - uses: actions/setup-node@v6\n        with:\n          ${pin}\n`;

test('retiring a workflow job with a duplicate Node pin does not requalify providers', async () => {
  const { initial, scheduled } = hostedNodeBump();
  const before = {
    ...initial,
    [scheduled]: initial[scheduled] + workflowPinJob('node-version-file: package.json'),
  };
  assert.equal(await compare(initial, before), 'unchanged-venues');
});

for (const [operation, beforePin] of [
  ['changing a job', 'node-version-file: package.json'],
  ['adding a job', null],
]) {
  test(`${operation} to a new distinct Node pin requires requalification`, async () => {
    const { initial, scheduled } = hostedNodeBump();
    const before = {
      ...initial,
      [scheduled]: initial[scheduled] + (beforePin ? workflowPinJob(beforePin) : ''),
    };
    await assert.rejects(
      compare(
        { ...initial, [scheduled]: initial[scheduled] + workflowPinJob('node-version: 26.13.2') },
        before,
      ),
      /Generated toolchain change requires a reviewed active replacement for: provider:synthetic/,
    );
  });
}

test('the collect job cannot switch to a Node pin already used by another job', async () => {
  const { initial, scheduled } = hostedNodeBump();
  const alternate = 'node-version: 26.13.2';
  const before = { ...initial, [scheduled]: initial[scheduled] + workflowPinJob(alternate) };
  const workflow = before[scheduled].replace(
    /(^  collect:\n[\s\S]*?)node-version-file: package.json/m,
    `$1${alternate}`,
  );
  await assert.rejects(
    compare({ ...before, [scheduled]: workflow }, before),
    /Hosted collect job must use the shared Node pin/,
  );
});

test('engine inputs require installed replays and a freshly reviewed immutable replacement even when compiled pins are unchanged', async () => {
  const { candidate, current, next, replacement, transitions } = generatedReplacement();
  const paths = [
    'maintenance/venue-engine.ts',
    'maintenance/venue-runtime.ts',
    'maintenance/venue-row.ts',
    'sources/coverage-gate.ts',
    'sources/critical-fields.ts',
  ];
  const enginePath = `${collector}/src/${paths[0]}`;
  const initial = { ...current.head, [enginePath]: 'export const engine = "same";' };
  const catalogPath = `${generated}/catalog.json`;
  const inactive = {
    slug: 'retired',
    version: 'v1',
    providerId: 'provider:retired',
    promotionHash: h('old retired'),
    active: false,
  };
  const baseline = {
    ...initial,
    [catalogPath]: JSON.stringify([archivedSeed, inactive, ...JSON.parse(initial[catalogPath])]),
    [`${collector}/tests/retired-generated-replay.test.ts`]: 'committed replay',
  };
  for (const path of paths) {
    const replays = new Set();
    await assert.rejects(
      assessVenueTree(
        tree({ ...baseline, [`${collector}/src/${path}`]: 'changed' }),
        tree(baseline),
        (sha) => records.get(sha),
        replays,
      ),
      /engine change requires a reviewed active replacement.*provider:synthetic/,
    );
    assert.deepEqual(
      [...replays],
      ['tests/retired-generated-replay.test.ts', 'tests/synthetic-generated-replay.test.ts'],
    );
  }

  const engineChange = { [enginePath]: `${initial[enginePath]}\ntype CompileTimeOnly = string;` };
  const installationPath = next.prefix + 'installation.json';
  const { engineHash, runtimeCoreHash, runtimeContractHash } = JSON.parse(
    initial[current.prefix + 'installation.json'],
  );
  const requalified = {
    ...candidate,
    ...engineChange,
    [installationPath]: JSON.stringify({
      ...JSON.parse(candidate[installationPath]),
      engineHash,
      runtimeCoreHash,
      runtimeContractHash,
    }),
  };
  const replays = new Set();
  assert.equal(
    await assessVenueTree(tree(requalified), tree(initial), (sha) => records.get(sha), replays),
    'reviewed-generated-transition',
  );
  assert.deepEqual([...replays], ['tests/synthetic-generated-replay.test.ts']);
  await assert.rejects(
    compare({ ...initial, ...current.catalog(false), ...engineChange }, initial),
    /requires a reviewed active replacement/,
  );
  for (const change of [
    { replacesPromotionHash: h('wrong predecessor') },
    { replayEvidenceHash: current.pkg.replayEvidenceHash },
  ]) {
    await assert.rejects(
      compare(
        { ...requalified, [policyPath]: transitions({ ...replacement, ...change }) },
        initial,
      ),
      /does not requalify/,
    );
  }
});

test('a Node patch bump selects installed replay and binds the two Node pins, new isolate image and reviewed predecessor', async () => {
  const {
    initial,
    bumped,
    candidate,
    current,
    next,
    pins,
    scheduled,
    pr,
    hosted,
    replacement,
    transitions,
  } = hostedNodeBump();
  const replays = new Set();
  await assert.rejects(
    assessVenueTree(tree(bumped), tree(initial), (sha) => records.get(sha), replays),
    /requires a reviewed active replacement.*provider:synthetic/,
  );
  assert.deepEqual([...replays], ['tests/synthetic-generated-replay.test.ts']);
  assert.equal(await compare(candidate, initial), 'reviewed-generated-transition');
  await assert.rejects(
    compare(
      { ...candidate, ...current.catalog(false), [policyPath]: initial[policyPath] },
      initial,
    ),
    /Unexpected generated file change|requires a reviewed active replacement/,
  );
  await assert.rejects(
    compare({ ...bumped, ...current.catalog(false) }, initial),
    /requires a reviewed active replacement/,
  );
  await assert.rejects(
    compare({ ...candidate, [pins]: hosted('26.13.2', '26.13.1', h('new image')) }, initial),
    /Inconsistent hosted/,
  );
  await assert.rejects(
    compare({ ...candidate, [pins]: hosted('26.13.2', '26.13.2', h('old image')) }, initial),
    /requires a new pinned isolate image/,
  );
  await assert.rejects(
    compare({ ...candidate, 'mise.toml': initial['mise.toml'] }, initial),
    /Inconsistent hosted/,
  );
  for (const [path, job] of [
    [scheduled, 'collect'],
    [pr, 'node'],
  ]) {
    const workflow = candidate[path].replace(
      new RegExp(`(\\n  ${job}:\\n[\\s\\S]*?)node-version-file: package.json`),
      '$1node-version: 26.13.1',
    );
    const selected = new Set();
    await assert.rejects(
      assessVenueTree(
        tree({ ...initial, [path]: workflow }),
        tree(initial),
        (sha) => records.get(sha),
        selected,
      ),
      /must use the shared Node pin/,
    );
    assert.deepEqual([...selected], ['tests/synthetic-generated-replay.test.ts']);
  }
  for (const change of [
    { replacesPromotionHash: h('wrong predecessor') },
    { replayEvidenceHash: current.pkg.replayEvidenceHash },
  ]) {
    await assert.rejects(
      compare({ ...candidate, [policyPath]: transitions({ ...replacement, ...change }) }, initial),
      /does not requalify/,
    );
  }
  const reusedCore = generatedInstallation('v2');
  await assert.rejects(
    compare(
      {
        ...candidate,
        [next.prefix + 'installation.json']: reusedCore.head[next.prefix + 'installation.json'],
      },
      initial,
    ),
    /does not requalify/,
  );
  const pkg = JSON.parse(candidate['package.json']);
  await assert.rejects(
    compare(
      { ...candidate, 'package.json': JSON.stringify({ ...pkg, scripts: { test: 'bypass' } }) },
      initial,
    ),
    /cannot also change its CI gates/,
  );
  await assert.rejects(
    compare(
      { ...candidate, [current.prefix + 'installation.json']: 'rewritten old receipt' },
      initial,
    ),
    /Unexpected generated file change/,
  );
  await assert.rejects(
    compare(
      { ...initial, 'mise.toml': initial['mise.toml'] + '\n# revised toolchain configuration\n' },
      initial,
    ),
    /requires a reviewed active replacement/,
  );
});

test('completion publishes only verified replay evidence for the live PR head and attempt', async (t) => {
  const repository = 'owner/project',
    owner = { id: 9, full_name: repository };
  const before = '1'.repeat(40),
    revision = '2'.repeat(40);
  const workflow = '.github/workflows/web-deploy.yml';
  const baseObjects = tree(base),
    headObjects = tree(generatedInstallation().head);
  const installed = generatedInstallation().head;
  const installedObjects = tree(installed),
    helperObjects = tree({ ...installed, [parsingPath]: 'helper only' });
  const unrelatedObjects = tree({ ...installed, 'docs/unrelated.md': 'unrelated' });
  const legacyObjects = tree({
    ...base,
    [adapter('alpha')]: 'exact legacy replacement',
    [policyPath]: policy({
      ...evidence,
      change: 'behavior-preserving',
      providerDirectories: ['alpha'],
    }),
  });
  const pr = {
    number: 44,
    state: 'open',
    base: { ref: 'main', sha: before, repo: owner },
    head: { ref: 'install', sha: revision, repo: owner },
  };
  const current = {
    id: 105,
    workflow_id: 11,
    run_attempt: 2,
    event: 'pull_request',
    path: workflow,
    head_sha: revision,
    head_branch: 'install',
    head_repository: owner,
    repository: owner,
    pull_requests: [],
    status: 'completed',
    conclusion: 'success',
  };
  const link = { number: 44, head: { sha: revision }, base: { ref: 'main', sha: before } };
  const dispatch = {
    eventName: 'workflow_dispatch',
    ref: 'refs/heads/main',
    trustedRevision: before,
    event: { repository: owner, inputs: { pr_number: '44', head_sha: revision } },
  };
  const passing = { status: 'completed', conclusion: 'success' };
  function job(name, ...steps) {
    return {
      name,
      ...passing,
      run_id: 105,
      run_attempt: 2,
      head_sha: revision,
      steps: steps.map((name) => ({ name, ...passing })),
    };
  }
  async function verify({
    subject = {},
    live = {},
    mutateJobs = () => {},
    associations = [pr],
    nextAssociations = associations,
    nextRun = live,
    modifiedWorkflow = false,
    expected,
    error,
    candidate = headObjects,
    initial = baseObjects,
    manual,
    main = before,
    nextMain = main,
    older = {},
    message,
    action = 'completed',
    mode,
    requests,
    trustedRevision = before,
  } = {}) {
    let prReads = 0,
      runReads = 0,
      mainReads = 0,
      readsAndWrites = 0;
    const writes = [];
    const native = manual ? { ...current, pull_requests: [link] } : current;
    const jobs = [
      job('Select validation lanes', `Enforce trusted venue admission (${before})`),
      job('Node checks', 'Run required venue replay', 'Run events and collector tests'),
    ];
    if (mode) jobs[0].steps.push({ name: `Trusted venue replay mode (${mode})`, ...passing });
    mutateJobs(jobs);
    const fetcher = async (url, options) => {
      readsAndWrites++;
      const path = url.replace(`https://api.github.com/repos/${repository}/`, '');
      assert.equal(options.redirect, 'error');
      if (options.method === 'POST') {
        assert.equal(path, `statuses/${revision}`);
        writes.push(JSON.parse(options.body));
        return Response.json({}, { status: 201 });
      }
      if (path === `commits/${revision}/pulls?per_page=100`)
        return Response.json(prReads++ ? nextAssociations : associations);
      if (path === `commits/${before}/pulls?per_page=100`) return Response.json([]);
      if (manual && path === 'git/ref/heads/main')
        return Response.json({
          ref: 'refs/heads/main',
          object: { type: 'commit', sha: mainReads++ ? nextMain : main },
        });
      if (
        path ===
        `actions/workflows/web-deploy.yml/runs?event=pull_request&head_sha=${revision}&per_page=100`
      ) {
        return Response.json({
          total_count: 2,
          workflow_runs: [
            { ...native, id: 100, run_attempt: 1, ...older },
            { ...native, ...(runReads++ ? nextRun : live) },
          ],
        });
      }
      if (path === `contents/${workflow}?ref=${before}`)
        return Response.json({ type: 'file', sha: '5'.repeat(40) });
      if (path === `contents/${workflow}?ref=${revision}`)
        return Response.json({ type: 'file', sha: (modifiedWorkflow ? '6' : '5').repeat(40) });
      assert.equal(path, 'actions/runs/105/attempts/2/jobs?per_page=100');
      return Response.json({ total_count: jobs.length, jobs });
    };
    const result = reportReplayStatus({
      repository,
      token: 'fixture',
      fetcher,
      trustedRevision,
      compare: ({ replayTests }) => {
        assert(
          !mode || modifiedWorkflow || trustedRevision !== before,
          'Matching trusted mode should skip a second comparison',
        );
        return assessVenueTree(candidate, initial, (sha) => records.get(sha), replayTests);
      },
      eventName: 'workflow_run',
      event: { action, repository: owner, workflow_run: { ...current, ...subject } },
      ...manual,
    });
    if (error) await assert.rejects(result, error);
    else assert.equal(await result, expected);
    if (expected)
      assert.deepEqual(
        writes.map(({ context, state, target_url }) => ({ context, state, target_url })),
        [
          {
            context: 'Venue replay / exact head',
            state: expected,
            target_url: `https://github.com/${repository}/actions/runs/105/attempts/${live.run_attempt ?? 2}`,
          },
        ],
      );
    else assert.deepEqual(writes, []);
    if (message) assert.equal(writes[0].description, `${message} (PR #44, base ${before})`);
    if (requests !== undefined) assert.equal(readsAndWrites, requests);
  }
  await t.test('only deliveries for PR completions fetch metadata', async () => {
    await verify({ action: 'in_progress', requests: 0 });
    await verify({ subject: { event: 'push' }, requests: 0 });
  });
  await t.test('only exact trusted mode replaces a second admission comparison', async () => {
    await verify({
      mode: 'none',
      expected: 'success',
      message: 'No venue replay required',
      requests: 8,
    });
    await verify({
      mode: 'focused',
      expected: 'success',
      message: 'Required venue replay passed',
      requests: 8,
    });
    const skipReplay = (jobs) => {
      jobs[1].steps.shift();
    };
    await verify({ mode: 'legacy', mutateJobs: skipReplay, expected: 'success' });
    await verify({
      mode: 'focused',
      mutateJobs: skipReplay,
      expected: 'failure',
      error: /Required step did not pass/,
    });
    await verify({
      mode: 'none',
      modifiedWorkflow: true,
      expected: 'failure',
      error: /differs from the trusted base/,
    });
    await verify({
      mode: 'none',
      trustedRevision: revision,
      expected: 'success',
      message: 'Required venue replay passed',
    });
    await verify({
      mode: 'none',
      mutateJobs: (jobs) => {
        jobs[0].steps[0].conclusion = 'skipped';
      },
      expected: 'failure',
      error: /Required step did not pass/,
    });
  });
  await t.test('passing generated replay and ordinary workflow without venue changes', async () => {
    await verify({ expected: 'success' });
    await verify({ candidate: baseObjects, modifiedWorkflow: true, expected: 'success' });
  });
  await t.test(
    'agent installs and fixes require a passing focused replay on the exact attempt',
    async () => {
      for (const files of [agentLegacy, agentGenerated().head]) {
        const candidate = tree(files);
        await verify({ candidate, expected: 'success', message: 'Required venue replay passed' });
        await verify({
          candidate,
          mutateJobs: (jobs) => {
            jobs[1].steps[0].conclusion = 'failure';
          },
          error: /Required step did not pass: Run required venue replay/,
          expected: 'failure',
        });
      }
    },
  );
  await t.test(
    'legacy retirement fails without a passing installed replay on the exact attempt',
    async () => {
      const retirement = legacyRetirement();
      const scenario = { initial: tree(retirement.initial), candidate: tree(retirement.candidate) };
      await verify({ ...scenario, expected: 'success', message: 'Required venue replay passed' });
      for (const conclusion of ['failure', 'missing']) {
        await verify({
          ...scenario,
          mutateJobs: (jobs) => {
            if (conclusion === 'missing') jobs[1].steps.shift();
            else jobs[1].steps[0].conclusion = conclusion;
          },
          expected: 'failure',
          error: /Required step did not pass: Run required venue replay/,
        });
      }
    },
  );
  await t.test(
    'a receipt-free Monarch replacement requires the exact installed compile and replay step',
    async () => {
      const monarch = agentGeneratedReplacement();
      const scenario = { initial: tree(monarch.initial), candidate: tree(monarch.candidate) };
      await verify({ ...scenario, expected: 'success', message: 'Required venue replay passed' });
      for (const conclusion of ['failure', 'skipped']) {
        await verify({
          ...scenario,
          mutateJobs: (jobs) => {
            jobs[1].steps[0].conclusion = conclusion;
          },
          error: /Required step did not pass: Run required venue replay/,
          expected: 'failure',
        });
      }
    },
  );
  await t.test(
    'helper-only replay is mandatory on the current attempt and an unrelated change does not need it',
    async () => {
      await verify({ initial: installedObjects, candidate: helperObjects, expected: 'success' });
      const mutateJobs = (jobs) => {
        jobs[1].steps.shift();
      };
      await verify({
        initial: installedObjects,
        candidate: helperObjects,
        mutateJobs,
        expected: 'failure',
        error: /Required step did not pass/,
      });
      await verify({
        initial: installedObjects,
        candidate: unrelatedObjects,
        mutateJobs,
        expected: 'success',
      });
    },
  );
  await t.test(
    'a toolchain bump needs both its reviewed replacement and current-attempt replay',
    async () => {
      const { initial, bumped, candidate } = hostedNodeBump();
      await verify({
        initial: tree(initial),
        candidate: tree(bumped),
        expected: 'failure',
        error: /requires a reviewed active replacement/,
      });
      await verify({ initial: tree(initial), candidate: tree(candidate), expected: 'success' });
      await verify({
        initial: tree(initial),
        candidate: tree(candidate),
        mutateJobs: (jobs) => {
          jobs[1].steps.shift();
        },
        expected: 'failure',
        error: /Required step did not pass/,
      });
      await verify({
        initial: tree(initial),
        candidate: tree(candidate),
        modifiedWorkflow: true,
        expected: 'failure',
        error: /differs from the trusted base/,
      });
    },
  );
  await t.test(
    'legacy replay requires the collector suite, not a generated replay step',
    async () => {
      await verify({
        candidate: legacyObjects,
        mutateJobs: (jobs) => {
          jobs[1].steps.shift();
        },
        expected: 'success',
      });
      await verify({
        candidate: legacyObjects,
        mutateJobs: (jobs) => {
          jobs.pop();
        },
        expected: 'failure',
        error: /No passing Node checks/,
      });
      await verify({
        candidate: legacyObjects,
        mutateJobs: (jobs) => {
          jobs[1].conclusion = 'failure';
        },
        expected: 'failure',
        error: /No passing Node checks/,
      });
    },
  );
  await t.test(
    'refuses failed run, skipped or renamed replay, changed workflow and mismatched admission base',
    async () => {
      await verify({
        live: { conclusion: 'failure' },
        expected: 'failure',
        error: /Web workflow did not pass/,
      });
      await verify({
        mutateJobs: (jobs) => {
          jobs[1].steps[0].conclusion = 'skipped';
        },
        expected: 'failure',
        error: /Required step did not pass/,
      });
      await verify({
        mutateJobs: (jobs) => {
          jobs[1].steps[0].name = 'A different replay';
        },
        expected: 'failure',
        error: /Required step did not pass/,
      });
      await verify({
        modifiedWorkflow: true,
        expected: 'failure',
        error: /differs from the trusted base/,
      });
      await verify({
        mutateJobs: (jobs) => {
          jobs[0].steps[0].name = `Enforce trusted venue admission (${revision})`;
        },
        expected: 'failure',
        error: /Required step did not pass/,
      });
    },
  );
  await t.test(
    'never reuses a job from an older attempt; a new live attempt overwrites with pending',
    async () => {
      await verify({
        mutateJobs: (jobs) => {
          jobs[1].run_attempt = 1;
        },
        expected: 'failure',
        error: /No passing Node checks/,
      });
      await verify({
        subject: { id: 100, run_attempt: 1 },
        live: { run_attempt: 3, status: 'in_progress', conclusion: null },
        expected: 'pending',
      });
      await verify({ nextRun: { run_attempt: 3, status: 'queued', conclusion: null } });
    },
  );
  await t.test(
    'does not post against stale, ambiguous, or incorrectly associated PRs',
    async () => {
      await verify({ nextAssociations: [{ ...pr, head: { ...pr.head, sha: before } }] });
      await verify({ nextAssociations: [{ ...pr, base: { ...pr.base, sha: revision } }] });
      await verify({ associations: [pr, { ...pr, number: 45 }] });
      await verify({ subject: { pull_requests: [{ number: 99 }] } });
      await verify({ subject: { head_repository: { ...owner, id: 99 } } });
      await verify({ subject: { event: 'push' } });
    },
  );
  await t.test('manual recovery uses the same proof and exact native attempt URL', async () => {
    await verify({
      manual: dispatch,
      expected: 'success',
      message: 'Required venue replay passed',
    });
    await verify({
      manual: dispatch,
      candidate: baseObjects,
      expected: 'success',
      message: 'No venue replay required',
    });
  });
  await t.test(
    'manual recovery rejects the wrong ref, input, PR or main without writing',
    async () => {
      await verify({ manual: { ...dispatch, ref: 'refs/tags/main' }, error: /from main/ });
      for (const [input, error] of [
        [{ head_sha: revision.slice(0, 7) }, /full lowercase PR head/],
        [{ pr_number: '4/4' }, /Invalid PR number/],
        [{ pr_number: '45' }, /No unique open PR/],
        [{ head_sha: before }, /No unique open PR/],
      ]) {
        await verify({
          manual: {
            ...dispatch,
            event: { ...dispatch.event, inputs: { ...dispatch.event.inputs, ...input } },
          },
          error,
        });
      }
      await verify({
        manual: dispatch,
        associations: [pr, { ...pr, number: 45 }],
        error: /No unique open PR/,
      });
      await verify({ manual: dispatch, main: revision, error: /no longer matches current main/ });
      await verify({
        manual: dispatch,
        nextMain: revision,
        error: /no longer matches current main/,
      });
      await verify({ manual: dispatch, nextAssociations: [], error: /changed during recovery/ });
    },
  );
  await t.test(
    'manual recovery refuses stale, failed or unproven validation without writing',
    async () => {
      await verify({
        manual: dispatch,
        live: { event: 'workflow_dispatch' },
        older: { event: 'push' },
        error: /Current validation attempt unavailable/,
      });
      await verify({ manual: dispatch, live: { conclusion: 'failure' }, error: /did not pass/ });
      await verify({
        manual: dispatch,
        live: { status: 'in_progress' },
        error: /Wait for the current/,
      });
      await verify({
        manual: dispatch,
        nextRun: { run_attempt: 3 },
        error: /changed during recovery/,
      });
      await verify({
        manual: dispatch,
        live: { pull_requests: [] },
        error: /not bound to the requested/,
      });
      await verify({
        manual: dispatch,
        live: { pull_requests: [{ ...link, base: { ...link.base, sha: revision } }] },
        error: /not bound to the requested/,
      });
      await verify({
        manual: dispatch,
        candidate: baseObjects,
        mutateJobs: (jobs) => {
          jobs[0].steps[0].name = `Enforce trusted venue admission (${revision})`;
        },
        error: /Required step did not pass/,
      });
      await verify({
        manual: dispatch,
        modifiedWorkflow: true,
        error: /differs from the trusted base/,
      });
      await verify({
        manual: dispatch,
        mutateJobs: (jobs) => {
          jobs[1].run_attempt = 1;
        },
        error: /No passing Node checks in the current attempt/,
      });
    },
  );
});
