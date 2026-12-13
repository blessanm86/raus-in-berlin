import { z } from 'zod';
import {
  CollectionScopeSchema,
  InstantSchema,
  RunIdSchema,
  SourceOutcomeSchema,
  berlinTimeAt,
  type CollectionScope,
  type EvidenceRef,
  type SourceOutcome,
} from '@raus-in-berlin/events';
import { gateLegacyProviders } from '../parsing/event-rows.js';
import { legacyBaselineFindings } from '../sources/legacy-coverage.js';
import { SourceError, type SourceBudget, type SourceTransport } from '../sources/transport.js';
import { astraRegistry } from '../venues/astra-kulturhaus/definition.js';
import { badehausRegistry } from '../venues/badehaus/definition.js';
import { biNuuRegistry } from '../venues/bi-nuu/definition.js';
import { cassiopeiaRegistry } from '../venues/cassiopeia/definition.js';
import { columbiaTheaterRegistry } from '../venues/columbia-theater/definition.js';
import { columbiahalleRegistry } from '../venues/columbiahalle/definition.js';
import { comedyCafeRegistry } from '../venues/comedy-cafe-berlin/definition.js';
import { gretchenRegistry } from '../venues/gretchen/definition.js';
import { heimathafenRegistry } from '../venues/heimathafen-neukoelln/definition.js';
import { lidoRegistry } from '../venues/lido/definition.js';
import { pfefferbergRegistry } from '../venues/pfefferberg-theater/definition.js';
import { privatclubRegistry } from '../venues/privatclub/definition.js';
import { schokoladenRegistry } from '../venues/schokoladen/definition.js';
import { ISOLATION_LIMITS } from './isolation.js';
import { cassiopeiaNoticeLoss, cassiopeiaRoutes } from './legacy-cassiopeia.js';
import {
  pfefferbergConflict,
  pfefferbergNoticeLoss,
  pfefferbergRoutes,
} from './legacy-pfefferberg.js';
import { createOfflineLegacyProviderIsolation } from './legacy-provider-isolation.js';
import {
  legacyChannel,
  LegacyBrokerError,
  LEGACY_BODY_BYTES,
  LEGACY_GET_LIMIT,
  LEGACY_TOTAL_BODY_BYTES,
  type ReplyFrame,
  type StartFrame,
} from './legacy-provider-wire.js';
import { createLegacyRouteTransport, type LegacyRouteFixture } from './legacy-route-transport.js';

const registries = {
  'astra-kulturhaus': astraRegistry,
  badehaus: badehausRegistry,
  'bi-nuu': biNuuRegistry,
  cassiopeia: cassiopeiaRegistry,
  'columbia-theater': columbiaTheaterRegistry,
  columbiahalle: columbiahalleRegistry,
  'comedy-cafe-berlin': comedyCafeRegistry,
  gretchen: gretchenRegistry,
  'heimathafen-neukoelln': heimathafenRegistry,
  lido: lidoRegistry,
  'pfefferberg-theater': pfefferbergRegistry,
  privatclub: privatclubRegistry,
  schokoladen: schokoladenRegistry,
} as const;
type RoutedVenue = 'cassiopeia' | 'pfefferberg-theater';
const getFrame = z.strictObject({
  type: z.literal('get'),
  id: z.number().int(),
  sourceId: z.string().max(96),
  url: z.string().max(4096).url(),
  representation: z.enum(['html', 'json']).optional(),
});
const resultFrame = z.strictObject({
  type: z.literal('result'),
  sources: z.array(SourceOutcomeSchema).min(1).max(3),
  peak: z.number().int().positive().max(ISOLATION_LIMITS.memoryBytes),
});
const closedFrame = z.strictObject({ type: z.literal('closed') });
const key = (runId: string, url: string, hash: string) => JSON.stringify([runId, url, hash]);
const refs = (row: SourceOutcome['observations'][number]) => [
  ...row.evidence,
  ...row.facts.notices.flatMap((notice) => notice.evidence),
];

