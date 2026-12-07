import { bindSourceTransport } from '../../sources/bind-transport.js';
import { officialUrl } from '../../parsing/official-url.js';
import { providerStageSync, type ProviderSignals } from '../../observability/signals.js';
import { z } from 'zod';
import {
  SourceOutcomeSchema,
  type SourceOutcome,
  type ProviderAdapter,
  type RunId,
  type CollectionScope,
  type EvidenceRef,
} from '@raus-in-berlin/events';
import {
  crawlLegacySource as crawlSource,
  type ParsedPageWithNotices as ParsedPage,
} from '../../parsing/notices.js';
import { gateLegacyProviders } from '../../parsing/event-rows.js';
import { SourceError, type SourceTransport, type SourceResult } from '../../sources/transport.js';
import { API, SOURCE, VERSION, heimathafenRegistry } from './definition.js';
import {
  PostSchema,
  normalizePosts,
  plain,
  type Post,
  type NormalizedInventory,
} from './normalize.js';

export interface HeimathafenServices {
  transport: Pick<SourceTransport, 'get'>;
  clock: () => string;
  referenceTime?: string;
  telemetry?: ProviderSignals;
  signal?: AbortSignal;
  previous?: SourceOutcome;
  previousSources?: ReadonlyMap<string, SourceOutcome>;
}
const termSchema = z.object({ id: z.number().int().positive(), name: z.string().min(1) });
type Endpoint = 'events' | 'events_cat' | 'events_tag';
interface Inventory {
  total: number;
  pages: number;
  seen: Set<number>;
  lastPage: number;
  complete: boolean;
}
const failure = (code: string): never => {
  throw new SourceError('policy', code);
};
const endpointUrl = (kind: Endpoint, page: number) => `${API}${kind}?per_page=100&page=${page}`;
/** All response state is scoped to one invocation, never reused across collections. */
export function createInventoryParser(request: { runId: RunId; timestamp: string }) {
  const inventories = new Map<Endpoint, Inventory>();
  const terms = new Map<string, string>();
  const posts: { post: Post; evidence: EvidenceRef }[] = [];
  const proofs: EvidenceRef[] = [];
  let normalized: NormalizedInventory | null = null;
  return {
    get normalized() {
      return normalized;
    },
    parse(page: SourceResult): ParsedPage {
      const url = new URL(page.url);
      const kind = url.pathname.slice(url.pathname.lastIndexOf('/') + 1) as Endpoint;
      if (
        !['events', 'events_cat', 'events_tag'].includes(kind) ||
        url.href !== endpointUrl(kind, Number(url.searchParams.get('page')))
      )
        failure('unexpected-inventory-url');
      if (!page.contentType?.includes('application/json')) failure('non-json-inventory');
      const number = Number(url.searchParams.get('page'));
      if (!Number.isInteger(number) || number < 1) failure('invalid-page-number');
      const headers = page.safePaginationHeaders;
      const integer = (value: string | undefined) =>
        value !== undefined && /^\d+$/.test(value) && Number.isSafeInteger(Number(value))
          ? Number(value)
          : failure('missing-or-invalid-pagination-totals');
      const total = integer(headers?.['x-wp-total']),
        pages = integer(headers?.['x-wp-totalpages']);
      if (pages !== Math.ceil(total / 100)) failure('inconsistent-page-total');
      let state = inventories.get(kind);
      if (!state) {
        if (number !== 1) failure('inventory-missing-first-page');
        state = { total, pages, seen: new Set(), lastPage: 0, complete: false };
        inventories.set(kind, state);
      }
      if (
        state.complete ||
        state.total !== total ||
        state.pages !== pages ||
        number !== state.lastPage + 1
      )
        failure('inventory-changed-or-repeated-page');
      let raw: unknown;
      try {
        raw = JSON.parse(Buffer.from(page.body).toString('utf8'));
      } catch {
        failure('invalid-inventory-json');
      }
      if (!Array.isArray(raw)) failure('non-array-inventory');
      const values = raw as unknown[];
      if (values.length !== Math.min(100, Math.max(0, total - (number - 1) * 100)))
        failure('incomplete-inventory-page');
      const evidence: EvidenceRef = {
        sourceId: heimathafenRegistry.sources[0]!.id,
        runId: request.runId,
        url: page.url,
        captureHash: page.capture.sha256,
        locator: 'complete-published-inventory',
        excerpt: null,
      };
      for (const [index, value] of values.entries()) {
        if (kind === 'events') {
          const post = PostSchema.parse(value);
          if (state.seen.has(post.id)) failure('duplicate-post-across-pages');
          state.seen.add(post.id);
          if (post.link) officialUrl(post.link, API);
          posts.push({ post, evidence: { ...evidence, locator: `/${index}` } });
        } else {
          const term = termSchema.parse(value);
          if (state.seen.has(term.id)) failure('duplicate-taxonomy-id');
          state.seen.add(term.id);
          terms.set(`${kind}:${term.id}`, plain(term.name));
        }
      }
      const next = number < pages ? endpointUrl(kind, number + 1) : null;
      const links = new Map<string, string>();
      for (const item of (headers?.link ?? '').split(/,\s*(?=<)/)) {
        if (!item.trim()) continue;
        const match = /^<([^>]+)>;\s*rel="([^"]+)"$/.exec(item.trim());
        if (!match) failure('malformed-pagination-link');
        if (!['next', 'prev'].includes(match![2]!)) continue; // WordPress also advertises the API root.
        if (links.has(match![2]!)) failure('duplicate-pagination-relation');
        const linked = officialUrl(match![1]!, API);
        if (
          [...linked.searchParams.keys()].some((key) => !['page', 'per_page'].includes(key)) ||
          linked.searchParams.get('per_page') !== '100' ||
          linked.pathname !== url.pathname
        )
          failure('unexpected-pagination-link');
        links.set(match![2]!, endpointUrl(kind, Number(linked.searchParams.get('page'))));
      }
      if (
        (links.get('next') ?? null) !== next ||
        (number > 1 && links.get('prev') !== endpointUrl(kind, number - 1)) ||
        (number === 1 && links.has('prev'))
      )
        failure('inconsistent-pagination-links');
      state.lastPage = number;
      state.complete = next === null;
      if (state.complete && state.seen.size !== total) failure('incomplete-unique-inventory');
      proofs.push(evidence);
      const complete =
        inventories.size === 3 && [...inventories.values()].every((item) => item.complete);
      if (complete) {
        normalized = normalizePosts({
          posts,
          terms,
          runId: request.runId,
          timestamp: request.timestamp,
          completion: evidence,
        });
        // Completeness evidence is a set: retain every page, including taxonomy provenance, not just the terminal response.
        for (const observation of normalized.observations)
          observation.evidence.push(
            ...proofs.filter(
              (proof) =>
                !observation.evidence.some((e) => JSON.stringify(e) === JSON.stringify(proof)),
            ),
          );
      }
      return {
        observations: complete ? normalized!.observations : [],
        links: next ? [{ url: next, kind: 'page' }] : [],
        termination: next
          ? null
          : kind === 'events' && total === 0
            ? 'explicit-empty'
            : 'source-end',
        emptyEvidence: complete && inventories.get('events')!.total === 0,
        hydrationMatched: true,
        scopeProven: next === null,
        locationIds: complete ? heimathafenRegistry.sources[0]!.servedLocationIds : [],
        evidenceLocator: `published-${kind}-page-${number}-of-${pages}`,
        ...(complete ? { warnings: normalized!.warnings } : {}),
      };
    },
  };
}
/** Source adapter exposed separately for deterministic fixture validation and prior-outcome comparisons. */
export async function collectHeimathafenSource(
  request: { runId: RunId; scope: CollectionScope },
  services: HeimathafenServices,
  limits: { maxRequests?: number; maxDurationMs?: number } = {},
): Promise<SourceOutcome> {
  const startedAt = services.clock();
  const timestamp = services.referenceTime ?? startedAt;
  const parser = createInventoryParser({ runId: request.runId, timestamp });
  const parseDiagnostics: SourceOutcome['diagnostics'] = [];
  const previous = services.previousSources?.get(SOURCE) ?? services.previous;
  const source = { ...heimathafenRegistry.sources[0]!, ...limits };
  const outcome = await crawlSource(
    {
      ...request,
      source,
      fixture: {
        adapterVersion: VERSION,
        passed: true,
        reference: 'heimathafen-audit/manifest.json + heimathafen-adapter.test.ts',
      },
      ...(previous ? { previous } : {}),
    },
    {
      now: () => Date.parse(services.clock()),
      transport: bindSourceTransport(services.transport, { signal: services.signal }),
      parse: (page) => {
        try {
          return providerStageSync(services.telemetry, 'extraction', () => parser.parse(page), {
            sourceId: SOURCE,
            adapterVersion: VERSION,
          });
        } catch (error) {
          const code =
            error instanceof SourceError && /^[a-z-]+$/.test(error.message)
              ? error.message
              : 'invalid-source-layout';
          parseDiagnostics.push({
            code,
            message: code.replaceAll('-', ' '),
            evidence: [
              {
                sourceId: source.id,
                runId: request.runId,
                url: page.url,
                captureHash: page.capture.sha256,
                locator: 'rejected-inventory-page',
                excerpt: null,
              },
            ],
          });
          throw error;
        }
      },
    },
  );
  outcome.diagnostics.push(...parseDiagnostics);
  const normalized = parser.normalized;
  if (normalized) {
    for (const context of normalized.contexts)
      outcome.diagnostics.push({
        code: 'retained-production-context',
        message: `${context.reason}; post=${context.postId}`,
        evidence: context.evidence,
      });
    for (const review of normalized.identityReviews) {
      outcome.diagnostics.push({
        code: review.historical
          ? 'historical-conflicting-ticket-reference'
          : 'conflicting-ticket-reference-review',
        message: `Ticket reference ${review.performanceId} is not performance-unique; all claimants retain weak literal identity`,
        evidence: review.evidence,
      });
      if (!review.historical) {
        outcome.status = 'partial';
        outcome.scopeComplete = false;
        outcome.scopeEvidence = [];
        for (const partition of outcome.partitions) partition.complete = false;
      }
    }
  }
  outcome.startedAt = startedAt;
  outcome.finishedAt = services.clock();
  return providerStageSync(
    services.telemetry,
    'validation',
    () => SourceOutcomeSchema.parse(outcome),
    { sourceId: SOURCE, adapterVersion: VERSION },
  );
}
export const heimathafenAdapter: ProviderAdapter<HeimathafenServices> = {
  definition: heimathafenRegistry.providers[0]!,
  async collect(request, services) {
    const source = await collectHeimathafenSource(request, services);
    const validate = () =>
      gateLegacyProviders({
        registry: heimathafenRegistry,
        ...request,
        startedAt: source.startedAt,
        finishedAt: source.finishedAt,
        sources: [source],
      })[0]!;
    return providerStageSync(services.telemetry, 'validation', validate, {
      sourceId: SOURCE,
      adapterVersion: VERSION,
    });
  },
};
