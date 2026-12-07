import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { IsolationConfigSchema } from '../dist/maintenance/isolation.js';
import { replayLegacyGraph } from '../dist/maintenance/legacy-replay.js';
import { canonical, digest } from '../dist/maintenance/venue-data.js';

const [configPath, compilerDirectory, packageDirectory, virtualStoreDirectory] =
  process.argv.slice(2);
if (!configPath || !compilerDirectory || !packageDirectory || process.argv.length > 6) {
  throw new Error(
    'Provide the pinned runtime JSON path, compiler lib directory and entities 4.5.0 package directory, optionally followed by the pnpm virtual store',
  );
}
const isolation = IsolationConfigSchema.parse(JSON.parse(await readFile(configPath, 'utf8')));
const checkout = await mkdtemp(join(tmpdir(), 'legacy-replay-qualification-'));
const git = (...args) => execFileSync('git', args, { cwd: checkout, encoding: 'utf8' }).trim();
const root = 'apps/event-collector/src/venues/synthetic/';
const path = root + 'adapter.ts';
const helper = root + 'split.ts';
const types = root + 'programme.d.ts';
const url = 'https://fixture.invalid/programme';
const clock = '2026-11-26T10:00:00Z';
const runId = 'run:synthetic';
const scope = { kind: 'date-bounded', from: '2026-11-26', to: null };
const html = 'apps/event-collector/src/parsing/html.ts';
const body = virtualStoreDirectory
  ? '<main><p>Rock &amp; Roll</p><p>Jazz &copy;</p></main>'
  : 'Rock &amp; Roll|Jazz &copy;';
const argument = virtualStoreDirectory ? 'page.body' : 'String.fromCharCode(...page.body)';
const adapter = `import {split} from './split.js';
type Scope = {kind: 'all-published'} | {kind: 'date-bounded'; from: string | null; to: string | null};
type Services = {
  transport: {get(url: string): Promise<{body: Uint8Array; contentType: string | null; status: number}>};
  clock(): string;
  referenceTime: string;
};
export const practiceAdapter = {
  definition: {id: 'provider:synthetic'},
  async collect(request: {runId: string; scope: Scope}, services: Services) {
    const page = await services.transport.get('${url}');
    if (services.clock() !== services.referenceTime || page.contentType !== 'text/html' || page.status !== 200) {
      throw new Error('unexpected service input');
    }
    const messages = split(${argument});
    return {
      schemaVersion: 1, providerId: this.definition.id, runId: request.runId, requestedScope: request.scope,
      startedAt: services.referenceTime, finishedAt: services.clock(),
      disposition: 'quarantined', health: 'failed', sources: [], acceptedPartitions: [],
      reasons: messages.map(message => ({code: 'fixture-diagnostic', message, evidence: []})),
    };
  },
};
`;
const expected = {
  requests: [url],
  outcome: {
    schemaVersion: 1,
    providerId: 'provider:synthetic',
    runId,
    requestedScope: scope,
    startedAt: clock,
    finishedAt: clock,
    disposition: 'quarantined',
    health: 'failed',
    sources: [],
    acceptedPartitions: [],
    reasons: [
      { code: 'fixture-diagnostic', message: 'Rock & Roll', evidence: [] },
      { code: 'fixture-diagnostic', message: 'Jazz ©', evidence: [] },
    ],
  },
};

