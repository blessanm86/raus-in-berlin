export async function parseCheckpointMaster(bytes, { writable = false } = {}) {
  const { MasterSchema, ReadableMasterSchema } =
    await import('../../apps/event-collector/dist/storage/master.js');
  return (writable ? MasterSchema : ReadableMasterSchema).parse(
    JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
  );
}
export async function validateMaster(bytes, { writable = false, registry } = {}) {
  const { productionRegistry } = await import('../../apps/event-collector/dist/venues/registry.js');
  const master = await parseCheckpointMaster(bytes, { writable });
  const ordered = (v) =>
    Array.isArray(v)
      ? v.map(ordered)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, ordered(v[k])]),
          )
        : v;
  if (
    JSON.stringify(ordered(master.registry)) !==
    JSON.stringify(ordered(registry ?? productionRegistry))
  )
    throw new Error('Checkpoint registry requires a reviewed migration before collection');
  return master;
}
