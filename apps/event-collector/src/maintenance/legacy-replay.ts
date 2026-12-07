import { stripTypeScriptTypes } from 'node:module';
import { posix } from 'node:path';
import {
  CollectionScopeSchema,
  InstantSchema,
  ProviderResultSchema,
  RunIdSchema,
} from '@raus-in-berlin/events';
import { parse } from 'acorn';
import { z } from 'zod';
import {
  createParserIsolation,
  LegacyCompileRequestSchema,
  LegacyGraphRequestSchema,
  type IsolationConfig,
} from './isolation.js';
import {
  LEGACY_PACKAGE_SPECIFIERS,
  legacyPackageHash,
  type LegacyPackageLocations,
} from './legacy-package.js';
import { planLegacyReplacement, readLegacyBlob } from './legacy-replacement.js';
import { canonical, digest } from './venue-data.js';

type ReplacementInput = Parameters<typeof planLegacyReplacement>[0];
const entryPath = z
  .string()
  .max(256)
  .regex(/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*(?:\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)*\.ts$/);
const relativeImport = /^(?:\.\.?\/)+[a-zA-Z0-9_-][a-zA-Z0-9_./-]*\.js$/;
const stagedPath = (file: string) => file.slice(0, -3) + '.js';
const fixtureSchema = z.strictObject({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  responses: z
    .array(
      z.strictObject({
        url: z.url().refine((address) => {
          const url = new URL(address);
          return (
            url.protocol === 'https:' &&
            url.hostname.endsWith('.invalid') &&
            !url.username &&
            !url.password &&
            !url.port &&
            !url.hash
          );
        }),
        status: z.number().int().min(100).max(599),
        body: z.string().max(262_144),
        contentType: z.enum(['text/html', 'application/json']).optional(),
      }),
    )
    .min(1)
    .max(32),
  collection: z
    .strictObject({
      adapterExport: LegacyCompileRequestSchema.shape.adapterExport.unwrap(),
      runId: RunIdSchema,
      scope: CollectionScopeSchema,
      referenceTime: InstantSchema,
    })
    .optional(),
  expected: z.strictObject({ requests: z.array(z.string()).max(32), outcome: z.json() }),
});

function inspectRuntimeModule(source: string) {
  const code = stripTypeScriptTypes(source, { mode: 'strip' });
  const ast = parse(code, { ecmaVersion: 2023, sourceType: 'module' });
  const specifiers = new Set<string>();
  for (const statement of ast.body) {
    if (
      statement.type !== 'ImportDeclaration' &&
      statement.type !== 'ExportNamedDeclaration' &&
      statement.type !== 'ExportAllDeclaration'
    )
      continue;
    const specifier = statement.source?.value;
    if (typeof specifier === 'string') specifiers.add(specifier);
  }
  const pending: unknown[] = [ast];
  while (pending.length) {
    const value = pending.pop();
    if (typeof value !== 'object' || value === null) continue;
    const node = value as Record<string, unknown>;
    if (
      node.type === 'ImportExpression' ||
      node.type === 'MetaProperty' ||
      (node.type === 'Identifier' &&
        ['require', 'module', 'eval', 'Function'].includes(String(node.name)))
    ) {
      throw new Error('Legacy replay does not support dynamic module loading');
    }
    pending.push(...Object.values(node));
  }
  return { code, specifiers: [...specifiers].sort() };
}

export function assertLegacyRuntimeImportsUnchanged(before: string, after: string) {
  if (
    canonical(inspectRuntimeModule(before).specifiers) !==
    canonical(inspectRuntimeModule(after).specifiers)
  ) {
    throw new Error('Replacement changes the approved runtime import graph');
  }
}

function runtimeModule(path: string, source: string) {
  const { code, specifiers } = inspectRuntimeModule(source);
  const imports = new Set<string>();
  const packageImports = new Set<string>();
  for (const specifier of specifiers) {
    if (LEGACY_PACKAGE_SPECIFIERS.some((allowed) => allowed === specifier)) {
      packageImports.add(specifier);
    } else if (relativeImport.test(specifier)) {
      imports.add(posix.join(posix.dirname(path), specifier.slice(0, -3) + '.ts'));
    } else {
      throw new Error(
        'Legacy replay supports only static relative .js imports or the pinned HTML package entries',
      );
    }
  }
  return { code, imports: [...imports].sort(), packageImports: [...packageImports].sort() };
}

