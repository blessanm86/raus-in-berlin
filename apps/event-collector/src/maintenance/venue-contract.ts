import { readFileSync } from 'node:fs';
import { assertVenueParser } from './venue-syntax.js';
import { TRANSITION_DECLARATIONS } from './transition-declarations.js';
import {
  MAX_VENUE_GRAPH_BYTES,
  MAX_VENUE_GRAPH_REQUESTS,
  venueResponseLimit,
} from './venue-response-limit.js';
import { z } from 'zod';
import {
  ProviderIdSchema,
  ProviderRegistrySchema,
  SourceIdSchema,
  SourceOutcomeSchema,
  CollectionScopeSchema,
} from '@raus-in-berlin/events';
import type { RefinementCtx } from 'zod';
export const venueHash = z.string().regex(/^[a-f0-9]{64}$/);
export const CoverageContractSchema = z.strictObject({
  schemaVersion: z.literal(1),
  providerId: ProviderIdSchema,
  initialState: z.json(),
  stateBytes: z.number().int().min(256).max(65536),
  sources: z
    .array(
      z.strictObject({
        sourceId: SourceIdSchema,
        entryRepresentation: z.enum(['html', 'json']).nullable(),
        requiredFields: z.array(z.string().min(1).max(256)).min(1).max(32),
        detailTriggers: z
          .array(
            z.strictObject({
              id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
              when: z.string().min(1).max(2048),
            }),
          )
          .max(16),
        terminationRule: z.string().min(1).max(8192),
        emptyResultRule: z.string().min(1).max(4096),
      }),
    )
    .min(1)
    .max(8),
});
export const ROW_FACTS_FORMAT = 'row-facts-v2';
const version = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/);
const venueSlug = /^[a-z][a-z0-9-]{0,63}$/;
const venueBundle = z.strictObject({
  schemaVersion: z.literal(1),
  format: z.enum(['state-machine-v1', ROW_FACTS_FORMAT]),
  slug: z.string().regex(venueSlug),
  providerId: ProviderIdSchema,
  version,
  // Trusted admission permits this only for an exact engine requalification.
  registryVersion: version.optional(),
  // Agent-authored installs can ask reviewers to approve a specific higher sum.
  reviewedRequestBudget: z.number().int().min(129).max(MAX_VENUE_GRAPH_REQUESTS).optional(),
  registry: ProviderRegistrySchema,
  contract: CoverageContractSchema,
  parser: z.strictObject({
    language: z.literal('javascript-module'),
    code: z.string().min(1).max(49152),
  }),
});
const predecessorSchema = z.strictObject({
  promotionHash: venueHash,
  registry: ProviderRegistrySchema,
});
function legacyPredecessor(slug: string) {
  if (!venueSlug.test(slug)) return undefined;
  const path = new URL(
    `../../../../scripts/checkpoints/legacy-predecessors/${slug}.json`,
    import.meta.url,
  );
  try {
    return predecessorSchema.parse(JSON.parse(readFileSync(path, 'utf8'))).registry;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  }
}
function checkVenueBundle(b: z.infer<typeof venueBundle>, ctx: RefinementCtx) {
  const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
  try {
    assertVenueParser(b.parser.code);
  } catch (error) {
    fail(error instanceof Error ? error.message : 'Unsupported generated module');
  }
  if (Buffer.byteLength(JSON.stringify(b)) > 110000) fail('Complete bundle exceeds byte cap');
  if (Buffer.byteLength(b.parser.code) > 49152) fail('Parser byte cap exceeded');
  const requests = b.registry.sources.reduce((n, s) => n + s.maxRequests, 0);
  const duration = b.registry.sources.reduce((n, s) => n + s.maxDurationMs, 0);
  const legacy = legacyPredecessor(b.slug);
  if (requests > MAX_VENUE_GRAPH_REQUESTS)
    fail('Generated provider request/time bounds exceed supported caps');
  if (legacy) {
    if (
      b.reviewedRequestBudget !== undefined ||
      legacy.providers.length !== 1 ||
      legacy.providers[0]?.id !== b.providerId ||
      legacy.sources.length !== b.registry.sources.length ||
      b.registry.sources.some(
        (source) =>
          !legacy.sources.some(
            (prior) =>
              prior.id === source.id &&
              prior.maxRequests === source.maxRequests &&
              prior.maxDurationMs === source.maxDurationMs,
          ),
      )
    )
      fail('Generated source budgets must match the reviewed legacy predecessor');
  } else if (
    (b.reviewedRequestBudget === undefined
      ? requests > 128
      : requests !== b.reviewedRequestBudget) ||
    duration > 300000
  ) {
    fail('Generated provider request/time bounds exceed supported caps');
  }
  if (
    b.registry.providers.length !== 1 ||
    b.registry.providers[0]?.id !== b.providerId ||
    b.contract.providerId !== b.providerId
  )
    fail('One exact provider per bundle required');
  const provider = b.registry.providers[0];
  if (provider && b.registry.venues.some((v) => v.id !== provider.venueId))
    fail('Only this provider venue may be installed');
  const registryVersion = b.registryVersion ?? b.version;
  if (
    b.registry.sources.length !== b.contract.sources.length ||
    b.registry.sources.some(
      (s) =>
        s.adapterVersion !== registryVersion ||
        s.discovery === 'browser' ||
        !b.contract.sources.some(
          (c) =>
            c.sourceId === s.id &&
            c.terminationRule === s.terminationRule &&
            c.emptyResultRule === s.emptyResultRule,
        ),
    )
  )
    fail('Complete matching source contracts required');
  if (new Set(b.contract.sources.map((c) => c.sourceId)).size !== b.contract.sources.length)
    fail('Duplicate source contract');
  if (b.registry.providers.some((p) => p.coverageContractVersion !== registryVersion))
    fail('Provider/contract version mismatch');
  if (Buffer.byteLength(JSON.stringify(b.contract.initialState)) > b.contract.stateBytes)
    fail('Initial state exceeds bound');
}
export const VenueBundleResponseSchema = venueBundle.superRefine(checkVenueBundle);
export const VenueWorkerBundleResponseSchema = venueBundle
  .omit({ registryVersion: true, reviewedRequestBudget: true })
  .superRefine(checkVenueBundle);
