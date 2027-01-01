import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SourceOutcomeSchema } from '@raus-in-berlin/events';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  runVerifiedGeneratedRepair,
  simulateVerifiedGeneratedRepair,
  verifyVenueRepair,
} from '../acceptance/venue-repair-verification.js';
import { generatedProviders } from '../dist/generated-venues/index.js';
import { canonical, createMaintenanceStore, digest } from '../dist/maintenance/candidates.js';
import { liveGeneratedRepairJournalKey } from '../dist/maintenance/generated-repair-budget.js';
import { HOSTED_LEGACY_REPLAY_IMAGE } from '../dist/maintenance/isolation.js';
import {
  ReplayInputSchema,
  VenueBundleResponseSchema,
} from '../dist/maintenance/venue-contract.js';
import {
  freezeVenueReplaySuite,
  VenueReplayReportSchema,
} from '../dist/maintenance/venue-replay.js';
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
    reportHostedIsolationOnFailure();
    const root = await mkdtemp(join(tmpdir(), 'ble-656-'));
    try {
      const store = createMaintenanceStore(join(root, '.local/event-collector/maintenance/repair'));
      const entry = generatedProviders.find(
        ({ version }) => version === 'bka-theater-programme-v11',
      );
      const { bundle, registry } = await entry!.load();
      const bundleHash = await store.save(VenueBundleResponseSchema, bundle);
      const publicRows = z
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
      // The active installed replay covers additions to the public fixture. This
      // historical v11 repair compares the six cases reviewed for that repair.
      const rows = publicRows.filter(({ id }) => Object.hasOwn(splits, id));
      expect(rows.map(({ id }) => id).sort()).toEqual(Object.keys(splits).sort());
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
        finishedAt: new Date(Date.parse(incident.input.referenceTime) + 2000).toISOString(),
      });
      const { body: coldBody, ...pageMetadata } = page!;
      const coldInput = {
        ...incident.input,
        previous,
        responses: [{ ...pageMetadata, fetchedAt: incident.input.referenceTime }],
      };
      const pinCold = (input: unknown, expectedFailure: unknown) =>
        digest(canonical({ input, expectedFailure }));
      const coldEvidenceHash = pinCold(coldInput, expectedFailure);
      const cases = await Promise.all(
        rows.map(async ({ id, input, expected }) => {
          const response = input.responses[0]!;
          const { body, ...metadata } = response;
          let frozen: unknown = input;
          if (id === incident.id) {
            expect(await store.put(body)).toBe(metadata.captureHash);
            frozen = coldInput;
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
        coldEvidenceHash,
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
      const journal = fakeRepairJournal();
      const fake = fakeRepairTransport({
        parser: candidateParser,
        async onCompletion(body) {
          const messages = body.messages as { role: string; content: string }[];
          expect(messages.find(({ role }) => role === 'user')?.content).toBe(
            canonical(approval.publicEvidence),
          );
          expect(journal.ledgers()[0]?.attempts).toMatchObject([
            { state: 'reserved', reservedNanoUsd: '1250000000' },
          ]);
        },
      });
      const result = await simulateVerifiedGeneratedRepair({
        decision: 'parser-layout',
        store,
        journalStore: journal.runner(),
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
        coldEvidenceHash,
        expectedFailureHash: digest(canonical(expectedFailure)),
        installedCases: 6,
      });
      const report = await store.load(proof.replayHash, VenueReplayReportSchema);
      expect(report.outcome).toBe('passed');
      expect(report.suiteHash).toBe(proof.candidateSuiteHash);
      expect(proof.candidateSuiteHash).not.toBe(suiteHash);
      expect(report.results.map(({ id }) => id)).toEqual(rows.map(({ id }) => id));

      const liveApproval = {
        ...approval,
        incidentKey: coldEvidenceHash,
        pricing: {
          ...syntheticRepairPricing,
          id: 'live-path-offline-fixture',
          fixedNanoUsd: '0',
          inputNanoUsdPerToken: '4000',
          outputNanoUsdPerToken: '10000',
          inputProtocolOverheadTokens: 8192,
        },
      };
      const cold = {
        input: coldInput,
        body: Buffer.from(coldBody),
        expectedFailure,
        coldEvidenceHash,
      };
      const paidJournal = fakeRepairJournal(undefined, liveGeneratedRepairJournalKey);
      const apiKey = 'fake-dedicated-key-for-offline-test';
      const good = fakeRepairTransport({
        expectedKey: apiKey,
        parser: candidateParser,
        cost: 0.045506,
        onCompletion(body) {
          expect(body).toMatchObject({ max_tokens: 8192, reasoning: { effort: 'medium' } });
          expect(body).not.toHaveProperty('max_completion_tokens');
          const messages = body.messages as { role: string; content: string }[];
          expect(messages.find(({ role }) => role === 'user')?.content).toBe(
            canonical(liveApproval.publicEvidence),
          );
          expect(paidJournal.ledgers()[0]?.attempts).toMatchObject([
            { state: 'reserved', identity: { settings: { timeoutMs: 120_000 } } },
          ]);
        },
      });
      const options = {
        decision: 'parser-layout' as const,
        store,
        journalStore: paidJournal.runner(),
        apiKey,
        cold,
        incidentId: context.incidentId,
        compilerDirectory: context.compilerDirectory,
        approval: liveApproval,
        approvedHash: digest(canonical(liveApproval)),
      };
      const offlineFetch = globalThis.fetch;
      vi.stubGlobal('fetch', good.fetcher);
      let verified;
      try {
        await expect(
          runVerifiedGeneratedRepair({ ...options, decision: 'healthy' }),
        ).resolves.toEqual({ status: 'skipped' });
        await expect(
          runVerifiedGeneratedRepair({
            ...options,
            cold: { ...cold, body: Buffer.from('other bytes') },
          }),
        ).rejects.toThrow('Cold response bytes differ');
        const underpriced = {
          ...liveApproval,
          pricing: { ...liveApproval.pricing, outputNanoUsdPerToken: '9999' },
        };
        await expect(
          runVerifiedGeneratedRepair({
            ...options,
            approval: underpriced,
            approvedHash: digest(canonical(underpriced)),
          }),
        ).rejects.toThrow('Live repair requires current conservative Anthropic pricing');
        await expect(
          runVerifiedGeneratedRepair({
            ...options,
            compilerDirectory: join(root, 'missing-compiler'),
          }),
        ).rejects.toThrow('Pinned repair compiler preflight failed');
        expect(good.calls).toEqual([]);
        expect(paidJournal.state.writes).toBe(0);
        verified = await runVerifiedGeneratedRepair(options);
        expect(verified.status).toBe('verified-model-output');
        if (verified.status !== 'verified-model-output')
          throw new Error('Live path did not issue a verified receipt');
        expect(verified.parser).toBe(candidateParser);
        expect(verified.proof).toMatchObject({ suiteHash, coldEvidenceHash, installedCases: 6 });
        expect(paidJournal.ledgers()[0]?.attempts).toMatchObject([
          { state: 'settled', knownNanoUsd: '45506000' },
        ]);
        expect(good.calls).toEqual(['/api/v1/credits', '/api/v1/key', '/api/v1/chat/completions']);

        const overlyBroad = fakeRepairTransport({
          expectedKey: apiKey,
          parser: baseline.replace(guard, ''),
          cost: 0.045506,
        });
        vi.stubGlobal('fetch', overlyBroad.fetcher);
        const second = { ...liveApproval, attempt: 2 };
        const bad = await runVerifiedGeneratedRepair({
          ...options,
          approval: second,
          approvedHash: digest(canonical(second)),
        });
        expect(bad).toMatchObject({
          status: 'verification-failed',
          evidence: { charge: 'known' },
          error: { cause: { failed: [{ id: 'contradictory-card-month' }] } },
        });
        expect(bad).not.toHaveProperty('modelReceiptHash');
        expect(overlyBroad.calls).toEqual(good.calls);

        const ambiguous = fakeRepairTransport({
          expectedKey: apiKey,
          parser: candidateParser,
          cost: null,
        });
        vi.stubGlobal('fetch', ambiguous.fetcher);
        const third = { ...liveApproval, attempt: 3 };
        const held = await runVerifiedGeneratedRepair({
          ...options,
          approval: third,
          approvedHash: digest(canonical(third)),
        });
        expect(held).toMatchObject({ status: 'accounting-hold', evidence: { charge: 'unknown' } });
        expect(held).not.toHaveProperty('modelReceiptHash');
        expect(paidJournal.ledgers()[0]?.attempts[2]).toMatchObject({
          state: 'unknown',
          knownNanoUsd: null,
        });
      } finally {
        vi.stubGlobal('fetch', offlineFetch);
      }

      // Exercise the unchanged staging consumer on the private receipt from the live path.
      const { modelReceiptHash, proof: liveProof } = verified;
      const repository = join(root, 'base');
      const collector = 'apps/event-collector/';
      const generated = collector + 'src/generated-venues/bka-theater/';
      const fixturePath = 'tests/fixtures/bka-theater/programme-v1-replay.json';
      const replayPath = 'tests/bka-theater-generated-replay.test.ts';
      const policyPath = 'scripts/model-policy/venues/bka-theater.json';
      const readRepo = (path: string) => readFile(new URL(`../../../${path}`, import.meta.url));
      const { promotionHash } = JSON.parse(
        (await readRepo(`${generated}${entry!.version}/installation.json`)).toString(),
      );
      for (const path of [
        ...['adapter.ts', 'bundle.json', 'installation.json', 'parser.mjs'].map(
          (file) => `${generated}${entry!.version}/${file}`,
        ),
        collector + 'src/maintenance/generated-adapter-template.json',
        collector + fixturePath,
        collector + replayPath,
        policyPath,
      ]) {
        const destination = join(repository, path);
        await mkdir(dirname(destination), { recursive: true });
        const bytes = await readRepo(path);
        if (path === collector + replayPath) {
          // Installed replays such as Slaughterhouse wrap the URL arguments.
          const source = bytes.toString();
          const wrapped = source.replace(
            `new URL('./${fixturePath.slice('tests/'.length)}', import.meta.url)`,
            `new URL(\n './${fixturePath.slice('tests/'.length)}',\n import.meta.url,\n )`,
          );
          expect(wrapped).not.toBe(source);
          await writeFile(destination, wrapped);
        } else {
          await writeFile(destination, bytes);
        }
      }
      await mkdir(join(repository, collector, 'src/venues'));
      await writeFile(join(repository, collector, 'src/venues/placeholder'), 'Fixture tree');
      await writeFile(
        join(repository, generated, 'catalog.json'),
        canonical({
          rows: [
            {
              slug: entry!.slug,
              providerId: entry!.providerId,
              version: entry!.version,
              promotionHash,
              active: true,
            },
          ],
        }),
      );
      const git = (...args: string[]) =>
        execFileSync('git', args, { cwd: repository, encoding: 'utf8' }).trim();
      git('init', '--quiet');
      git('add', '.');
      git(
        '-c',
        'user.name=Offline Test',
        '-c',
        'user.email=offline@example.invalid',
        'commit',
        '--quiet',
        '-m',
        'Fixture baseline',
      );
      const { stageModelSuccessor } = await vi.importActual<{
        stageModelSuccessor(input: Record<string, unknown>): Promise<{
          workerReportHash: string;
          outcome: string;
          replayTests: string[];
          files: string[];
          reviewHandoff: { filesHash: string };
        }>;
      }>('../../../scripts/collection/stage-agent-successor.mjs');
      const publicBytes = canonical(
        rows.filter(({ input }) => input.runId !== incident.input.runId),
      );
      const stage = (modelReceiptHash: string, override: Record<string, unknown> = {}) =>
        stageModelSuccessor({
          ...context,
          store,
          proof: liveProof,
          modelReceiptHash,
          repository,
          candidateParser,
          approvedParserHash: digest(candidateParser),
          baseCommit: git('rev-parse', 'HEAD'),
          predecessorPromotionHash: promotionHash,
          version: 'offline-repair-v1',
          publicFixture: { path: fixturePath, bytes: publicBytes, sha256: digest(publicBytes) },
          outputDirectory: join(root, 'staged'),
          cold,
          ...override,
        });
      const pin = (value: unknown) => store.put(canonical(value));
      await expect(stage(await pin(result.receipt))).rejects.toThrow('settled model-output');
      const liveShape = { ...result.receipt, origin: 'model-output', productionEligible: true };
      await expect(stage(await pin(liveShape))).rejects.toThrow(
        'differs from the approved request',
      );
      const settled = JSON.parse((await store.blob(modelReceiptHash)).toString());
      const response = JSON.parse((await store.blob(settled.responseHash!)).toString());
      const wrongResponse = { ...response, id: 'different-generation' };
      await expect(
        stage(await pin({ ...settled, responseHash: await pin(wrongResponse) })),
      ).rejects.toThrow('differs from the settled generation');
      const unknown = JSON.parse((await store.blob(settled.ledgerHash)).toString());
      Object.assign(unknown.attempts[0], { state: 'unknown', knownNanoUsd: null });
      Object.assign(unknown.attempts[0].settlement, { charge: 'unknown' });
      unknown.attempts[0].settlement.metadata.costUsd = null;
      await expect(
        stage(await pin({ ...settled, ledgerHash: await pin(unknown) })),
      ).rejects.toThrow('no accounting holds');
      await expect(
        stage(await pin(settled), {
          candidateParser: candidateParser + '\n',
          approvedParserHash: digest(candidateParser + '\n'),
        }),
      ).rejects.toThrow('differ from the authored repair');
      const wrongReplayHash = await store.save(VenueReplayReportSchema, {
        ...report,
        suiteHash,
      });
      await expect(
        stage(await pin(settled), { proof: { ...liveProof, replayHash: wrongReplayHash } }),
      ).rejects.toThrow('receipt names a different suite');
      await expect(
        stage(await pin(settled), {
          cold: {
            ...cold,
            expectedFailure: { ...expectedFailure, finishedAt: expectedFailure.startedAt },
          },
        }),
      ).rejects.toThrow('Cold evidence differs from the verifier receipt');
      await expect(
        stage(await pin(settled), {
          cold: { ...cold, coldEvidenceHash: undefined },
          proof: { ...liveProof, coldEvidenceHash: undefined },
        }),
      ).rejects.toThrow('Cold evidence differs from the verifier receipt');
      await expect(readFile(join(root, 'staged', collector, fixturePath))).rejects.toMatchObject({
        code: 'ENOENT',
      });

      const staged = await stage(modelReceiptHash);
      expect(staged).toMatchObject({
        outcome: 'reviewed-generated-transition',
        replayTests: [replayPath],
        privateCases: 6,
        publicCases: 4,
      });
      const publicReport = await readFile(
        join(root, 'staged', generated, 'offline-repair-v1/worker-receipt.json'),
        'utf8',
      );
      expect(digest(publicReport)).toBe(staged.workerReportHash);
      expect(JSON.parse(publicReport)).toMatchObject({
        model: 'anthropic/claude-sonnet-5.6',
        provider: 'Anthropic',
        ledgerHash: settled.ledgerHash,
        responseHash: settled.responseHash,
        parserHash: digest(candidateParser),
        fixtureHash: digest(publicBytes),
      });
      expect(publicReport).not.toContain(response.id);
      expect(await readFile(join(root, 'staged', collector, fixturePath), 'utf8')).toBe(
        publicBytes,
      );
      expect(git('status', '--porcelain')).toBe('');

      const checkout = join(root, 'review');
      const base = git('rev-parse', 'HEAD');
      const main = 'refs/remotes/origin/main';
      git('update-ref', main, base);
      git('config', 'user.name', 'Offline Test');
      git('config', 'user.email', 'offline@example.invalid');
      git('worktree', 'add', '--quiet', '--detach', checkout, base);
      const reviewGit = (...args: string[]) =>
        execFileSync('git', args, { cwd: checkout, encoding: 'utf8' }).trim();
      const trusted = join(root, 'trusted-stage.json');
      const directory = join(root, 'staged');
      await writeFile(trusted, JSON.stringify(staged));
      const args = [
        fileURLToPath(
          new URL('../../../scripts/collection/prepare-repair-review.mjs', import.meta.url),
        ),
        directory,
        trusted,
        checkout,
      ];
      const review = () => spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 10000 });
      const refused = (reason: string) => {
        const result = review();
        expect(result.status, result.stderr).toBe(1);
        expect(result.stdout).toBe('');
        expect(result.stderr).toContain(reason);
        expect(reviewGit('branch', '--list', 'repair-review/*')).toBe('');
        expect(reviewGit('rev-parse', 'HEAD')).toBe(base);
      };
      const newer = git('commit-tree', `${base}^{tree}`, '-p', base, '-m', 'New trusted base');
      git('update-ref', main, newer);
      refused('stale against origin/main');
      git('update-ref', main, base);
      await writeFile(join(checkout, 'untracked'), 'synthetic local data');
      refused('Review checkout is dirty');
      await rm(join(checkout, 'untracked'));
      await writeFile(join(directory, 'private-ledger.json'), 'synthetic excluded ledger');
      refused('Stage has an unexpected entry');
      await rm(join(directory, 'private-ledger.json'));
      const fixture = join(directory, collector, fixturePath);
      await rm(fixture);
      refused('Stage has a missing entry');
      // Matching bytes at a link target do not make the stage a regular file tree.
      const outsideFixture = join(root, 'fixture-copy.json');
      await writeFile(outsideFixture, publicBytes);
      await symlink(outsideFixture, fixture);
      refused('Expected a regular stage file');
      await rm(fixture);
      await writeFile(fixture, publicBytes + '\n');
      refused('Stage bytes differ from trusted staging result');
      // Even matching inventory pins cannot replace the policy's receipt binding.
      const alteredPins = await Promise.all(
        [...staged.files]
          .sort()
          .map(async (path) => [path, digest(await readFile(join(directory, path)))]),
      );
      await writeFile(
        trusted,
        JSON.stringify({
          ...staged,
          reviewHandoff: { ...staged.reviewHandoff, filesHash: digest(canonical(alteredPins)) },
        }),
      );
      refused('Missing or mismatched settled parser repair receipt');
      await writeFile(fixture, publicBytes);
      await writeFile(trusted, JSON.stringify(staged));
      const receipt = join(directory, generated, 'offline-repair-v1/worker-receipt.json');
      await writeFile(receipt, publicReport.replace(settled.ledgerHash, '0'.repeat(64)));
      refused('Stage bytes differ from trusted staging result');
      await writeFile(receipt, publicReport);
      await writeFile(trusted, JSON.stringify({ ...staged, workerReportHash: '0'.repeat(64) }));
      refused('Stage worker receipt differs from trusted staging result');
      await writeFile(trusted, JSON.stringify(staged));

      const transfer = review();
      expect(transfer.status, transfer.stderr).toBe(0);
      const { branch, commit } = JSON.parse(transfer.stdout);
      expect(JSON.parse(transfer.stdout)).toMatchObject({
        baseCommit: base,
        created: true,
        outcome: 'reviewed-generated-transition',
        replayTests: [replayPath],
      });
      expect(reviewGit('rev-parse', `refs/heads/${branch}`, `${commit}^`)).toBe(
        `${commit}\n${base}`,
      );
      const expectedPaths = [
        ...[
          'adapter.ts',
          'bundle.json',
          'installation.json',
          'parser.mjs',
          'worker-receipt.json',
        ].map((file) => `${generated}offline-repair-v1/${file}`),
        `${generated}catalog.json`,
        policyPath,
        collector + fixturePath,
      ].sort();
      expect(reviewGit('diff', '--name-only', base, commit).split('\n')).toEqual(expectedPaths);
      for (const path of expectedPaths) {
        expect(
          execFileSync('git', ['cat-file', 'blob', `${commit}:${path}`], { cwd: checkout }),
        ).toEqual(await readFile(join(directory, path)));
      }
      expect(reviewGit('rev-parse', 'HEAD')).toBe(base);
      expect(reviewGit('status', '--porcelain')).toBe('');
      const retry = review();
      expect(retry.status, retry.stderr).toBe(0);
      expect(JSON.parse(retry.stdout)).toMatchObject({ branch, commit, created: false });
      git('update-ref', `refs/heads/${branch}`, newer, commit);
      const conflict = review();
      expect(conflict.status).toBe(1);
      expect(conflict.stderr).toContain('Review branch already exists with different contents');
      expect(reviewGit('rev-parse', `refs/heads/${branch}`)).toBe(newer);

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
        verifyVenueRepair(store, {
          ...context,
          candidateParser,
          expectedFailure: wrongFailure,
          coldEvidenceHash: pinCold(coldInput, wrongFailure),
        }),
      ).rejects.toThrow('Baseline did not reproduce the expected failure');
      const { coldEvidenceHash: _pin, ...ordinaryContext } = context;
      await expect(
        verifyVenueRepair(store, { ...ordinaryContext, candidateParser }),
      ).rejects.toThrow('Baseline did not reproduce the expected failure');
      const equalClock = { ...expectedFailure, finishedAt: expectedFailure.startedAt };
      await expect(
        verifyVenueRepair(store, { ...context, candidateParser, expectedFailure: equalClock }),
      ).rejects.toThrow('Recorded clock must be bound to the cold graph and failure');
      const afterFinish = structuredClone(coldInput);
      afterFinish.responses[0]!.fetchedAt = new Date(
        Date.parse(expectedFailure.finishedAt) + 1,
      ).toISOString();
      const afterFinishHash = await store.put(canonical(afterFinish));
      await expect(
        verifyVenueRepair(store, {
          ...context,
          candidateParser,
          suiteHash: await freezeVenueReplaySuite(store, {
            ...suite,
            cases: cases.map((row) =>
              row.id === incident.id ? { ...row, inputHash: afterFinishHash } : row,
            ),
          }),
          coldEvidenceHash: pinCold(afterFinish, expectedFailure),
        }),
      ).rejects.toThrow('Recorded cold capture falls outside the source clock');
      const badGraph = structuredClone(incident.input);
      badGraph.responses[0]!.representation = 'json';
      const inputHash = await store.put(canonical(badGraph));
      const badSuiteHash = await freezeVenueReplaySuite(store, {
        ...suite,
        cases: cases.map((row) => (row.id === incident.id ? { ...row, inputHash } : row)),
      });
      await expect(
        verifyVenueRepair(store, {
          ...ordinaryContext,
          candidateParser,
          suiteHash: badSuiteHash,
        }),
      ).rejects.toThrow('Baseline replay could not run against the frozen graph');
      await expect(
        verifyVenueRepair(store, {
          ...context,
          candidateParser,
          expectedFailure: equalClock,
          coldEvidenceHash: pinCold(coldInput, equalClock),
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