export function prepareLegacyReplay(input: ReplacementInput & { entry: string; fixture: unknown }) {
  const plan = planLegacyReplacement(input);
  const entry = entryPath.parse(input.entry);
  if (!entry.startsWith(`apps/event-collector/src/venues/${plan.baseline.providerDirectory}/`)) {
    throw new Error('Legacy replay entry must belong to the approved provider');
  }
  const pins = new Map(
    [...plan.baseline.targets, ...plan.baseline.dependencies].map((file) => [
      file.path,
      file.gitBlobSha,
    ]),
  );
  const replacements = new Map(plan.replacements.map((file) => [file.path, file.source]));
  const visited = new Set<string>();
  const modules = [];
  const originals = [];
  const pending = [entry];
  const packageImports = new Set<string>();
  while (pending.length) {
    const path = pending.pop()!;
    if (visited.has(path)) continue;
    const pin = pins.get(path);
    if (!pin || !path.endsWith('.ts') || path.endsWith('.d.ts')) {
      throw new Error(`Unpinned or unsupported runtime dependency: ${path}`);
    }
    visited.add(path);
    const original = readLegacyBlob(input.checkout, pin);
    originals.push({ path, code: original, sha256: digest(original) });
    const before = runtimeModule(path, original);
    const after = replacements.has(path) ? runtimeModule(path, replacements.get(path)!) : before;
    if (
      canonical(before.packageImports) !== canonical(after.packageImports) ||
      canonical(before.imports) !== canonical(after.imports)
    ) {
      throw new Error(`Replacement changes the approved runtime import graph: ${path}`);
    }
    for (const specifier of before.packageImports) packageImports.add(specifier);
    pending.push(...before.imports);
    modules.push({ path: stagedPath(path), code: after.code, sha256: digest(after.code) });
  }
  if (visited.size !== pins.size)
    throw new Error('Pinned files must exactly match the reachable legacy runtime graph');
  modules.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  for (const file of plan.baseline.typeDependencies ?? []) {
    const code = readLegacyBlob(input.checkout, file.gitBlobSha);
    originals.push({ path: file.path, code, sha256: digest(code) });
  }
  originals.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const fixture = fixtureSchema.parse(input.fixture);
  const collection = fixture.collection;
  const packageSpecifier = [...LEGACY_PACKAGE_SPECIFIERS]
    .reverse()
    .find((specifier) => packageImports.has(specifier));
  const compileOptions = {
    entry,
    packageSpecifier,
    adapterExport: collection?.adapterExport,
    includeDecodeDeclarations: packageImports.has('entities/lib/decode.js'),
  };
  const compileBaseline = LegacyCompileRequestSchema.parse({
    ...compileOptions,
    modules: originals,
  });
  const compileCandidate = LegacyCompileRequestSchema.parse({
    ...compileOptions,
    modules: originals.map((file) => {
      const code = replacements.get(file.path);
      return code === undefined ? file : { path: file.path, code, sha256: digest(code) };
    }),
  });

  if (collection) {
    const outcome = ProviderResultSchema.parse(fixture.expected.outcome);
    if (
      outcome.providerId !== plan.baseline.providerId ||
      outcome.runId !== collection.runId ||
      canonical(outcome.requestedScope) !== canonical(collection.scope)
    ) {
      throw new Error(
        'Expected provider result must match the replay provider, run and requested scope',
      );
    }
  }
  const exportClause = collection ? `${collection.adapterExport} as adapter` : 'collect';
  const code = `import { ${exportClause} } from ${JSON.stringify('./modules/' + stagedPath(entry))};
export async function parse(input) {
  ${
    collection
      ? 'const {responses, request, referenceTime, providerId} = JSON.parse(input.body);'
      : 'const responses = JSON.parse(input.body);'
  }
  const requests = [];
  let unexpectedRequest = false;
  const transport = Object.freeze({ async get(url) {
    const response = responses[requests.length];
    requests.push(url);
    if (!response || url !== response.url) {
      unexpectedRequest = true;
      throw new Error('unexpected frozen request');
    }
    ${collection ? 'return { ...response, body: Buffer.from(response.body, "utf8") };' : 'return { ...response };'}
  }});
  ${
    collection
      ? `if (adapter.definition.id !== providerId) throw new Error('unexpected provider definition');
  const outcome = await adapter.collect(request, Object.freeze({transport, clock: () => referenceTime, referenceTime}));`
      : 'const outcome = await collect(transport);'
  }
  if (unexpectedRequest || requests.length !== responses.length) throw new Error('unused frozen response');
  return { requests, outcome };
}
`;
  const body = JSON.stringify(
    collection
      ? {
          responses: fixture.responses.map((response) => ({
            ...response,
            contentType: response.contentType ?? null,
            attempts: 1,
            capture: {
              sha256: digest(response.body),
              bodyPath: '/fixture/body',
              provenancePath: '/fixture/provenance',
            },
          })),
          request: { runId: collection.runId, scope: collection.scope },
          referenceTime: collection.referenceTime,
          providerId: plan.baseline.providerId,
        }
      : fixture.responses,
  );
  const request = LegacyGraphRequestSchema.parse({
    schemaVersion: 1,
    artifact: { language: 'javascript-module', code, sha256: digest(code) },
    fixtures: [{ id: fixture.id, body, sha256: digest(body) }],
    modules,
    packageSpecifier,
  });
  return {
    request,
    compileBaseline,
    compileCandidate,
    expectedHash: digest(canonical(fixture.expected)),
    artifactHash: plan.artifactHash,
    graphHash: digest(canonical(modules)),
    ...(packageSpecifier ? { packageHash: legacyPackageHash(packageSpecifier) } : {}),
  };
}

