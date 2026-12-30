import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  catalogPath,
  generated,
  groupPolicy,
  indexPath,
  isCatalogShard,
  isPolicyPath,
  policyDirectory,
  policyPath,
  readCatalog,
  readPolicy,
  slug,
  venueCatalogPath,
  venuePolicyPath,
} from './layout.mjs';

const collector = 'apps/event-collector/';
const legacy = `${collector}src/venues/`;
const legacyAdapterMap = `${legacy}adapters.ts`;
// BLE-550: the complete reviewed BLE-547 diff, excluding the new recollect test.
// Only the trusted base can authorize this digest.
const registryWiringDiff = 'b93c6b2de2131b5c431b6c63e028fde37f2d7428fa581c33f755502bcc0043ae';
const legacyPredecessors = 'scripts/checkpoints/legacy-predecessors/';
const templatePath = `${collector}src/maintenance/generated-adapter-template.json`;
const hostedPinsPath = `${collector}src/maintenance/hosted-transition-pins.json`;
const hostedTransitionPath = `${collector}src/maintenance/hosted-transition.ts`;
const groupedEnginePaths = new Set([
  ...[
    'compiler-pin',
    'transition-declarations',
    'venue-contract',
    'venue-engine',
    'venue-row',
    'venue-runtime',
    'hosted-transition',
  ].map((name) => `${collector}src/maintenance/${name}.ts`),
  ...['coverage-gate', 'critical-fields'].map((name) => `${collector}src/sources/${name}.ts`),
  `${collector}tests/generated-response-clock.test.ts`,
  `${collector}tests/venue-bridge.test.ts`,
]);
const workflowPaths = [
  '.github/workflows/collector.yml',
  '.github/workflows/web-deploy.yml',
  '.github/workflows/collector-model-policy.yml',
];
export { policyPath, slug, validatePolicy } from './layout.mjs';
const sha = /^[a-f0-9]{40}$/;
const hash = /^[a-f0-9]{64}$/;
const version = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/;
const providerId = /^provider:[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const legacyReplayNames = {
  'astra-kulturhaus': 'astra',
  'heimathafen-neukoelln': 'heimathafen',
  'pfefferberg-theater': 'pfefferberg',
};
export function legacyReplayPaths(dir) {
  const name = Object.hasOwn(legacyReplayNames, dir) ? legacyReplayNames[dir] : dir;
  return {
    tests: [`tests/${name}-adapter.test.ts`, `tests/${name}-acceptance.test.ts`],
    fixture: new RegExp(`^tests/fixtures/${name}(?:-[a-z0-9-]+)?/(?:[\\w.-]+/)*[\\w.-]+$`),
  };
}
const isHash = (value) => typeof value === 'string' && hash.test(value);
export const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const blobSha = (bytes) =>
  createHash('sha1')
    .update(`blob ${Buffer.byteLength(bytes)}\0`)
    .update(bytes)
    .digest('hex');
export const canonical = (value) =>
  value === null || typeof value !== 'object'
    ? JSON.stringify(value)
    : Array.isArray(value)
      ? `[${value.map(canonical).join(',')}]`
      : `{${Object.keys(value)
          .sort()
          .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
          .join(',')}}`;
const regular = (entry) => entry?.type === 'blob' && entry.mode === '100644' && sha.test(entry.sha);
export const parserRepairRoute = Object.freeze({
  model: 'anthropic/claude-sonnet-5.6',
  provider: 'Anthropic',
});
export const parserRepairPromotion = (workerReportHash) =>
  canonical({ kind: 'settled-parser-repair', workerReportHash });

function files(metadata) {
  assert(
    metadata?.truncated === false && Array.isArray(metadata.tree),
    'Incomplete repository tree',
  );
  const entries = new Map(metadata.tree.map((entry) => [entry.path, entry]));
  assert.equal(entries.size, metadata.tree.length, 'Ambiguous repository tree');
  for (const root of [legacy, generated]) {
    const entry = entries.get(root.slice(0, -1));
    assert(
      entry?.type === 'tree' && entry.mode === '040000' && sha.test(entry.sha),
      'Missing venue tree directory',
    );
  }
  const policyRoot = entries.get(policyDirectory.slice(0, -1));
  assert(
    !policyRoot ||
      (policyRoot.type === 'tree' && policyRoot.mode === '040000' && sha.test(policyRoot.sha)),
    'Invalid venue admission directory',
  );
  return new Map(
    [...entries].filter(
      ([path, entry]) =>
        entry.type !== 'tree' ||
        path === catalogPath ||
        path === indexPath ||
        isCatalogShard(path) ||
        isPolicyPath(path),
    ),
  );
}

function readAt(entries, readBlob) {
  return async (path, limit = 256 * 1024) => {
    const entry = entries.get(path);
    assert(regular(entry), `Expected regular file: ${path}`);
    const bytes = await readBlob(entry.sha, limit);
    const text = bytes.toString('utf8');
    assert(
      Buffer.byteLength(text) <= limit && blobSha(text) === entry.sha,
      `Invalid Git blob at ${path}`,
    );
    return text;
  };
}

function coordinator(entry) {
  assert(
    isHash(entry.reviewHash) && isHash(entry.replayEvidenceHash),
    'Missing coordinator review or replay evidence',
  );
  assert.equal(entry.change, 'behavior-preserving', 'Use agent admission for authored fixes');
}

function withoutInstallationVersion({ version, registryVersion, ...bundle }) {
  return bundle;
}

function replayEvidencePath(path, affected, owners) {
  if (
    !/(?:^|[/._-])(?:tests?|spec|fixtures?|replays?|expectations?|snapshots?|oracles?|acceptance|__tests__|__snapshots__)(?:[/._-]|$)/i.test(
      path,
    )
  )
    return false;
  // Evidence inside a venue directory is owned by that venue, irrespective of the filename.
  const owner = [legacy, generated].find((root) => path.startsWith(root));
  if (owner) return affected.includes(path.slice(owner.length).split('/')[0]);
  if (
    !path.startsWith(collector) &&
    !/^(?:agent-research|scripts|tests|fixtures|packages\/events)\//.test(path)
  )
    return false;
  // Named evidence for other providers is independent. Shared/unknown evidence is not.
  const named = owners.filter((name) =>
    new RegExp(`(?:^|[/._-])${name}(?:[/._-]|$)`, 'i').test(path),
  );
  return named.length === 0 || named.some((name) => affected.includes(name));
}

export function validateCatalog(rows) {
  assert(Array.isArray(rows) && rows.length <= 1024, 'Invalid generated venue catalog');
  const keys = new Set(),
    active = new Set();
  for (const row of rows) {
    assert(
      row &&
        Object.keys(row).length === 5 &&
        slug.test(row.slug) &&
        version.test(row.version) &&
        providerId.test(row.providerId) &&
        isHash(row.promotionHash) &&
        typeof row.active === 'boolean',
      'Invalid generated registration',
    );
    const key = `${row.slug}/${row.version}`;
    assert(
      !keys.has(key) && !(row.active && active.has(row.providerId)),
      'Duplicate generated package or active provider',
    );
    keys.add(key);
    if (row.active) active.add(row.providerId);
  }
  return rows;
}

export function catalogIndex(rows) {
  const entries = rows.map(
    (row) =>
      `  {slug:${JSON.stringify(row.slug)},version:${JSON.stringify(row.version)},providerId:${JSON.stringify(row.providerId)},active:${row.active},load:()=>import('./${row.slug}/${row.version}/adapter.js')},`,
  );
  return `// Generated by the reviewed venue installer. Do not edit by hand.\nimport type {GeneratedRegistration} from '../maintenance/venue-runtime.js';\nexport const generatedProviders:GeneratedRegistration[] = [\n${entries.join('\n')}\n];\n`;
}

const nodePin = /^\d+\.\d+\.\d+$/;
export function forwardNode26(from, to) {
  const release = (value) => /^26\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(value);
  const previous = release(from),
    next = release(to);
  if (!previous || !next) return false;
  const [, minor, patch] = next.map(Number);
  return (
    Number.isSafeInteger(minor) &&
    Number.isSafeInteger(patch) &&
    (minor > 15 || (minor === 15 && patch >= 1)) &&
    (minor > Number(previous[1]) || (minor === Number(previous[1]) && patch > Number(previous[2])))
  );
}

// These jobs report status or publish artifacts. They never execute installed collectors.
// Keep newly added pins and all collection and replay jobs subject to requalification.
function auxiliaryPins(path, before, after) {
  const jobs =
    path === workflowPaths[1]
      ? ['changes', 'public-release', 'deploy']
      : path === workflowPaths[2]
        ? ['replay']
        : [];
  for (const job of jobs) {
    const block = new RegExp(`^  ${job}:\\n(?:    .*\\n|\\n)*`, 'm');
    const pin = /^          node-version: '(\d+\.\d+\.\d+)'$/m;
    const priorJob = before.match(block)?.[0];
    const old = priorJob?.match(pin);
    const current = after.match(block)?.[0].match(pin);
    if (old && current && forwardNode26(old[1], current[1])) {
      after = after.replace(block, (body) =>
        body.replace(pin, old[0]) === priorJob ? priorJob : body,
      );
    }
  }
  return after;
}
const workflowNodePins = (yaml) =>
  yaml.match(/^\s+node-version(?:-file)?:[^\n]*/gm)?.map((line) => line.trim()) ?? [];
const toolchain = (pkg) => [
  pkg.engines?.node,
  pkg.engines?.pnpm,
  pkg.packageManager,
  pkg.devDependencies?.typescript,
];
const withoutNode = (pkg) => ({ ...pkg, engines: { ...pkg.engines, node: null } });

async function checkHostedPins(readAfter, readBefore, hasPriorPins) {
  const [pins, pkg, mise, scheduled, pr] = await Promise.all([
    readAfter(hostedPinsPath).then(JSON.parse),
    readAfter('package.json').then(JSON.parse),
    readAfter('mise.toml'),
    readAfter(workflowPaths[0]),
    readAfter(workflowPaths[1]),
  ]);
  const tools = mise.match(/^\[tools\]\s*\n([^[]*)/m)?.[1] ?? '';
  const nodeLines = [...tools.matchAll(/^\s*node\s*=([^\n]*)/gm)];
  assert(
    typeof pins.hostNode === 'string' &&
      nodePin.test(pins.hostNode) &&
      pins.hostNode === pins.isolateNode &&
      pins.hostNode === pkg.engines?.node &&
      nodeLines.length === 1 &&
      nodeLines[0][1].trim() === `"${pins.hostNode}"` &&
      typeof pins.image === 'string' &&
      /^docker\.io\/library\/node@sha256:[a-f0-9]{64}$/.test(pins.image),
    'Inconsistent hosted generated Node, mise or image pins',
  );
  // The two actual collection/replay jobs must consume the same head package pin.
  for (const [yaml, job] of [
    [scheduled, 'collect'],
    [pr, 'node'],
  ]) {
    const body = yaml.match(
      new RegExp(`^  ${job}:\\n([\\s\\S]*?)(?=^  \\w[\\w-]*:|(?![\\s\\S]))`, 'm'),
    )?.[1];
    assert.deepEqual(
      workflowNodePins(body ?? ''),
      ['node-version-file: package.json'],
      `Hosted ${job} job must use the shared Node pin`,
    );
  }
  if (!hasPriorPins) return false;
  const prior = JSON.parse(await readBefore(hostedPinsPath));
  assert(
    pins.hostNode === prior.hostNode || pins.image !== prior.image,
    'Hosted Node bump requires a new pinned isolate image digest',
  );
  return (
    pins.hostNode !== prior.hostNode ||
    pins.isolateNode !== prior.isolateNode ||
    pins.image !== prior.image
  );
}

async function retirementWiring(dir, before, readBefore, readAfter) {
  const paths = [];
  const removed = { definition: 0, adapter: 0 };
  const wiring = [`${legacy}milestone-two-candidate.ts`, `${legacy}milestone-three-candidate.ts`];
  if (before.has(legacyAdapterMap)) wiring.push(legacyAdapterMap);
  for (const path of wiring) {
    const prior = await readBefore(path);
    let expected = prior;
    for (const kind of ['definition', 'adapter']) {
      const imports = [
        ...prior.matchAll(
          new RegExp(`^import \\{([\\w$]+)\\} from '\\./${dir}/${kind}\\.js';\\n`, 'gm'),
        ),
      ];
      if (!imports.length) continue;
      assert.equal(imports.length, 1, `Ambiguous legacy retirement import: ${path}`);
      const [[statement, symbol]] = imports;
      // These trusted candidate modules wire imports into compact lists or the base adapter map.
      const lists =
        kind === 'definition'
          ? /^(export const milestone\w+(?:Base|Addition)Registry=combine\(\[)(.*)(\]\);)$/gm
          : /^(const baseAdapters=\{|export const milestoneThreeAdditionAdapters=Object\.fromEntries\(\[)(.*)(\};|\]\.map\(a=>\[a\.definition\.id,a\]\)\);)$/gm;
      let matches = 0;
      expected = expected.replace(statement, '').replace(lists, (_, start, list, end) => {
        const member =
          start === 'const baseAdapters={' ? `[${symbol}.definition.id]:${symbol}` : symbol;
        const items = list.split(',');
        const keep = items.filter((item) => item !== member);
        matches += items.length - keep.length;
        return start + keep.join(',') + end;
      });
      assert.equal(matches, 1, `Missing or ambiguous legacy retirement member: ${path}`);
      removed[kind]++;
    }
    if (expected !== prior) {
      assert.equal(await readAfter(path), expected, `Unexpected legacy retirement wiring: ${path}`);
      paths.push(path);
    }
  }
  assert.deepEqual(removed, { definition: 1, adapter: 1 }, 'Missing legacy retirement wiring');
  return paths;
}

/** Operates only on Git data with rules supplied by the accepted base. */
export async function assessVenueTree(
  tree,
  baseTree,
  readBlob,
  replayTests = new Set(),
  comparison = {},
) {
  const before = files(baseTree),
    after = files(tree);
  const readBefore = readAt(before, readBlob),
    readAfter = readAt(after, readBlob);
  const changes = [...new Set([...before.keys(), ...after.keys()])].filter((path) => {
    const a = before.get(path),
      b = after.get(path);
    return a?.sha !== b?.sha || a?.mode !== b?.mode || a?.type !== b?.type;
  });
  if (
    changes.length === 15 &&
    !before.has(legacyAdapterMap) &&
    changes.includes(legacyAdapterMap) &&
    changes.every(
      (path) =>
        (path === legacyAdapterMap || regular(before.get(path))) && regular(after.get(path)),
    )
  ) {
    const wiring = await Promise.all(
      changes
        .toSorted()
        .map(async (path) => [
          path,
          before.has(path) ? digest(await readBefore(path)) : null,
          digest(await readAfter(path)),
        ]),
    );
    if (digest(JSON.stringify(wiring)) === registryWiringDiff) return 'reviewed-legacy-transition';
  }
  const legacyChanges = new Set(changes.filter((path) => path.startsWith(legacy)));
  const generatedChanges = new Set(changes.filter((path) => path.startsWith(generated)));
  const legacyPredecessorChanged = changes.some((path) => path.startsWith(legacyPredecessors));
  const policyChanged = changes.some(isPolicyPath);
  const helperChange = changes.some(
    (path) =>
      path.startsWith(`${collector}src/parsing/`) ||
      path === 'packages/events/src/civil-time.ts' ||
      path === `${collector}src/maintenance/legacy-html-pin.ts`,
  );
  const packageChanged = changes.includes('package.json');
  const [oldPackage, newPackage] = packageChanged
    ? await Promise.all([
        readBefore('package.json').then(JSON.parse),
        readAfter('package.json').then(JSON.parse),
      ])
    : [null, null];
  const nodeOnlyPackageChange =
    packageChanged &&
    oldPackage.engines?.node !== newPackage.engines?.node &&
    canonical(withoutNode(oldPackage)) === canonical(withoutNode(newPackage));
  const changedWorkflows = workflowPaths.filter((path) => changes.includes(path));
  // Retiring a job that used an existing pin does not change the toolchain.
  const distinctPins = (yaml) => canonical([...new Set(workflowNodePins(yaml))].sort());
  const workflowPinChanges = await Promise.all(
    changedWorkflows.map(async (path) => {
      const prior = await readBefore(path);
      return (
        distinctPins(prior) !== distinctPins(auxiliaryPins(path, prior, await readAfter(path)))
      );
    }),
  );
  const compilerPin = `${collector}src/maintenance/compiler-pin.ts`;
  const compilerPinChanged = changes.includes(compilerPin);
  const declarations = `${collector}src/maintenance/transition-declarations.ts`;
  let declarationRepin = false;
  if (
    compilerPinChanged &&
    regular(before.get(declarations)) &&
    regular(after.get(declarations)) &&
    before.get(declarations).sha !== after.get(declarations).sha
  ) {
    // A new declaration fingerprint is an engine-contract change, not a new compiler.
    // Compare every other byte, including the compiler binaries and library pins.
    const fingerprint = /^export const TRANSITION_CONTRACT_SHA256 = '[a-f0-9]{64}';$/m;
    const oldPin = (await readBefore(compilerPin)).split(fingerprint);
    const newPin = (await readAfter(compilerPin)).split(fingerprint);
    declarationRepin =
      oldPin.length === 2 &&
      newPin.length === 2 &&
      oldPin[0] === newPin[0] &&
      oldPin[1] === newPin[1];
  }
  const toolchainChange =
    (compilerPinChanged && !declarationRepin) ||
    changes.some((path) =>
      [hostedPinsPath, 'mise.toml', 'tsconfig.base.json', `${collector}tsconfig.json`].includes(
        path,
      ),
    ) ||
    workflowPinChanges.some(Boolean) ||
    (packageChanged && canonical(toolchain(oldPackage)) !== canonical(toolchain(newPackage)));
  const hostedTransitionChange = changes.includes(hostedTransitionPath);
  const engineChange =
    hostedTransitionChange ||
    [
      'maintenance/transition-declarations.ts',
      'maintenance/venue-engine.ts',
      'maintenance/venue-row.ts',
      'maintenance/venue-runtime.ts',
      'sources/coverage-gate.ts',
      'sources/critical-fields.ts',
    ].some((path) => changes.includes(`${collector}src/${path}`));
  const requalification = engineChange || toolchainChange;
  const priorCatalog =
    helperChange || requalification || generatedChanges.size
      ? await readCatalog(before, readBefore)
      : undefined;
  const oldRows = priorCatalog && validateCatalog(priorCatalog.rows);
  function requireReplay(row) {
    const replay = `tests/${row.slug}-generated-replay.test.ts`;
    assert(
      regular(after.get(`${collector}${replay}`)),
      `Missing committed CI replay for ${row.slug}`,
    );
    replayTests.add(replay);
  }
  if (helperChange || requalification)
    for (const row of oldRows) {
      // This archived seed was never activated or admitted under the slug replay rule.
      if (
        !row.active &&
        row.slug === 'monarch' &&
        row.version === 'monarch-programme-v1' &&
        row.promotionHash === '2448469c38441a32c1279cfaf1dab8e57950f40e988097032e499630c4f5f77b'
      )
        continue;
      requireReplay(row);
    }
  const active = requalification ? oldRows.filter((row) => row.active) : [];
  // A shared-pin consumer could switch to a value already used by another job.
  const changedHostedPins =
    (toolchainChange ||
      changedWorkflows.some((path) => workflowPaths.slice(0, 2).includes(path))) &&
    (await checkHostedPins(readAfter, readBefore, before.has(hostedPinsPath)));
  const needsReplacement = new Map(active.map((row) => [row.providerId, row]));
  const requireRequalification = () =>
    assert(
      needsReplacement.size === 0,
      `Generated ${engineChange ? 'engine' : 'toolchain'} change requires a reviewed active replacement for: ${[...needsReplacement.keys()].join(', ')}`,
    );
  if (!generatedChanges.size) requireRequalification();
  assert(
    !legacyPredecessorChanged || (legacyChanges.size && generatedChanges.size && policyChanged),
    'Legacy predecessor changes require a same-PR legacy retirement',
  );
  if (!legacyChanges.size && !generatedChanges.size && !policyChanged) return 'unchanged-venues';

  const [priorPolicy, proposedPolicy] = await Promise.all([
    readPolicy(before, readBefore),
    readPolicy(after, readAfter),
  ]);
  const accepted = priorPolicy.transitions;
  const nextCatalog = generatedChanges.size ? await readCatalog(after, readAfter) : priorCatalog;
  if (priorPolicy.combined && !proposedPolicy.combined) {
    assert(
      priorCatalog?.combined &&
        nextCatalog &&
        !nextCatalog.combined &&
        !legacyChanges.size &&
        [...generatedChanges].every(
          (path) => path === catalogPath || path === indexPath || isCatalogShard(path),
        ),
      'Venue metadata migration cannot change venue code or mix layouts',
    );
    assert.deepEqual(
      proposedPolicy.groups,
      groupPolicy(accepted),
      'Accepted admission history cannot change',
    );
    assert.deepEqual(
      validateCatalog(nextCatalog.rows),
      oldRows,
      'Generated registrations or order changed during migration',
    );
    assert(
      regular(before.get(indexPath)) &&
        before.get(indexPath).sha === blobSha(catalogIndex(oldRows)),
      'Generated index does not match trusted catalog',
    );
    requireRequalification();
    return 'unchanged-venues';
  }
  assert.equal(
    proposedPolicy.combined,
    priorPolicy.combined,
    'Cannot restore combined venue admission',
  );
  if (nextCatalog)
    assert.equal(nextCatalog.combined, proposedPolicy.combined, 'Mixed venue metadata layouts');
  const appendOnly = (prior, next) => {
    assert.deepEqual(
      next.slice(0, prior.length),
      prior,
      'Accepted admission history cannot change',
    );
    return next.slice(prior.length);
  };
  const added = proposedPolicy.combined
    ? appendOnly(accepted, proposedPolicy.transitions)
    : [...new Set([...priorPolicy.groups.keys(), ...proposedPolicy.groups.keys()])].flatMap(
        (owner) =>
          appendOnly(priorPolicy.groups.get(owner) ?? [], proposedPolicy.groups.get(owner) ?? []),
      );
  const validationChange = changes.find(
    (path) =>
      [
        templatePath,
        `${collector}generate-venue-index.mjs`,
        `${collector}project.json`,
        'scripts/model-policy/layout.mjs',
        'scripts/model-policy/admission.mjs',
        'scripts/model-policy/check.mjs',
        'scripts/model-policy/engine-comparison.mjs',
        'scripts/model-policy/engine-comparison.vitest.mts',
        'scripts/collection/compile-installed-venue.mjs',
        'nx.json',
        'vitest.config.mts',
        'scripts/ci/select-lanes.mjs',
        '.github/workflows/web-main.yml',
        ...workflowPaths,
        'package.json',
        'pnpm-lock.yaml',
        'pnpm-workspace.yaml',
        'tests/offline-setup.ts',
        `${collector}package.json`,
      ].includes(path) && !(path === 'package.json' && nodeOnlyPackageChange && active.length),
  );
  assert(
    !added.length || !validationChange,
    `Venue admission cannot also change its CI gates: ${validationChange}`,
  );
  const owners = [
    ...new Set(
      [...before.keys()].flatMap((path) =>
        [legacy, generated]
          .filter((root) => path.startsWith(root) && path.slice(root.length).includes('/'))
          .map((root) => path.slice(root.length).split('/')[0]),
      ),
    ),
  ].filter((name) => slug.test(name));

  const retirement = added.find((entry) => entry?.retiresLegacy !== undefined);
  assert(
    !legacyPredecessorChanged || retirement,
    'Legacy predecessor changes require a same-PR legacy retirement',
  );
  if (retirement)
    assert(
      added.length === 1 &&
        typeof retirement.retiresLegacy === 'string' &&
        slug.test(retirement.retiresLegacy) &&
        retirement.providerDirectories === undefined &&
        Array.isArray(retirement.packages) &&
        retirement.packages.length === 1,
      'Legacy retirement requires one directory and one generated installation',
    );
  const group = added.find((entry) =>
    ['engine-requalification', 'node-requalification'].includes(entry?.kind),
  );
  const nodeGroup = group?.kind === 'node-requalification';
  const nodePaths = new Set(['package.json', 'mise.toml', hostedPinsPath]);
  if (group) {
    if (nodeGroup) {
      assert(
        nodeOnlyPackageChange &&
          changedHostedPins &&
          !engineChange &&
          forwardNode26(oldPackage.engines.node, newPackage.engines.node),
        'Expected a forward, patched Node 26 release',
      );
      const prior = JSON.parse(await readBefore(hostedPinsPath));
      const pins = JSON.parse(await readAfter(hostedPinsPath));
      assert.equal(prior.hostNode, oldPackage.engines.node);
      assert.deepEqual(pins, {
        hostNode: newPackage.engines.node,
        isolateNode: newPackage.engines.node,
        image: pins.image,
      });
      assert.equal(
        await readAfter('mise.toml'),
        (await readBefore('mise.toml')).replace(
          `node = "${prior.hostNode}"`,
          `node = "${pins.hostNode}"`,
        ),
        'Unrelated mise change',
      );
      if (before.has('vercel.json')) {
        assert.equal(
          await readAfter('vercel.json'),
          (await readBefore('vercel.json')).replaceAll(
            `--package=node@${prior.hostNode} `,
            `--package=node@${pins.hostNode} `,
          ),
          'Only the Vercel build Node pin may change',
        );
        nodePaths.add('vercel.json');
      }
    }
    assert(
      added.length === 1 &&
        group.origin === 'agent' &&
        (nodeGroup || (engineChange && !toolchainChange)) &&
        !helperChange &&
        !retirement &&
        Object.keys(group).length === 4 &&
        isHash(group.comparisonHash) &&
        Array.isArray(group.packages) &&
        active.length > 0 &&
        group.packages.length === active.length,
      'Grouped admission requires one whole-engine requalification',
    );
    const slugs = new Set(active.map((row) => row.slug));
    const groupPaths = new Set(
      proposedPolicy.combined
        ? [policyPath, catalogPath, indexPath]
        : [venuePolicyPath([...slugs].sort()[0]), ...[...slugs].map(venueCatalogPath)],
    );
    const successors = [];
    for (const pkg of group.packages) {
      assert(
        pkg &&
          slugs.delete(pkg.slug) &&
          typeof pkg.version === 'string' &&
          version.test(pkg.version) &&
          isHash(pkg.outputHash) &&
          isHash(pkg.replayInputsHash),
        'Grouped engine admission must bind each active venue and its replay',
      );
      const replay = `${collector}tests/${pkg.slug}-generated-replay.test.ts`;
      const fixtures = `${collector}tests/fixtures/${pkg.slug}/`;
      const inputs = [
        replay,
        ...[...before.keys()].filter((path) => path.startsWith(fixtures)).sort(),
      ];
      assert(
        inputs.every((path) => regular(before.get(path))) &&
          pkg.replayInputsHash ===
            digest(canonical(inputs.map((path) => [path, before.get(path).sha]))),
        `Grouped engine replay or fixture evidence differs: ${pkg.slug}`,
      );
      successors.push(`${generated}${pkg.slug}/${pkg.version}/`);
    }
    assert.equal(
      group.comparisonHash,
      digest(canonical([...group.packages].sort((a, b) => (a.slug < b.slug ? -1 : 1)))),
      'Grouped engine comparison does not bind every member proof',
    );
    const outside = changes.find(
      (path) =>
        !groupPaths.has(path) &&
        !(nodeGroup ? nodePaths : groupedEnginePaths).has(path) &&
        !successors.some((prefix) => path.startsWith(prefix)),
    );
    assert(!outside, `Grouped engine requalification changes an unrelated path: ${outside}`);
  }
  const packages = new Map();
  for (const entry of added) {
    const parserRepair = entry?.kind === 'settled-parser-repair';
    assert(
      entry &&
        ['model-output', 'coordinator', 'agent'].includes(entry.origin) &&
        (entry.kind === undefined ||
          entry === group ||
          (parserRepair && entry.origin === 'model-output')),
      'Missing venue change origin',
    );
    assert(
      !accepted.some(
        (prior) =>
          canonical(prior) === canonical(entry) ||
          (entry.artifactHash && prior.artifactHash === entry.artifactHash),
      ),
      'Admission evidence already used',
    );
    const dirs = entry.providerDirectories;
    const installs = entry.packages ?? [];
    assert(
      Array.isArray(installs) &&
        (entry === group || installs.length <= 16) &&
        (installs.length || dirs?.length),
      'Empty or invalid venue transition',
    );
    if (parserRepair)
      assert(
        dirs === undefined &&
          added.length === 1 &&
          installs.length === 1 &&
          Object.keys(entry).length === 4,
        'Settled parser repair must cover one generated successor',
      );
    if (entry.origin === 'agent' && entry !== group)
      assert(
        (dirs === undefined ? installs.length === 1 : installs.length === 0) &&
          entry.attemptReceiptHash === undefined,
        'Agent admission must cover one generated installation or one legacy fix, not worker output',
      );
    if (entry.origin === 'coordinator') coordinator(entry);
    else
      assert(
        entry.change === undefined,
        'Only coordinator changes declare a coordinator change class',
      );
    if (entry.change === 'behavior-preserving' || dirs !== undefined) {
      assert(
        Array.isArray(dirs) &&
          dirs.length >= 1 &&
          dirs.length <= 64 &&
          dirs.every((dir) => typeof dir === 'string' && slug.test(dir)) &&
          new Set(dirs).size === dirs.length,
        'Invalid provider directory scope',
      );
      if (entry.change !== 'behavior-preserving')
        assert.equal(dirs.length, 1, 'Only behavior-preserving changes may span providers');
      if (entry.change === 'behavior-preserving') {
        const evidence = changes.find((path) => replayEvidencePath(path, dirs, owners));
        assert(
          !evidence,
          `Behavior-preserving change also modifies tests, fixtures or replay expectations: ${evidence}`,
        );
      }
      for (const dir of dirs) {
        const paths = [...legacyChanges].filter((path) => path.startsWith(`${legacy}${dir}/`));
        assert(
          paths.length || installs.some((pkg) => pkg?.slug === dir),
          `Unused provider scope: ${dir}`,
        );
        for (const path of paths) {
          assert(
            /^[\w./-]+\.ts$/.test(path) &&
              !path.endsWith('.d.ts') &&
              regular(before.get(path)) &&
              regular(after.get(path)),
            `Only existing regular venue TypeScript files may be replaced: ${path}`,
          );
          if (entry.change !== 'behavior-preserving') {
            const expected = entry.replacements?.find((file) => file.path === path);
            assert(
              isHash(expected?.sourceHash) && digest(await readAfter(path)) === expected.sourceHash,
              `Repaired bytes differ: ${path}`,
            );
          }
          legacyChanges.delete(path);
        }
        if (entry.change !== 'behavior-preserving') {
          assert(
            paths.length &&
              Array.isArray(entry.replacements) &&
              entry.replacements.length === paths.length &&
              paths.length <= 16,
            'Missing exact legacy repair evidence',
          );
          if (entry.origin === 'model-output') {
            assert(
              [
                entry.baselineHash,
                entry.artifactHash,
                entry.replayEvidenceHash,
                entry.reviewHash,
              ].every(isHash),
              'Missing exact legacy repair evidence',
            );
            assert(isHash(entry.attemptReceiptHash), 'Missing legacy worker attempt receipt');
          } else {
            const paths = legacyReplayPaths(dir);
            const replay = entry.replayTest;
            assert(
              paths.tests.includes(replay) && regular(after.get(`${collector}${replay}`)),
              `Missing committed provider replay for ${dir}`,
            );
            const fixture = entry.replayFixture;
            assert(
              typeof fixture === 'string' &&
                paths.fixture.test(fixture) &&
                changes.includes(`${collector}${fixture}`) &&
                regular(after.get(`${collector}${fixture}`)),
              `Missing same-PR provider replay fixture for ${dir}`,
            );
            replayTests.add(replay);
          }
          if (paths.includes(`${legacy}${dir}/definition.ts`)) {
            const delta = entry.registryChange;
            assert(
              delta &&
                [delta.beforeRegistrySha256, delta.afterRegistrySha256, delta.deltaSha256].every(
                  isHash,
                ) &&
                delta.beforeRegistrySha256 !== delta.afterRegistrySha256,
              'Missing reviewed registry delta',
            );
          } else
            assert(
              entry.registryChange === undefined,
              'Registry delta without a definition change',
            );
        }
      }
    }
    if (entry.change !== 'behavior-preserving' && entry !== group)
      assert(installs.length <= 1, 'Use one generated package per installation');
    for (const pkg of installs) {
      assert(
        pkg &&
          typeof pkg.slug === 'string' &&
          slug.test(pkg.slug) &&
          typeof pkg.version === 'string' &&
          version.test(pkg.version) &&
          [pkg.bundleHash, pkg.promotionHash, pkg.replayEvidenceHash].every(isHash),
        'Invalid generated package evidence',
      );
      assert(
        entry.change !== 'behavior-preserving' || dirs.includes(pkg.slug),
        'Generated change outside provider scope',
      );
      if (parserRepair)
        assert(
          Object.keys(pkg).length === 7 &&
            isHash(pkg.workerReportHash) &&
            isHash(pkg.replacesPromotionHash),
          'Invalid settled parser repair package evidence',
        );
      const key = `${pkg.slug}/${pkg.version}`;
      assert(!packages.has(key), 'Duplicate generated package evidence');
      packages.set(key, {
        ...pkg,
        origin: entry.origin,
        change: entry.change,
        replayFixture: entry.replayFixture,
        parserRepair,
      });
    }
  }
  if (!retirement)
    assert.equal(legacyChanges.size, 0, 'Legacy venue change lacks same-PR installation evidence');
  if (!generatedChanges.size && !packages.size)
    return added.length ? 'reviewed-legacy-transition' : 'unchanged-venues';

  const baselineCatalog = priorCatalog ?? (await readCatalog(before, readBefore));
  const priorRows = oldRows ?? validateCatalog(baselineCatalog.rows);
  const candidateCatalog = nextCatalog ?? (await readCatalog(after, readAfter));
  const rows = validateCatalog(candidateCatalog.rows);
  if (candidateCatalog.combined) {
    assert.equal(
      blobSha(catalogIndex(rows)),
      after.get(indexPath)?.sha,
      'Generated index does not match catalog',
    );
    assert(regular(after.get(indexPath)), 'Generated index must be a regular file');
    generatedChanges.delete(indexPath);
    generatedChanges.delete(catalogPath);
  } else {
    assert.deepEqual(
      candidateCatalog.order,
      baselineCatalog.order,
      'Historical generated venue order cannot change',
    );
    const key = (row) => `${row.slug}/${row.version}`;
    const priorKeys = new Set(priorRows.map(key));
    assert.deepEqual(
      rows.map(key).filter((id) => priorKeys.has(id)),
      [...priorKeys],
      'Existing generated registration order cannot change',
    );
    for (const path of generatedChanges) if (isCatalogShard(path)) generatedChanges.delete(path);
  }
  if (retirement) {
    const dir = retirement.retiresLegacy;
    const legacyDir = `${legacy}${dir}`;
    const prefix = `${legacyDir}/`;
    const retiredFiles = [...before.keys()].filter((path) => path.startsWith(prefix));
    assert(
      retiredFiles.length &&
        retiredFiles.every((path) => regular(before.get(path))) &&
        !tree.tree.some(({ path }) => path === legacyDir || path.startsWith(prefix)),
      'Legacy retirement must delete the entire regular venue directory',
    );
    const definition = await readBefore(`${prefix}definition.ts`);
    const ids = [...definition.matchAll(/\bid:\s*['"](provider:[\w.-]+)['"]/g)].map(([, id]) => id);
    const [pkg] = retirement.packages;
    const row = rows.find((row) => row.slug === dir && row.version === pkg.version);
    assert(
      pkg.slug === dir &&
        row?.active &&
        ids.length === 1 &&
        ids[0] === row.providerId &&
        !priorRows.some((prior) => prior.slug === dir || prior.providerId === row.providerId),
      'Legacy retirement requires a new active installation for the same provider',
    );
    assert.deepEqual(
      rows.filter((next) => next !== row),
      priorRows,
      'Legacy retirement cannot change other generated registrations',
    );
    const fixture = `${collector}tests/fixtures/${dir}/legacy-parity.json`;
    assert(
      !before.has(fixture) && regular(after.get(fixture)) && isHash(retirement.legacyParityHash),
      'Missing or mismatched same-PR legacy parity fixture',
    );
    const parity = await readAfter(fixture);
    assert.equal(digest(parity), retirement.legacyParityHash, 'Legacy parity fixture hash differs');
    const cases = JSON.parse(parity);
    assert(
      Array.isArray(cases) &&
        cases.length &&
        cases.every(
          (test) =>
            Array.isArray(test?.input?.responses) &&
            test.input.responses.length &&
            isHash(test.expectedLegacyOutputSha256),
        ),
      'Legacy parity fixture requires recorded inputs and legacy output hashes',
    );
    const replay = `${collector}tests/${dir}-generated-replay.test.ts`;
    assert(changes.includes(replay), 'Missing same-PR installed retirement replay');
    const predecessor = `${legacyPredecessors}${dir}.json`;
    assert(
      !before.has(predecessor) && regular(after.get(predecessor)),
      'Missing legacy predecessor',
    );
    const record = JSON.parse(await readAfter(predecessor));
    assert(
      record?.promotionHash === pkg.promotionHash &&
        Array.isArray(record.registry?.providers) &&
        record.registry.providers.length === 1 &&
        record.registry.providers[0]?.id === row.providerId,
      'Legacy predecessor must match the retirement promotion and provider',
    );
    const allowed = new Set([
      ...retiredFiles,
      ...(await retirementWiring(dir, before, readBefore, readAfter)),
      ...(candidateCatalog.combined
        ? [policyPath, catalogPath, indexPath]
        : [venuePolicyPath(dir), venueCatalogPath(dir)]),
      fixture,
      replay,
      predecessor,
    ]);
    const outside = changes.find(
      (path) => !allowed.has(path) && !path.startsWith(`${generated}${dir}/${pkg.version}/`),
    );
    assert(!outside, `Legacy retirement changes files outside ${dir}: ${outside}`);
  }
  const old = new Map(priorRows.map((row) => [`${row.slug}/${row.version}`, row]));
  const engineRequalifications = new Map();
  const groupedMembers = [];
  if (nodeGroup || (engineChange && !toolchainChange && !helperChange)) {
    for (const row of rows) {
      const key = `${row.slug}/${row.version}`;
      const pkg = packages.get(key);
      const incumbent = needsReplacement.get(row.providerId);
      if (
        row.active &&
        !old.has(key) &&
        pkg?.origin === 'agent' &&
        incumbent?.slug === row.slug &&
        pkg.replacesPromotionHash === incumbent.promotionHash
      ) {
        engineRequalifications.set(key, incumbent);
      }
    }
  }
  const enginePredecessors = new Set(engineRequalifications.values());
  for (const row of rows) {
    const key = `${row.slug}/${row.version}`,
      previous = old.get(key);
    if (previous) {
      assert.deepEqual(
        { ...row, active: previous.active },
        previous,
        'Existing generated registration is immutable',
      );
      assert(!row.active || previous.active, 'Activation requires a newly reviewed installation');
      old.delete(key);
      continue;
    }
    const pkg = packages.get(key);
    assert(
      pkg && row.active && row.promotionHash === pkg.promotionHash,
      `New generated package requires active same-PR admission: ${key}`,
    );
    const incumbent = needsReplacement.get(row.providerId);
    const engineRequalification = engineRequalifications.has(key);
    assert(
      !group || engineRequalification,
      'Grouped engine admission requires an active predecessor',
    );
    let repairPredecessor;
    if (pkg.origin === 'agent' || pkg.parserRepair) {
      if (!pkg.parserRepair)
        assert(pkg.workerReportHash === undefined, 'Agent admission cannot claim a worker report');
      assert(
        engineRequalification ||
          !changes.some((path) => path.startsWith(`${collector}src/maintenance/`)),
        'Agent installation cannot also change its compiler or replay runtime',
      );
      const incumbents = priorRows.filter(
        (prior) => prior.slug === row.slug || prior.providerId === row.providerId,
      );
      if (pkg.parserRepair) {
        repairPredecessor = incumbents.find((prior) => prior.active);
        assert(
          repairPredecessor?.promotionHash === pkg.replacesPromotionHash,
          'Settled parser repair requires the active predecessor',
        );
      }
      if (incumbents.length || pkg.replacesPromotionHash !== undefined) {
        const predecessor = incumbents.find(
          (prior) =>
            prior.promotionHash === pkg.replacesPromotionHash &&
            prior.slug === row.slug &&
            prior.providerId === row.providerId,
        );
        assert(
          predecessor &&
            pkg.promotionHash !== predecessor.promotionHash &&
            !incumbents.some((prior) => prior !== predecessor && prior.active) &&
            rows.some(
              (prior) =>
                prior.slug === predecessor.slug &&
                prior.version === predecessor.version &&
                !prior.active,
            ),
          'Agent replacement must identify and retain the disabled generated predecessor',
        );
        const replay = `${collector}tests/${row.slug}-generated-replay.test.ts`;
        const fixture = new RegExp(`^tests/fixtures/${row.slug}/(?:[\\w.-]+/)*[\\w.-]+$`);
        if (engineRequalification) {
          const evidence = changes.find(
            (path) =>
              path === replay ||
              (path.startsWith(collector) && fixture.test(path.slice(collector.length))),
          );
          assert(
            !evidence,
            `Engine requalification cannot change installed replay evidence: ${evidence}`,
          );
        } else
          assert(
            typeof pkg.replayFixture === 'string' &&
              fixture.test(pkg.replayFixture) &&
              changes.includes(collector + pkg.replayFixture) &&
              regular(after.get(collector + pkg.replayFixture)),
            `Missing same-PR generated replay fixture for ${row.slug}`,
          );
        const sharedEnginePath = (path) =>
          (path.startsWith('docs/event-collector/') && path.endsWith('.md')) ||
          // Ship fixed host failure diagnostics with the runtime, not with ordinary parser changes.
          (hostedTransitionChange &&
            [
              `${collector}src/collector/collect.ts`,
              'scripts/collection/hosted-transition.test.mjs',
              'scripts/collection/run.mjs',
              'scripts/collection/transfer-receipt.mjs',
            ].includes(path)) ||
          (path.startsWith(collector) &&
            /^(?:src\/(?:maintenance|sources)\/[\w.-]+\.ts|tests\/(?![\w-]+-generated-replay\.test\.ts$)[\w-]+\.test\.ts)$/.test(
              path.slice(collector.length),
            ));
        const outside = changes.find(
          (path) =>
            !(candidateCatalog.combined
              ? [policyPath, catalogPath, indexPath].includes(path)
              : [venuePolicyPath(row.slug), venueCatalogPath(row.slug)].includes(path) ||
                (engineRequalification &&
                  [...engineRequalifications.values()].some(({ slug }) =>
                    [venuePolicyPath(slug), venueCatalogPath(slug)].includes(path),
                  ))) &&
            !path.startsWith(`${generated}${key}/`) &&
            !(engineRequalification
              ? (nodeGroup ? nodePaths.has(path) : sharedEnginePath(path)) ||
                [...engineRequalifications.keys()].some((other) =>
                  path.startsWith(`${generated}${other}/`),
                )
              : path === replay ||
                (path.startsWith(collector) &&
                  fixture.test(path.slice(collector.length)) &&
                  regular(after.get(path)))),
        );
        assert(!outside, `Agent replacement changes files outside ${row.slug}: ${outside}`);
        assert(
          rows.length ===
            priorRows.length + (engineRequalification ? engineRequalifications.size : 1) &&
            priorRows.every((prior) =>
              rows.some(
                (next) =>
                  next.slug === prior.slug &&
                  next.version === prior.version &&
                  next.active ===
                    (prior.active &&
                      prior !== predecessor &&
                      !(engineRequalification && enginePredecessors.has(prior))),
              ),
            ),
          'Agent replacement cannot also change another generated registration',
        );
      }
    }
    if (pkg.change === 'behavior-preserving')
      assert(
        priorRows.some(
          (previous) =>
            previous.active && previous.providerId === row.providerId && previous.slug === row.slug,
        ),
        'Behavior-preserving transition cannot activate a new provider',
      );
    packages.delete(key);
    const prefix = `${generated}${key}/`;
    for (const name of [
      'adapter.ts',
      'bundle.json',
      'installation.json',
      'parser.mjs',
      ...(pkg.origin === 'model-output' ? ['worker-receipt.json'] : []),
    ]) {
      assert(
        !before.has(prefix + name) &&
          generatedChanges.delete(prefix + name) &&
          regular(after.get(prefix + name)),
        `Incomplete or mutable generated package: ${prefix + name}`,
      );
    }
    // Templates come from the accepted base, not from the candidate or a historical seed.
    const template = JSON.parse(await readBefore(templatePath));
    assert(
      Array.isArray(template) &&
        template.every((line) => typeof line === 'string') &&
        after.get(prefix + 'adapter.ts').sha === blobSha(template.join('\n')),
      'Generated adapter differs from trusted template',
    );
    const bundleBytes = await readAfter(prefix + 'bundle.json', 112 * 1024);
    const bundle = JSON.parse(bundleBytes);
    assert(
      bundleBytes.endsWith('\n') &&
        digest(bundleBytes.slice(0, -1)) === pkg.bundleHash &&
        bundle.slug === row.slug &&
        bundle.version === row.version &&
        bundle.providerId === row.providerId &&
        typeof bundle.parser?.code === 'string' &&
        blobSha(bundle.parser.code) === after.get(prefix + 'parser.mjs').sha,
      'Generated bundle or parser differs from reviewed receipt',
    );
    assert(bundle.format === 'row-facts-v2', 'New generated installation requires row facts');
    if (pkg.origin === 'agent' && engineRequalification) {
      const prior = JSON.parse(
        await readBefore(
          `${generated}${incumbent.slug}/${incumbent.version}/bundle.json`,
          112 * 1024,
        ),
      );
      assert(
        bundle.registryVersion === (prior.registryVersion ?? prior.version) &&
          canonical(withoutInstallationVersion(bundle)) ===
            canonical(withoutInstallationVersion(prior)),
        'Agent engine requalification must preserve the reviewed parser, source contract and registry',
      );
      if (group)
        groupedMembers.push({
          slug: row.slug,
          providerId: row.providerId,
          sourceIds: prior.registry.sources.map(({ id }) => id),
          outputHash: pkg.outputHash,
        });
    } else {
      assert(
        bundle.registryVersion === undefined,
        'Only engine requalification can retain a predecessor registry version',
      );
    }
    const installation = JSON.parse(await readAfter(prefix + 'installation.json'));
    assert(
      installation.schemaVersion === 1 &&
        installation.installer === 'venue-install-v1' &&
        installation.bundleHash === pkg.bundleHash &&
        installation.promotionHash === pkg.promotionHash &&
        [
          installation.engineHash,
          installation.runtimeCoreHash,
          installation.helperClosureHash,
        ].every(isHash) &&
        installation.runtimeContractHash ===
          digest(
            canonical({
              core: installation.runtimeCoreHash,
              helperClosureHash: installation.helperClosureHash,
            }),
          ),
      'Generated installation metadata mismatch',
    );
    if (incumbent) {
      const previous = JSON.parse(
        await readBefore(`${generated}${incumbent.slug}/${incumbent.version}/installation.json`),
      );
      const priorEvidence = accepted
        .flatMap((entry) => entry.packages ?? [])
        .find((pkg) => pkg.promotionHash === incumbent.promotionHash);
      assert(
        incumbent.slug === row.slug &&
          pkg.replacesPromotionHash === incumbent.promotionHash &&
          !rows.some((p) => p.promotionHash === incumbent.promotionHash && p.active) &&
          pkg.promotionHash !== incumbent.promotionHash &&
          pkg.replayEvidenceHash !== priorEvidence?.replayEvidenceHash &&
          (!changedHostedPins || previous.runtimeCoreHash !== installation.runtimeCoreHash),
        `Generated replacement does not requalify the active predecessor: ${row.providerId}`,
      );
      needsReplacement.delete(row.providerId);
    }
    if (pkg.origin === 'model-output') {
      const receipt = await readAfter(prefix + 'worker-receipt.json');
      const report = JSON.parse(receipt);
      if (pkg.parserRepair) {
        const priorBytes = await readBefore(
          `${generated}${repairPredecessor.slug}/${repairPredecessor.version}/bundle.json`,
          112 * 1024,
        );
        const { registryVersion: _, ...prior } = JSON.parse(priorBytes);
        const contract = prior.registry;
        assert(
          contract?.providers?.length === 1 &&
            contract?.sources?.length === 1 &&
            prior.parser.code !== bundle.parser.code &&
            canonical(bundle) ===
              canonical({
                ...prior,
                version: row.version,
                parser: { ...prior.parser, code: bundle.parser.code },
                registry: {
                  ...contract,
                  providers: [{ ...contract.providers[0], coverageContractVersion: row.version }],
                  sources: [{ ...contract.sources[0], adapterVersion: row.version }],
                },
              }),
          'Settled parser repair must change only the single-source parser and version',
        );
        const fixtureHash = digest(await readAfter(collector + pkg.replayFixture));
        const { authorReceiptHash, approvalHash, ledgerHash, responseHash } = report ?? {};
        assert(
          [authorReceiptHash, approvalHash, ledgerHash, responseHash].every(isHash) &&
            digest(receipt) === pkg.workerReportHash &&
            digest(parserRepairPromotion(pkg.workerReportHash)) === pkg.promotionHash &&
            receipt ===
              canonical({
                schemaVersion: 1,
                kind: 'settled-parser-repair',
                origin: 'model-output',
                charge: 'known',
                ...parserRepairRoute,
                authorReceiptHash,
                approvalHash,
                ledgerHash,
                responseHash,
                parserHash: digest(bundle.parser.code),
                baselineBundleHash: digest(priorBytes.slice(0, -1)),
                bundleHash: pkg.bundleHash,
                replayEvidenceHash: pkg.replayEvidenceHash,
                replacesPromotionHash: repairPredecessor.promotionHash,
                fixtureHash,
              }) +
                '\n',
          'Missing or mismatched settled parser repair receipt',
        );
      } else
        assert(
          isHash(pkg.workerReportHash) &&
            digest(receipt) === pkg.workerReportHash &&
            report.kind === 'venue-worker' &&
            report.origin === 'model-output' &&
            report.status === 'ready-for-validation' &&
            report.accounting?.unknownHolds === 0 &&
            report.bundleHash === pkg.bundleHash,
          'Missing or mismatched settled worker receipt',
        );
    }
    requireReplay(row);
  }
  assert.equal(old.size, 0, 'Generated registrations cannot be removed');
  assert.equal(packages.size, 0, 'Unused generated admission evidence');
  assert.equal(generatedChanges.size, 0, 'Unexpected generated file change');
  requireRequalification();
  if (group) {
    comparison.members = groupedMembers;
    return nodeGroup ? 'reviewed-node-requalification' : 'reviewed-engine-requalification';
  }
  return 'reviewed-generated-transition';
}
