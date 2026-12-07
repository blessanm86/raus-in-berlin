import { execFileSync } from 'node:child_process';
import { ProviderIdSchema, SourceIdSchema } from '@raus-in-berlin/events';
import { z } from 'zod';
import { venueHash } from './venue-contract.js';
import { canonical, digest, gitBlobSha } from './venue-data.js';

const LEGACY_ROOT = 'apps/event-collector/src/venues/';
const MAX_FILE_BYTES = 49_152;
const MAX_ARTIFACT_BYTES = 131_072;
const objectId = z.string().regex(/^[a-f0-9]{40}$/);
const repoPath = z
  .string()
  .max(256)
  .regex(/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*(?:\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)*$/);
const sourceIds = z.array(SourceIdSchema).min(1).max(8);
const binding = z.strictObject({ path: repoPath, gitBlobSha: objectId });

export const LegacyReplacementBaselineSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    providerId: ProviderIdSchema,
    sourceIds,
    providerDirectory: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
    registryHash: venueHash,
    commit: objectId,
    tree: objectId,
    targets: z.array(binding).min(1).max(16),
    dependencies: z.array(binding).min(1).max(128),
    typeDependencies: z.array(binding).max(64).optional(),
  })
  .superRefine((baseline, context) => {
    const paths = [
      ...baseline.targets,
      ...baseline.dependencies,
      ...(baseline.typeDependencies ?? []),
    ].map((file) => file.path);
    if (
      new Set(paths).size !== paths.length ||
      new Set(baseline.sourceIds).size !== baseline.sourceIds.length
    ) {
      context.addIssue({ code: 'custom', message: 'Duplicate baseline path or source' });
    }
    const owner = LEGACY_ROOT + baseline.providerDirectory + '/';
    if (
      baseline.targets.some(
        (file) =>
          !file.path.startsWith(owner) || !file.path.endsWith('.ts') || file.path.endsWith('.d.ts'),
      )
    ) {
      context.addIssue({
        code: 'custom',
        message: 'Replacement targets must be provider-owned TypeScript files',
      });
    }
  });

export const LegacyReplacementArtifactSchema = z.strictObject({
  schemaVersion: z.literal(1),
  format: z.literal('legacy-typescript-replacement-v1'),
  providerId: ProviderIdSchema,
  baselineHash: venueHash,
  replacements: z
    .array(
      z.strictObject({
        path: repoPath,
        beforeGitBlobSha: objectId,
        source: z.string().min(1).max(MAX_FILE_BYTES),
      }),
    )
    .min(1)
    .max(16),
});

function readGit(checkout: string, ...args: string[]): string {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
  );
  return execFileSync('git', args, {
    cwd: checkout,
    env: { ...env, GIT_NO_REPLACE_OBJECTS: '1' },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 65_536,
    timeout: 5_000,
  });
}

export function readLegacyBlob(checkout: string, blobId: string): string {
  const pinned = objectId.parse(blobId);
  const source = readGit(checkout, 'cat-file', 'blob', pinned);
  if (gitBlobSha(source) !== pinned) throw new Error('Legacy source is not exact UTF-8 text');
  return source;
}

export function verifyLegacyGitBaseline(
  checkout: string,
  baseline: z.infer<typeof LegacyReplacementBaselineSchema>,
) {
  if (
    readGit(checkout, 'rev-parse', 'HEAD').trim() !== baseline.commit ||
    readGit(checkout, 'rev-parse', 'HEAD^{tree}').trim() !== baseline.tree
  ) {
    throw new Error('Checkout differs from the exact legacy replacement baseline');
  }
  const files = [
    ...baseline.targets,
    ...baseline.dependencies,
    ...(baseline.typeDependencies ?? []),
  ];
  const entries = new Set(
    readGit(
      checkout,
      '--literal-pathspecs',
      'ls-tree',
      '-z',
      '--full-tree',
      baseline.commit,
      '--',
      ...files.map((file) => file.path),
    )
      .split('\0')
      .filter(Boolean),
  );
  if (
    entries.size !== files.length ||
    files.some((file) => !entries.has(`100644 blob ${file.gitBlobSha}\t${file.path}`))
  ) {
    throw new Error('Legacy target or pinned dependency differs from its regular Git blob');
  }
}

/**
 * Verify the exact response bytes against an independently supplied digest and Git baseline.
 * The caller supplies trusted ownership and dependency bindings. This checks those bindings,
 * and leaves dependency closure, authorship, replay and installation to separate gates.
 */
export function planLegacyReplacement(input: {
  checkout: string;
  baseline: unknown;
  artifactBytes: Uint8Array;
  approvedArtifactHash: string;
}) {
  const baseline = LegacyReplacementBaselineSchema.parse(input.baseline);
  if (
    input.artifactBytes.byteLength > MAX_ARTIFACT_BYTES ||
    digest(input.artifactBytes) !== venueHash.parse(input.approvedArtifactHash)
  ) {
    throw new Error('Legacy artifact exceeds its bound or differs from the approved bytes');
  }
  const artifact = LegacyReplacementArtifactSchema.parse(
    JSON.parse(
      new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(input.artifactBytes),
    ),
  );
  const baselineHash = digest(canonical(baseline));
  if (artifact.providerId !== baseline.providerId || artifact.baselineHash !== baselineHash) {
    throw new Error('Legacy artifact provider or baseline mismatch');
  }
  const targets = new Map(baseline.targets.map((file) => [file.path, file.gitBlobSha]));
  const replacements = artifact.replacements.map((file) => {
    if (targets.get(file.path) !== file.beforeGitBlobSha) {
      throw new Error('Replacement path is duplicate, unowned, or differs from its baseline blob');
    }
    targets.delete(file.path);
    const encoded = Buffer.from(file.source);
    if (encoded.byteLength > MAX_FILE_BYTES || encoded.toString('utf8') !== file.source) {
      throw new Error('Replacement source exceeds its byte bound or contains invalid Unicode');
    }
    const afterGitBlobSha = gitBlobSha(file.source);
    if (afterGitBlobSha === file.beforeGitBlobSha) {
      throw new Error('Replacement bytes match the existing file');
    }
    return { ...file, afterGitBlobSha, sourceHash: digest(file.source) };
  });

  verifyLegacyGitBaseline(input.checkout, baseline);
  return {
    kind: 'legacy-replacement-preflight' as const,
    productionEligible: false as const,
    baseline,
    baselineHash,
    artifactHash: input.approvedArtifactHash,
    replacements,
  };
}
