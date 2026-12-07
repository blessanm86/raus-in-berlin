import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ProviderResultSchema, type CollectionScope, type RunId } from '@raus-in-berlin/events';
import type { SourceRuntimePolicy } from '../src/sources/runtime-policy.js';
import { SourceError, SourceTransport } from '../src/sources/transport.js';
// The host stages a single profile-owned adapter import in the archived snapshot.
import {
  adapter,
  host,
  maxRequests,
  responseBytes,
  sourceFunction,
} from './native-control-adapter.js';

const captureRoot = '/output/captures';
type SavedResponse = {
  sidecar: {
    requestedUrl: string;
    requestAccept: string;
    status: number;
    contentType: string;
    safePaginationHeaders: Record<string, string>;
    capturedAt: string;
    sourceRuntime: SourceRuntimePolicy;
    sha256: string;
    bytes: number;
  };
  sidecarHash: string;
  body: string;
};
type SavedReplay = {
  runId: RunId;
  scope: CollectionScope;
  referenceTime: string;
  sourceStartedAt: string;
  sourceFinishedAt: string;
  providerFinishedAt: string;
  responses: [SavedResponse, ...SavedResponse[]];
};

export async function parse(input: { body: string; hash: (bytes: Uint8Array) => string }) {
  return replayNative(input, captureRoot);
}

export async function replayNative(
  input: { body: string; hash: (bytes: Uint8Array) => string },
  captureRoot: string,
) {
  const saved = JSON.parse(input.body) as SavedReplay;
  const {
    runId,
    scope,
    referenceTime,
    sourceStartedAt,
    sourceFinishedAt,
    responses,
    providerFinishedAt,
  } = saved;
  if (responses.length < 1 || responses.length > maxRequests)
    throw new Error('Native control request bound exceeded');
  const { sourceRuntime } = responses[0].sidecar;
  let cursor = 0;
  let calls = 0;
  let retained = 0;
  let now = sourceStartedAt;
  let mismatch = false;
  const transport = new SourceTransport({
    runId,
    captureRoot,
    allowedHosts: [host],
    ...sourceRuntime,
    maxBytes: responseBytes,
    now: () => Date.parse(now),
    async fetch(url, options) {
      const requestUrl = String(url);
      const accept = new Headers(options?.headers).get('accept');
      if (
        options?.credentials !== 'omit' ||
        options?.redirect !== 'manual' ||
        (options?.method ?? 'GET') !== 'GET'
      ) {
        mismatch = true;
        throw new SourceError('policy', 'Recorded native request mismatch');
      }
      const next = responses[cursor++];
      if (
        !next ||
        requestUrl !== next.sidecar.requestedUrl ||
        accept !== next.sidecar.requestAccept
      ) {
        mismatch = true;
        throw new SourceError('policy', 'Recorded native request mismatch');
      }
      const { sidecar } = next;
      const body = Buffer.from(next.body, 'base64');
      if (body.length !== sidecar.bytes || input.hash(body) !== sidecar.sha256) {
        mismatch = true;
        throw new SourceError('policy', 'Recorded native body mismatch');
      }
      now = sidecar.capturedAt;
      return new Response(body, {
        status: sidecar.status,
        headers: {
          ...sidecar.safePaginationHeaders,
          'content-type': sidecar.contentType,
        },
      });
    },
  });
  let sourceClockCalls = 0;
  let providerClockCalls = 0;
  const result = ProviderResultSchema.parse(
    await adapter.collect(
      { runId, scope },
      {
        referenceTime,
        previousSources: new Map(),
        clock() {
          // The pinned bundle keeps adapter function names. Crawler budget callbacks
          // stay on the source-start clock, including after the final recorded GET.
          const caller = new Error().stack?.split('\n')[2]?.trim();
          if (caller?.startsWith('at ' + sourceFunction + ' (')) {
            return ++sourceClockCalls === 1 ? sourceStartedAt : sourceFinishedAt;
          }
          // Provider gating reads its finish clock after the source has returned.
          if (sourceClockCalls === 2) {
            providerClockCalls++;
            return providerFinishedAt;
          }
          return sourceStartedAt;
        },
        transport: {
          async get(...args) {
            calls++;
            const response = await transport.get(...args);
            const original = responses[cursor - 1];
            if (
              !original ||
              input.hash(await readFile(response.capture.provenancePath)) !==
                original.sidecarHash ||
              input.hash(await readFile(response.capture.bodyPath)) !== original.sidecar.sha256
            )
              mismatch = true;
            retained++;
            return response;
          },
        },
      },
    ),
  );
  if (
    sourceClockCalls !== 2 ||
    providerClockCalls !== 1 ||
    mismatch ||
    cursor !== responses.length ||
    retained !== responses.length ||
    calls !== responses.length
  ) {
    throw new Error('Replay did not consume the exact native graph');
  }
  const sidecars = await readdir(join(captureRoot, 'runs', runId.slice(4)));
  const bodies = await readdir(join(captureRoot, 'sha256'));
  if (sidecars.length !== responses.length || bodies.length !== responses.length)
    throw new Error('Replay retained a different native graph');
  return result;
}
