import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  domain,
  report as first,
} from '../../apps/event-collector/tests/fixtures/storage-domain.ts';
import {
  MasterSchema,
  summarizeRun,
  stableJson,
} from '../../apps/event-collector/dist/storage/master.js';
import { proposeReconciliation } from '../../apps/event-collector/dist/events/reconcile.js';
import { deriveSourceIdentity } from '../../apps/event-collector/dist/events/identity.js';
import { sha256 } from '../checkpoints/store.mjs';
import {
  observationProjection,
  pairProjection,
  replayReview,
  reviewIdentity,
} from './identity-review.mjs';

function fixture() {
  const before = MasterSchema.parse({
    ...structuredClone(domain),
    revision: 1,
    registry: first.registry,
    runs: [summarizeRun(first)],
    identity: {
      schemaVersion: 1,
      assignments: [
        { observationId: domain.sourceOccurrences[0].id, canonicalId: domain.occurrences[0].id },
      ],
      overrides: [],
      claims: [],
      redirects: [],
    },
    lifecycle: { schemaVersion: 1, observations: [], archive: [] },
  });
  const collection = JSON.parse(
    JSON.stringify(first)
      .replaceAll('run:fixture', 'run:next')
      .replaceAll('2026-10-18T', '2026-10-19T'),
  );
  const incoming = collection.results[0].sources[0].observations[0];
  incoming.id = 'observation:changed';
  incoming.facts.schedule.show.localDate = '2026-10-26';
  incoming.identity = deriveSourceIdentity({
    sourceId: incoming.identity.sourceId,
    fallback: {
      url: incoming.eventUrl,
      localDate: '2026-10-26',
      localTime: null,
      locationIds: incoming.facts.locationIds,
    },
  });
  const committed = proposeReconciliation({ master: before, report: collection }).master;
  const report = {
    schemaVersion: 1,
    committed: true,
    commitOutcome: 'committed',
    collection,
    summary: {
      requestedProviders: ['provider:fixture'],
      accepted: 1,
      rejected: 0,
      additions: 1,
      updates: 0,
      missing: 1,
      stale: 0,
      identityReviews: 1,
      classificationPending: 0,
      classificationUnknown: 0,
      accountingPending: 0,
      modelNeeded: 0,
      knownCoverageGaps: [],
    },
    diagnostics: [],
    classifications: [],
    attempts: [],
    retainedCandidates: [],
    quarantinedIdentities: [],
    rejectedCandidates: [],
    reconciliationDiagnostics: [],
  };
  return { before, committed, report };
}

test('historical replay recovers the weak-date-change pair without rewriting retained state', () => {
  const { before, committed, report } = fixture(),
    original = stableJson({ before, committed, report });
  const out = replayReview(before, report, committed);
  assert.equal(out.reportedReviewCount, 1);
  assert.equal(out.reconstructedReviewCount, 1);
  assert.equal(out.countMatches, true);
  assert.equal(out.reviews.records[0].reason, 'weak-change');
  assert.deepEqual(
    out.reviews.records[0].observations.records.map((o) => o.facts.showDate),
    ['2026-10-25', '2026-10-26'],
  );
  assert.deepEqual(
    out.reviews.records[0].observations.records.map((o) => o.retainedMatches.count),
    [1, 1],
  );
  assert.equal(stableJson({ before, committed, report }), original);
  report.summary.identityReviews = 2;
  assert.equal(replayReview(before, report, committed).countMatches, false);
  committed.runs[0].runId = 'run:wrong';
  assert.throws(() => replayReview(before, report, committed), /history mismatch/);
});

