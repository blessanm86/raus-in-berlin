/** Explicit network-denied replay of the original saved moé HTML; no source/production/model operation. */
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { isAbsolute } from 'node:path';
import assert from 'node:assert/strict';
import { decode, occurrence } from '../dist/venues/kesselhaus/state.js';
import { normalize } from '../dist/venues/kesselhaus/normalize.js';
import { SOURCE, VERSION } from '../dist/venues/kesselhaus/definition.js';
const [manifestPath, outputPath] = process.argv.slice(2);
if (process.argv.length !== 4 || !isAbsolute(manifestPath) || !isAbsolute(outputPath))
  throw Error('Usage: ... /absolute/original-completion.json /absolute/NEW-proof.json');
let networkCalls = 0;
globalThis.fetch = async () => {
  networkCalls++;
  throw Error('Offline original-body replay denies network');
};
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const manifestBytes = await readFile(manifestPath);
const manifest = JSON.parse(manifestBytes.toString('utf8'));
const id = '-P2ISaUwsVAC_n2hoo6S';
const capture = manifest.captures.find(
  (c) => c.url === 'https://www.kesselhaus.net/de/calendar/' + id,
);
assert(capture);
const bytes = await readFile(capture.bodyPath);
assert.equal(bytes.length, capture.bytes);
assert.equal(sha(bytes), capture.sha256);
assert.equal(capture.sha256, '0212cadea79d51d7b10b3ae95b13cd8dd8c8dde5d60c7f6d0d6217a7966936bb');
const provenanceBytes = await readFile(capture.provenancePath);
const provenance = JSON.parse(provenanceBytes.toString('utf8'));
assert.equal(provenance.sha256, capture.sha256);
assert.equal(provenance.finalUrl, capture.url);
const decoded = decode(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes));
const native = occurrence(decoded.state, id, true);
assert(native);
const result = normalize(
  native,
  [
    {
      sourceId: SOURCE,
      runId: 'run:moe-original-offline',
      url: capture.url,
      captureHash: capture.sha256,
      locator: 'original exact HTML native state',
      excerpt: null,
    },
  ],
  capture.capturedAt,
);
assert.equal(result.identity.nativePerformanceId, id);
assert.equal(result.facts.kind, 'notice');
assert.equal(result.facts.lifecycle, 'rescheduled');
assert.deepEqual(result.facts.locationIds, ['location:maschinenhaus']);
assert.equal(result.facts.schedule.show.instant, '2026-12-03T19:00:00.000Z');
assert.equal(
  result.facts.notices[0].text,
  'Die Show wird vom 03.12.26 auf den 18.03.27 verschoben.',
);
assert.equal(result.facts.notices[0].replacementOccurrenceId, null);
assert(result.facts.description.includes('Schwarze'));
assert(!result.facts.notices[0].text.includes('Schwarze'));
assert.equal(networkCalls, 0);
const proof = {
  schemaVersion: 1,
  ticket: 'BLE-140',
  mode: 'original-saved-official-HTML-offline-normalization',
  verifiedAt: new Date().toISOString(),
  adapterVersion: VERSION,
  source: {
    ...capture,
    provenanceSHA256: sha(provenanceBytes),
    provenanceBytes: provenanceBytes.length,
  },
  sourceManifest: { path: manifestPath, sha256: sha(manifestBytes), bytes: manifestBytes.length },
  networkCalls,
  modelCalls: 0,
  backendExports: 0,
  productionTouched: false,
  observation: result,
  scope:
    'One original source occurrence normalization; not full shared-source/provider acceptance.',
};
await writeFile(outputPath, JSON.stringify(proof, null, 2) + '\n', { flag: 'wx' });
process.stdout.write(
  JSON.stringify(
    {
      proofPath: outputPath,
      verifiedAt: proof.verifiedAt,
      adapterVersion: VERSION,
      networkCalls,
      lifecycle: result.facts.lifecycle,
      nativeId: id,
      locationIds: result.facts.locationIds,
      show: result.facts.schedule.show.instant,
      notice: result.facts.notices[0].text,
    },
    null,
    2,
  ) + '\n',
);
