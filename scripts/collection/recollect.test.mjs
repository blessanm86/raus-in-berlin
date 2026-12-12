import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { dispatchMergedVenues } from './recollect.mjs';

const repo = { owner: 'test', repo: 'collector' };
const legacy = 'apps/event-collector/src/venues/';
const generated = 'apps/event-collector/src/generated-venues/';
const files = [
  { filename: `${legacy}beta/adapter.ts`, previous_filename: `${legacy}alpha/old.ts` },
  { filename: `${legacy}beta/definition.ts` },
  { filename: `${generated}independent/snapshot.V2/parser.mjs` },
  { filename: `${generated}inactive/v1/parser.mjs` },
  { filename: `${legacy}disabled/adapter.ts` },
  { filename: `${legacy}registry.ts` },
];
const provider = (id, venue, state = 'enabled') => ({
  id: `provider:${id}`,
  venueId: `venue:${venue}`,
  state,
});
const venue = (id) => ({ id: `venue:${id}`, state: 'enabled' });
const active = {
  slug: 'independent',
  version: 'snapshot.V2',
  providerId: 'provider:gamma',
  active: true,
};
const dispatch = (venue) => ({
  ...repo,
  workflow_id: 'collector.yml',
  ref: 'main',
  inputs: { mode: 'collect-and-publish', venue },
});

function fixture(pr = {}, bundle = {}) {
  const calls = [];
  const args = {
    context: {
      repo,
      payload: {
        pull_request: {
          number: 11,
          changed_files: files.length,
          merged: true,
          base: { ref: 'main' },
          ...pr,
        },
      },
    },
    github: {
      paginate: async (method, params) => {
        assert.equal(method, 'list-files');
        assert.deepEqual(params, { ...repo, pull_number: 11, per_page: 100 });
        return files;
      },
      rest: {
        pulls: { listFiles: 'list-files' },
        actions: { createWorkflowDispatch: async (request) => calls.push(request) },
      },
    },
    registry: {
      providers: [
        provider('alpha', 'alpha-room'),
        provider('beta', 'shared-room'),
        provider('disabled', 'disabled', 'disabled'),
      ],
      venues: [venue('alpha-room'), venue('shared-room'), venue('disabled')],
    },
    catalog: [active, { slug: 'inactive', version: 'v1', active: false }],
    readBundle: async (entry) => {
      assert.equal(entry, active);
      return {
        ...entry,
        registry: { providers: [provider('gamma', 'shared-room')], venues: [venue('shared-room')] },
        ...bundle,
      };
    },
  };
  return { args, calls };
}

test('the merged-venue registry is readable without loading legacy adapter modules', async () => {
  const venues = new URL('../../apps/event-collector/dist/venues/', import.meta.url);
  const hooks = registerHooks({
    load(url, context, nextLoad) {
      const adapter =
        url.startsWith(venues.href) && /^.+\/adapter\.js$/.test(url.slice(venues.href.length));
      assert(!adapter, `Registry import loaded legacy adapter: ${url}`);
      return nextLoad(url, context);
    },
  });
  try {
    const { productionRegistry } = await import(new URL('registry.js', venues));
    assert(Array.isArray(productionRegistry.providers), 'Expected the registry provider list');
  } finally {
    hooks.deregister();
  }
});

test('maps both sides of renames and active generated bundles to deduplicated venue dispatches', async () => {
  const { args, calls } = fixture();
  await dispatchMergedVenues(args);
  assert.deepEqual(calls, [dispatch('venue:alpha-room'), dispatch('venue:shared-room')]);
  const generatedOnly = fixture();
  generatedOnly.args.registry = { providers: [], venues: [] };
  await dispatchMergedVenues(generatedOnly.args);
  assert.deepEqual(generatedOnly.calls, [dispatch('venue:shared-room')]);
});

test('moving catalog metadata does not dispatch any active venue', async () => {
  const { args, calls } = fixture({ changed_files: 2 });
  args.github.paginate = async () => [
    { filename: `${generated}independent/catalog.json` },
    { filename: `${generated}catalog.json` },
  ];
  args.readBundle = () => assert.fail('metadata migration must not load a bundle');
  await dispatchMergedVenues(args);
  assert.deepEqual(calls, []);
});

test('engine requalification does not dispatch unchanged generated programmes', async () => {
  const { args, calls } = fixture({}, { registryVersion: 'snapshot.V1' });
  args.registry = { providers: [], venues: [] };
  await dispatchMergedVenues(args);
  assert.deepEqual(calls, []);
});

test('unmerged or non-main PRs do not look up files; incomplete or mismatched evidence cannot dispatch', async () => {
  for (const pr of [{ merged: false }, { base: { ref: 'other' } }]) {
    const { args, calls } = fixture(pr);
    args.github.paginate = () => assert.fail('unexpected lookup');
    await dispatchMergedVenues(args);
    assert.deepEqual(calls, []);
  }
  for (const [pr, bundle, error] of [
    [{ changed_files: files.length + 1 }, {}, /Incomplete/],
    [{}, { providerId: 'provider:wrong' }, /does not match/],
  ]) {
    const { args, calls } = fixture(pr, bundle);
    await assert.rejects(dispatchMergedVenues(args), error);
    assert.deepEqual(calls, []);
  }
});
