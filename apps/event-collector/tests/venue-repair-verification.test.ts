import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { SourceOutcomeSchema } from '@raus-in-berlin/events';
import { expect, it } from 'vitest';
import { z } from 'zod';
import {
  simulateVerifiedGeneratedRepair,
  verifyVenueRepair,
} from '../acceptance/venue-repair-verification.js';
import { generatedProviders } from '../dist/generated-venues/index.js';
import { canonical, createMaintenanceStore, digest } from '../dist/maintenance/candidates.js';
import { HOSTED_LEGACY_REPLAY_IMAGE } from '../dist/maintenance/isolation.js';
import {
  ReplayInputSchema,
  VenueBundleResponseSchema,
} from '../dist/maintenance/venue-contract.js';
import {
  freezeVenueReplaySuite,
  VenueReplayReportSchema,
} from '../dist/maintenance/venue-replay.js';
import { budgetLedgerPath, readBudgetLedger } from '../dist/models/budget.js';
import { fakeRepairTransport, syntheticRepairPricing } from './helpers/generated-repair.js';

// The graph compiler image is only pre-pulled for generated qualification, not ordinary CI.
it.skipIf(
  spawnSync(
    '/usr/bin/docker',
    ['--host', 'unix:///var/run/docker.sock', 'image', 'inspect', HOSTED_LEGACY_REPLAY_IMAGE],
    { stdio: 'ignore', timeout: 5000 },
  ).status !== 0,
)(
  'reproduces the frozen quarantine, verifies the blind repair, and refuses false repairs',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'ble-656-'));
    try {
      const store = createMaintenanceStore(join(root, '.local/event-collector/maintenance/repair'));
      const entry = generatedProviders.find(
        ({ version }) => version === 'bka-theater-programme-v11',
      );
      const { bundle, registry } = await entry!.load();
      const bundleHash = await store.save(VenueBundleResponseSchema, bundle);
      const rows = z
        .array(
          z.object({ id: z.string(), input: ReplayInputSchema, expected: SourceOutcomeSchema }),
        )
        .parse(
          JSON.parse(
            await readFile(
              new URL('./fixtures/bka-theater/programme-v1-replay.json', import.meta.url),
              'utf8',
            ),
          ),
        );
      // The author saw only the case called held-out in the original suite. The no-link
      // input has distinct source bytes and, along with the layout controls, stayed unseen.
      const splits = {
        training: 'training',
        'held-out': 'training',
        'changed-layout': 'changed-layout',
        'previous-good': 'previous-good',
        'no-event-link': 'held-out',
        'contradictory-card-month': 'changed-layout',
      } as const;
      const incident = rows.find(({ id }) => id === 'held-out')!;
      const contradictory = rows.find(({ id }) => id === 'contradictory-card-month')!;
      const [page] = incident.input.responses;
      // A returning occurrence retains its earlier first-seen time. The captured prior
      // carries the installed version, even though the isolated engine uses the authored one.
      const earlier = new Date(Date.parse(incident.input.referenceTime) - 3600000).toISOString();
      const previous = SourceOutcomeSchema.parse({
        ...JSON.parse(
          canonical(incident.expected)
            .replaceAll(incident.input.runId, 'run:accepted-prior')
            .replaceAll(incident.input.referenceTime, earlier),
        ),
        adapterVersion: registry.sources[0]!.adapterVersion,
      });
      // Both fixtures establish the same failure at the first card check in the same
      // request, clock and scope. Bind that independently reviewed outcome to the incident bytes.
      const expectedFailure = SourceOutcomeSchema.parse({
        ...JSON.parse(
          canonical(contradictory.expected).replaceAll(
            contradictory.input.responses[0]!.captureHash,
            page!.captureHash,
          ),
        ),
        adapterVersion: registry.sources[0]!.adapterVersion,
      });
      const cases = await Promise.all(
        rows.map(async ({ id, input, expected }) => {
          const response = input.responses[0]!;
          const { body, ...metadata } = response;
          let frozen: unknown = input;
          if (id === incident.id) {
            expect(await store.put(body)).toBe(metadata.captureHash);
            frozen = { ...input, previous, responses: [metadata] };
            expected = {
              ...expected,
              observations: expected.observations.map((o) => ({ ...o, firstSeenAt: earlier })),
            };
          }
          return {
            id,
            split: splits[id as keyof typeof splits],
            productionGroup:
              id === 'no-event-link' || id === 'previous-good'
                ? 'previous-good-family'
                : 'december',
            inputHash: await store.put(canonical(frozen)),
            expectation: {
              kind: 'value',
              value: {
                source: { ...expected, adapterVersion: bundle.registry.sources[0]!.adapterVersion },
                requests: [
                  { url: response.url, kind: 'page', representation: 'html', reason: null },
                ],
              },
            },
          };
        }),
      );
      const suite = { schemaVersion: 1, kind: 'venue-graph-suite', bundleHash, cases };
      const suiteHash = await freezeVenueReplaySuite(store, suite);
      const context = {
        suiteHash,
        incidentId: incident.id,
        expectedFailure,
        compilerDirectory: join(
          dirname(
            createRequire(import.meta.resolve('typescript/package.json')).resolve(
              '@typescript/typescript-linux-x64/package.json',
            ),
          ),
          'lib',
        ),
      };
      const baseline = bundle.parser.code;
      const guard = "attr(card, 'data-month') !== month || ";
      expect(baseline.split(guard)).toHaveLength(2);
      const candidateParser = baseline.replace(
        guard,
        "(attr(card, 'data-month') ?? month) !== month || ",
      );

      await expect(
        verifyVenueRepair(store, {
          ...context,
          candidateParser,
          expectedFailure: {
            ...expectedFailure,
            adapterVersion: bundle.registry.sources[0]!.adapterVersion,
          },
        }),
      ).rejects.toThrow(
        'Expected baseline failure must match the effective installed adapter version',
      );

      const approval = {
        incidentKey: digest('synthetic-bka-repair'),
        attempt: 1,
        suiteHash,
        reviewedBy: 'offline-test',
        validUntil: '2099-01-01T00:00:00Z',
        publicEvidence: {
          disclosure: 'reviewed-public-only',
          diagnostic: 'bka-programme-card-layout',
          incumbentParser: baseline,
          excerpt: '<article>Public fixture excerpt without a month attribute</article>',
        },
        pricing: syntheticRepairPricing,
      };
      const ledgerDirectory = join(root, 'ledgers');
      const fake = fakeRepairTransport({
        parser: candidateParser,
        async onCompletion(body) {
          const messages = body.messages as { role: string; content: string }[];
          expect(messages.find(({ role }) => role === 'user')?.content).toBe(
            canonical(approval.publicEvidence),
          );
          const journal = await readBudgetLedger(
            budgetLedgerPath(
              join(ledgerDirectory, 'generated-repair-simulation'),
              `generated-repair:${approval.incidentKey}`,
              'parser-repair',
            ),
          );
          expect(journal?.attempts).toMatchObject([
            { state: 'reserved', reservedNanoUsd: '1250000000' },
          ]);
        },
      });
      const result = await simulateVerifiedGeneratedRepair({
        decision: 'parser-layout',
        store,
        ledgerDirectory,
        fakeTransport: fake.fetcher,
        approval,
        approvedHash: digest(canonical(approval)),
        verifier: context,
      });
      expect(result.status).toBe('verified-synthetic');
      if (result.status !== 'verified-synthetic')
        throw new Error('Expected verified synthetic repair');
      expect(result.parser).toBe(candidateParser);
      expect(result.receipt).toMatchObject({
        origin: 'synthetic',
        productionEligible: false,
        charge: 'known',
      });
      const ledger = JSON.parse((await store.blob(result.receipt.ledgerHash)).toString());
      expect(ledger.attempts).toMatchObject([
        { id: result.receipt.reservationId, state: 'settled', knownNanoUsd: '250000000' },
      ]);
      expect(fake.calls).toEqual(['/api/v1/credits', '/api/v1/key', '/api/v1/chat/completions']);
      const proof = result.proof;
      expect(proof).toMatchObject({
        suiteHash,
        baselineBundleHash: bundleHash,
        baselineDiagnostic: 'bka-programme-card-layout',
        installedCases: 6,
      });
      const report = await store.load(proof.replayHash, VenueReplayReportSchema);
      expect(report.outcome).toBe('passed');
      expect(report.suiteHash).toBe(proof.candidateSuiteHash);
      expect(proof.candidateSuiteHash).not.toBe(suiteHash);
      expect(report.results.map(({ id }) => id)).toEqual(rows.map(({ id }) => id));

      for (const [code, rejectedCase] of [
        [baseline.replace(guard, ''), 'contradictory-card-month'],
        [baseline, incident.id],
      ] as const) {
        // The parser really ran. A compile failure, missing frozen response, or lost
        // container must not stand in for a wrong result on the predicted case.
        await expect(
          verifyVenueRepair(store, { ...context, candidateParser: code }),
        ).rejects.toMatchObject({
          cause: {
            outcome: 'rejected',
            failed: [
              {
                id: rejectedCase,
                status: 'accepted',
                actualHash: expect.stringMatching(/^[a-f0-9]{64}$/),
              },
            ],
          },
        });
      }

      const wrongFailure = structuredClone(expectedFailure);
      wrongFailure.diagnostics[0]!.code = 'different-layout-failure';
      await expect(
        verifyVenueRepair(store, { ...context, candidateParser, expectedFailure: wrongFailure }),
      ).rejects.toThrow('Baseline did not reproduce the expected failure');
      const badGraph = structuredClone(incident.input);
      badGraph.responses[0]!.representation = 'json';
      const inputHash = await store.put(canonical(badGraph));
      const badSuiteHash = await freezeVenueReplaySuite(store, {
        ...suite,
        cases: cases.map((row) => (row.id === incident.id ? { ...row, inputHash } : row)),
      });
      await expect(
        verifyVenueRepair(store, { ...context, candidateParser, suiteHash: badSuiteHash }),
      ).rejects.toThrow('Baseline replay could not run against the frozen graph');
      await expect(
        verifyVenueRepair(store, {
          ...context,
          candidateParser,
          compilerDirectory: join(root, 'missing-compiler'),
        }),
      ).rejects.toThrow(
        /^Candidate graph replay unavailable: isolation or compilation did not pass/,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  180_000,
);
