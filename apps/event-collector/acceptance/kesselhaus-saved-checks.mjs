/** Additional explicit offline full-graph dry-run/cap preservation checks; isolated acceptance state only. */
import { readFile, mkdir, writeFile, cp } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Socket } from 'node:net';
import { collect } from '../dist/collector/collect.js';
import { SourceTransport } from '../dist/sources/transport.js';
import { kesselhausRegistry } from '../dist/venues/kesselhaus/definition.js';
import { kesselhausAdapter } from '../dist/venues/kesselhaus/adapter.js';
const [graphPath, acceptedPath] = process.argv.slice(2);
if (process.argv.length !== 4 || ![graphPath, acceptedPath].every((p) => p?.startsWith('/')))
  throw Error('Usage: /ABS/staged-graph.json /ABS/accepted/acceptance.json');
const hash = (b) => createHash('sha256').update(b).digest('hex'),
  graph = JSON.parse(await readFile(graphPath)),
  accepted = JSON.parse(await readFile(acceptedPath));
if (
  !graph.parserComplete ||
  accepted.providerDisposition !== 'accepted' ||
  !accepted.repeatProof?.identityStable
)
  throw Error('Accepted complete graph required');
globalThis.fetch = () => {
  throw Error('Offline checks forbid fetch');
};
Socket.prototype.connect = function () {
  throw Error('Offline checks forbid sockets');
};
const directory = join(
  dirname(acceptedPath),
  '..',
  'kesselhaus-saved-checks-' + Date.now() + '-' + randomUUID().slice(0, 8),
);
await mkdir(directory);
const lookup = new Map(graph.captures.map((c) => [c.url, c]));
let calls = 0;
const paths = {
  masterPath: join(directory, 'master.json'),
  reportDirectory: join(directory, 'runs'),
  captureDirectory: join(directory, 'captures'),
  ledgerDirectory: join(directory, 'ledgers'),
};
await cp(accepted.paths.master, paths.masterPath);
await cp(dirname(accepted.paths.report), paths.reportDirectory, { recursive: true });
const clock = () => graph.sourceReferenceTime,
  services = {
    registry: structuredClone(kesselhausRegistry),
    adapters: { 'provider:kesselhaus': kesselhausAdapter },
    clock,
    paths,
    allocateRunId: () => `run:kesselhaus-check-${randomUUID()}`,
    createRuntime: (c) => ({
      clock,
      transport: new SourceTransport({
        runId: c.runId,
        allowedHosts: kesselhausRegistry.sources[0].allowedHosts,
        captureRoot: paths.captureDirectory,
        ...c.sourceRuntime,
        maxBytes: 5000000,
        now: () => Date.parse(clock()),
        fetch: async (input) => {
          calls++;
          const item = lookup.get(String(input));
          if (!item) throw Error('Unlisted offline request');
          const bytes = await readFile(item.bodyPath);
          if (hash(bytes) !== item.sha256) throw Error('Saved capture changed');
          return new Response(bytes, {
            status: item.status,
            headers: { 'content-type': item.contentType },
          });
        },
      }),
    }),
  };
const before = await readFile(paths.masterPath),
  prior = JSON.parse(before);
const dry = await collect(
  {
    allPublished: true,
    venueIds: ['venue:kesselhaus'],
    sourceMaxRequests: 12000,
    sourceRunTimeoutMs: 7200000,
    dryRun: true,
  },
  services,
);
await writeFile(
  join(directory, 'dry-diagnostic.json'),
  JSON.stringify(
    {
      summary: dry.summary,
      committed: dry.committed,
      reportPath: dry.reportPath,
      exitCode: dry.exitCode,
      diagnostics: [...new Set(dry.diagnostics.map((d) => d.code))],
      sources: dry.collection?.results.map((p) => ({
        id: p.providerId,
        reasons: p.reasons.map((r) => r.code),
        sources: p.sources.map((s) => ({
          status: s.status,
          complete: s.scopeComplete,
          diagnostics: s.diagnostics.map((d) => d.code),
        })),
      })),
      masterBytesUnchanged: hash(await readFile(paths.masterPath)) === hash(before),
      calls,
    },
    null,
    2,
  ) + '\n',
  { flag: 'wx' },
);
if (
  dry.summary.accepted !== 1 ||
  dry.committed ||
  dry.reportPath !== null ||
  hash(await readFile(paths.masterPath)) !== hash(before)
)
  throw Error('Dry run changed accepted state');
const dryCalls = calls;
calls = 0;
const failed = await collect(
  {
    allPublished: true,
    venueIds: ['venue:kesselhaus'],
    sourceMaxRequests: 1,
    sourceRunTimeoutMs: 7200000,
  },
  services,
);
if (
  failed.summary.rejected !== 1 ||
  !isDeepStrictEqual(failed.master.sourceOccurrences, prior.sourceOccurrences) ||
  !isDeepStrictEqual(
    failed.master.occurrences.map((o) => [o.id, o.facts]),
    prior.occurrences.map((o) => [o.id, o.facts]),
  )
)
  throw Error('Cap failure changed prior facts');
const report = {
  schemaVersion: 1,
  mode: 'offline-full-staged-graph-checks',
  graphSHA256: hash(await readFile(graphPath)),
  acceptedSHA256: hash(await readFile(acceptedPath)),
  dryRun: {
    accepted: dry.summary.accepted,
    committed: dry.committed,
    reportPath: dry.reportPath,
    masterBytesUnchanged: true,
    offlineHTTPRequests: dryCalls,
  },
  capFailure: {
    rejected: failed.summary.rejected,
    priorSourceFactsUnchanged: true,
    priorCanonicalFactsAndIDsUnchanged: true,
    offlineHTTPRequests: calls,
    reportPath: failed.reportPath,
  },
  networkRequests: 0,
  modelCalls: 0,
  productionMasterTouched: false,
};
await writeFile(join(directory, 'checks.json'), JSON.stringify(report, null, 2) + '\n', {
  flag: 'wx',
});
console.log(JSON.stringify({ path: join(directory, 'checks.json'), ...report }));
