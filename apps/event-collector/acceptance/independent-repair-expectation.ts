import {
  type CollectionScope,
  EvidenceRefSchema,
  ProviderResultSchema,
  SourceOutcomeSchema,
  type Diagnostic,
  type SourceOccurrence,
  type SourceOutcome,
} from '@raus-in-berlin/events';
import { type z } from 'zod';
import {
  ReplayInputSchema,
  type VenueBundle,
  type VenueReplaySuiteSchema,
} from '../dist/maintenance/venue-contract.js';
import { canonical, digest } from '../dist/maintenance/venue-data.js';
import { replayCases } from './venue-acceptance.ts';

type Input = z.infer<typeof ReplayInputSchema>;
type Expectation = z.infer<typeof VenueReplaySuiteSchema>['cases'][number]['expectation'];
type ParkReason = 'input-binding' | 'inventory' | 'prior-facts' | 'incumbent-corroboration';

/** Executable host code. Select and pin it independently of incident data and model output. */
export type RedundantAttributeRecipe = Readonly<{
  bundleHash: string;
  installed: Parameters<typeof replayCases>[0] & { bundle: VenueBundle };
  entry: string;
  failure: string;
  failureLocator: string;
  /** A native ID, null for page-wide evidence, or undefined for an unsupported locator. */
  nativeId(locator: string): string | null | undefined;
  /** Prove closure and identity coverage, then return a reversible normalization and proven IDs. */
  corroborateInventory(
    prior: { body: string; scope: CollectionScope; observations: readonly SourceOccurrence[] },
    failed: { body: string; scope: CollectionScope },
  ): { normalized: string; retainedNativeIds: ReadonlySet<string> };
}>;

function requireMatch(condition: unknown): asserts condition {
  if (!condition) throw Error('Independent expectation could not be established');
}

/** Inputs must come from the trusted report/native-capture boundary, never from a
 * repair author. This checks their mutual binding, not their external authenticity.
 * Emits one training expectation, not authority to run repair or fill other splits. */
export async function deriveIndependentRepairExpectation(
  recipe: RedundantAttributeRecipe,
  {
    prior,
    failed,
  }: {
    prior: { report: unknown; input: unknown };
    failed: { report: unknown; input: unknown };
  },
): Promise<
  | { status: 'derived'; input: Input; expectedFailure: SourceOutcome; expectation: Expectation }
  | { status: 'parked'; reason: ParkReason }
