import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { RunIdSchema, SourceOutcomeSchema, type SourceOccurrence } from '@raus-in-berlin/events';
import { z } from 'zod';
import { collect, type CollectResult, type CollectServices } from '../dist/collector/collect.js';
import { DetailedReportSchema } from '../dist/collector/report.js';
import { ReplayInputSchema } from '../dist/maintenance/venue-contract.js';
import { canonical, digest } from '../dist/maintenance/venue-data.js';
import { type SourceTransport } from '../dist/sources/transport.js';

type Installation = {
  adapter: CollectServices['adapters'][string];
  registry: CollectServices['registry'];
};
const suite = z
  .array(
    z.strictObject({
      id: z.string().min(1),
      input: ReplayInputSchema,
      expected: SourceOutcomeSchema,
    }),
  )
  .min(1);
const responseEdit = z.strictObject({
  response: z.number().int().nonnegative(),
  before: z.string().min(1),
  after: z.string().min(1),
});
const acceptancePlan = z.strictObject({
  seedCase: z.string().min(1),
  change: responseEdit.extend({
    corroboratingEdits: z.array(responseEdit).min(1).optional(),
    occurrenceKey: z.string().min(1),
    title: z.string().min(1),
  }),
});
type Input = z.infer<typeof ReplayInputSchema>;

function frozenTransport(responses: Input['responses'], referenceTime: string, failLast = false) {
  for (const response of responses)
    assert.equal(digest(response.body), response.captureHash, 'Saved response hash mismatch');
  let next = 0,
    fault = false,
    mismatch = false;
  const get: SourceTransport['get'] = async (url, _signal, _budget, representation) => {
    const response = responses[next];
    if (
      !response ||
      (response.requestedUrl ?? response.url) !== url ||
      response.representation !== (representation ?? null)
    ) {
      mismatch = true;
      throw Error('Unexpected offline request (network denied)');
    }
    next++;
    const injected = failLast && next === responses.length;
    fault ||= injected;
    return {
      url: response.url,
      status: injected ? 503 : response.status,
      contentType: response.contentType,
      body: Buffer.from(response.body),
      attempts: response.attempts ?? 1,
      capturedAt: response.fetchedAt ?? referenceTime,
      ...(response.safePaginationHeaders && {
        safePaginationHeaders: response.safePaginationHeaders,
      }),
      capture: { sha256: response.captureHash, bodyPath: 'offline', provenancePath: 'offline' },
    };
  };
  return {
    transport: { get },
    verify() {
      assert(
        !mismatch && next === responses.length,
        `Expected ${responses.length} saved requests, matched ${next}; unexpected request: ${mismatch}`,
      );
      assert.equal(fault, failLast, 'Required-response fault did not fire');
    },
  };
}

export class ReplayOutcomeMismatch extends Error {}

export async function replayCases(
  installed: Installation,
  cases: unknown,
  recordedFinish?: string,
) {
  const rows = suite.parse(cases);
  assert(recordedFinish === undefined || rows.length === 1, 'Recorded clock requires one case');
  assert.equal(new Set(rows.map(({ id }) => id)).size, rows.length, 'Duplicate replay case ID');
  const [source] = installed.registry.sources;
  assert(
    source && installed.registry.sources.length === 1,
    'This replay harness expects one required source graph',
  );
  for (const { id, input, expected } of rows) {
    let outcome;
    try {
      assert.equal(input.sourceId, source.id, 'Case belongs to a different source');
      const replay = frozenTransport(input.responses, input.referenceTime);
      outcome = await installed.adapter.collect(
        { runId: RunIdSchema.parse(input.runId), scope: input.scope },
        {
          transport: replay.transport,
          clock: () => recordedFinish ?? input.referenceTime,
          ...(recordedFinish !== undefined && { referenceTime: input.referenceTime }),
          ...(input.previous && { previousSources: new Map([[input.sourceId, input.previous]]) }),
        },
      );
      replay.verify();
    } catch (error) {
      throw Error(`Replay ${id}: ${error instanceof Error ? error.message : String(error)}`, {
        cause: error,
      });
    }
    if (
      outcome.disposition !== (expected.status === 'success' ? 'accepted' : 'quarantined') ||
      canonical(outcome.sources) !==
        canonical([{ ...expected, adapterVersion: source.adapterVersion }])
    )
      throw new ReplayOutcomeMismatch(
        `Replay ${id}: Outcome differs from the independent expectation`,
      );
  }
  return rows.length;
}

