/** BLE-161: unchanged original bytes only; no source traversal or live fallback. */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { Socket } from 'node:net';
import assert from 'node:assert/strict';
import { SourceOccurrenceSchema, RunIdSchema } from '@raus-in-berlin/events';
import {
  astraRegistry,
  SOURCE,
  VERSION,
  HOME,
} from '../dist/venues/astra-kulturhaus/definition.js';
import { parseCard, parseDetail } from '../dist/venues/astra-kulturhaus/normalize.js';
import { document, nodes, one, cls, attr, tag } from '../dist/venues/astra-kulturhaus/html.js';
globalThis.fetch = async () => {
  throw Error('Offline proof forbids network');
};
Socket.prototype.connect = function () {
  throw Error('Offline proof forbids sockets');
};
const hash = (b) => createHash('sha256').update(b).digest('hex');
const fixturePath = 'apps/event-collector/tests/fixtures/astra-audit/title-ampersand.json',
  fixtureBytes = await readFile(fixturePath),
  f = JSON.parse(fixtureBytes);
let verifiedBindings = 0;
async function verify(x) {
  const b = await readFile(x.path);
  assert.equal(b.length, x.bytes);
  assert.equal(hash(b), x.sha256);
  verifiedBindings++;
  return b;
}
const graph = JSON.parse(await verify(f.failedGraph));
assert.equal(graph.adapterVersion, 'astra-html-v2');
assert.equal(graph.criticalFailure.message, 'structured-identity-mismatch');
assert.equal(graph.criticalFailure.captureHash, f.originalDetail.sha256);
assert.equal(graph.physicalWireRequests, 1);
for (const entry of [f.originalHome, f.originalDetail]) {
  for (const key of ['body', 'provenance', 'originalWireMetadata']) await verify(entry[key]);
}
const home = await readFile(f.originalHome.body.path, 'utf8'),
  raw = await readFile(f.originalDetail.body.path, 'utf8');
for (const x of f.fragments) {
  assert.equal(raw.slice(x.startUTF16, x.endUTF16), x.html);
  assert.equal(hash(x.html), x.sha256);
}
assert.equal(home.slice(f.card.startUTF16, f.card.endUTF16), f.card.html);
assert.equal(hash(f.card.html), f.card.sha256);
const url = f.originalDetail.url,
  runId = RunIdSchema.parse('run:astra-ampersand-original'),
  timestamp = graph.sourceReferenceTime;
const evidence = (entry, locator) => ({
  sourceId: SOURCE,
  runId,
  url: entry.url,
  captureHash: entry.sha256,
  locator,
  excerpt: null,
});
const cardNode = one(
  document(Buffer.from(home)),
  (n) =>
    cls(n, 'event') &&
    nodes(
      n,
      (v) =>
        tag(v, 'a') && cls(v, 'event__title-link') && new URL(attr(v, 'href'), HOME).href === url,
    ).length === 1,
  'missing-original-card',
);
const card = parseCard(cardNode, evidence(f.originalHome, 'unchanged-original-home-card'));
const main = one(
  document(Buffer.from(raw)),
  (n) => tag(n, 'main') && cls(n, 'page-content'),
  'missing-original-main',
);
const o = parseDetail(
  main,
  url,
  card,
  astraRegistry.sources[0],
  evidence(f.originalDetail, 'unchanged-original-selected-detail'),
  timestamp,
).observation;
assert(SourceOccurrenceSchema.safeParse(o).success);
assert.equal(o.facts.title, 'BRIAN FALLON & THE PAINKILLERS');
assert.equal(o.identity.occurrenceKey, url);
assert.equal(o.facts.schedule.show.localDate, '2026-11-04');
assert.equal(o.facts.schedule.show.localTime, '20:00');
assert(raw.includes('"name": "BRIAN FALLON &amp; THE PAINKILLERS"'));
const directory = join(
  '/Users/bmathew/Desktop/repos/was-geht-berlin/.local/event-collector/acceptance/astra-kulturhaus-2026-10-30',
  `ble161-title-ampersand-${Date.now()}`,
);
await mkdir(directory, { recursive: true });
const observationPath = join(directory, 'observation.json'),
  observationBytes = Buffer.from(JSON.stringify(o, null, 2) + '\n');
await writeFile(observationPath, observationBytes);
const summary = {
  ticket: 'BLE-161',
  kind: 'exact-original-body-title-ampersand-fix-proof',
  adapterVersion: VERSION,
  verifiedAt: new Date().toISOString(),
  originalCaptureStartedAt: f.captureStartedAt,
  originalCaptureFinishedAt: f.captureFinishedAt,
  originalHomeCapturedAt: f.originalHome.originalCapturedAt,
  originalDetailCapturedAt: f.originalDetail.originalCapturedAt,
  originalDetailSha256: f.originalDetail.sha256,
  originalHomeSha256: f.originalHome.sha256,
  originalV2FailurePreserved: true,
  verifiedOriginalArtifactBindings: verifiedBindings,
  exactOriginalSubtrees: f.fragments.length + 1,
  sourceDate: '2026-11-04',
  sourceShowTime: '20:00',
  visibleTitle: o.facts.title,
  occurrenceKey: o.identity.occurrenceKey,
  fixture: { path: fixturePath, bytes: fixtureBytes.length, sha256: hash(fixtureBytes) },
  observation: {
    path: observationPath,
    bytes: observationBytes.length,
    sha256: hash(observationBytes),
  },
  networkCalls: 0,
  modelCalls: 0,
  sourceCaptureResumed: false,
  fullArchiveAccepted: false,
};
const summaryPath = join(directory, 'summary.json');
await writeFile(summaryPath, JSON.stringify(summary, null, 2) + '\n');
console.log(JSON.stringify({ summaryPath, ...summary }));