try {
  git('init', '--quiet', '--object-format=sha1');
  const decodeImport = 'import {decodeHTML} from "entities/lib/decode.js";\n';
  const helperImport = virtualStoreDirectory
    ? 'import {createHtmlReaders, parseHtmlBytes, tag} from "../../parsing/html.js";\n'
    : decodeImport;
  const argumentType = virtualStoreDirectory ? 'Uint8Array' : 'string';
  const aggregate = virtualStoreDirectory
    ? `
const readers = createHtmlReaders({
  hidden: () => false,
  isBlock: () => false,
  fail: (code) => { throw new Error(code); },
});
const messages = (body: Uint8Array) => readers.find(parseHtmlBytes(body), node => tag(node, "p")).map(readers.clean);
`
    : '';
  const plainSplit = `export const split = (body: ${argumentType})`;
  const typedSplit =
    helperImport +
    'import type {Programme} from "./programme.js";\n' +
    aggregate +
    plainSplit +
    ': Programme => ';
  const [before, after, wrong, badType] = virtualStoreDirectory
    ? [
        'messages(body).slice(0, 1)',
        'messages(body)',
        'messages(body).reverse()',
        'body.byteLength',
      ]
    : [
        '[decodeHTML(body)]',
        'body.split("|").map(part => decodeHTML(part))',
        '[decodeHTML(body.trim())]',
        'body.length',
      ];
  const files = [
    [path, adapter],
    [helper, typedSplit + before + ';\n'],
    [types, 'export type Programme = readonly string[];\n'],
  ];
  if (virtualStoreDirectory) {
    const repo = fileURLToPath(new URL('../../../', import.meta.url));
    files.push([html, execFileSync('git', ['show', 'HEAD:' + html], { cwd: repo })]);
  }
  for (const [file, code] of files) {
    await mkdir(dirname(join(checkout, file)), { recursive: true });
    await writeFile(join(checkout, file), code);
  }
  git('add', '--all');
  git(
    '-c',
    'user.name=Synthetic',
    '-c',
    'user.email=synthetic@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'synthetic qualification baseline',
  );
  const pin = (path) => ({ path, gitBlobSha: git('rev-parse', 'HEAD:' + path) });
  const baseline = {
    schemaVersion: 1,
    providerId: 'provider:synthetic',
    providerDirectory: 'synthetic',
    sourceIds: ['source:synthetic'],
    registryHash: digest('synthetic registry'),
    commit: git('rev-parse', 'HEAD'),
    tree: git('rev-parse', 'HEAD^{tree}'),
    targets: [pin(helper)],
    dependencies: [pin(path), ...(virtualStoreDirectory ? [pin(html)] : [])],
    typeDependencies: [pin(types)],
  };
  const candidate = (source) => {
    const artifactBytes = Buffer.from(
      JSON.stringify({
        schemaVersion: 1,
        format: 'legacy-typescript-replacement-v1',
        providerId: baseline.providerId,
        baselineHash: digest(canonical(baseline)),
        replacements: [
          {
            path: helper,
            beforeGitBlobSha: pin(helper).gitBlobSha,
            source,
          },
        ],
      }),
    );
    return { artifactBytes, approvedArtifactHash: digest(artifactBytes) };
  };
  const input = {
    checkout,
    baseline,
    ...candidate(typedSplit + after + ';\n'),
    isolation,
    compilerDirectory,
    packageDirectory,
    virtualStoreDirectory,
    entry: path,
    fixture: {
      id: 'synthetic-two-diagnostics',
      responses: [{ url, status: 200, contentType: 'text/html', body }],
      collection: { adapterExport: 'practiceAdapter', runId, scope, referenceTime: clock },
      expected,
    },
  };
  const matched = await replayLegacyGraph(input);
  assert.equal(matched.outcome, 'passed', matched.code);
  assert.equal(matched.baseline.status, 'passed');
  assert.equal(matched.candidate.status, 'passed');
  assert.equal(matched.baseline.resolvedFilesHash, matched.candidate.resolvedFilesHash);
  assert.notEqual(matched.baseline.sourceManifestHash, matched.candidate.sourceManifestHash);
  assert.match(matched.packageHash, /^[a-f0-9]{64}$/);
  const mismatch = await replayLegacyGraph({ ...input, ...candidate(typedSplit + wrong + ';\n') });
  assert.equal(mismatch.code, 'synthetic-replay-mismatch');
  assert.equal(mismatch.outcome, 'rejected');
  const illTyped = await replayLegacyGraph({
    ...input,
    ...candidate(typedSplit + badType + ';\n'),
  });
  assert.equal(illTyped.code, 'strict-compilation-failed');
  assert.equal(illTyped.outcome, 'rejected');
  assert(illTyped.candidate.diagnosticCodes.includes(2322));
  assert.equal('actualHash' in illTyped, false);
  const unreferencedPin = await replayLegacyGraph({
    ...input,
    ...candidate(helperImport + aggregate + plainSplit + ' => ' + after + ';\n'),
  });
  assert.equal(unreferencedPin.code, 'compiler-closure-mismatch');
  assert.equal('actualHash' in unreferencedPin, false);
  const tamperedRoot = resolve(checkout, '.git', 'tampered-packages');
  if (virtualStoreDirectory) {
    for (const key of [
      'htmlparser2@8.0.2',
      'domutils@3.2.2',
      'domhandler@5.0.3',
      'domelementtype@2.3.0',
      'dom-serializer@2.0.0',
      'entities@4.5.0',
    ]) {
      const name = key.slice(0, key.lastIndexOf('@'));
      const relative = join(key, 'node_modules', name);
      const destination = join(tamperedRoot, relative);
      await mkdir(dirname(destination), { recursive: true });
      await cp(join(virtualStoreDirectory, relative), destination, { recursive: true });
    }
  } else {
    await cp(packageDirectory, tamperedRoot, { recursive: true });
  }
  const decoder = virtualStoreDirectory
    ? join(tamperedRoot, 'dom-serializer@2.0.0/node_modules/dom-serializer/lib/esm/foreignNames.js')
    : join(tamperedRoot, 'lib/esm/decode.js');
  const modified = await readFile(decoder);
  modified[0] ^= 1;
  await writeFile(decoder, modified);
  const tampered = await replayLegacyGraph({
    ...input,
    ...(virtualStoreDirectory
      ? { virtualStoreDirectory: tamperedRoot }
      : { packageDirectory: tamperedRoot }),
  });
  assert.equal(tampered.code, 'package-pin-mismatch');
  assert.equal('actualHash' in tampered, false);
  await assert.rejects(
    replayLegacyGraph({
      ...input,
      ...candidate('import "htmlparser2/lib/WritableStream";\n' + typedSplit + after + ';\n'),
    }),
    /pinned HTML package entries/,
  );
  assert.equal(git('status', '--porcelain'), '');
  console.log(
    JSON.stringify(
      {
        sharedParserGitBlob: virtualStoreDirectory ? pin(html).gitBlobSha : null,
        matched,
        mismatch,
        illTyped,
        unreferencedPin,
        tampered,
      },
      null,
      2,
    ),
  );
} finally {
  await rm(checkout, { recursive: true, force: true });
}
