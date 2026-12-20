import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonical, digest, forwardNode26, validateCatalog } from './admission.mjs';
import { localTree } from './check.mjs';
import { compareEngineReplays, records, registry, replayMemberHash } from './engine-comparison.mjs';
import {
  generated,
  policyDirectory,
  readCatalog,
  readPolicy,
  venueCatalogPath,
  venuePolicyPath,
} from './layout.mjs';

const collector = 'apps/event-collector/';
const pinsPath = `${collector}src/maintenance/hosted-transition-pins.json`;
const kind = 'node-requalification';
const hash = (value) => digest(canonical(value));
const read = (path) => readFileSync(path, 'utf8');
const git = (...args) =>
  execFileSync('git', ['--no-replace-objects', ...args], { encoding: 'utf8' });

function target(before) {
  const old = JSON.parse(before(pinsPath));
  const pins = JSON.parse(read(pinsPath));
  const node = process.versions.node;
  assert(
    forwardNode26(old.hostNode, node) &&
      old.hostNode === old.isolateNode &&
      pins.image !== old.image,
    'Expected a new Node release within the same major and a new isolate image',
  );
  assert.match(pins.image, /^docker\.io\/library\/node@sha256:[a-f0-9]{64}$/);
  assert.deepEqual(pins, { hostNode: node, isolateNode: node, image: pins.image });
  assert.deepEqual(
    JSON.parse(read(pinsPath.replace('/src/', '/dist/'))),
    pins,
    'Rebuild collector',
  );
  const pkg = JSON.parse(before('package.json'));
  assert.equal(pkg.engines.node, old.hostNode);
  pkg.engines.node = node;
  assert.deepEqual(JSON.parse(read('package.json')), pkg);
  const mise = before('mise.toml');
  assert(mise.includes(`node = "${old.hostNode}"`));
  assert.equal(read('mise.toml'), mise.replace(`node = "${old.hostNode}"`, `node = "${node}"`));
  return pins;
}

function replayInputsHash(tree, slug) {
  const tests = `${collector}tests/`;
  const inputs = [
    `${tests}${slug}-generated-replay.test.ts`,
    ...[...tree.keys()].filter((path) => path.startsWith(`${tests}fixtures/${slug}/`)).sort(),
  ];
  return hash(
    inputs.map((path) => {
      const entry = tree.get(path);
      assert(entry?.mode === '100644', `Missing or invalid replay input: ${path}`);
      return [path, entry.sha];
    }),
  );
}

// Both stages derive the exact same bytes from the accepted tree, never the edited catalogs.
export async function planBatch(tree, before, pins, installationFiles) {
  const catalog = await readCatalog(tree, before);
  const policy = await readPolicy(tree, before);
  assert(!catalog.combined && !policy.combined, 'Expected sharded catalog and policy');
  const accepted = policy.transitions.flatMap((entry) => entry.packages ?? []);
  const active = validateCatalog(catalog.rows).filter((row) => row.active);
  assert(active.length && new Set(active.map((row) => row.slug)).size === active.length);
  const members = active.map((row) => {
    const { slug, providerId, promotionHash: replacesPromotionHash } = row;
    const base = `${generated}${slug}/${row.version}/`;
    const prior = JSON.parse(before(base + 'bundle.json'));
    const previous = JSON.parse(before(base + 'installation.json'));
    const proof = accepted.find((pkg) => pkg.promotionHash === replacesPromotionHash);
    assert(
      proof?.slug === slug &&
        proof.version === row.version &&
        proof.bundleHash === hash(prior) &&
        previous.bundleHash === proof.bundleHash &&
        previous.promotionHash === replacesPromotionHash &&
        prior.slug === slug &&
        prior.version === row.version &&
        prior.providerId === providerId &&
        prior.parser.code === before(base + 'parser.mjs'),
      `Inconsistent incumbent: ${slug}`,
    );
    assert.match(row.version, /-v\d+$/);
    const version = row.version.replace(/\d+$/, (n) => String(BigInt(n) + 1n));
    const bundle = { ...prior, version, registryVersion: prior.registryVersion ?? prior.version };
    const bundleHash = hash(bundle);
    const promotionHash = hash({ kind, pins, replacesPromotionHash, bundleHash });
    const directory = `${generated}${slug}/${version}`;
    const files = installationFiles(bundle, promotionHash);
    assert.deepEqual(
      Object.keys(files).sort(),
      ['adapter.ts', 'bundle.json', 'installation.json', 'parser.mjs'].map(
        (name) => `${directory}/${name}`,
      ),
    );
    const installation = JSON.parse(files[directory + '/installation.json']);
    assert(
      installation.bundleHash === bundleHash &&
        installation.promotionHash === promotionHash &&
        [
          previous.runtimeCoreHash,
          installation.runtimeCoreHash,
          installation.runtimeContractHash,
        ].every((value) => /^[a-f0-9]{64}$/.test(value)) &&
        installation.runtimeCoreHash !== previous.runtimeCoreHash &&
        files[directory + '/parser.mjs'] === prior.parser.code &&
        files[directory + '/bundle.json'] === canonical(bundle) + '\n',
      `Inconsistent successor: ${slug}`,
    );
    const path = venueCatalogPath(slug);
    const shard = JSON.parse(before(path));
    shard.rows.find((item) => item.active).active = false;
    const successor = { ...row, version, promotionHash };
    shard.rows.push(successor);
    return {
      slug,
      providerId,
      sourceIds: prior.registry.sources.map(({ id }) => id),
      successor,
      directory,
      files,
      path,
      catalog: canonical(shard) + '\n',
      runtimeContractHash: installation.runtimeContractHash,
      pkg: {
        slug,
        version,
        bundleHash,
        promotionHash,
        replacesPromotionHash,
        replayInputsHash: replayInputsHash(tree, slug),
      },
    };
  });
  validateCatalog([
    ...catalog.rows.map((row) => ({ ...row, active: false })),
    ...members.map(({ successor }) => successor),
  ]);
  return members.sort((a, b) => (a.slug < b.slug ? -1 : 1));
}

