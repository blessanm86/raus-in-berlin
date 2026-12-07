import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LegacyGraphRequestSchema } from '../src/maintenance/isolation.js';
import { prepareLegacyReplay, replayLegacyGraph } from '../src/maintenance/legacy-replay.js';
import { canonical, digest } from '../src/maintenance/venue-data.js';

const root = 'apps/event-collector/src/venues/synthetic/';
const entry = root + 'adapter.ts';
const parser = root + 'parser.ts';
const shared = 'apps/event-collector/src/sources/shared.ts';
const types = root + 'programme.d.ts';
const page = 'https://fixture.invalid/programme';
const adapter = `import {parseBody} from './parser.js';
export async function collect(transport: {get(url: string): Promise<{body: string}>}) {
  return parseBody((await transport.get('${page}')).body);
}
`;
const originalParser = `import type {Programme} from './programme.js';
import {clean} from '../../sources/shared.js';
export const parseBody = (body: string): Programme => [clean(body)];
`;
const replacementParser = originalParser.replace('[clean(body)]', 'body.split("|").map(clean)');

let checkout: string;
function git(...args: string[]) {
  return execFileSync('git', args, {
    cwd: checkout,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}
function pin(path: string) {
  return { path, gitBlobSha: git('rev-parse', 'HEAD:' + path) };
}
function input(source = replacementParser) {
  const baseline = {
    schemaVersion: 1,
    providerDirectory: 'synthetic',
    providerId: 'provider:synthetic',
    sourceIds: ['source:synthetic'],
    registryHash: digest('fixed synthetic registry'),
    commit: git('rev-parse', 'HEAD'),
    tree: git('rev-parse', 'HEAD^{tree}'),
    targets: [pin(parser)],
    dependencies: [pin(entry), pin(shared)],
    typeDependencies: [pin(types)],
  };
  const artifactBytes = Buffer.from(
    JSON.stringify({
      schemaVersion: 1,
      format: 'legacy-typescript-replacement-v1',
      providerId: baseline.providerId,
      baselineHash: digest(canonical(baseline)),
      replacements: [{ path: parser, beforeGitBlobSha: pin(parser).gitBlobSha, source }],
    }),
  );
  return {
    checkout,
    entry,
    baseline,
    artifactBytes,
    approvedArtifactHash: digest(artifactBytes),
    fixture: {
      id: 'synthetic-two-events',
      responses: [{ url: page, status: 200, body: ' first | second ' }],
      expected: { requests: [page], outcome: ['first', 'second'] },
    },
  };
}

beforeEach(async () => {
  checkout = await mkdtemp(join(tmpdir(), 'legacy-replay-'));
  git('init', '--quiet', '--object-format=sha1');
  for (const [path, body] of [
    [entry, adapter],
    [parser, originalParser],
    [shared, 'export const clean = (text: string) => text.trim();\n'],
    [root + 'unused.ts', 'export const unused = true;\n'],
    [types, 'export type Programme = readonly string[];\n'],
  ] as const) {
    await mkdir(dirname(join(checkout, path)), { recursive: true });
    await writeFile(join(checkout, path), body);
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
    'synthetic replay baseline',
  );
});
afterEach(async () => {
  await rm(checkout, { recursive: true, force: true });
});

describe('legacy synthetic replay preparation', () => {
  it('stages only the transitive Git-pinned graph and omits host-side expected outputs', () => {
    const fixture = input();
    const plan = prepareLegacyReplay(fixture);
    expect(plan.request.modules.map((module) => module.path)).toEqual([
      'apps/event-collector/src/sources/shared.js',
      root + 'adapter.js',
      root + 'parser.js',
    ]);
    expect(
      plan.request.modules.find((module) => module.path === root + 'parser.js')?.code,
    ).toContain('body.split("|").map(clean)');
    expect(plan.compileCandidate.modules.map((module) => module.path)).toContain(types);
    expect(plan.compileBaseline.modules.map((module) => module.path)).toContain(types);
    expect(plan.request.modules.some((module) => module.path.includes('programme'))).toBe(false);
    expect(JSON.parse(plan.request.fixtures[0]!.body)).toEqual(fixture.fixture.responses);
    expect(JSON.stringify(plan.request)).not.toContain(plan.expectedHash);
    expect(plan.expectedHash).toBe(
      digest(canonical({ requests: [page], outcome: ['first', 'second'] })),
    );
    expect(git('status', '--porcelain')).toBe('');
  });

  it('uses committed dependencies even when the checkout contains a modified file', async () => {
    const file = input();
    const before = prepareLegacyReplay(file);
    await writeFile(join(checkout, shared), 'export const clean = () => "untrusted worktree";\n');
    expect(prepareLegacyReplay(file)).toEqual(before);
  });

  it.each([
    ["import {unused} from './unused.js';\n" + replacementParser, /changes the approved/],
    [
      replacementParser.replace("from '../../sources/shared.js'", "from 'node:fs'"),
      /only static relative/,
    ],
    [
      "import {decodeHTML} from 'entities/lib/decode.js';\n" + replacementParser,
      /changes the approved/,
    ],
    ["import {parseDocument} from 'htmlparser2';\n" + replacementParser, /changes the approved/],
    ["import {decodeHTML} from 'entities';\n" + replacementParser, /pinned HTML package entries/],
    [
      replacementParser + "\nexport async function dynamic() { return import('./unused.js'); }",
      /dynamic module loading/,
    ],
  ])('rejects changed or dynamically loaded import edges', (source, error) => {
    expect(() => prepareLegacyReplay(input(source))).toThrow(error);
  });

  it('checks for both missing and surplus pins independently of the replacement artifact', () => {
    for (const update of [
      (dependencies: ReturnType<typeof input>['baseline']['dependencies']) => dependencies.pop(),
      (dependencies: ReturnType<typeof input>['baseline']['dependencies']) =>
        dependencies.push(pin(root + 'unused.ts')),
    ]) {
      const file = input();
      update(file.baseline.dependencies);
      const artifact = JSON.parse(file.artifactBytes.toString());
      artifact.baselineHash = digest(canonical(file.baseline));
      file.artifactBytes = Buffer.from(JSON.stringify(artifact));
      file.approvedArtifactHash = digest(file.artifactBytes);
      expect(() => prepareLegacyReplay(file)).toThrow(/Unpinned or unsupported|exactly match/);
    }
  });

  it('rejects untrusted stage paths and code mismatches at the isolation boundary', () => {
    const request = prepareLegacyReplay(input()).request;
    const module = request.modules[0]!;
    expect(
      LegacyGraphRequestSchema.safeParse({
        ...request,
        modules: [{ ...module, path: '../escape.js' }],
      }).success,
    ).toBe(false);
    expect(
      LegacyGraphRequestSchema.safeParse({
        ...request,
        modules: [{ ...module, path: 'Node_Modules/entities/shadow.js' }],
      }).success,
    ).toBe(false);
    expect(
      LegacyGraphRequestSchema.safeParse({ ...request, packageSpecifier: 'entities' }).success,
    ).toBe(false);
    expect(
      LegacyGraphRequestSchema.safeParse({
        ...request,
        modules: [{ ...module, code: module.code + ' ' }],
      }).success,
    ).toBe(false);
  });

  it('counts pinned package bytes against the existing runtime graph cap', () => {
    const request = prepareLegacyReplay(input()).request;
    const code = ' '.repeat(31_000);
    const modules = ['first.js', 'second.js'].map((path) => ({ path, code, sha256: digest(code) }));
    expect(LegacyGraphRequestSchema.safeParse({ ...request, modules }).success).toBe(true);
    expect(
      LegacyGraphRequestSchema.safeParse({
        ...request,
        modules,
        packageSpecifier: 'entities/lib/decode.js',
      }).success,
    ).toBe(false);
  });

  it('keeps the source graph cap independent of the trusted HTML package allowance', () => {
    const request = prepareLegacyReplay(input()).request;
    const code = ' '.repeat(60_000);
    const modules = ['first.js', 'second.js', 'third.js'].map((path) => ({
      path,
      code,
      sha256: digest(code),
    }));
    expect(
      LegacyGraphRequestSchema.safeParse({
        ...request,
        modules: modules.slice(0, 2),
        packageSpecifier: 'htmlparser2',
      }).success,
    ).toBe(true);
    expect(
      LegacyGraphRequestSchema.safeParse({ ...request, modules, packageSpecifier: 'htmlparser2' })
        .success,
    ).toBe(false);
  });

  it('refuses replay without a verified pinned runtime', async () => {
    expect(
      await replayLegacyGraph({ ...input(), compilerDirectory: '/synthetic-compiler' }),
    ).toMatchObject({ outcome: 'unavailable', code: 'runtime-unconfigured' });
  });
});