const sourceFacts = (rows: SourceOccurrence[]) =>
  rows
    .map(({ id, identity, facts, payloadHash, eventUrl, detailUrl, ticketUrls }) => ({
      id,
      identity,
      facts,
      payloadHash,
      eventUrl,
      detailUrl,
      ticketUrls,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
function reviewedMaster(result: CollectResult) {
  assert(
    result.exitCode !== 1 && result.committed && result.reportPath && result.master,
    `Scratch collection did not commit and report (${result.diagnostics.map((d) => d.code).join(', ')})`,
  );
  return result.master;
}
function accepted(result: CollectResult) {
  const master = reviewedMaster(result);
  assert.equal(
    result.summary.accepted,
    1,
    `Provider not accepted (${result.collection?.results.flatMap((r) => r.reasons.map((d) => d.code)).join(', ')})`,
  );
  assert.equal(result.summary.identityReviews, 0, 'Collection produced identity reviews');
  return master;
}
const stableFacts = (master: ReturnType<typeof reviewedMaster>) => ({
  sources: sourceFacts(master.sourceOccurrences),
  canonical: master.occurrences
    .map(({ id, aliases, sourceOccurrenceIds, facts }) => ({
      id,
      aliases,
      sourceOccurrenceIds,
      facts,
    }))
    .sort((a, b) => a.id.localeCompare(b.id)),
  identity: master.identity,
});

export async function venueAcceptance({
  installed,
  cases,
  plan,
  evidence,
  live,
  setStep,
}: {
  installed: Installation;
  cases: unknown;
  plan: unknown;
  evidence: string;
  live: boolean;
  setStep: (step: string) => void;
}) {
  const config = acceptancePlan.parse(plan);
  const seed = suite.parse(cases).find(({ id }) => id === config.seedCase);
  assert(
    seed?.expected.status === 'success' &&
      seed.expected.observations.length &&
      seed.input.responses.length,
    'Choose a successful, nonempty seed graph',
  );
  assert(
    installed.registry.sources.length === 1 &&
      seed.input.sourceId === installed.registry.sources[0]?.id,
    'The seed must target the venue’s one required source',
  );
  assert(
    seed.input.previous === null &&
      seed.input.responses.every(({ status }) => status >= 200 && status < 300),
    'The seed must have no previous outcome and a successful required-response prefix',
  );

  const { adapter, registry } = installed;
  const { id, venueId } = adapter.definition;
  const run = async (directory: string, input?: Input, failLast = false) => {
    const root = join(evidence, directory);
    const clock = input ? () => input.referenceTime : () => new Date().toISOString();
    const replay = input && frozenTransport(input.responses, input.referenceTime, failLast);
    const scope = input?.scope;
    const result = await collect(
      {
        venueIds: [venueId],
        ...(scope?.kind === 'all-published' && { allPublished: true }),
        ...(scope?.kind === 'date-bounded' && {
          ...(scope.from && { from: scope.from }),
          ...(scope.to && { to: scope.to }),
        }),
      },
      {
        registry,
        adapters: { [id]: adapter },
        clock,
        allocateRunId: () => `run:venue-accept-${randomUUID()}`,
        paths: {
          masterPath: join(root, 'master.json'),
          captureDirectory: join(root, 'captures'),
          reportDirectory: join(root, 'reports'),
          ledgerDirectory: join(root, 'ledgers'),
        },
        ...(replay && { createRuntime: () => ({ transport: replay.transport, clock }) }),
        // Never inject classification credentials or use defaultServices (shared state).
      },
    );
    if (result.exitCode !== 1) replay?.verify();
    return result;
  };

  setStep('collect');
  const native = live
    ? {
        eventCount: accepted(await run('native')).occurrences.length,
        // SourceTransport writes content hashes here, including coverage-only pages.
        captureHashes: (await readdir(join(evidence, 'native', 'captures', 'sha256'))).sort(),
      }
    : null;
  const first = await run('saved', seed.input);
  const baseline = accepted(first);
  assert.equal(
    canonical(sourceFacts(first.collection!.results[0]!.sources[0]!.observations)),
    canonical(sourceFacts(seed.expected.observations)),
    'Collected facts differ from the seed oracle',
  );

  setStep('replay');
  const replayed = await replayCases(installed, cases);

  setStep('repeat run');
  const repeat = await run('saved', seed.input);
  const repeated = accepted(repeat);
  assert.notEqual(repeat.runId, first.runId, 'Repeat reused the first run ID');
  assert.equal(
    canonical(stableFacts(repeated)),
    canonical(stableFacts(baseline)),
    'Identical evidence changed source or canonical facts/identity',
  );
  assert(
    repeated.sourceOccurrences.every((row) => row.lastConfirmedRunId === repeat.runId),
    'Repeat did not retain current observation provenance',
  );

  const { occurrenceKey, title, corroboratingEdits = [], ...change } = config.change;
  const edits = [change, ...corroboratingEdits];
  const input = structuredClone(seed.input);
  for (const { response, before, after } of edits) {
    const changedResponse = input.responses[response];
    assert(
      changedResponse && before !== after && changedResponse.body.split(before).length === 2,
      'Semantic control must replace a unique string in the specified response',
    );
    changedResponse.body = changedResponse.body.replace(before, () => after);
  }
  for (const response of new Set(edits.map((edit) => edit.response))) {
    const changedResponse = input.responses[response]!;
    const hash = digest(changedResponse.body);
    assert.notEqual(
      hash,
      changedResponse.captureHash,
      'Semantic control did not change the response hash',
    );
    changedResponse.captureHash = hash;
  }
  const changed = sourceFacts(accepted(await run('changed', input)).sourceOccurrences);
  const original = sourceFacts(baseline.sourceOccurrences);
  const target = original.findIndex((row) => row.identity.occurrenceKey === occurrenceKey);
  assert(
    target >= 0 && original[target]!.facts.title !== title,
    'Semantic control must identify a seed occurrence and change its title',
  );
  assert.deepEqual(
    changed.map((row) => row.id),
    original.map((row) => row.id),
    'Title change churned observation IDs',
  );
  assert.equal(changed[target]!.facts.title, title, 'Changed source title was not collected');
  assert.notEqual(
    changed[target]!.payloadHash,
    original[target]!.payloadHash,
    'Changed title did not change the payload fingerprint',
  );
  assert.equal(
    canonical(changed.filter((_, i) => i !== target)),
    canonical(original.filter((_, i) => i !== target)),
    'Semantic control changed unrelated observations',
  );

  setStep('required-response fault');
  // Offer a changed fact before the fault only when every corroborating edit arrives first.
  const changeInPrefix = edits.every(({ response }) => response < seed.input.responses.length - 1);
  const failed = await run('saved', changeInPrefix ? input : seed.input, true);
  const preserved = reviewedMaster(failed);
  const outcome = failed.collection?.results[0];
  assert(
    outcome?.disposition === 'quarantined' && outcome.acceptedPartitions.length === 0,
    'Terminal required response failure did not quarantine the provider',
  );
  assert(
    outcome.sources[0]?.diagnostics.some(({ code }) => code === 'source-http-503'),
    `Expected the injected HTTP 503 diagnostic; got ${outcome.sources.flatMap((row) => row.diagnostics.map((d) => d.code)).join(', ')}`,
  );
  assert.equal(
    canonical(stableFacts(preserved)),
    canonical(stableFacts(repeated)),
    'Quarantine changed prior source or canonical facts/identity',
  );
  assert.equal(
    canonical(preserved.sourceOccurrences),
    canonical(repeated.sourceOccurrences),
    'Quarantine changed prior confirmation or source evidence',
  );
  const report = DetailedReportSchema.parse(JSON.parse(await readFile(failed.reportPath!, 'utf8')));
  assert.equal(
    report.collection.results[0]?.disposition,
    'quarantined',
    'Persisted report missed quarantine',
  );
  assert.equal(
    report.summary.missing,
    0,
    'Quarantine incorrectly marked prior occurrences missing',
  );
  assert.equal(
    report.summary.stale,
    repeated.occurrences.length,
    'Quarantine did not mark prior occurrences stale',
  );
  const candidates = report.collection.results[0]!.sources.flatMap(
    ({ observations }) => observations,
  );
  assert.equal(
    canonical(candidates),
    canonical(outcome.sources.flatMap(({ observations }) => observations)),
    'Persisted report lost quarantined source observations',
  );

  return {
    collect: live ? 'native + saved graph' : 'saved graph only',
    ...(native && { native }),
    replayed,
    stableObservations: original.length,
    changedPayloads: 1,
    verifiedFaultPrefix: seed.input.responses.length - 1,
    quarantinedObservations: candidates.length,
    quarantinedChangedObservation: candidates.some(
      (row) => row.identity.occurrenceKey === occurrenceKey && row.facts.title === title,
    ),
  };
}