/** Offline qualification API. The caller supplies a built guest bundle and a fixture-only transport. */
export function createOfflineLegacyProviderRunner() {
  const isolate = createOfflineLegacyProviderIsolation();
  return async (
    input: {
      bundle: Uint8Array;
      runId: string;
      scope: CollectionScope;
      referenceTime: string;
      previous?: SourceOutcome;
      previousSources?: ReadonlyMap<string, SourceOutcome>;
      signal?: AbortSignal;
    } & (
      | { venue: RoutedVenue; fixture: LegacyRouteFixture }
      | {
          venue: Exclude<keyof typeof registries, RoutedVenue>;
          transport: Pick<SourceTransport, 'get'>;
        }
    ),
  ) => {
    const { venue, signal } = input;
    if (!Object.hasOwn(registries, venue)) throw new LegacyBrokerError('isolation-unavailable');
    const registry = registries[venue];
    const single = registry.sources.length === 1;
    const start: StartFrame = {
      type: 'start',
      version: 1,
      runId: RunIdSchema.parse(input.runId),
      scope: CollectionScopeSchema.parse(input.scope),
      referenceTime: InstantSchema.parse(input.referenceTime),
    };
    if (
      (venue === 'cassiopeia' || venue === 'pfefferberg-theater') &&
      (!('fixture' in input) || typeof input.fixture?.fetch !== 'function')
    )
      throw new LegacyBrokerError('isolation-unavailable');
    const routeTransport =
      'fixture' in input &&
      createLegacyRouteTransport(start.runId, input.fixture, [
        ...new Set(registry.sources.flatMap((source) => source.allowedHosts)),
      ]);
    const now = ('fixture' in input && input.fixture.now) || Date.now;
    if (
      venue === 'astra-kulturhaus' &&
      (start.scope.kind !== 'date-bounded' ||
        start.scope.from !== berlinTimeAt(Date.parse(start.referenceTime)).date ||
        start.scope.to !== null)
    )
      throw new LegacyBrokerError('unsupported-scope');
    let datedEntry: string | undefined;
    if (venue === 'comedy-cafe-berlin') {
      // Shift the Berlin calendar date, not the instant (a DST day need not be 24 hours).
      const day = new Date(`${berlinTimeAt(Date.parse(start.referenceTime)).date}T00:00:00Z`);
      day.setUTCDate(day.getUTCDate() - 1);
      const api = new URL(registry.sources[0]!.entryUrls[0]!);
      api.search = new URLSearchParams({
        per_page: '25',
        starts_after: `${day.toISOString().slice(0, 10)} 00:00:00`,
        strict_dates: 'true',
      }).toString();
      datedEntry = api.href;
    }
    const sameScope = (scope: CollectionScope) =>
      JSON.stringify(scope) === JSON.stringify(start.scope);
    if (input.previous && (!single || input.previousSources))
      throw new LegacyBrokerError('invalid-outcome');
    const pfefferbergInventories = new Map(
      venue === 'pfefferberg-theater'
        ? registry.sources.map((source) => [source.id, pfefferbergRoutes(source, start.scope)])
        : [],
    );
    const states = new Map(
      registry.sources.map((source) => {
        const routes =
          venue === 'cassiopeia'
            ? cassiopeiaRoutes(source.entryUrls[0]!)
            : pfefferbergInventories.get(source.id);
        const budget: SourceBudget = {
          sourceId: source.id,
          remainingRequests: source.maxRequests,
          allowedHosts: source.allowedHosts,
          deadline: 0,
        };
        return [
          source.id,
          {
            source,
            routes,
            budget,
            entryUrls: datedEntry ? [datedEntry, ...source.entryUrls.slice(1)] : source.entryUrls,
            previous: undefined as SourceOutcome | undefined,
            prior: new Set<string>(),
            receipts: new Set<string>(),
            errors: new Set<string>(),
            visited: new Set<string>(),
            failed: false,
          },
        ];
      }),
    );
    const supplied = input.previous
      ? [[input.previous.sourceId, input.previous] as const]
      : (input.previousSources ?? []);
    const priors: SourceOutcome[] = [];
    for (const [id, candidate] of supplied) {
      const state = states.get(id as SourceOutcome['sourceId']);
      const parsed = SourceOutcomeSchema.safeParse(candidate);
      if (
        !state ||
        !parsed.success ||
        parsed.data.sourceId !== id ||
        parsed.data.adapterVersion !== state.source.adapterVersion ||
        parsed.data.status !== 'success' ||
        parsed.data.runId === start.runId ||
        !sameScope(parsed.data.requestedScope)
      )
        throw new LegacyBrokerError('invalid-outcome');
      const previous = parsed.data;
      state.previous = previous;
      priors.push(previous);
      for (const row of previous.observations)
        for (const e of refs(row))
          if (e.sourceId === id) state.prior.add(key(e.runId, e.url, e.captureHash));
    }
    if (single) {
      const source = registry.sources[0]!;
      if (priors[0]) start.previous = priors[0];
      states.get(source.id)!.budget.deadline = Date.now() + source.maxDurationMs;
    } else if (priors.length) start.previousSources = priors;
    const wall = AbortSignal.timeout(single ? registry.sources[0]!.maxDurationMs : 300_000);
    const deadline = signal ? AbortSignal.any([signal, wall]) : wall;
    const reason = () => (signal?.aborted ? 'cancelled' : 'wall-time-cap');
    try {
      return await isolate(input.bundle, deadline, async (child) => {
        const began = performance.now();
        const stop = new AbortController();
        const channel = legacyChannel(child.stdout, child.stdin, (error) => {
          stop.abort(error);
          child.kill('SIGKILL');
        });
        const abort = () => channel.fail(reason());
        deadline.addEventListener('abort', abort, { once: true });
        if (deadline.aborted) abort();
        let closing = false;
        const closed = new Promise<number | null>((resolve) => {
          child.on('error', () => channel.fail('worker-exit'));
          child.on('close', (code) => {
            if (!closing || code !== 0) channel.fail('worker-exit');
            resolve(code);
          });
        });
        let stderr = 0;
        child.stderr.on('data', (chunk: Buffer) => {
          if ((stderr += chunk.length) > ISOLATION_LIMITS.stderrBytes) channel.fail('frame-cap');
        });
        const turn = async (send: unknown) => {
          const timer = setTimeout(() => channel.fail('compute-time-cap'), 5000);
          try {
            return await channel.receive(send);
          } finally {
            clearTimeout(timer);
          }
        };
        let cursor = 1,
          bytes = 0;
        try {
          let frame = await turn(start);
          while (frame && typeof frame === 'object' && 'type' in frame && frame.type === 'get') {
            const parsed = getFrame.safeParse(frame);
            if (!parsed.success || parsed.data.id !== cursor) throw channel.fail('protocol');
            const state = states.get(parsed.data.sourceId as SourceOutcome['sourceId']);
            if (!state) throw channel.fail('protocol');
            const { source, routes, budget, receipts, errors, visited } = state;
            if (cursor++ > LEGACY_GET_LIMIT) throw channel.fail('request-cap');
            channel.check();
            const { id, url, representation } = parsed.data;
            if (id === 1 && datedEntry && (url !== datedEntry || representation !== 'json'))
              throw channel.fail('protocol');
            const target = new URL(url);
            if (
              !['http:', 'https:'].includes(target.protocol) ||
              target.username ||
              target.password ||
              target.port ||
              !source.allowedHosts.includes(target.hostname) ||
              (routes && (representation !== undefined || !routes.allows(target)))
            )
              throw channel.fail('protocol');
            target.hash = '';
            if (!budget.deadline) budget.deadline = now() + source.maxDurationMs;
            let reply: ReplyFrame;
            let interrupt: () => void;
            const cancelled = new Promise<never>((_, reject) => {
              interrupt = () => reject(stop.signal.reason);
              stop.signal.addEventListener('abort', interrupt, { once: true });
            });
            try {
              const {
                url: final,
                status,
                contentType,
                body,
                attempts,
                capture,
                capturedAt,
                safePaginationHeaders,
              } = await Promise.race([
                cancelled,
                Promise.resolve().then(() => {
                  stop.signal.throwIfAborted();
                  if (routes && routeTransport)
                    return routeTransport.get(target, stop.signal, budget, (url) =>
                      routes.allows(url, target),
                    );
                  if ('transport' in input)
                    return input.transport.get(target.href, stop.signal, budget, representation);
                  throw channel.fail('protocol');
                }),
              ]);
              const finalUrl = routes && URL.parse(final);
              if (routes && (!finalUrl || !routes.allows(finalUrl, target)))
                throw channel.fail('protocol');
              if (
                body.byteLength > LEGACY_BODY_BYTES ||
                (bytes += body.byteLength) > LEGACY_TOTAL_BODY_BYTES
              )
                throw channel.fail('body-cap');
              const hash = capture.sha256;
              receipts.add(key(start.runId, final, hash));
              visited.add(target.href);
              if (routes && finalUrl) {
                if (status === 200 && contentType?.includes('text/html'))
                  routes.visit(finalUrl, body, {
                    sourceId: source.id,
                    runId: start.runId,
                    url: final,
                    captureHash: hash,
                    locator: 'response',
                    excerpt: null,
                  });
                else state.failed = true;
              }
              const headers =
                safePaginationHeaders &&
                Object.fromEntries(
                  (['x-wp-total', 'x-wp-totalpages', 'link'] as const).flatMap((name) => {
                    const value = safePaginationHeaders[name];
                    return value !== undefined && value.length <= 16_384 ? [[name, value]] : [];
                  }),
                );
              reply = {
                type: 'reply',
                id,
                remaining: budget.remainingRequests,
                response: {
                  url: final,
                  status,
                  contentType,
                  attempts,
                  hash,
                  body: Buffer.from(body).toString('base64'),
                  ...(capturedAt && { capturedAt }),
                  ...(headers && { safePaginationHeaders: headers }),
                },
              };
            } catch (error) {
              channel.check();
              if (!(error instanceof SourceError)) throw channel.fail('host-transport');
              state.failed = true;
              const hash = error.capture?.sha256;
              if (hash) errors.add(key(start.runId, target.href, hash));
              reply = {
                type: 'reply',
                id,
                remaining: budget.remainingRequests,
                error: {
                  code: error.code,
                  ...(error.status !== undefined && { status: error.status }),
                  ...(hash && { hash }),
                },
              };
            } finally {
              stop.signal.removeEventListener('abort', interrupt!);
            }
            frame = await turn(reply);
          }
          const parsed = resultFrame.safeParse(frame);
          if (!parsed.success || parsed.data.sources.length !== states.size)
            throw channel.fail('invalid-outcome');
          const { sources, peak } = parsed.data;
          const byId = new Map(sources.map((outcome) => [outcome.sourceId, outcome]));
          const outcomes: SourceOutcome[] = [];
          let totalRequests = 0;
          for (const [sourceId, state] of states) {
            const {
              source,
              entryUrls,
              routes,
              budget,
              prior,
              receipts,
              errors,
              visited,
              failed,
              previous,
            } = state;
            const outcome = byId.get(sourceId);
            if (!outcome) throw channel.fail('invalid-outcome');
            const inventory = pfefferbergInventories.get(sourceId);
            const requestCount = source.maxRequests - budget.remainingRequests;
            const bound = (e: EvidenceRef, allowPrior = false, allowError = false) => {
              const receipt = key(e.runId, e.url, e.captureHash);
              return (
                e.sourceId === source.id &&
                (receipts.has(receipt) ||
                  (allowPrior && prior.has(receipt)) ||
                  (allowError && errors.has(receipt)))
              );
            };
            if (
              outcome.adapterVersion !== source.adapterVersion ||
              outcome.runId !== start.runId ||
              outcome.startedAt !== start.referenceTime ||
              outcome.finishedAt !== start.referenceTime ||
              !sameScope(outcome.requestedScope) ||
              outcome.requestCount !== requestCount ||
              (outcome.status === 'success' &&
                (failed ||
                  entryUrls.some((url) => !visited.has(url)) ||
                  routes?.complete(visited) === false)) ||
              !outcome.scopeEvidence.every((e) => bound(e)) ||
              outcome.partitions.some(
                (p) =>
                  !sameScope(p.scope) ||
                  p.visitedUrls.some((url) => !visited.has(url)) ||
                  [...p.terminationEvidence, ...p.emptyEvidence].some((e) => !bound(e)) ||
                  p.warnings.some((d) => d.evidence.some((e) => !bound(e, false, true))),
              ) ||
              outcome.diagnostics.some((d) => d.evidence.some((e) => !bound(e, false, true))) ||
              outcome.observations.some(
                (row) =>
                  !row.evidence.some((e) => bound(e)) ||
                  refs(row).some((e) => !bound(e, true)) ||
                  inventory?.supports(row) === false,
              )
            )
              throw channel.fail('invalid-outcome');
            // Incomplete outcomes cannot promote. Check a claimed success against the
            // validated host baseline without rewriting the guest's diagnostics.
            if (outcome.status === 'success' && previous) {
              for (const { blocking } of legacyBaselineFindings(outcome, previous))
                if (blocking) throw channel.fail('invalid-outcome');
              if (venue === 'cassiopeia' && cassiopeiaNoticeLoss(previous, outcome))
                throw channel.fail('invalid-outcome');
              if (venue === 'pfefferberg-theater' && pfefferbergNoticeLoss(previous, outcome))
                throw channel.fail('invalid-outcome');
              if (venue === 'astra-kulturhaus') {
                // Astra's upcoming contract also protects identity and notice kinds on matching rows.
                const current = new Map(
                  outcome.observations.map((o) => [o.identity.occurrenceKey, o]),
                );
                for (const before of previous.observations) {
                  const after = current.get(before.identity.occurrenceKey);
                  if (
                    after &&
                    (before.id !== after.id ||
                      before.identity.keyStrength !== after.identity.keyStrength ||
                      before.facts.notices.some(
                        (n) => !after.facts.notices.some((v) => v.kind === n.kind),
                      ))
                  )
                    throw channel.fail('invalid-outcome');
                }
              }
            }
            outcomes.push(outcome);
            totalRequests += requestCount;
          }
          let result;
          try {
            const conflict =
              venue === 'pfefferberg-theater'
                ? pfefferbergConflict(outcomes, pfefferbergInventories)
                : null;
            [result] = gateLegacyProviders({
              registry,
              runId: start.runId,
              scope: start.scope,
              startedAt: start.referenceTime,
              finishedAt: start.referenceTime,
              sources: outcomes,
            });
            if (conflict) {
              if (result!.disposition !== 'quarantined' || result!.acceptedPartitions.length > 0)
                throw new Error('Calendar conflict must quarantine the provider');
              result!.reasons.push(conflict);
            }
          } catch {
            throw channel.fail('invalid-outcome');
          }
          closing = true;
          if (!closedFrame.safeParse(await turn({ type: 'close' })).success)
            throw channel.fail('protocol');
          child.stdin.end();
          const timer = setTimeout(() => channel.fail('compute-time-cap'), 5000);
          try {
            if ((await closed) !== 0) throw channel.fail('worker-exit');
            channel.check();
          } finally {
            clearTimeout(timer);
          }
          return {
            result: result!,
            measurement: {
              peakBytes: peak,
              bodyBytes: bytes,
              requestCount: totalRequests,
              attachedMs: Math.round(performance.now() - began),
            },
          };
        } finally {
          stop.abort();
          deadline.removeEventListener('abort', abort);
        }
      });
    } catch (error) {
      if (error instanceof LegacyBrokerError) throw error;
      throw new LegacyBrokerError(deadline.aborted ? reason() : 'isolation-unavailable');
    }
  };
}
