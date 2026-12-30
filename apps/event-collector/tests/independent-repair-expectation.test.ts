import { existsSync, readFileSync } from 'node:fs';
import {
  ProviderResultSchema,
  SourceOutcomeSchema,
  type SourceOutcome,
} from '@raus-in-berlin/events';
import { expect, it } from 'vitest';
import { deriveIndependentRepairExpectation } from '../acceptance/independent-repair-expectation.js';
import { ReplayInputSchema } from '../dist/maintenance/venue-contract.js';
import { digest } from '../dist/maintenance/venue-data.js';
import { monthLossRecipe } from './fixtures/bka-theater/month-loss-recipe.js';

const { registry } = monthLossRecipe.installed;

const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/bka-theater/programme-v1-replay.json', import.meta.url), 'utf8'),
) as { id: string; input: unknown; expected: unknown }[];
const heldOut = fixture.find((row) => row.id === 'held-out')!;
const failedCase = fixture.find((row) => row.id === 'contradictory-card-month')!;
const originalBody = ReplayInputSchema.parse(heldOut.input).responses[0]!.body;

function inputs(body = originalBody) {
  const priorInput = ReplayInputSchema.parse(heldOut.input);
  const failedInput = ReplayInputSchema.parse(failedCase.input);
  const priorBody = originalBody
    .replace('data-tid="4402"', 'data-tid="4402" data-month="month202612"')
    .replace('data-tid="4747"', 'data-tid="4747" data-month="month202711"');
  priorInput.runId = 'run:synthetic-accepted';
  priorInput.referenceTime = '2026-12-07T04:00:00.000Z';
  priorInput.scope = { kind: 'date-bounded', from: '2026-12-07', to: '2026-12-10' };
  const makeInput = (input: typeof priorInput, body: string) => ({
    ...input,
    responses: [
      {
        ...input.responses[0]!,
        body,
        captureHash: digest(body),
        attempts: 1,
        fetchedAt: input.referenceTime,
      },
    ],
  });
  function report(raw: unknown, input: typeof priorInput, accepted: boolean) {
    const source: SourceOutcome = SourceOutcomeSchema.parse(
      JSON.parse(
        JSON.stringify(raw, (key, value) => {
          if (key === 'captureHash') return input.responses[0]!.captureHash;
          if (key === 'runId' || key === 'lastConfirmedRunId') return input.runId;
          if (key === 'scope' || key === 'requestedScope') return input.scope;
          if (key === 'finishedAt' && !accepted) return '2026-12-08T04:24:00.000Z';
          if (
            ['startedAt', 'finishedAt', 'firstSeenAt', 'lastSeenAt', 'lastConfirmedAt'].includes(
              key,
            )
          )
            return input.referenceTime;
          if (key === 'adapterVersion') return registry.sources[0]!.adapterVersion;
          return value;
        }),
      ),
    );
    return ProviderResultSchema.parse({
      schemaVersion: 1,
      providerId: 'provider:bka-theater',
      runId: input.runId,
      requestedScope: input.scope,
      startedAt: input.referenceTime,
      finishedAt: source.finishedAt,
      sources: [source],
      disposition: accepted ? 'accepted' : 'quarantined',
      health: accepted ? 'healthy' : 'degraded',
      acceptedPartitions: accepted
        ? [{ sourceId: source.sourceId, partitionId: source.partitions[0]!.id }]
        : [],
      reasons: accepted ? [] : source.diagnostics,
    });
  }
  const a = makeInput(priorInput, priorBody);
  const b = makeInput(failedInput, body);
  return {
    prior: { input: a, report: report(heldOut.expected, a, true) },
    failed: { input: b, report: report(failedCase.expected, b, false) },
  };
}

it.skipIf(!process.env.GITHUB_ACTIONS && !existsSync('/var/run/docker.sock'))(
  'corroborates the retained notice but emits the genuine cold graph and its evidence',
  async () => {
    const args = inputs();
    const result = await deriveIndependentRepairExpectation(monthLossRecipe, args);
    if (result.status !== 'derived') throw Error(result.reason);
    expect(result.input).toEqual(args.failed.input);
    expect(result.expectedFailure).toEqual(args.failed.report.sources[0]);
    const { source, requests } = result.expectation.value;
    expect(source.observations.map((o) => o.identity.nativePerformanceId)).toEqual(['4402']);
    expect(source.observations[0]!.facts.notices).toMatchObject([
      {
        text: 'Tickets Ausverkauft, Restkarten und Warteliste möglich',
        evidence: [
          {
            locator: 'data-tid:4402',
            runId: args.failed.input.runId,
            captureHash: digest(originalBody),
          },
        ],
      },
    ]);
    expect(requests).toEqual([
      {
        url: args.failed.input.responses[0]!.url,
        kind: 'page',
        representation: 'html',
        reason: null,
      },
    ]);

    // The same occurrence ID and scope survive; only full notice comparison rejects this.
    const changed = inputs(originalBody.replace('Warteliste möglich', 'Warteliste geschlossen'));
    await expect(deriveIndependentRepairExpectation(monthLossRecipe, changed)).resolves.toEqual({
      status: 'parked',
      reason: 'incumbent-corroboration',
    });
  },
  60_000,
);

it.each([
  [
    'a conflicting month',
    originalBody.replace('data-tid="4402"', 'data-tid="4402" data-month="month202711"'),
  ],
  ['a truncated programme', originalBody.replace('</main>', '')],
  ['a truncated footer', originalBody.replace('</footer>', '')],
  [
    'an ambiguous identity',
    originalBody.replace('data-tid="4402"', 'data-tid="4402" data-tid="9999"'),
  ],
  ['a new identity', originalBody.replace('data-tid="4402"', 'data-tid="9999"')],
])('parks %s before incumbent execution', async (_, body) => {
  await expect(deriveIndependentRepairExpectation(monthLossRecipe, inputs(body))).resolves.toEqual({
    status: 'parked',
    reason: 'inventory',
  });
});

it('parks when a failed graph is not cold or no longer matches the recorded response', async () => {
  const args = inputs();
  await expect(
    deriveIndependentRepairExpectation(monthLossRecipe, {
      ...args,
      failed: {
        ...args.failed,
        input: { ...args.failed.input, previous: args.prior.report.sources[0] },
      },
    }),
  ).resolves.toEqual({ status: 'parked', reason: 'input-binding' });
  args.failed.input.responses[0]!.body += ' ';
  await expect(deriveIndependentRepairExpectation(monthLossRecipe, args)).resolves.toEqual({
    status: 'parked',
    reason: 'input-binding',
  });
});

it('parks mismatched provider run IDs and unpinned installed bundles', async () => {
  const args = inputs();
  await expect(
    deriveIndependentRepairExpectation(monthLossRecipe, {
      ...args,
      prior: { ...args.prior, report: { ...args.prior.report, runId: args.failed.input.runId } },
    }),
  ).resolves.toEqual({ status: 'parked', reason: 'input-binding' });
  await expect(
    deriveIndependentRepairExpectation({ ...monthLossRecipe, bundleHash: '0'.repeat(64) }, args),
  ).resolves.toEqual({ status: 'parked', reason: 'input-binding' });
});
