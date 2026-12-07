import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  CollectionScopeSchema,
  InstantSchema,
  ProviderResultSchema,
  RunIdSchema,
  type CollectionScope,
} from '@raus-in-berlin/events';
import { SourceTransport } from '../src/sources/transport.js';
import { gretchenAdapter } from '../src/venues/gretchen/adapter.js';

type SavedResponse = {
  url: string;
  body: string;
  referenceTime?: string;
  scope?: CollectionScope;
  includeFacts?: boolean;
};
const runId = RunIdSchema.parse('run:legacy-baseline');
const defaultReferenceTime = '2026-11-19T04:37:19.000Z';
const defaultScope: CollectionScope = { kind: 'date-bounded', from: '2026-11-19', to: null };
const captureRoot = '/output/captures';

export async function parse(input: { body: string }) {
  const saved: SavedResponse = JSON.parse(input.body);
  const referenceTime = InstantSchema.parse(saved.referenceTime ?? defaultReferenceTime);
  const scope = CollectionScopeSchema.parse(saved.scope ?? defaultScope);
  const requests: {
    url: string;
    accept: string | null;
    credentials: string | undefined;
    redirect: string | undefined;
  }[] = [];
  let unexpected = false;
  const transport = new SourceTransport({
    runId,
    captureRoot,
    allowedHosts: [new URL(saved.url).hostname],
    now: () => Date.parse(referenceTime),
    maxRequests: 1,
    maxBytes: 256 * 1024,
    fetch: async (url, options) => {
      const accept = new Headers(options?.headers).get('accept');
      requests.push({
        url: String(url),
        accept,
        credentials: options?.credentials,
        redirect: options?.redirect,
      });
      if (String(url) !== saved.url || requests.length !== 1 || accept !== 'text/html') {
        unexpected = true;
        throw new Error('Frozen source request mismatch');
      }
      return new Response(saved.body, { headers: { 'content-type': 'text/html' } });
    },
  });
  const result = ProviderResultSchema.parse(
    await gretchenAdapter.collect(
      { runId, scope },
      {
        transport,
        clock: () => referenceTime,
        referenceTime,
      },
    ),
  );
  if (unexpected || requests.length !== 1)
    throw new Error('Frozen source request was not consumed exactly once');

  const [source] = result.sources;
  if (result.sources.length !== 1 || !source)
    throw new Error('Expected exactly one source outcome');
  const [captureName, ...extraCaptures] = await readdir(join(captureRoot, 'sha256'));
  if (!captureName || extraCaptures.length) throw new Error('Expected exactly one capture');
  const captureBody = await readFile(join(captureRoot, 'sha256', captureName));
  const evidenceHashes = source.scopeEvidence.map((evidence) => evidence.captureHash);
  return {
    requests,
    providerId: result.providerId,
    disposition: result.disposition,
    health: result.health,
    scopeComplete: source.scopeComplete,
    sourceStatus: source.status,
    requestCount: source.requestCount,
    acceptedPartitions: result.acceptedPartitions.length,
    partitionComplete: source.partitions.map((partition) => partition.complete),
    ids: source.observations.map((observation) => observation.identity.nativePerformanceId),
    diagnostics: source.diagnostics.map((diagnostic) => diagnostic.code),
    ...(saved.includeFacts
      ? {
          observationFacts: source.observations.map((o) => ({
            identity: o.identity,
            facts: o.facts,
          })),
        }
      : {}),
    captureHash: createHash('sha256').update(captureBody).digest('hex'),
    evidenceHashes,
  };
}
