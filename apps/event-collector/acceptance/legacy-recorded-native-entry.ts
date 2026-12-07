import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ProviderResultSchema, type CollectionScope, type RunId } from '@raus-in-berlin/events';
import type { SourceRuntimePolicy } from '../src/sources/runtime-policy.js';
import { SourceError, SourceTransport } from '../src/sources/transport.js';
import { privatclubAdapter } from '../src/venues/privatclub/adapter.js';

const captureRoot = '/output/captures';
type Continuation = {
  url: string;
  method: 'GET';
  accept: 'text/html';
  credentials: 'omit';
  redirect: 'manual';
};
type FailedPrefixObservation = {
  kind: 'native-failed-prefix';
  runId: string;
  served: { bodyHash: string; sidecarHash: string }[];
  continuation: Continuation;
  pageOne: { count: number; observationsHash: string };
};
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
  mode?: 'failed-prefix';
  responses: [SavedResponse, ...SavedResponse[]];
};

export async function parse(input: { body: string; hash: (bytes: Uint8Array) => string }) {
  return replayNative(input, captureRoot);
}

const canonical = (value: unknown): string => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  return (
    '{' +
    Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => JSON.stringify(key) + ':' + canonical(item))
      .join(',') +
    '}'
  );
};

export async function replayNative(
  input: { body: string; hash: (bytes: Uint8Array) => string },
  captureRoot: string,
) {
  const saved = JSON.parse(input.body) as SavedReplay;
  const { runId, scope, referenceTime, sourceStartedAt, sourceFinishedAt, responses, mode } = saved;
  const prefix = mode === 'failed-prefix';
  if (prefix && responses.length !== 1)
    throw new Error('Expected exactly one saved prefix response');
  const { sourceRuntime } = responses[0].sidecar;
  let cursor = 0;
  let calls = 0;
  let retained = 0;
  let continuation: Continuation | undefined;
  let now = sourceStartedAt;
  let mismatch = false;
  const transport = new SourceTransport({
    runId,
    captureRoot,
    allowedHosts: ['privatclub-berlin.de'],
    ...sourceRuntime,
    maxBytes: 1024 * 1024,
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
      if (
        prefix &&
        cursor === 1 &&
        calls === 2 &&
        retained === 1 &&
        !continuation &&
        accept === 'text/html' &&
        requestUrl !== responses[0].sidecar.requestedUrl
      ) {
        continuation = {
          url: requestUrl,
          method: 'GET',
          accept,
          credentials: 'omit',
          redirect: 'manual',
        };
        // Stop after observing the actual native request, before constructing any response or capture.
        throw new SourceError('policy', 'End of saved native prefix');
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
  let completed = false;
  const result = ProviderResultSchema.parse(
    await privatclubAdapter.collect(
      { runId, scope },
      {
        referenceTime,
        previousSources: new Map(),
        clock: () => (completed ? sourceFinishedAt : sourceStartedAt),
        transport: {
          async get(...args) {
            calls++;
            const response = await transport.get(...args);
            completed = cursor === responses.length;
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
    mismatch ||
    cursor !== responses.length ||
    retained !== responses.length ||
    calls !== responses.length + Number(prefix)
  ) {
    throw new Error('Replay did not consume the exact native graph');
  }
  const sidecars = await readdir(join(captureRoot, 'runs', runId.slice(4)));
  const bodies = await readdir(join(captureRoot, 'sha256'));
  if (sidecars.length !== responses.length || bodies.length !== responses.length)
    throw new Error('Replay retained a different native graph');
  if (prefix) {
    const first = responses[0].sidecar;
    const [source] = result.sources;
    const partition = source?.partitions[0];
    const codes = new Set(source?.diagnostics.map((item) => item.code));
    const allowed = new Set([
      'failed',
      'transport-policy',
      'scope-unproven',
      'required-room-missing',
      'unexplained-empty',
      'programme-page-closure-incomplete',
      'optional-signed-ticket-link-omitted',
    ]);
    if (
      !continuation ||
      result.disposition !== 'quarantined' ||
      result.acceptedPartitions.length ||
      result.providerId !== 'provider:privatclub' ||
      result.runId !== runId ||
      result.sources.length !== 1 ||
      result.startedAt !== sourceStartedAt ||
      result.finishedAt !== saved.providerFinishedAt ||
      canonical(result.requestedScope) !== canonical(scope) ||
      result.reasons.some(
        (item) => !['source-not-accepted', 'required-room-missing'].includes(item.code),
      ) ||
      !source ||
      source.sourceId !== 'source:privatclub-programme' ||
      source.adapterVersion !== 'privatclub-programme-v1' ||
      source.runId !== runId ||
      source.requestCount !== 2 ||
      source.status !== 'partial' ||
      source.startedAt !== sourceStartedAt ||
      source.finishedAt !== sourceFinishedAt ||
      canonical(source.requestedScope) !== canonical(scope) ||
      source.scopeComplete ||
      source.scopeEvidence.length ||
      source.partitions.length !== 1 ||
      !partition ||
      partition.complete ||
      partition.termination !== 'failed' ||
      partition.terminationEvidence.length ||
      canonical(partition.scope) !== canonical(scope) ||
      partition.emptyEvidence.length ||
      partition.visitedUrls.length !== 1 ||
      partition.visitedUrls[0] !== first.requestedUrl ||
      partition.recordCount !== source.observations.length ||
      !source.observations.length ||
      source.observations.length > 100 ||
      !['failed', 'transport-policy', 'programme-page-closure-incomplete'].every((code) =>
        codes.has(code),
      ) ||
      [...codes].some((code) => !allowed.has(code)) ||
      source.diagnostics.some((item) => item.evidence.length) ||
      source.observations.some(
        (item) =>
          item.evidence.length === 0 ||
          item.evidence.some(
            (ref) =>
              ref.runId !== runId ||
              ref.sourceId !== source.sourceId ||
              ref.url !== first.requestedUrl ||
              ref.captureHash !== first.sha256,
          ),
      )
    ) {
      throw new Error(
        'Saved prefix did not yield quarantined page-one semantics at the no-response boundary',
      );
    }
    const observation: FailedPrefixObservation = {
      kind: 'native-failed-prefix',
      runId,
      continuation,
      served: [{ bodyHash: first.sha256, sidecarHash: responses[0].sidecarHash }],
      pageOne: {
        count: source.observations.length,
        observationsHash: input.hash(Buffer.from(canonical(source.observations))),
      },
    };
    return observation;
  }
  return result;
}