test('projection bounds all variable records and excludes private content, including identity keys and schedule prose', () => {
  const { before } = fixture(),
    o = structuredClone(before.sourceOccurrences[0]);
  o.identity.occurrenceKey = 'https://private.invalid/?token=SECRET';
  o.identity.nativePerformanceId = 'SECRET';
  o.identity.productionId = 'SECRET';
  o.identity.aliases = Array(30).fill('SECRET');
  o.eventUrl = 'https://private.invalid/SECRET';
  o.facts.title = 'SECRET';
  o.id = 'observation:https://SECRET';
  o.facts.schedule.show.rawText = 'SECRET';
  o.facts.schedule.show.localTime = 'SECRET';
  o.evidence = [{ captureHash: 'a'.repeat(64), excerpt: 'SECRET' }, { captureHash: 'SECRET' }];
  const out = observationProjection(o, before);
  assert.equal(out.observationId, '[redacted]');
  assert.equal(out.showTime, null);
  assert.equal(out.aliasKeyHashes.count, 30);
  assert.equal(out.aliasKeyHashes.records.length, 16);
  assert(out.aliasKeyHashes.truncated);
  assert.deepEqual(out.captureHashes.records, ['a'.repeat(64)]);
  assert.doesNotMatch(JSON.stringify(out), /SECRET|private.invalid|rawText|excerpt/);
});

test('null identities and absent canonicals are not shared native identity evidence', () => {
  const { before } = fixture();
  before.sourceOccurrences[0].identity.nativePerformanceId = null;
  const out = pairProjection(before, [before.occurrences[0].id, 'event:absent']);
  assert.deepEqual(out.present, [true, false]);
  assert.equal(out.shared.nativePerformanceId, false);
  assert.equal(out.sameShow, false);
});

async function savedFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'identity-review-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const f = fixture();
  await mkdir(join(root, 'data/runs'), { recursive: true });
  const beforeBytes = Buffer.from(stableJson(f.before)),
    committedBytes = Buffer.from(stableJson(f.committed)),
    reportBytes = Buffer.from(stableJson(f.report));
  const plan = {
    runId: 'run:next',
    masterSha256: sha256(committedBytes),
    reportSha256: sha256(reportBytes),
    pairs: [[f.before.occurrences[0].id, 'event:absent']],
  };
  const saveMaster = (bytes) =>
    writeFile(join(root, `data/master.json.backup-${sha256(bytes)}.json`), bytes);
  await saveMaster(beforeBytes);
  await saveMaster(committedBytes);
  await writeFile(join(root, 'data/runs', sha256(plan.runId) + '.json'), reportBytes);
  return { ...f, root, plan, saveMaster };
}

test('pinned restored evidence is read-only; unrelated historical registries do not weaken current restore validation', async (t) => {
  const f = await savedFixture(t),
    names = (await readdir(join(f.root, 'data'))).sort(),
    out = await reviewIdentity(f.root, f.committed, f.plan);
  assert.equal(out.reconstructedReviewCount, 1);
  assert.equal(out.durableReviewQueue, false);
  for (const name of names.filter((n) => n.startsWith('master.json.backup-')))
    assert.equal(sha256(await readFile(join(f.root, 'data', name))), name.slice(19, -5));
  assert.deepEqual((await readdir(join(f.root, 'data'))).sort(), names);
  const alternate = structuredClone(f.before);
  alternate.registry.sources[0].adapterVersion = 'different';
  await f.saveMaster(Buffer.from(stableJson(alternate)));
  assert.equal((await reviewIdentity(f.root, f.committed, f.plan)).reconstructedReviewCount, 1);
  const ambiguous = structuredClone(f.before);
  ambiguous.sourceOccurrences[0].payloadHash = 'b'.repeat(64);
  await f.saveMaster(Buffer.from(stableJson(ambiguous)));
  await assert.rejects(reviewIdentity(f.root, f.committed, f.plan), /Unique preceding/);
});

test('corrupt pinned report and missing preceding master fail closed', async (t) => {
  const f = await savedFixture(t);
  await assert.rejects(
    reviewIdentity(f.root, f.committed, { ...f.plan, reportSha256: '0'.repeat(64) }),
    /report hash mismatch/,
  );
  const beforePath = join(f.root, `data/master.json.backup-${sha256(stableJson(f.before))}.json`);
  await rm(beforePath);
  await assert.rejects(reviewIdentity(f.root, f.committed, f.plan), /Unique preceding/);
});
