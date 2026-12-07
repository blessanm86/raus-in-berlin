// Summarize the existing complete GC listing without another LIST or any body GET.
export function summarizeStorageInventory(listed, reachable, plan) {
  const summary = { objects: 0, bytes: 0, byPrefix: {}, v2Reachability: {} };
  const candidates = new Set(plan.candidates.map(({ key }) => key));
  function add(row, size) {
    row.objects++;
    row.bytes += size;
  }
  for (const { key, size, uploadedAt } of listed) {
    const prefix = /^(collector\/v[12])\/(archives|objects|manifests)\//.exec(key);
    const group = prefix
      ? `${prefix[1]}/${prefix[2]}/`
      : (['collector/v1/latest.json', 'collector/v2/latest.json', 'public-programme/v1/'].find(
          (label) => (label.endsWith('/') ? key.startsWith(label) : key === label),
        ) ?? 'other');
    const row = (summary.byPrefix[group] ??= { objects: 0, bytes: 0, byUtcDay: {} });
    add(summary, size);
    add(row, size);
    add((row.byUtcDay[uploadedAt.slice(0, 10)] ??= { objects: 0, bytes: 0 }), size);
    if (group === 'collector/v2/objects/' || group === 'collector/v2/manifests/') {
      const kind = reachable.get(key) ?? (candidates.has(key) ? 'eligibleOrphan' : 'graceOrphan');
      add((summary.v2Reachability[kind] ??= { objects: 0, bytes: 0 }), size);
    }
  }
  return summary;
}
