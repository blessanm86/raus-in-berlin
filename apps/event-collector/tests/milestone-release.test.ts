// Historical five-provider release fixtures use explicit all-published replay.
import { readFile, readdir, mkdir, cp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { fixture } from './helpers/five-provider-fixture.js';
import { runCollectorCli } from '../src/cli/app.js';
import { readBudgetLedger, exposureNanoUsd } from '../src/models/budget.js';
import {
  SONNET_MODEL,
  SONNET_PROVIDER,
  SONNET_CONTRACT_DIGEST,
  SONNET_CLASSIFICATION_VERSION,
  classificationAcceptanceSettingsHash,
} from '../src/events/classification/sonnet.js';
import { readMaster } from '../src/storage/recovery.js';

// Optional explicit local evidence destination. Ordinary tests leave no retained artifacts.
async function preserve(f: Awaited<ReturnType<typeof fixture>>, name: string) {
  const root = process.env.BLE62_EVIDENCE_ROOT;
  if (!root) return;
  await f.telemetry.flush();
  await mkdir(root, { recursive: true });
  await cp(f.directory, join(root, name), { recursive: true, errorOnExist: true, force: false });
  const master = (await readMaster(f.services.paths.masterPath)).master!;
  const reports = await Promise.all(
    (await readdir(f.services.paths.reportDirectory)).map(async (p) => {
      const r = JSON.parse(await readFile(join(f.services.paths.reportDirectory, p), 'utf8'));
      return {
        runId: r.collection.runId,
        summary: r.summary,
        committed: r.committed,
        attempts: r.attempts,
      };
    }),
  );
  const spans = f.spans.getFinishedSpans();
  await writeFile(
    join(root, name + '.summary.json'),
    JSON.stringify(
      {
        schemaVersion: 1,
        verifiedAt: new Date().toISOString(),
        mode: 'OFFLINE synthetic subset envelopes through genuine five adapters and CLI',
        physicalLiveRequests: 0,
        actualPaidModelCalls: 0,
        backendExports: 0,
        masterRevision: master.revision,
        sourceObservations: master.sourceOccurrences.length,
        canonicalOccurrences: master.occurrences.length,
        providerIds: f.services.registry.providers.map((p) => p.id),
        reports,
        exportedSpans: spans.length,
        exportedProviderIds: [
          ...new Set(
            spans
              .filter((s) => s.name === 'collector.provider')
              .map((s) => s.attributes['collector.provider.id']),
          ),
        ],
        traceIds: [...new Set(spans.map((s) => s.spanContext().traceId))],
      },
      null,
      2,
    ) + '\n',
    { flag: 'wx' },
  );
}
async function cli(f: Awaited<ReturnType<typeof fixture>>, args: string[]) {
  const stdout: string[] = [],
    stderr: string[] = [];
  const code = await runCollectorCli(args[0] === 'collect' ? [...args, '--all-published'] : args, {
    createServices: async () => f.services,
    io: { stdout: (s) => stdout.push(s), stderr: (s) => stderr.push(s) },
  });
  return { code, stdout: stdout.join(''), stderr: stderr.join('') };
}
it('releases five genuine adapters through Stricli collect, validated master, detailed report, snapshot and correlated local spans; mixed outage/layout preserves prior facts', async () => {
  const f = await fixture(true),
    first = await cli(f, ['collect']);
  expect(first.code).toBe(2);
  expect(first.stderr).toBe('');
  const summary = JSON.parse(first.stdout);
  expect(summary.committed).toBe(true);
  expect(summary.summary.accepted).toBe(5);
  expect(summary.summary.identityReviews).toBe(0);
  const before = (await readMaster(f.services.paths.masterPath)).master!;
  expect(
    new Set(before.sourceOccurrences.map((o) => o.identity.sourceId)).size,
  ).toBeGreaterThanOrEqual(7);
  const report = JSON.parse(await readFile(summary.reportPath, 'utf8'));
  expect(report.collection.results).toHaveLength(5);
  expect(report.attempts).toEqual([]);
  expect(
    report.collection.results.flatMap((p: { sources: { observations: unknown[] }[] }) =>
      p.sources.flatMap((s) => s.observations),
    ).length,
  ).toBe(before.sourceOccurrences.length);
  const snapshot = join(f.directory, 'public.json');
  expect((await cli(f, ['snapshot', '--output', snapshot])).code).toBe(0);
  expect(JSON.parse(await readFile(snapshot, 'utf8')).events.length).toBeGreaterThan(0);
  await f.telemetry.flush();
  const spans = f.spans.getFinishedSpans();
  expect(
    new Set(
      spans
        .filter((s) => s.name === 'collector.provider')
        .map((s) => s.attributes['collector.provider.id']),
    ),
  ).toEqual(new Set(f.services.registry.providers.map((p) => p.id)));
  for (const stage of [
    'run',
    'provider',
    'fetch',
    'discovery',
    'extraction',
    'validation',
    'reconciliation',
    'classification',
    'master',
    'report',
  ])
    expect(spans.some((s) => s.name === `collector.${stage}`)).toBe(true);
  f.malformSchokoladen();
  const original = f.services.createRuntime!;
  f.services.createRuntime = async (c) => {
    const r = await original(c),
      get = r.transport.get.bind(r.transport);
    return {
      ...r,
      transport: {
        get: (url, ...args) =>
          String(url).includes('kesselhaus.net')
            ? Promise.reject(Error('OFFLINE outage'))
            : get(url, ...args),
      },
    };
  };
  const failed = await cli(f, ['collect']);
  expect(failed.code).toBe(2);
  const result = JSON.parse(failed.stdout);
  expect(result.summary.accepted).toBe(3);
  expect(result.summary.rejected).toBe(2);
  const after = (await readMaster(f.services.paths.masterPath)).master!;
  for (const source of ['source:kesselhaus-programme', 'source:schokoladen-programme']) {
    const previous = before.sourceOccurrences.filter((o) => o.identity.sourceId === source);
    expect(previous.length).toBeGreaterThan(0);
    expect(after.sourceOccurrences.filter((o) => o.identity.sourceId === source)).toEqual(previous);
  }
  expect(f.model).not.toHaveBeenCalled();
  expect((await cli(f, ['snapshot', '--output', snapshot])).code).toBe(0);
  await preserve(f, 'five-provider-cli-mixed');
}, 30000);

it.each(['known', 'unknown'] as const)(
  'shares one durable five-dollar invocation across five adapters with %s charge through genuine SDK fake HTTP; dry-run never reserves',
  async (charge) => {
    const f = await fixture(true),
      settings = { ...f.services.classification!.settings, timeoutMs: 1000 };
    // These synthetic records exercise the gate only. No human review, paid canary, credential or market price is supplied.
    const review = {
      reviewer: 'OFFLINE FIXTURE ONLY',
      reviewedAt: '2026-10-18T00:00:00Z',
      evidenceRef: 'offline:no-human-or-paid-approval',
    };
    const fetcher = vi.fn(async (request: Request) => {
      const body = JSON.parse(await request.text());
      const envelope = JSON.parse(
        body.messages.find((m: { role: string }) => m.role === 'user').content,
      );
      return Response.json({
        id: 'gen:offline-release',
        model: SONNET_MODEL,
        provider: SONNET_PROVIDER,
        object: 'chat.completion',
        created: 1,
        system_fingerprint: null,
        choices: [
          {
            index: 0,
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: JSON.stringify({
                schemaVersion: 1,
                eventTypes: [],
                musicGenres: [],
                abstainedHeads: envelope.requestedHeads,
              }),
            },
          },
        ],
        usage: {
          prompt_tokens: 10,
          completion_tokens: 5,
          total_tokens: 15,
          cost: charge === 'known' ? 5 : null,
        },
      });
    });
    f.services.classification = {
      settings,
      language: null,
      apiKey: 'dummy-offline-not-a-key',
      fetcher,
      contractAcceptance: {
        schemaVersion: 1,
        contractDigest: SONNET_CONTRACT_DIGEST,
        promptVersion: SONNET_CLASSIFICATION_VERSION,
        model: SONNET_MODEL,
        provider: SONNET_PROVIDER,
        reasoningEffort: 'medium',
        semanticSettingsHash: classificationAcceptanceSettingsHash(settings),
        humanReview: review,
        paidCanary: review,
      },
      pricing: [
        {
          id: 'OFFLINE-fixed-five-dollar-bound',
          model: SONNET_MODEL,
          providers: [SONNET_PROVIDER],
          inputNanoUsdPerToken: '0',
          outputNanoUsdPerToken: '0',
          fixedNanoUsd: '5000000000',
          maxInputTokens: 1000000,
          maxOutputTokens: 10000,
          inputTokensPerWireByte: 1,
          inputProtocolOverheadTokens: 100,
          tokenBoundEvidence: 'OFFLINE synthetic upper bound',
          pricingEvidence: 'OFFLINE fixture, not a market price',
          reviewedBy: 'OFFLINE fixture',
          reviewedAt: '2026-01-01T00:00:00Z',
          validUntil: '2030-01-01T00:00:00Z',
          allChargesIncluded: true,
          outputCapIncludesReasoning: true,
        },
      ],
    };
    const dry = await cli(f, ['collect', '--dry-run']);
    expect(dry.code).toBe(2);
    expect(fetcher).not.toHaveBeenCalled();
    expect(await readdir(f.directory)).toEqual(['captures']);
    const result = await cli(f, ['collect']);
    expect(result.code).toBe(2);
    const output = JSON.parse(result.stdout);
    expect(output.committed).toBe(true);
    expect(output.summary.accepted).toBe(5);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const files = (await readdir(f.services.paths.ledgerDirectory)).filter(
      (p) => p.endsWith('.json') && !p.includes('.backup-'),
    );
    expect(files).toHaveLength(1);
    const ledger = (await readBudgetLedger(join(f.services.paths.ledgerDirectory, files[0]!)))!;
    expect(ledger.purpose).toBe('classification');
    expect(ledger.attempts).toHaveLength(1);
    expect(ledger.attempts[0]!.state).toBe(charge === 'known' ? 'settled' : 'unknown');
    expect(exposureNanoUsd(ledger)).toBe(5000000000n);
    const report = JSON.parse(await readFile(output.reportPath, 'utf8'));
    expect(report.attempts).toHaveLength(1);
    expect(report.attempts[0].reservationId).toBe(ledger.attempts[0]!.id);
    expect(report.attempts[0].identity).toEqual(ledger.attempts[0]!.identity);
    expect(
      report.classifications.some((c: { diagnostics: { code: string }[] }) =>
        c.diagnostics.some((d) => d.code === 'budget-unavailable'),
      ),
    ).toBe(true);
    const receipt = report.attempts[0].identity.attemptId;
    for (const c of report.classifications)
      expect(c.attemptIds.every((id: string) => id === receipt)).toBe(true);
    const master = (await readMaster(f.services.paths.masterPath)).master!;
    expect(master.sourceOccurrences.length).toBeGreaterThan(20);
    expect(output.summary.classificationUnknown).toBeGreaterThan(0);
    const providerFor = (occurrenceId: string) => {
      const o = master.occurrences.find((o) => o.id === occurrenceId)!;
      return f.services.registry.providers
        .filter((p) =>
          o.sourceOccurrenceIds.some((id) =>
            master.sourceOccurrences.some(
              (s) => s.id === id && p.sourceIds.includes(s.identity.sourceId),
            ),
          ),
        )
        .map((p) => p.id);
    };
    const billed = report.classifications.find((c: { attemptIds: string[] }) =>
      c.attemptIds.includes(receipt),
    );
    const billedProviders = providerFor(billed.occurrenceId);
    const denied = report.classifications.filter((c: { diagnostics: { code: string }[] }) =>
      c.diagnostics.some((d) => d.code === 'budget-unavailable'),
    );
    const deniedProviders = new Set<string>(
      denied.flatMap((c: { occurrenceId: string }) => providerFor(c.occurrenceId)),
    );
    expect(
      [...deniedProviders].filter((p) => !billedProviders.some((id) => id === p)).length,
    ).toBeGreaterThan(0);
    for (const c of denied)
      expect(
        master.occurrences.find((o) => o.id === c.occurrenceId)!.classification!.unresolvedHeads
          .length,
      ).toBeGreaterThan(0);
    await preserve(f, `five-provider-budget-${charge}`);
  },
  30000,
);
