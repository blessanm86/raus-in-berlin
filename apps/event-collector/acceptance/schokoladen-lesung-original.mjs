/** Read-only exact archived partial extraction proof, never full historical coverage. */
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { Socket } from 'node:net';
import { createSchokoladenParser } from '../dist/venues/schokoladen/adapter.js';
import { HOME, CALENDAR, VERSION } from '../dist/venues/schokoladen/definition.js';
const [root, output] = process.argv.slice(2);
if (process.argv.length !== 4 || ![root, output].every((p) => p?.startsWith('/')))
  throw Error('Usage: /ABS/repo /ABS/proof.json');
globalThis.fetch = () => {
  throw Error('Offline proof forbids fetch');
};
Socket.prototype.connect = function () {
  throw Error('Offline proof forbids sockets');
};
const fixture = JSON.parse(
    await readFile(new URL('../tests/fixtures/schokoladen-lesung/reading.json', import.meta.url)),
  ),
  parser = createSchokoladenParser({
    runId: 'run:lesung-original',
    timestamp: '2026-10-18T00:00:00Z',
  }),
  sources = [];
for (const [index, s] of fixture.sources.entries()) {
  const bytes = await readFile(root + '/' + s.path);
  if (bytes.length !== s.bytes || createHash('sha256').update(bytes).digest('hex') !== s.sha256)
    throw Error('Archived source changed');
  sources.push(s);
  parser.parse({
    url: index === 0 ? CALENDAR : HOME,
    status: 200,
    contentType: index === 0 ? 'application/json' : 'text/html',
    body: bytes,
    attempts: 1,
    capture: { sha256: s.sha256, bodyPath: s.path, provenancePath: 'archived-repository-source' },
  });
}
const row = parser.candidates.find((o) => o.identity.productionId === '8004');
if (
  row?.facts.schedule.show?.localTime !== '20:00' ||
  row.facts.schedule.doors?.localTime !== '19:00' ||
  row.facts.schedule.show.instant !== '2026-10-18T18:00:00.000Z'
)
  throw Error('Positive timing replay failed');
await writeFile(
  output,
  JSON.stringify(
    {
      schemaVersion: 1,
      adapterVersion: VERSION,
      kind: 'actual-original-source-partial-parser-proof',
      fullHistoricalCoverage: false,
      sourceURLsCanonicalized:
        'Archived page1 alias uses current canonical HOME for parser input; original bytes/hash unchanged.',
      sources,
      observation: row,
      networkRequests: 0,
      modelCalls: 0,
    },
    null,
    2,
  ) + '\n',
  { flag: 'wx' },
);
