const directory = /^apps\/event-collector\/src\/(venues|generated-venues)\/([a-z0-9-]+)\//;
const slug = /^[a-z][a-z0-9-]{0,63}$/;
const version = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/;
const venueId = /^venue:[a-z0-9][a-z0-9._-]{0,43}$/;

export async function dispatchMergedVenues({ github, context, registry, catalog, readBundle }) {
  const pr = context.payload.pull_request;
  if (pr?.merged !== true || pr.base.ref !== 'main') return;
  const repo = context.repo;
  const files = await github.paginate(github.rest.pulls.listFiles, {
    ...repo,
    pull_number: pr.number,
    per_page: 100,
  });
  if (files.length !== pr.changed_files) throw Error('Incomplete merged PR file list');
  const legacy = new Set();
  const generated = new Set();
  for (const file of files) {
    for (const path of [file.filename, file.previous_filename]) {
      const match = directory.exec(path ?? '');
      // Build metadata alone does not change any venue's collection inputs.
      if (match?.[1] === 'generated-venues' && path === `${match[0]}catalog.json`) continue;
      if (match) (match[1] === 'venues' ? legacy : generated).add(match[2]);
    }
  }
  const venues = new Set();
  for (const provider of registry.providers) {
    if (
      legacy.has(provider.id.slice('provider:'.length)) &&
      provider.state === 'enabled' &&
      registry.venues.some((venue) => venue.id === provider.venueId && venue.state === 'enabled')
    )
      venues.add(provider.venueId);
  }
  for (const entry of catalog) {
    if (!entry.active || !generated.has(entry.slug)) continue;
    if (!slug.test(entry.slug) || !version.test(entry.version))
      throw Error('Invalid generated package identity');
    const bundle = await readBundle(entry);
    const provider = bundle.registry.providers.find((row) => row.id === entry.providerId);
    if (
      bundle.slug !== entry.slug ||
      bundle.version !== entry.version ||
      bundle.providerId !== entry.providerId ||
      !provider
    )
      throw Error('Generated provider does not match the merged catalog');
    // Trusted admission permits registryVersion only for an engine successor
    // with the same parser, source contract and registry as its predecessor.
    if (bundle.registryVersion !== undefined) continue;
    if (
      provider.state === 'enabled' &&
      bundle.registry.venues.some(
        (venue) => venue.id === provider.venueId && venue.state === 'enabled',
      )
    )
      venues.add(provider.venueId);
  }
  if ([...venues].some((venue) => !venueId.test(venue))) throw Error('Invalid venue scope');
  for (const venue of [...venues].sort()) {
    await github.rest.actions.createWorkflowDispatch({
      ...repo,
      workflow_id: 'collector.yml',
      ref: 'main',
      inputs: { mode: 'collect-and-publish', venue },
    });
  }
}