export type VenueBundle = z.infer<typeof VenueBundleResponseSchema>;
const replayContext = z.strictObject({
  sourceId: SourceIdSchema,
  runId: z.string().regex(/^run:[A-Za-z0-9._-]+$/),
  scope: CollectionScopeSchema,
  referenceTime: z.iso.datetime(),
  previous: SourceOutcomeSchema.nullable(),
});
const replayResponse = z.strictObject({
  url: z.url(),
  requestedUrl: z.url().optional(),
  status: z.number().int().min(100).max(599),
  contentType: z.string().nullable(),
  captureHash: venueHash,
  fetchedAt: z.iso.datetime().optional(),
  representation: z.enum(['html', 'json']).nullable(),
  attempts: z.number().int().min(1).max(MAX_VENUE_GRAPH_REQUESTS).optional(),
  safePaginationHeaders: z.record(z.string(), z.string()).optional(),
});
// Body blobs use captureHash as their store key. Only metadata is kept in the manifest.
export const ReplayGraphManifestSchema = replayContext.extend({
  responses: z.array(replayResponse).max(MAX_VENUE_GRAPH_REQUESTS),
});
export const ReplayInputSchema = replayContext
  .extend({
    responses: z.array(replayResponse.extend({ body: z.string() })).max(MAX_VENUE_GRAPH_REQUESTS),
  })
  .superRefine(({ sourceId, responses }, ctx) => {
    let total = 0;
    for (const [index, { body }] of responses.entries()) {
      const bytes = Buffer.byteLength(body);
      total += bytes;
      if (bytes > venueResponseLimit(sourceId))
        ctx.addIssue({
          code: 'custom',
          path: ['responses', index, 'body'],
          message: 'Response exceeds byte limit',
        });
    }
    if (total > MAX_VENUE_GRAPH_BYTES)
      ctx.addIssue({ code: 'custom', path: ['responses'], message: 'Graph exceeds byte limit' });
  });
