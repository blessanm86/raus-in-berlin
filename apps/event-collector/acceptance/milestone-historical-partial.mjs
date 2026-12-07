/** Exact archived bytes through current field parsers. No detail invention or complete historical graph claim. */
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { Socket } from 'node:net';
import assert from 'node:assert/strict';
import * as cassHTML from '../dist/venues/cassiopeia/html.js';
import { parseCard as cassCard } from '../dist/venues/cassiopeia/normalize.js';
import {
  VERSION as cassVersion,
  cassiopeiaRegistry,
} from '../dist/venues/cassiopeia/definition.js';
import * as pfHTML from '../dist/venues/pfefferberg-theater/html.js';
import { parseCard as pfCard, titleText } from '../dist/venues/pfefferberg-theater/normalize.js';
import {
  VERSION as pfVersion,
  pfefferbergRegistry,
} from '../dist/venues/pfefferberg-theater/definition.js';
import { createSchokoladenParser } from '../dist/venues/schokoladen/adapter.js';
import { HOME, CALENDAR, VERSION as schokoVersion } from '../dist/venues/schokoladen/definition.js';
const [root, output] = process.argv.slice(2);
if (process.argv.length !== 4 || ![root, output].every((p) => p?.startsWith('/')))
  throw Error('Usage: /ABS/primary-repo /ABS/NEW-proof.json');
globalThis.fetch = () => {
  throw Error('Offline replay forbids fetch');
};
Socket.prototype.connect = function () {
  throw Error('Offline replay forbids sockets');
};
const hash = (b) => createHash('sha256').update(b).digest('hex');
const ledger = JSON.parse(await readFile(join(root, 'ledger.json'), 'utf8'));
const oldRef = JSON.parse(
  await readFile(join(root, 'agent-research/benchmark/live/reference-events-adjudicated.json')),
);
const wanted = ledger.rows.filter((r) => r.disposition === 'rolled-off-dated-programme');
assert.equal(wanted.length, 26);
const sources = [],
  cards = { cassiopeia: [], pfefferberg: [] };
async function original(path) {
  const body = await readFile(join(root, path));
  const record = { path, bytes: body.length, sha256: hash(body) };
  sources.push(record);
  return { body, record };
}
const runId = 'run:milestone-historical-partial';
for (let n = 1; n <= 8; n++) {
  const path = `agent-research/benchmark/live/runs/http-final/crawlee-http/cassiopeia/page-${String(n).padStart(2, '0')}/rendered.html`,
    { body, record } = await original(path);
  const metadata = await original(path.replace('rendered.html', 'result.json'));
  const meta = JSON.parse(metadata.body);
  const evidence = {
    sourceId: cassiopeiaRegistry.sources[0].id,
    runId,
    url: meta.final_url,
    captureHash: record.sha256,
    locator: 'original-listing-card',
    excerpt: null,
  };
  const doc = cassHTML.document(body);
  for (const node of cassHTML.find(doc, (n) => cassHTML.cls(n, 'event-item')))
    cards.cassiopeia.push({ value: cassCard(node, evidence), source: record });
}
{
  const path =
      'agent-research/benchmark/live/runs/http-final/crawlee-http/pfefferberg/page-01/rendered.html',
    { body, record } = await original(path),
    doc = pfHTML.document(body);
  const source = pfefferbergRegistry.sources.find((s) => s.id === 'source:pfefferberg-theatersaal');
  assert(source);
  const options = new Map(
    pfHTML
      .nodes(doc, (n) => pfHTML.tag(n, 'option') && pfHTML.attr(n, 'value') !== undefined)
      .map((n) => [pfHTML.attr(n, 'value'), pfHTML.clean(n)]),
  );
  const evidence = {
    sourceId: source.id,
    runId,
    url: source.entryUrls[0],
    captureHash: record.sha256,
    locator: 'original-calendar-card',
    excerpt: null,
  };
  for (const node of pfHTML.nodes(
    doc,
    (n) => pfHTML.cls(n, 'event') && pfHTML.attr(n, 'id') !== undefined,
  ))
    cards.pfefferberg.push({ value: pfCard(node, source, evidence, options), source: record });
}
const schoko = createSchokoladenParser({ runId, timestamp: oldRef.retrieved_at_utc }),
  schokoParse = [];
