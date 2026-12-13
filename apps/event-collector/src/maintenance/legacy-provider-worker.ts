import { readFileSync } from 'node:fs';
import type { ProviderAdapter } from '@raus-in-berlin/events';
import type { ProviderRuntime } from '../collector/collect.js';
import { SourceError } from '../sources/transport.js';
import {
  legacyChannel,
  type GetFrame,
  type ReplyFrame,
  type StartFrame,
} from './legacy-provider-wire.js';

/** Bundled with exactly one adapter. This module is never started in the host process. */
export async function runLegacyProviderWorker(adapter: ProviderAdapter<ProviderRuntime>) {
  const channel = legacyChannel(process.stdin, process.stdout);
  const start = (await channel.receive()) as StartFrame;
  if (start.type !== 'start' || start.version !== 1) throw channel.fail('protocol');
  let id = 0;
  const capture = (sha256: string) => ({ sha256, bodyPath: '', provenancePath: '' });
  const value = await adapter.collect(
    { runId: start.runId, scope: start.scope },
    {
      clock: () => start.referenceTime,
      referenceTime: start.referenceTime,
      ...(start.previous && { previous: start.previous }),
      ...((start.previous || start.previousSources) && {
        previousSources: new Map(
          (start.previousSources ?? [start.previous!]).map((source) => [source.sourceId, source]),
        ),
      }),
      transport: {
        async get(url, signal, budget, representation) {
          signal?.throwIfAborted();
          if (!budget?.sourceId) throw channel.fail('protocol');
          const request: GetFrame = {
            type: 'get',
            id: ++id,
            sourceId: budget.sourceId,
            url,
            ...(representation && { representation }),
          };
          const reply = (await channel.receive(request)) as ReplyFrame;
          if (reply.type !== 'reply' || reply.id !== request.id) throw channel.fail('protocol');
          budget.remainingRequests = reply.remaining;
          if ('error' in reply) {
            const { code, status, hash } = reply.error;
            throw new SourceError(
              code,
              `Host transport ${code}`,
              status,
              hash ? capture(hash) : undefined,
            );
          }
          const { body, hash, ...response } = reply.response;
          return { ...response, body: Buffer.from(body, 'base64'), capture: capture(hash) };
        },
      },
    },
  );
  const peak = Number(readFileSync('/sys/fs/cgroup/memory.peak', 'utf8'));
  const close = (await channel.receive({ type: 'result', sources: value.sources, peak })) as {
    type: string;
  };
  if (close.type !== 'close') throw channel.fail('protocol');
  await channel.finish({ type: 'closed' });
  process.stdin.pause();
}
