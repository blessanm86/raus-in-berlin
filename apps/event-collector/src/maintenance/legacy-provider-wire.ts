import type { Readable, Writable } from 'node:stream';
import type { CollectionScope, RunId, SourceOutcome } from '@raus-in-berlin/events';
import type { SourceError, SourceRepresentation, SourceResult } from '../sources/transport.js';

export const LEGACY_FRAME_BYTES = 8 * 1024 * 1024;
export const LEGACY_BODY_BYTES = 5_000_000;
export const LEGACY_TOTAL_BODY_BYTES = 64 * 1024 * 1024;
export const LEGACY_GET_LIMIT = 128;

export type StartFrame = {
  type: 'start';
  version: 1;
  runId: RunId;
  scope: CollectionScope;
  referenceTime: string;
  previous?: SourceOutcome;
  previousSources?: SourceOutcome[];
};
export type GetFrame = {
  type: 'get';
  id: number;
  sourceId: string;
  url: string;
  representation?: SourceRepresentation;
};
export type ReplyFrame = { type: 'reply'; id: number; remaining: number } & (
  | { response: Omit<SourceResult, 'body' | 'capture'> & { body: string; hash: string } }
  | { error: { code: SourceError['code']; status?: number; hash?: string } }
);

export class LegacyBrokerError extends Error {
  constructor(
    readonly code:
      | 'protocol'
      | 'frame-cap'
      | 'body-cap'
      | 'request-cap'
      | 'cancelled'
      | 'wall-time-cap'
      | 'compute-time-cap'
      | 'worker-exit'
      | 'unsupported-scope'
      | 'invalid-outcome'
      | 'host-transport'
      | 'isolation-unavailable'
      | 'cleanup-unconfirmed',
  ) {
    super(`legacy-provider-${code}`);
  }
}

/** One frame per exchange. Bytes outside an expected turn invalidate the entire run. */
export function legacyChannel(
  input: Readable,
  output: Writable,
  onFailure?: (error: LegacyBrokerError) => void,
) {
  let failure: LegacyBrokerError | undefined;
  let pending: { resolve: (value: unknown) => void; reject: (error: Error) => void } | undefined;
  let bytes = 0;
  const chunks: Buffer[] = [];
  const fail = (code: LegacyBrokerError['code']) => {
    if (failure) return failure;
    failure = new LegacyBrokerError(code);
    pending?.reject(failure);
    pending = undefined;
    onFailure?.(failure);
    return failure;
  };
  input.on('data', (chunk: Buffer) => {
    if (failure) return;
    const end = chunk.indexOf(10);
    if (!pending || (end !== -1 && end !== chunk.length - 1)) return fail('protocol');
    bytes += chunk.length;
    if (bytes > LEGACY_FRAME_BYTES) return fail('frame-cap');
    chunks.push(chunk);
    if (end === -1) return;
    try {
      const value: unknown = JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes - 1)),
      );
      const { resolve } = pending;
      pending = undefined;
      chunks.length = bytes = 0;
      resolve(value);
    } catch {
      fail('protocol');
    }
  });
  input.on('end', () => {
    if (pending) fail('worker-exit');
  });
  input.on('error', () => fail('worker-exit'));
  output.on('error', () => fail('worker-exit'));
  return {
    fail,
    check() {
      if (failure) throw failure;
    },
    receive(send?: unknown): Promise<unknown> {
      if (failure || pending) return Promise.reject(failure ?? fail('protocol'));
      return new Promise((resolve, reject) => {
        pending = { resolve, reject };
        if (send !== undefined) {
          try {
            const line = JSON.stringify(send) + '\n';
            if (Buffer.byteLength(line) > LEGACY_FRAME_BYTES) fail('frame-cap');
            else output.write(line);
          } catch {
            fail('protocol');
          }
        }
      });
    },
    async finish(send: unknown) {
      const line = JSON.stringify(send) + '\n';
      if (Buffer.byteLength(line) > LEGACY_FRAME_BYTES) throw fail('frame-cap');
      await new Promise<void>((resolve, reject) =>
        output.write(line, (error) => (error ? reject(error) : resolve())),
      );
    },
  };
}