export const VenueReplaySuiteSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    kind: z.literal('venue-graph-suite'),
    bundleHash: venueHash,
    cases: z
      .array(
        z.strictObject({
          id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
          split: z.enum(['training', 'held-out', 'changed-layout', 'previous-good']),
          productionGroup: z.string().min(1).max(128),
          inputHash: venueHash,
          expectation: z.strictObject({
            kind: z.literal('value'),
            value: z.strictObject({
              source: SourceOutcomeSchema,
              requests: z.array(
                z.strictObject({
                  url: z.url(),
                  kind: z.enum(['page', 'month', 'detail']),
                  representation: z.enum(['html', 'json']).nullable(),
                  reason: z.string().nullable(),
                }),
              ),
            }),
          }),
        }),
      )
      .min(4)
      .max(64),
  })
  .superRefine((s, c) => {
    for (const split of ['training', 'held-out', 'changed-layout', 'previous-good'])
      if (!s.cases.some((x) => x.split === split))
        c.addIssue({ code: 'custom', message: 'All regression splits required' });
    if (new Set(s.cases.map((x) => x.id)).size !== s.cases.length)
      c.addIssue({ code: 'custom', message: 'Duplicate case id' });
    if (
      s.cases.some(
        (x) => x.split === 'previous-good' && x.expectation.value.source.status !== 'success',
      )
    )
      c.addIssue({ code: 'custom', message: 'Previous-good requires positive facts' });
    const training = s.cases.filter((x) => x.split === 'training');
    if (
      s.cases.some(
        (x) =>
          x.split === 'held-out' &&
          training.some(
            (t) => t.productionGroup === x.productionGroup || t.inputHash === x.inputHash,
          ),
      )
    )
      c.addIssue({ code: 'custom', message: 'Training/held-out overlap' });
  });
export const TRANSITION_PROTOCOL = `In parser.code, declare the pure transition as export function transition(input, helpers) in a self-contained JavaScript module. Export only that function. Every registry.providers[].coverageContractVersion must equal bundle.version exactly. For each source, copy terminationRule and emptyResultRule byte for byte between its entries in registry.sources[] and contract.sources[]. At top level declare only functions and static const data. No imports, ambient I/O, eval/Function, prototype introspection, nondeterministic clock/random or compiler suppression. Declare each source's entryRepresentation. Use source-backed terminal and empty evidence, not a request limit. Follow details only for a matching reviewed trigger; set reason to its ID on detail links and to null otherwise.

Use these exact compiler-provided types in JSDoc; do not redeclare or import them. Annotate input as TransitionInput, helpers as TransitionHelpers, and the return as TransitionResult (or Promise<TransitionResult> for async). Initialize rows with /** @type {RowFact[]} */ const rows = []; declare separately built rows as RowFact before assigning optional properties. Use typed input.response.body directly; only narrow values that can actually be unknown, absent or null, including regex captures under noUncheckedIndexedAccess. Do not erase types with any.
${TRANSITION_DECLARATIONS}
Use a source row selector or native position as locator. Use YYYY-MM-DD dates and HH:mm or HH:mm:ss clocks. Emit show for a known programme date, even when the clock is null; an undated row needs source noticeText or structured notices. Emit only in-scope dated rows. Supply room only as a source-backed registered location ID. Supply plain-text description and typed availability only when supported by the source. Supply nativeId or occurrenceUrl only when proven to identify a single performance; production or ticket links shared by separate performances are not occurrence identifiers. For a legacy port, supply occurrenceKey only to preserve the exact source-scoped key for one occurrence. It overrides nativeId and occurrenceUrl for identity. The host builds evidence, observation IDs, hashes, seen timestamps and Berlin typed times from the published facts; return none of those fields.

Use row.corroboratingUrls to add earlier responses that corroborate the row. A typed notice defaults to the emitting response; when citing earlier responses, set notice.evidenceUrls to all responses that prove its text, including the emitting response only if it supports the notice. Use exact response.url values. The host resolves these references to captures from this source graph without fetching more URLs.

For a literal, unrecognized programme badge on a detail row with typed notices, use kind 'other', cite the one earlier programme entry in evidenceUrls, and set programmeBadgeLocator to the badge's locator there. The host emits unrecognized-status-notice without changing the notice or occurrence facts.

Use fallbackRoom only for a location served by this source when the event is at the venue but no room is known. It replaces the default fallback, emits room-fallback, and never supplies the destination of a relocation.

Preserve sourceLabels as literal field/value pairs. Set lifecycle explicitly only when the source establishes it. Use kind: 'notice' for a dated notice that is not a performance. Use noticeText for a literal badge the host should classify, or notices for explicitly typed notices, never both. State priorSchedule with the same civil clocks as the main schedule and priorLocationIds with registered IDs; omit unknown prior facts. A relocation needs a proven destination to set room. Never supply evidence or a replacement ID in a notice.

Use helpers rather than reimplementing parsing primitives. germanMonthNumber(name, abbreviated=false) matches exact German month names and returns 0 for no match. dateFromParts(day, month, year) formats matched numeric strings; validate them against your source grammar. parseHtml(body), attr(node,name), tag(node,name), cls(node,name), and findNodes(root,predicate) give DOM access. createHtmlReaders({hidden,isBlock}) returns find, one, text, and clean; supply the source-specific visibility and block rules. decodeEntities(text) decodes literal entities; cleanText(text) collapses whitespace.`;
