import assert from 'node:assert/strict';

export const generated = 'apps/event-collector/src/generated-venues/';
export const catalogPath = `${generated}catalog.json`;
export const indexPath = `${generated}index.ts`;
export const policyPath = 'scripts/model-policy/policy.json';
export const policyDirectory = 'scripts/model-policy/venues/';
export const policyLimit = 768 * 1024;
export const slug = /^[a-z][a-z0-9-]{0,63}$/;
const shardName = '[a-z][a-z0-9-]{0,63}';
const catalogShard = new RegExp(`^${generated}(${shardName})/catalog\\.json$`);
const policyShard = new RegExp(`^${policyDirectory}(${shardName})\\.json$`);

export const isCatalogShard = (path) => catalogShard.test(path);
export const isPolicyPath = (path) => path === policyPath || path.startsWith(policyDirectory);
export const venueCatalogPath = (owner) => `${generated}${owner}/catalog.json`;
export const venuePolicyPath = (owner) => `${policyDirectory}${owner}.json`;

// Multi-venue evidence is a single attestation. Keep it intact in its first owner's shard.
export function policyOwner(entry) {
  const owners = [
    ...(entry.providerDirectories ?? []),
    ...(entry.packages ?? []).map((p) => p.slug),
  ];
  assert(
    owners.length && owners.every((id) => typeof id === 'string' && slug.test(id)),
    'Invalid admission owner',
  );
  return owners.sort()[0];
}

export function validatePolicy(policy) {
  assert(
    policy?.schemaVersion === 2 &&
      Array.isArray(policy.transitions) &&
      policy.transitions.length <= 512 &&
      Object.keys(policy).length === 2,
    'Invalid venue admission catalog',
  );
  return policy;
}

export function groupPolicy(transitions) {
  const groups = new Map();
  for (const entry of transitions) {
    const owner = policyOwner(entry);
    if (!groups.has(owner)) groups.set(owner, []);
    groups.get(owner).push(entry);
  }
  return groups;
}

export async function readPolicy(paths, read) {
  const shards = [...paths.keys()].filter((path) => path.startsWith(policyDirectory)).sort();
  if (paths.has(policyPath)) {
    assert.equal(shards.length, 0, 'Mixed venue admission layouts');
    const prior = validatePolicy(JSON.parse(await read(policyPath, policyLimit)));
    return { combined: true, transitions: prior.transitions };
  }
  assert(shards.length <= 512, 'Too many venue admission shards');
  const groups = new Map();
  let bytes = 0,
    count = 0;
  for (const path of shards) {
    const match = policyShard.exec(path);
    assert(match, `Invalid venue admission path: ${path}`);
    const text = await read(path, policyLimit - bytes);
    bytes += Buffer.byteLength(text);
    assert(bytes <= policyLimit, 'Bounded policy metadata capacity exceeded');
    const { transitions } = validatePolicy(JSON.parse(text));
    count += transitions.length;
    assert(count <= 1024, 'Too many venue admission transitions');
    assert(
      transitions.length && transitions.every((entry) => policyOwner(entry) === match[1]),
      'Invalid venue admission shard',
    );
    groups.set(match[1], transitions);
  }
  return { combined: false, transitions: [...groups.values()].flat(), groups };
}

export async function readCatalog(paths, read) {
  const shards = [...paths.keys()].filter(isCatalogShard).sort();
  if (paths.has(catalogPath)) {
    assert.equal(shards.length, 0, 'Mixed generated catalog layouts');
    return { combined: true, rows: JSON.parse(await read(catalogPath)) };
  }
  assert(!paths.has(indexPath), 'A split catalog cannot track a generated index');
  assert(shards.length <= 256, 'Too many generated catalog shards');
  const order = new Map(),
    groups = new Map();
  for (const path of shards) {
    const owner = catalogShard.exec(path)[1];
    const entry = JSON.parse(await read(path));
    assert(
      entry &&
        Object.keys(entry).every((key) => key === 'rows' || key === 'order') &&
        Array.isArray(entry.rows) &&
        entry.rows.length &&
        entry.rows.every((row) => row?.slug === owner),
      'Invalid generated catalog shard',
    );
    if (Object.hasOwn(entry, 'order')) {
      assert(
        Number.isInteger(entry.order) &&
          entry.order >= 0 &&
          entry.order < 256 &&
          !order.has(entry.order),
        'Invalid historical catalog order',
      );
      order.set(entry.order, owner);
    }
    groups.set(owner, entry.rows);
  }
  const owners = [...order.keys()].sort((a, b) => a - b).map((rank) => order.get(rank));
  const ranked = new Set(owners);
  owners.push(...[...groups.keys()].filter((owner) => !ranked.has(owner)));
  return { combined: false, order, rows: owners.flatMap((owner) => groups.get(owner)) };
}