async function schokoPage(path, url, contentType) {
  const { body, record } = await original(path);
  let upstreamURL, upstreamURLBasis;
  if (path.endsWith('rendered.html')) {
    const metadata = await original(path.replace('rendered.html', 'result.json'));
    const meta = JSON.parse(metadata.body);
    upstreamURL = meta.final_url;
    upstreamURLBasis = 'hash-bound original crawler result.json';
  } else {
    await original('agent-research/benchmark/live/feed_baselines.py');
    upstreamURL = 'https://schokoladen-mitte.de/calendar?year=2026&month=10';
    upstreamURLBasis =
      'archived feed_baselines.py request construction and month-specific body filename; no independent transport metadata claimed';
  }
  schokoParse.push({
    path,
    originalURL: upstreamURL,
    originalURLBasis: upstreamURLBasis,
    parserInputURL: url,
    parserResponseWrapper: 'synthetic wrapper over unchanged original bytes',
  });
  const result = schoko.parse({
    url,
    status: 200,
    contentType,
    body,
    attempts: 1,
    capture: {
      sha256: record.sha256,
      bodyPath: path,
      provenancePath: 'original-repository-capture',
    },
  });
  Object.assign(schokoParse.at(-1), {
    termination: result.termination,
    scopeProven: result.scopeProven,
  });
}
await schokoPage(
  'agent-research/benchmark/live/feed-baselines/schokoladen-2026-10.json',
  CALENDAR,
  'application/json',
);
for (let n = 1; n <= 8; n++)
  await schokoPage(
    `agent-research/benchmark/live/runs/http-final/crawlee-http/schokoladen/page-${String(n).padStart(2, '0')}/rendered.html`,
    n === 1 ? HOME : `${HOME}?page=${n}`,
    'text/html',
  );
