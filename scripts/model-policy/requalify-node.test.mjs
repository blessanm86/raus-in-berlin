import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canonical, digest } from './admission.mjs';
import { generated, venueCatalogPath, venuePolicyPath } from './layout.mjs';
import { groupProof, planBatch } from './requalify-node.mjs';

const replay = 'apps/event-collector/tests/hall-generated-replay.test.ts';
const fixture = 'apps/event-collector/tests/fixtures/hall/programme.html';
const row = {
  slug: 'hall',
  version: 'hall-v9',
  providerId: 'provider:hall',
  promotionHash: digest('accepted'),
  active: true,
};
const bundle = {
  slug: row.slug,
  version: row.version,
  providerId: row.providerId,
  parser: { code: 'export default function parse() {}' },
  registry: { sources: [{ id: 'programme' }] },
};
const capture = [
  { config: { source: { id: 'programme' } }, result: { source: { sourceId: 'programme' } } },
  { provider: { providerId: row.providerId, sources: [{ sourceId: 'programme' }] } },
];

function plan({ prior = bundle, image = 'first', missing } = {}) {
  const proof = { ...row, bundleHash: digest(canonical(prior)) };
  const base = `${generated}hall/hall-v9/`;
  const files = {
    [venueCatalogPath('hall')]: JSON.stringify({ order: 4, rows: [row] }),
    [venuePolicyPath('hall')]: JSON.stringify({
      schemaVersion: 2,
      transitions: [{ packages: [proof] }],
    }),
    [base + 'bundle.json']: JSON.stringify(prior),
    [base + 'installation.json']: JSON.stringify({ ...proof, runtimeCoreHash: digest('old') }),
    [base + 'parser.mjs']: bundle.parser.code,
    [fixture]: 'fixture',
    [replay]: 'test',
  };
  delete files[missing];
  const tree = new Map(
    Object.keys(files).map((path) => [path, { mode: '100644', sha: files[path] }]),
  );
  return planBatch(
    tree,
    (path) => files[path],
    { image },
    (next, promotionHash) => {
      const prefix = `${generated}hall/hall-v10/`;
      return {
        [prefix + 'adapter.ts']: 'adapter',
        [prefix + 'parser.mjs']: bundle.parser.code,
        [prefix + 'bundle.json']: canonical(next) + '\n',
        [prefix + 'installation.json']: JSON.stringify({
          promotionHash,
          bundleHash: digest(canonical(next)),
          runtimeCoreHash: digest('new'),
          runtimeContractHash: digest('contract'),
        }),
      };
    },
  );
}

test('a successor changes only the installation version, never the effective registry or parser', async () => {
  for (const prior of [bundle, { ...bundle, registryVersion: 'hall-v3' }]) {
    const [member] = await plan({ prior });
    assert.deepEqual(JSON.parse(member.files[`${generated}hall/hall-v10/bundle.json`]), {
      ...prior,
      version: 'hall-v10',
      registryVersion: prior.registryVersion ?? 'hall-v9',
    });
    assert.deepEqual(JSON.parse(member.catalog), {
      order: 4,
      rows: [
        { ...row, active: false },
        { ...row, version: 'hall-v10', promotionHash: member.pkg.promotionHash },
      ],
    });
  }
});

test('group binds the accepted test before fixtures, replacement, replay and target image', async () => {
  const members = await plan();
  const group = groupProof(members, capture, capture.toReversed());
  assert.equal(group.origin, 'agent');
  assert.equal(group.kind, 'node-requalification');
  const [pkg] = group.packages;
  assert.equal(pkg.replacesPromotionHash, row.promotionHash);
  assert.equal(
    pkg.replayInputsHash,
    digest(
      JSON.stringify([
        [replay, 'test'],
        [fixture, 'fixture'],
      ]),
    ),
  );
  assert.equal(group.comparisonHash, digest(canonical(group.packages)));
  assert.deepEqual(group, groupProof(await plan(), capture, capture));
  const [other] = groupProof(await plan({ image: 'second' }), capture, capture).packages;
  assert.equal(other.outputHash, pkg.outputHash);
  assert.notEqual(other.replayEvidenceHash, pkg.replayEvidenceHash);
});

test('missing replay inputs, incomplete captures and changed graph output cannot produce proof', async () => {
  await assert.rejects(plan({ missing: replay }), /Missing or invalid replay input/);
  const members = await plan();
  assert.throws(() => groupProof(members, capture, capture.slice(1)), /Missing installed replay/);
  const changed = structuredClone(capture);
  changed[0].result.source.status = 'failed';
  assert.throws(() => groupProof(members, capture, changed), /output differs: hall/);
});
