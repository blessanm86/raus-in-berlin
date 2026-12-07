/** BLE-143: exact saved field replay and honest incomplete discovery proof. Never live. */
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import { Socket } from 'node:net';
import assert from 'node:assert/strict';
import { SourceOccurrenceSchema, RunIdSchema } from '@raus-in-berlin/events';
import { SourceTransport } from '../dist/sources/transport.js';
import { astraRegistry, HOME, SOURCE } from '../dist/venues/astra-kulturhaus/definition.js';
import { document, nodes, cls, attr, one, tag } from '../dist/venues/astra-kulturhaus/html.js';
import { parseCard, parseDetail } from '../dist/venues/astra-kulturhaus/normalize.js';
import { collectAstraSource } from '../dist/venues/astra-kulturhaus/adapter.js';
const hash = (b) => createHash('sha256').update(b).digest('hex');
const [, , captureRoot, auditPath] = process.argv;
assert(captureRoot && auditPath, 'Pass the retained capture root and private audit manifest');
const root = resolve(captureRoot);
const audit = JSON.parse(await readFile(auditPath, 'utf8'));
assert.equal(root, audit.rawRoot, 'Pass the retained audited original directory');
globalThis.fetch = async () => {
  throw Error('No network allowed');
};
Socket.prototype.connect = function () {
  throw Error('No sockets allowed');
};
const saved = new Map();
let bindings = 0;
for (const c of audit.captures) {
  for (const f of c.files) {
    const b = await readFile(f.path);
    assert.equal(b.length, f.bytes);
    assert.equal(hash(b), f.sha256);
    bindings++;
  }
  const b = await readFile(c.files[0].path);
  const m = JSON.parse(await readFile(c.files[2].path, 'utf8'));
  assert.equal(m.exitCode, 0);
  assert.equal(m.curl.http_code, 200);
  saved.set(c.url, { capture: c, body: b, contentType: m.curl.content_type });
}
const projected = JSON.parse(
  await readFile('apps/event-collector/tests/fixtures/astra-audit/examples.json', 'utf8'),
);
for (const e of projected.cases)
  for (const f of [e.card, ...e.fragments]) {
    const capture = audit.captures.find(
      (c) => c.captureId === (f === e.card ? e.card.captureId : e.captureId),
    );
    const original = (await readFile(capture.files[0].path)).toString('utf8');
    assert.equal(original.slice(f.startUTF16, f.endUTF16), f.html);
    assert.equal(hash(f.html), f.sha256);
  }
const runId = RunIdSchema.parse('run:astra-saved-audit'),
  stamp = audit.captureFinishedAt;
const evidence = (c, locator) => ({
  sourceId: SOURCE,
  runId,
  url: c.url,
  captureHash: c.files[0].sha256,
  locator,
  excerpt: null,
});
const cards = new Map();
for (const id of ['0001', '0009', '0012', '0013']) {
  const c = audit.captures.find((c) => c.captureId === id);
  const doc = document(saved.get(c.url).body);
  for (const n of nodes(doc, (n) => cls(n, 'event'))) {
    const card = parseCard(n, evidence(c, 'original-programme-card'));
    cards.set(card.url, card);
  }
}
const fields = [];
for (const e of projected.cases) {
  const s = saved.get(e.url);
  const main = one(
    document(s.body),
    (n) => tag(n, 'main') && cls(n, 'page-content'),
    'missing-original-main',
  );
  const claim = parseDetail(
    main,
    e.url,
    cards.get(e.url),
    astraRegistry.sources[0],
    evidence(s.capture, 'original-selected-detail'),
    stamp,
  );
  assert(SourceOccurrenceSchema.safeParse(claim.observation).success);
  fields.push(claim.observation);
}
assert.equal(fields.length, 16);
assert.equal(
  fields.find((o) => o.eventUrl.endsWith('die-sterne')).facts.schedule.show.instant,
  '2026-10-30T18:30:00.000Z',
);
assert.equal(
  fields.find((o) => o.eventUrl.includes('fun-lovin')).facts.schedule.show.resolution,
  'unresolved',
);
assert.equal(
  fields.find((o) => o.eventUrl.includes('berlin-breakout')).facts.schedule.show.localTime,
  null,
);
const output = join(root, 'adapter-checks', String(Date.now()));
await mkdir(output, { recursive: true });
const requested = [],
  absent = [];
const transport = new SourceTransport({
  runId,
  allowedHosts: ['www.astra-berlin.de'],
  captureRoot: join(output, 'captures'),
  maxRequests: 300,
  runTimeoutMs: 300000,
  now: () => Date.parse(stamp),
  sleep: async () => {},
  fetch: async (input) => {
    const u = String(input);
    requested.push(u);
    const value = saved.get(u);
    if (!value) {
      absent.push(u);
      throw Error('Saved route absent: no live fallback');
    }
    return new Response(value.body, { headers: { 'content-type': value.contentType } });
  },
});
const partial = await collectAstraSource(
  { runId, scope: { kind: 'all-published' } },
  astraRegistry.sources[0],
  { transport, clock: () => stamp },
);
assert.notEqual(partial.status, 'success');
assert.equal(partial.scopeComplete, false);
assert(partial.diagnostics.some((d) => d.code === 'programme-detail-closure-incomplete'));
assert(partial.observations.length > 0);
assert(absent.includes(HOME + 'events?page=3'));
const artifacts = [];
for (const [name, value] of [
  ['original-field-results.json', fields],
  ['incomplete-original-graph.json', partial],
  [
    'requested.json',
    { requested, absentUnique: [...new Set(absent)], networkCalls: 0, modelCalls: 0 },
  ],
]) {
  const path = join(output, name);
  const b = Buffer.from(JSON.stringify(value, null, 2) + '\n');
  await writeFile(path, b);
  artifacts.push({ path, bytes: b.length, sha256: hash(b) });
}
const summary = {
  kind: 'astra-original-field-replay-and-incomplete-audit-graph',
  auditCaptureStartedAt: audit.captureStartedAt,
  auditCaptureFinishedAt: audit.captureFinishedAt,
  verificationAt: new Date().toISOString(),
  verifiedOriginalBindings: bindings,
  exactOriginalFieldCases: fields.length,
  partialGraphStatus: partial.status,
  partialGraphScopeComplete: partial.scopeComplete,
  partialCandidates: partial.observations.length,
  physicalFakeHttpAttempts: requested.length,
  missingUniqueRoutes: new Set(absent).size,
  networkCalls: 0,
  modelCalls: 0,
  limitations: [
    'Archive3–141 and most details were never in this27relevant-response audit graph.',
    'Page142 was inspected directly in audit but cannot substitute for missing sequential archive traversal.',
    'No terminal responses, missing details, timestamps, field content or source scope fabricated.',
    'Synthetic complete-subset tests are separate and not complete official archive acceptance.',
  ],
  artifacts,
};
const path = join(output, 'summary.json');
await writeFile(path, JSON.stringify(summary, null, 2) + '\n');
console.log(JSON.stringify({ summary: path, ...summary }));