// The archived final alias violates today's sequential graph contract. Preserve the refusal, not a fabricated terminal response.
let terminationDiagnostic = null;
try {
  await schokoPage(
    'agent-research/benchmark/live/runs/http-final/crawlee-http/schokoladen/page-09/rendered.html',
    `${HOME}?page=9`,
    'text/html',
  );
} catch (error) {
  terminationDiagnostic = error.message;
}
assert.equal(terminationDiagnostic, 'nonsequential-next-link');
const rows = [];
for (const row of wanted) {
  const [family, index] = row.referenceRow.split(':'),
    expected = oldRef.venues[family].events[Number(index)];
  let actual,
    evidence,
    proofKind,
    statusProof = null,
    roomProof = null;
  if (family === 'cassiopeia') {
    const matches = cards.cassiopeia.filter(
      (c) =>
        c.value.url.replace('www.cassiopeia', 'cassiopeia') ===
          row.referenceURL.replace('www.cassiopeia', 'cassiopeia') &&
        c.value.date === expected.date,
    );
    assert(matches.length > 0);
    const c = matches[0];
    for (const match of matches) {
      const { evidence: a, ...x } = match.value,
        { evidence: b, ...y } = c.value;
      assert.deepEqual(x, y, 'conflicting archived repeat');
    }
    actual = {
      title: c.value.title,
      date: c.value.date,
      start_time: c.value.show,
      doors_time: c.value.doors,
    };
    evidence = matches.flatMap((m) => m.value.evidence);
    proofKind = 'current-production-parseCard';
    if (expected.status === 'cancelled') assert(c.value.flags.includes('Cancelled'));
    if (expected.status === 'sold_out') assert(c.value.flags.includes('Sold-Out'));
    statusProof = {
      kind: 'parsed-visible-flags-only',
      flags: c.value.flags,
      normalisedLifecycleClaim: false,
    };
    roomProof = { kind: 'club-listing-source-context-only', normalisedDetailLocationClaim: false };
  } else if (family === 'pfefferberg') {
    const matches = cards.pfefferberg.filter((c) => `eventdate:${c.value.id}` === row.joinKey);
    assert.equal(matches.length, 1);
    const c = matches[0];
    actual = { title: titleText(c.value.title), date: c.value.date, start_time: c.value.time };
    evidence = c.value.evidence;
    proofKind = 'current-production-parseCard-and-titleText';
    const literal = /\+{3}\s*abgesagt\s*\+{3}/i.test(c.value.title);
    if (expected.status === 'cancelled') assert(literal);
    statusProof = {
      kind: 'literal-marker-in-production-parsed-title',
      rawParsedTitle: c.value.title,
      cancelledMarker: literal,
      normalisedLifecycleClaim: false,
    };
    roomProof = {
      kind: 'Theatersaal-calendar-source-context-only',
      normalisedDetailLocationClaim: false,
    };
  } else {
    assert.equal(family, 'schokoladen');
    const matches = schoko.candidates.filter(
      (o) =>
        o.identity.productionId === row.joinKey &&
        o.facts.schedule.show?.localDate === expected.date,
    );
    assert.equal(matches.length, 1);
    const o = matches[0];
    actual = {
      title: o.facts.title,
      date: o.facts.schedule.show.localDate,
      start_time: o.facts.schedule.show.localTime,
      doors_time: o.facts.schedule.doors?.localTime ?? null,
    };
    evidence = o.evidence;
    proofKind = 'current-production-parser-partial-candidate';
    statusProof = {
      kind: 'normalised-candidate-facts',
      lifecycle: o.facts.lifecycle,
      availability: o.facts.availability,
    };
    roomProof = { kind: 'normalised-candidate-location', locationIds: o.facts.locationIds };
    assert.deepEqual(o.facts.locationIds, ['location:schokoladen']);
    if (expected.status === 'sold_out') assert.equal(o.facts.availability, 'sold_out');
    else if (expected.status === 'relocated')
      assert(o.facts.notices.some((n) => n.kind === 'relocation'));
    else if (expected.status) assert.equal(o.facts.lifecycle, expected.status);
  }
  const checked = [];
  for (const key of ['title', 'date', 'start_time', 'doors_time'])
    if (expected[key] !== null && expected[key] !== undefined && expected[key] !== '') {
      assert.equal(actual[key], expected[key], `${row.referenceRow}:${key}`);
      checked.push(key);
    }
  rows.push({
    referenceRow: row.referenceRow,
    referenceURL: row.referenceURL,
    joinKey: row.joinKey,
    proofKind,
    actual,
    checkedPositiveFields: checked,
    statusProof,
    roomProof,
    evidence,
    fullHistoricalCoverage: false,
    detailBodiesInvented: 0,
  });
}
const result = {
  schemaVersion: 1,
  ticket: 'BLE-62',
  verifiedAt: new Date().toISOString(),
  kind: 'actual-original-source-partial-field-replay',
  adapterVersions: { cassiopeia: cassVersion, pfefferberg: pfVersion, schokoladen: schokoVersion },
  fullHistoricalGraphReplay: false,
  sourceCoverageAccepted: false,
  networkRequests: 0,
  modelCalls: 0,
  detailBodiesInvented: 0,
  sourceURLsCanonicalized:
    'Schokoladen original page aliases are given current sequential HOME/?page=N parser URLs; bytes are unchanged. Original page9 termination is refused, not repaired.',
  schokoladenTerminationDiagnostic: terminationDiagnostic,
  schokoladenCandidateCount: schoko.candidates.length,
  schokoladenParserInputs: schokoParse,
  sources,
  rows,
};
await writeFile(resolve(output), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
console.log(
  JSON.stringify({
    output,
    rows: rows.length,
    schokoladenTerminationDiagnostic: terminationDiagnostic,
  }),
);
