import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { COMPILER_VERSION } from '../../apps/event-collector/dist/maintenance/compiler-pin.js';
import {
  createHostedVenueIsolation,
  matchesVenueCompiler,
} from '../../apps/event-collector/dist/maintenance/isolation.js';
import { VenueBundleResponseSchema } from '../../apps/event-collector/dist/maintenance/venue-contract.js';
import { digest } from '../../apps/event-collector/dist/maintenance/venue-data.js';
import { GeneratedCatalogSchema } from '../../apps/event-collector/dist/maintenance/venue-install.js';

const [slug, compilerDirectory] = process.argv.slice(2);
assert(/^[a-z][a-z0-9-]{0,63}$/.test(slug) && compilerDirectory);
const root = new URL('../../apps/event-collector/src/generated-venues/', import.meta.url);
const json = async (path) => JSON.parse(await readFile(new URL(path, root), 'utf8'));
const catalog = new URL(
  '../../apps/event-collector/dist/generated-venues/catalog.json',
  import.meta.url,
);
const active = GeneratedCatalogSchema.parse(JSON.parse(await readFile(catalog, 'utf8'))).filter(
  (row) => row.slug === slug && row.active,
);
// A disabled incumbent runs its committed replay but is not being installed again.
if (active.length) {
  const isolate = createHostedVenueIsolation();
  const proof = await isolate.verify();
  assert(proof.verified && proof.probes.length && proof.probes.every((p) => p.cleanupConfirmed));
  for (const row of active) {
    const dir = `${slug}/${row.version}/`;
    const bundle = VenueBundleResponseSchema.parse(await json(dir + 'bundle.json'));
    const code = await readFile(new URL(dir + 'parser.mjs', root), 'utf8');
    assert.equal(code, bundle.parser.code);
    const candidateHash = digest(code);
    const compile = await isolate.compileTransition(
      { ...bundle.parser, sha256: candidateHash },
      compilerDirectory,
      undefined,
      (diagnostics) => process.stderr.write(diagnostics),
    );
    assert.equal(compile.status, 'passed', compile.code);
    assert.equal(compile.candidateHash, candidateHash);
    assert.equal(compile.compilerVersion, COMPILER_VERSION);
    assert(matchesVenueCompiler(proof.image, proof.architecture, compile.compilerFilesHash));
    assert.equal(compile.exitCode, 0);
    assert.equal(compile.signal, null);
    assert.equal(compile.error, null);
    console.log(`Strict compile passed for ${slug}/${row.version}`);
  }
}