> {
  let reason: ParkReason = 'input-binding';
  try {
    const {
      bundleHash,
      entry,
      installed,
      failure,
      failureLocator,
      nativeId,
      corroborateInventory,
    } = recipe;
    const { bundle, registry } = installed;
    const definition = registry.sources[0];
    requireMatch(
      digest(canonical(bundle)) === bundleHash && definition && registry.sources.length === 1,
    );

    function read(raw: typeof prior, accepted: boolean) {
      const report = ProviderResultSchema.parse(raw.report);
      const input = ReplayInputSchema.parse(raw.input);
      const source = report.sources[0];
      const response = input.responses[0];
      requireMatch(
        report.providerId === bundle.providerId &&
          report.disposition === (accepted ? 'accepted' : 'quarantined') &&
          source &&
          report.sources.length === 1 &&
          source.adapterVersion === definition!.adapterVersion &&
          source.sourceId === definition!.id &&
          input.sourceId === source.sourceId &&
          report.runId === source.runId &&
          input.runId === source.runId &&
          canonical(report.requestedScope) === canonical(input.scope) &&
          canonical(source.requestedScope) === canonical(input.scope) &&
          input.previous === null &&
          input.referenceTime === source.startedAt &&
          source.requestCount === 1 &&
          response &&
          input.responses.length === 1 &&
          response.status === 200 &&
          response.attempts === 1 &&
          response.url === entry &&
          (response.requestedUrl ?? response.url) === entry &&
          response.representation === 'html' &&
          /^text\/html\b/i.test(response.contentType ?? '') &&
          response.fetchedAt &&
          Date.parse(response.fetchedAt) >= Date.parse(source.startedAt) &&
          Date.parse(response.fetchedAt) <= Date.parse(source.finishedAt) &&
          digest(response.body) === response.captureHash,
      );
      return { input, source, response };
    }

    const before = read(prior, true);
    const incident = read(failed, false);
    const { input, source: expectedFailure, response } = incident;
    const { source: accepted } = before;
    const first = expectedFailure.diagnostics[0];
    const binding = (ref: z.infer<typeof EvidenceRefSchema>, graph: typeof before) =>
      ref.runId === graph.input.runId &&
      ref.sourceId === graph.input.sourceId &&
      ref.url === graph.response.url &&
      ref.captureHash === graph.response.captureHash;
    const proof = accepted.partitions[0];
    const scope = input.scope;
    const priorScope = before.input.scope;
    requireMatch(
      input.runId !== before.input.runId &&
        response.captureHash !== before.response.captureHash &&
        Date.parse(accepted.finishedAt) < Date.parse(input.referenceTime) &&
        scope.kind === 'date-bounded' &&
        priorScope.kind === 'date-bounded' &&
        scope.from &&
        priorScope.from &&
        priorScope.from <= scope.from &&
        priorScope.to === scope.to &&
        expectedFailure.status === 'partial' &&
        !expectedFailure.scopeComplete &&
        !expectedFailure.observations.length &&
        first?.code === failure &&
        first.evidence.some((e) => binding(e, incident) && e.locator === failureLocator) &&
        accepted.status === 'success' &&
        accepted.scopeComplete &&
        proof &&
        accepted.partitions.length === 1 &&
        proof.complete &&
        proof.termination === 'source-end' &&
        !proof.duplicateCount &&
        !proof.detailFailureCount &&
        proof.recordCount === accepted.observations.length &&
        canonical(proof.visitedUrls) === canonical([entry]) &&
        canonical(proof.scope) === canonical(priorScope),
    );

    reason = 'inventory';
    const { normalized, retainedNativeIds: keptIds } = corroborateInventory(
      { body: before.response.body, scope: priorScope, observations: accepted.observations },
      { body: response.body, scope },
    );

    reason = 'prior-facts';
    const oldIds = new Set(accepted.observations.map((o) => o.identity.nativePerformanceId));
    const retained = accepted.observations.filter(
      ({ identity: { nativePerformanceId: id } }) => id !== null && keptIds.has(id),
    );
    const normalizedHash = digest(normalized);
    requireMatch(
      retained.length &&
        retained.length === keptIds.size &&
        normalizedHash !== response.captureHash,
    );
    function keepDiagnostic(d: Diagnostic) {
      const matches = d.evidence.map((ref) => {
        const id = nativeId(ref.locator);
        requireMatch(binding(ref, before) && (id === null || (id !== undefined && oldIds.has(id))));
        return id === null || (id !== undefined && keptIds.has(id));
      });
      // A diagnostic that spans both included and excluded rows has no reviewed projection.
      requireMatch(matches.length && matches.every((value) => value === matches[0]));
      return matches[0];
    }
    const projected = {
      ...accepted,
      adapterVersion: bundle.registry.sources[0]!.adapterVersion,
      runId: input.runId,
      startedAt: input.referenceTime,
      finishedAt: input.referenceTime,
      requestedScope: scope,
      partitions: [
        {
          ...proof,
          scope,
          recordCount: retained.length,
          warnings: proof.warnings.filter(keepDiagnostic),
        },
      ],
      diagnostics: accepted.diagnostics.filter(keepDiagnostic),
      observations: retained.map((o) => ({
        ...o,
        firstSeenAt: input.referenceTime,
        lastSeenAt: input.referenceTime,
        lastConfirmedAt: input.referenceTime,
        lastConfirmedRunId: input.runId,
      })),
    };
    const rebind = (captureHash: string) =>
      SourceOutcomeSchema.parse(
        JSON.parse(
          JSON.stringify(projected, (_, value: unknown) => {
            if (!value || typeof value !== 'object' || !Object.hasOwn(value, 'captureHash'))
              return value;
            const ref = EvidenceRefSchema.parse(value);
            const id = nativeId(ref.locator);
            requireMatch(
              binding(ref, before) && (id === null || (id !== undefined && keptIds.has(id))),
            );
            return { ...ref, runId: input.runId, captureHash };
          }),
        ),
      );
    const source = rebind(response.captureHash);

    reason = 'incumbent-corroboration';
    // Exact comparison includes every fact, notice, diagnostic, and coverage proof.
    // The incumbent supplies a pass/fail only; its output never becomes expected data.
    await replayCases(installed, [
      {
        id: 'redundant-attribute-corroboration',
        input: {
          ...input,
          responses: [{ ...response, captureHash: normalizedHash, body: normalized }],
        },
        expected: rebind(normalizedHash),
      },
    ]);
    return {
      status: 'derived',
      input,
      expectedFailure,
      expectation: {
        kind: 'value',
        value: {
          source,
          requests: [{ url: entry, kind: 'page', representation: 'html', reason: null }],
        },
      },
    };
  } catch {
    // Private bodies, facts and parser errors must never travel with a refusal.
    return { status: 'parked', reason };
  }
}
