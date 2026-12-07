import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMaintenanceStore } from '../dist/maintenance/candidates.js';
import { NativeControlCaseSchema } from '../dist/maintenance/recorded-native-replay.js';
import profiles from './legacy-native-control-profiles.json' with { type: 'json' };
import { runRecordedNativeReplay } from './legacy-recorded-native.mjs';

const [slug, evidenceDirectory, runtimePath, compilerDirectory, ...extra] = process.argv.slice(2);
assert(
  slug &&
    Object.hasOwn(profiles, slug) &&
    evidenceDirectory &&
    runtimePath &&
    compilerDirectory &&
    !extra.length,
  'Usage: legacy-native-controls.mjs PROFILE EVIDENCE_DIRECTORY RUNTIME_JSON COMPILER_DIRECTORY',
);
const root = fileURLToPath(new URL('../../../', import.meta.url));
const profile = profiles[slug];
const store = createMaintenanceStore(resolve(evidenceDirectory));
const targets = profile.targets.map((file) => ({
  path: 'apps/event-collector/src/venues/' + slug + '/' + file,
}));
for (const [index, { caseHash, commit, pins }] of profile.controls.entries()) {
  const row = await store.load(caseHash, NativeControlCaseSchema);
  assert.equal(row.split, index === 0 ? 'reproduction' : 'previous-good');
  const baseline = {
    commit,
    providerId: 'provider:' + slug,
    providerDirectory: slug,
    sourceIds: [profile.sourceId],
    targets,
  };
  const result = await runRecordedNativeReplay({
    root,
    checkout: root,
    profile,
    baseline,
    pins,
    cases: [row],
    store,
    runtimePath: resolve(runtimePath),
    compilerDirectory: resolve(compilerDirectory),
  });
  console.log(
    JSON.stringify({
      profile: slug,
      split: row.split,
      caseHash,
      commit,
      requestCount: row.responses.length,
      observations: row.expected.sources[0].observations.length,
      ...result,
    }),
  );
}
