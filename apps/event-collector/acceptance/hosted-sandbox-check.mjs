import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { createHostedParserQualification } from '../dist/maintenance/isolation.js';

const compilerDirectory = process.argv[2];
assert(compilerDirectory);
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const artifact = (code) => ({ language: 'javascript-module', code, sha256: sha256(code) });
const sandbox = createHostedParserQualification();
const proof = await sandbox.verify();
assert(proof.verified, proof.code);
assert.equal(proof.architecture, 'amd64');
assert.deepEqual(
  proof.probes.map((probe) => [probe.id, probe.cleanupConfirmed]),
  ['filesystem-network-env-cgroup', 'memory', 'cpu', 'wall', 'output', 'file', 'pids'].map((id) => [
    id,
    true,
  ]),
);
console.log(JSON.stringify(proof));

const candidate = artifact(`/** @param {{body: string}} input */
export function parse({ body }) {
  const master = JSON.parse(body).master;
  return master.sourceOccurrences.map(/** @param {{identity: {nativePerformanceId: string}}} row */
    row => row.identity.nativePerformanceId);
}`);
const compiled = await sandbox.compile(candidate, compilerDirectory);
assert.equal(compiled.status, 'passed', compiled.code);
assert.equal(compiled.compilerVersion, '7.0.2');
const bad = await sandbox.compile(
  artifact(candidate.code.replace('JSON.parse(body)', 'JSON.parse(42)')),
  compilerDirectory,
);
assert.equal(bad.code, 'strict-compilation-failed');
assert([1, 2].includes(bad.exitCode));

const body = await readFile(new URL('fixtures/recovery-drill.json', import.meta.url), 'utf8');
const replayed = await sandbox.execute(
  {
    schemaVersion: 1,
    artifact: candidate,
    fixtures: [{ id: 'retained', body, sha256: sha256(body) }],
  },
  z.object({
    schemaVersion: z.literal(1),
    results: z.array(z.object({ fixtureId: z.string(), value: z.array(z.string()) })),
  }),
);
assert.equal(replayed.status, 'accepted', replayed.code);
assert.deepEqual(replayed.value.results, [{ fixtureId: 'retained', value: ['42'] }]);
console.log(
  JSON.stringify({ compiled, negativeCompile: bad.code, retainedReplay: replayed.status }),
);
