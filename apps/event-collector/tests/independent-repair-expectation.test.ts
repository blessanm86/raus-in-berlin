import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  ProviderResultSchema,
  SourceOutcomeSchema,
  type SourceOutcome,
} from '@raus-in-berlin/events';
import { expect, it, vi } from 'vitest';
import { deriveIndependentRepairExpectation } from '../acceptance/independent-repair-expectation.js';
import { createMaintenanceStore } from '../dist/maintenance/candidates.js';
import { liveGeneratedRepairJournalKey } from '../dist/maintenance/generated-repair-budget.js';
import { HOSTED_LEGACY_REPLAY_IMAGE } from '../dist/maintenance/isolation.js';
import { ReplayInputSchema } from '../dist/maintenance/venue-contract.js';
import { canonical, digest } from '../dist/maintenance/venue-data.js';
import { monthLossRecipe } from './fixtures/bka-theater/month-loss-recipe.js';
import {
  fakeRepairJournal,
  fakeRepairTransport,
  syntheticRepairPricing,
} from './helpers/generated-repair.js';
import { reportHostedIsolationOnFailure } from './helpers/hosted-isolation-diagnostics.js';

vi.mock(import('../dist/maintenance/isolation.js'), async (original) => {
  const { observeHostedIsolation } = await import('./helpers/hosted-isolation-diagnostics.js');
  return observeHostedIsolation(await original());
});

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

it.skipIf(
  spawnSync('/usr/bin/docker', ['image', 'inspect', HOSTED_LEGACY_REPLAY_IMAGE], {
    stdio: 'ignore',
    timeout: 5000,
  }).status !== 0,
)(
  'never pays for changed facts or stages a verified answer after the incident closes',
  async () => {
    reportHostedIsolationOnFailure();
    const { repairIncident } = await vi.importActual<{
      repairIncident(options: Record<string, unknown>): Promise<unknown>;
    }>('../../../scripts/collection/repair-incident.mjs');
    function handoff(html: string) {
      const { prior, failed } = inputs(html);
      const { body, ...metadata } = failed.input.responses[0]!;
      const input = { ...failed.input, responses: [metadata] };
      const expectedFailure = failed.report.sources[0];
      const page = prior.input.responses[0]!;
      return {
        verifier: {
          report: failed.report,
          input,
          expectedFailure,
          body: Buffer.from(body),
          coldEvidenceHash: digest(canonical({ input, expectedFailure })),
          corroboration: {
            report: prior.report,
            outcome: prior.report.sources[0],
            body: Buffer.from(page.body),
            native: {
              requestAccept: 'text/html',
              requestedUrl: page.url,
              finalUrl: page.url,
              capturedAt: page.fetchedAt,
              attempts: 1,
              status: 200,
              sha256: page.captureHash,
              contentType: page.contentType,
            },
          },
        },
      };
    }
    const root = await mkdtemp(join(tmpdir(), 'repair-recheck-'));
    const apiKey = 'offline-recheck';
    const transport = fakeRepairTransport({
      expectedKey: apiKey,
      parser: monthLossRecipe.installed.bundle.parser.code.replace(
        "attr(card, 'data-month') !== month",
        "(attr(card, 'data-month') ?? month) !== month",
      ),
      cost: 0.05,
    });
    const journal = fakeRepairJournal(undefined, liveGeneratedRepairJournalKey);
    // This loss-of-month rehearsal keeps its reviewed controls when a later
    // successor adds independent cases to the installed fixture.
    const splits = {
      training: 'training',
      'changed-layout': 'changed-layout',
      'previous-good': 'previous-good',
      'no-event-link': 'held-out',
      'contradictory-card-month': 'changed-layout',
    } as const;
    const controls = Object.entries(splits).map(([id, split]) => {
      const row = fixture.find((r) => r.id === id);
      if (!row) throw Error(`Missing historical repair control: ${id}`);
      return {
        ...row,
        split,
        productionGroup: ['no-event-link', 'previous-good'].includes(id)
          ? 'previous-good-family'
          : 'december',
      };
    });
    const run = (html: string) => {
      let open = true;
      return repairIncident({
        readCurrent: async () => {
          if (open) {
            open = false;
            return handoff(html);
          }
        },
        plan: {
          recipe: monthLossRecipe,
          controls,
          excerpt: 'Synthetic missing card month',
          publicFixture: { bytes: '[]', sha256: digest('[]') },
        },
        store: createMaintenanceStore(join(root, '.local/event-collector/maintenance/repair')),
        compilerDirectory: join(
          dirname(
            createRequire(import.meta.resolve('typescript/package.json')).resolve(
              '@typescript/typescript-linux-x64/package.json',
            ),
          ),
          'lib',
        ),
        journalStore: journal.runner(),
        apiKey,
        pricing: {
          ...syntheticRepairPricing,
          inputNanoUsdPerToken: '4000',
          outputNanoUsdPerToken: '10000',
          inputProtocolOverheadTokens: 8192,
        },
      });
    };
    vi.stubGlobal('fetch', transport.fetcher);
    try {
      await expect(
        run(originalBody.replace('Warteliste möglich', 'Warteliste geschlossen')),
      ).resolves.toEqual({ status: 'parked', reason: 'incumbent-corroboration' });
      expect(transport.calls).toEqual([]);
      await expect(run(originalBody)).resolves.toEqual({ status: 'parked', reason: 'superseded' });
      expect(journal.ledgers()[0]?.attempts).toMatchObject([
        { state: 'settled', knownNanoUsd: '50000000' },
      ]);
    } finally {
      vi.unstubAllGlobals();
      await rm(root, { recursive: true, force: true });
    }
  },
  120_000,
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
