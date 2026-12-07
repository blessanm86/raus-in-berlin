import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  CollectionScopeSchema,
  InstantSchema,
  ProviderResultSchema,
  RunIdSchema,
} from '@raus-in-berlin/events';
import { SourceError, SourceTransport } from '../src/sources/transport.js';
import { privatclubAdapter } from '../src/venues/privatclub/adapter.js';

type SavedResponse = {
  requestedUrl: string;
  finalUrl: string;
  requestAccept: string;
  status: number;
  contentType: string;
  safePaginationHeaders: Record<string, string>;
  sha256: string;
  bytes: number;
  body: string;
};

const captureRoot = '/output/captures';

export async function parse(input: { body: string; hash: (value: string | Uint8Array) => string }) {
  const saved = JSON.parse(input.body);
  const runId = RunIdSchema.parse(saved.runId);
  const referenceTime = InstantSchema.parse(saved.referenceTime);
  const scope = CollectionScopeSchema.parse(saved.scope);
  const responses: SavedResponse[] = saved.responses;
  const requests: string[] = [];
  let failure: string | undefined;
  const transport = new SourceTransport({
    runId,
    captureRoot,
    allowedHosts: ['privatclub-berlin.de'],
    now: () => Date.parse(referenceTime),
    maxRequests: 3,
    maxBytes: 1024 * 1024,
    fetch: async (url, options) => {
      const response = responses[requests.length];
      requests.push(String(url));
      if (!response) {
        failure = 'missing-response';
        throw new SourceError('policy', 'Frozen source response missing');
      }
      if (
        String(url) !== response.requestedUrl ||
        response.requestedUrl !== response.finalUrl ||
        new Headers(options?.headers).get('accept') !== response.requestAccept ||
        options?.credentials !== 'omit' ||
        options?.redirect !== 'manual'
      ) {
        failure = 'request-mismatch';
        throw new SourceError('policy', 'Frozen source request mismatch');
      }
      const body = Buffer.from(response.body, 'base64');
      if (body.length !== response.bytes || input.hash(body) !== response.sha256) {
        failure = 'body-mismatch';
        throw new SourceError('policy', 'Frozen source bytes mismatch');
      }
      return new Response(body, {
        status: response.status,
        headers: {
          ...response.safePaginationHeaders,
          'content-type': response.contentType,
        },
      });
    },
  });
  const result = ProviderResultSchema.parse(
    await privatclubAdapter.collect(
      { runId, scope },
      {
        transport,
        clock: () => referenceTime,
        referenceTime,
      },
    ),
  );
  if (failure) return { rejected: failure };
  if (requests.length !== responses.length) return { rejected: 'unconsumed-response' };

  const captures = await readdir(join(captureRoot, 'sha256'));
  const captureHashes = await Promise.all(
    captures.sort().map(async (name) => {
      const hash = input.hash(await readFile(join(captureRoot, 'sha256', name)));
      if (hash !== name) throw new Error('Replay capture integrity mismatch');
      return hash;
    }),
  );
  const [sourceOutcome] = result.sources;
  if (result.sources.length !== 1 || !sourceOutcome) throw new Error('Expected one source outcome');
  return {
    requests,
    captureHashes,
    providerId: result.providerId,
    disposition: result.disposition,
    health: result.health,
    acceptedPartitions: result.acceptedPartitions.length,
    sourceOutcome,
  };
}