/** Synthetic replay only. The trusted host holds expectations outside the runtime mount. */
export async function replayLegacyGraph(
  input: Parameters<typeof prepareLegacyReplay>[0] &
    LegacyPackageLocations & {
      compilerDirectory: string;
      isolation?: IsolationConfig;
      signal?: AbortSignal;
    },
) {
  const prepared = prepareLegacyReplay(input);
  const runtime = createParserIsolation(input.isolation);
  const proof = await runtime.verify(input.signal);
  const hashes = {
    artifactHash: prepared.artifactHash,
    graphHash: prepared.graphHash,
    expectedHash: prepared.expectedHash,
    harnessHash: prepared.request.artifact.sha256,
    fixtureHash: prepared.request.fixtures[0]!.sha256,
    ...(prepared.packageHash ? { packageHash: prepared.packageHash } : {}),
  };
  if (!proof.verified) return { ...hashes, outcome: 'unavailable' as const, code: proof.code };
  const baseline = await runtime.compileLegacyGraph(
    prepared.compileBaseline,
    input.compilerDirectory,
    input.signal,
    input,
  );
  if (baseline.status !== 'passed')
    return { ...hashes, outcome: baseline.status, code: baseline.code, baseline };
  const candidate = await runtime.compileLegacyGraph(
    prepared.compileCandidate,
    input.compilerDirectory,
    input.signal,
    input,
  );
  if (candidate.status !== 'passed')
    return { ...hashes, outcome: candidate.status, code: candidate.code, baseline, candidate };
  if (baseline.resolvedFilesHash !== candidate.resolvedFilesHash) {
    return {
      ...hashes,
      outcome: 'rejected' as const,
      code: 'compiler-closure-drift',
      baseline,
      candidate,
    };
  }
  const actual = await runtime.executeLegacyGraphDigest(prepared.request, input.signal, input);
  if (actual.status !== 'accepted') return { ...hashes, outcome: actual.status, code: actual.code };
  const actualHash = actual.value.results[0]!.value.sha256;
  return {
    ...hashes,
    actualHash,
    baseline,
    candidate,
    outcome: actualHash === prepared.expectedHash ? ('passed' as const) : ('rejected' as const),
    code:
      actualHash === prepared.expectedHash
        ? 'synthetic-replay-matched'
        : 'synthetic-replay-mismatch',
  };
}