export function groupProof(members, incumbent, successor) {
  const sources = new Set(members.flatMap((member) => member.sourceIds));
  const providers = new Set(members.map((member) => member.providerId));
  for (const capture of [incumbent, successor]) {
    for (const { config, result, provider } of capture) {
      assert(
        provider
          ? providers.has(provider.providerId) && !config
          : sources.has(config?.source?.id) && result?.source?.sourceId === config.source.id,
        'Invalid or unexpected replay record',
      );
    }
  }
  const reviewed = members.map((member) => ({
    ...member,
    outputHash: replayMemberHash(member, incumbent),
  }));
  compareEngineReplays(reviewed, incumbent, successor);
  const packages = reviewed.map(({ pkg, outputHash, runtimeContractHash }) => ({
    ...pkg,
    outputHash,
    replayEvidenceHash: hash({ kind, ...pkg, outputHash, runtimeContractHash }),
  }));
  return { origin: 'agent', kind, packages, comparisonHash: hash(packages) };
}

async function main([stage, ...captures]) {
  const prepare = stage === 'prepare';
  assert(
    prepare ? !captures.length : stage === 'finalize' && captures.length === 2,
    'Expected prepare or finalize <incumbent.ndjson> <successor.ndjson>',
  );
  const head = git('rev-parse', 'HEAD').trim();
  const tree = new Map(
    localTree(head)
      .tree.filter((entry) => entry.type === 'blob')
      .map((entry) => [entry.path, entry]),
  );
  const before = (path) => {
    const entry = tree.get(path);
    assert(entry?.mode === '100644', `Missing or invalid baseline: ${path}`);
    return git('cat-file', 'blob', entry.sha);
  };
  const pins = target(before);
  const { installationFiles } =
    await import('../../apps/event-collector/dist/maintenance/venue-install.js');
  const members = await planBatch(tree, before, pins, installationFiles);
  const allowed = new Set(['package.json', 'mise.toml', pinsPath, 'vercel.json']);
  const old = JSON.parse(before(pinsPath));
  assert.equal(
    read('vercel.json'),
    before('vercel.json').replaceAll(
      `--package=node@${old.hostNode} `,
      `--package=node@${pins.hostNode} `,
    ),
    'Update only the Vercel Node build pins',
  );
  for (const { directory, files, path, catalog } of members) {
    if (prepare) assert(!existsSync(directory), `Immutable package exists: ${directory}`);
    else {
      for (const [name, expected] of Object.entries({ ...files, [path]: catalog })) {
        assert(read(name) === expected, `Prepared file differs: ${name}`);
        allowed.add(name);
      }
    }
  }
  const changed = git('diff', '--name-only', '--no-renames', '-z', head);
  const extra = git(
    'ls-files',
    '--others',
    '--exclude-standard',
    '-z',
    '--',
    generated,
    policyDirectory,
  );
  for (const path of (changed + extra).split('\0').filter(Boolean)) {
    assert(allowed.has(path), `Unexpected change: ${path}`);
  }
  if (prepare) {
    for (const { directory, files, path, catalog } of members) {
      mkdirSync(directory);
      for (const [name, body] of Object.entries(files)) writeFileSync(name, body, { flag: 'wx' });
      writeFileSync(path, catalog);
    }
  } else {
    const [a, b] = captures.map((path) => statSync(path));
    assert(a.dev !== b.dev || a.ino !== b.ino, 'Expected separate replay captures');
    assert(
      read(captures[0] + '.registry') === (await registry('.')),
      'Effective default registry differs',
    );
    const group = groupProof(members, ...(await Promise.all(captures.map(records))));
    const path = venuePolicyPath(members[0].slug);
    const policy = JSON.parse(before(path));
    policy.transitions.push(group);
    const text = JSON.stringify(policy, null, 2) + '\n';
    await readPolicy(tree, (name) => (name === path ? text : read(name)));
    writeFileSync(path, text);
  }
  console.log(`${stage}: ${members.length} Node successors`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main(process.argv.slice(2));
}
