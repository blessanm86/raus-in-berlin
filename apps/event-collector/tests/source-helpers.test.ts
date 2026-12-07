import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { SourceOutcomeSchema, type SourceOutcome } from '@raus-in-berlin/events';
import { bindSourceTransport } from '../src/sources/bind-transport.js';
import { markSourceIncomplete } from '../src/sources/incomplete.js';
import type {
  SourceBudget,
  SourceRepresentation,
  SourceResult,
  SourceTransport,
} from '../src/sources/transport.js';

const response: SourceResult = {
  url: 'https://venue.invalid/events',
  status: 200,
  contentType: 'text/html',
  body: new Uint8Array([65]),
  attempts: 1,
  capture: {
    sha256: 'a'.repeat(64),
    bodyPath: '/offline/body',
    provenancePath: '/offline/provenance',
  },
};

describe('source transport binding', () => {
  it('retains the transport receiver, exact mutable budget, URL and result', async () => {
    const budget: SourceBudget = {
      remainingRequests: 3,
      deadline: 1000,
      allowedHosts: ['venue.invalid'],
    };
    class ReceiverSensitiveTransport {
      readonly result = response;
      seen: SourceBudget | undefined;
      async get(url: string, _signal?: AbortSignal, incoming?: SourceBudget) {
        expect(url).toBe('https://venue.invalid/events?eventdate_id=41');
        this.seen = incoming;
        incoming!.remainingRequests--;
        return this.result;
      }
    }
    const transport = new ReceiverSensitiveTransport();
    const result = await bindSourceTransport(transport).get(
      'https://venue.invalid/events?eventdate_id=41',
      undefined,
      budget,
    );
    expect(transport.seen).toBe(budget);
    expect(budget.remainingRequests).toBe(2);
    expect(result).toBe(response);
  });

  it('passes through the crawl signal and undefined budget when no run signal is bound', async () => {
    const crawl = new AbortController();
    const transport: Pick<SourceTransport, 'get'> = {
      async get(_url, signal, budget, representation) {
        expect(signal).toBe(crawl.signal);
        expect(budget).toBeUndefined();
        expect(representation).toBeUndefined();
        return response;
      },
    };
    await bindSourceTransport(transport).get(response.url, crawl.signal);
  });

  it.each(['run', 'crawl'] as const)(
    'propagates %s cancellation to a pending request',
    async (origin) => {
      const run = new AbortController(),
        crawl = new AbortController();
      const reason = new Error('original cancellation');
      const transport: Pick<SourceTransport, 'get'> = {
        get(_url, signal) {
          expect(signal?.aborted).toBe(false);
          return new Promise((_resolve, reject) =>
            signal!.addEventListener('abort', () => reject(signal!.reason), { once: true }),
          );
        },
      };
      const pending = bindSourceTransport(transport, { signal: run.signal }).get(
        response.url,
        crawl.signal,
      );
      const rejected = expect(pending).rejects.toBe(reason);
      (origin === 'run' ? run : crawl).abort(reason);
      await rejected;
    },
  );

  it.each(['run', 'crawl'] as const)('forwards already aborted %s cancellation', async (origin) => {
    const run = new AbortController(),
      crawl = new AbortController();
    const reason = new Error('already cancelled');
    (origin === 'run' ? run : crawl).abort(reason);
    const transport: Pick<SourceTransport, 'get'> = {
      async get(_url, signal) {
        expect(signal?.aborted).toBe(true);
        expect(signal?.reason).toBe(reason);
        return response;
      },
    };
    await bindSourceTransport(transport, { signal: run.signal }).get(response.url, crawl.signal);
  });

  it('binds a run signal when the caller has no crawl signal', async () => {
    const run = new AbortController();
    let observed: AbortSignal | undefined;
    const transport: Pick<SourceTransport, 'get'> = {
      async get(_url, signal) {
        observed = signal;
        return response;
      },
    };
    await bindSourceTransport(transport, { signal: run.signal }).get(response.url);
    expect(observed?.aborted).toBe(false);
    run.abort();
    expect(observed?.aborted).toBe(true);
  });

  it('preserves provider-selected fixed and per-URL representations', async () => {
    const seen: (SourceRepresentation | undefined)[] = [];
    const transport: Pick<SourceTransport, 'get'> = {
      async get(_url, _signal, _budget, representation) {
        seen.push(representation);
        return response;
      },
    };
    await bindSourceTransport(transport).get(response.url);
    await bindSourceTransport(transport, { representation: 'html' }).get(response.url);
    const api = bindSourceTransport(transport, {
      representation: (url) => (new URL(url).pathname.startsWith('/wp-json/') ? 'json' : 'html'),
    });
    await api.get('https://venue.invalid/wp-json/events');
    await api.get(response.url);
    const undecided = bindSourceTransport(transport, { representation: () => undefined });
    await undecided.get(response.url);
    expect(seen).toEqual([undefined, 'html', 'json', 'html', undefined]);
  });

  it('preserves original asynchronous and synchronous failures for provider-local bookkeeping', async () => {
    const failure = new Error('original transport failure');
    const asyncTransport: Pick<SourceTransport, 'get'> = {
      async get() {
        throw failure;
      },
    };
    await expect(bindSourceTransport(asyncTransport).get(response.url)).rejects.toBe(failure);
    const syncTransport: Pick<SourceTransport, 'get'> = {
      get() {
        throw failure;
      },
    };
    let thrown: unknown;
    try {
      bindSourceTransport(syncTransport).get(response.url);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBe(failure);
  });
});

const catalog = JSON.parse(
  await readFile(
    new URL('../../../packages/events/tests/fixtures/catalog.json', import.meta.url),
    'utf8',
  ),
);
function completeOutcome(): SourceOutcome {
  const record = structuredClone(catalog.sourceOccurrences[0]);
  const evidence = record.evidence[0];
  return SourceOutcomeSchema.parse({
    schemaVersion: 1,
    sourceId: record.identity.sourceId,
    adapterVersion: 'fixture-v1',
    runId: evidence.runId,
    startedAt: '2026-11-18T12:00:00Z',
    finishedAt: '2026-11-18T12:00:01Z',
    requestedScope: { kind: 'all-published' },
    status: 'success',
    scopeComplete: true,
    scopeEvidence: [evidence],
    requestCount: 2,
    observations: [record],
    diagnostics: [{ code: 'context', message: 'retained context', evidence: [evidence] }],
    partitions: [
      {
        id: 'programme',
        scope: { kind: 'all-published' },
        locationIds: record.facts.locationIds,
        complete: true,
        termination: 'source-end',
        terminationEvidence: [evidence],
        visitedUrls: [evidence.url],
        publishedDateExtrema: {
          from: record.facts.schedule.show.localDate,
          to: record.facts.schedule.show.localDate,
        },
        recordCount: 1,
        duplicateCount: 2,
        detailFailureCount: 0,
        emptyEvidence: [],
        warnings: [],
      },
    ],
  });
}

describe('source incompleteness', () => {
  it.each(['success', 'partial', 'failed', 'blocked'] as const)(
    'invalidates %s proof without discarding records or terminal evidence',
    (status) => {
      const outcome = completeOutcome();
      outcome.status = status;
      outcome.partitions.push({ ...structuredClone(outcome.partitions[0]!), id: 'second-room' });
      const original = structuredClone(outcome);
      const observations = outcome.observations,
        diagnostics = outcome.diagnostics,
        partitions = outcome.partitions;
      const terminalEvidence = partitions[0]!.terminationEvidence;
      markSourceIncomplete(outcome);
      expect(outcome.status).toBe(status === 'failed' ? 'failed' : 'partial');
      expect(outcome.scopeComplete).toBe(false);
      expect(outcome.scopeEvidence).toEqual([]);
      expect(outcome.observations).toBe(observations);
      expect(outcome.diagnostics).toBe(diagnostics);
      expect(outcome.partitions).toBe(partitions);
      expect(partitions[0]!.complete).toBe(false);
      expect(partitions[1]!.complete).toBe(false);
      expect(partitions[0]!.terminationEvidence).toBe(terminalEvidence);
      expect(outcome).toEqual({
        ...original,
        status: status === 'failed' ? 'failed' : 'partial',
        scopeComplete: false,
        scopeEvidence: [],
        partitions: [
          { ...original.partitions[0]!, complete: false },
          { ...original.partitions[1]!, complete: false },
        ],
      });
    },
  );
});
