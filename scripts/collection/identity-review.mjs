import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  MasterSchema,
  stableJson,
  summarizeRun,
} from '../../apps/event-collector/dist/storage/master.js';
import { DetailedReportSchema } from '../../apps/event-collector/dist/collector/report.js';
import { deriveSourceIdentity } from '../../apps/event-collector/dist/events/identity.js';
import { proposeReconciliation } from '../../apps/event-collector/dist/events/reconcile.js';
import { sha256 } from '../checkpoints/store.mjs';

export const reviewPlan = Object.freeze({
  runId: 'run:70507213-eae8-45e3-8e86-fd2faef2d665',
  masterSha256: '22b9bcfc28a22983bb37fb4e42bc6a39f7b4b23b18e45b7a9f081ab5d30383e7',
  reportSha256: 'd7e2573841a0ccf0107bf86f4992453b407f70249605132235d77a0e17ed6125',
  sourceCommit: '628a04b0e23cd5d0af73708593b359d5db3ee34e',
  engineFiles: {
    'apps/event-collector/src/events/identity.ts':
      '347f7a5631532ae3e9389c9d48721512c31850049ef3870f83e881a985c0605e',
    'apps/event-collector/src/events/reconcile.ts':
      '2fbba154b7fe0fbb7d42b405214c7642043bd703fe0376236b610fd7c25c991e',
  },
  pairs: [
    ['event:ec50388b-6c07-4d5f-93cb-b5548886a154', 'event:76d063eb-ea19-4936-8a68-f6a2f58634ec'],
    ['event:b811949b-0ff3-4a86-9136-de432d03ffeb', 'event:484a1d9f-b40f-4e1d-8382-c13982b469b4'],
  ],
});
const safeId = (v) =>
  typeof v === 'string' &&
  /^(event|observation|source|location|run):[a-z0-9][a-z0-9._-]{0,119}$/.test(v)
    ? v
    : '[redacted]';
const hash = (v) => (v == null ? null : sha256(stableJson(v)));
const bounded = (items, project, limit = 16) => ({
  count: items.length,
  truncated: items.length > limit,
  records: items.slice(0, limit).map(project),
});
const safeDate = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
const safeTime = (v) => (typeof v === 'string' && /^\d{2}:\d{2}$/.test(v) ? v : null);
const strengths = ['fallback', 'occurrence_url', 'native_performance_id'];

/** Allowlisted review facts only. Identity strings, titles, URLs, raw bodies and evidence excerpts stay private. */
export function observationProjection(o, master) {
  const health = master.lifecycle.observations.find((h) => h.observationId === o.id);
  return {
    observationId: safeId(o.id),
    sourceId: safeId(o.identity.sourceId),
    canonicalIds: bounded(
      master.occurrences.filter((c) => c.sourceOccurrenceIds.includes(o.id)),
      (c) => safeId(c.id),
    ),
    keyStrength: strengths.includes(o.identity.keyStrength) ? o.identity.keyStrength : null,
    fallbackKeyMatchesCurrentDerivation:
      o.identity.keyStrength === 'fallback'
        ? o.identity.occurrenceKey ===
          deriveSourceIdentity({
            sourceId: o.identity.sourceId,
            fallback: {
              url: o.eventUrl,
              localDate: o.facts.schedule.show?.localDate ?? null,
              localTime: o.facts.schedule.show?.localTime ?? null,
              locationIds: o.facts.locationIds,
            },
          }).occurrenceKey
        : null,
    keySha256: hash(o.identity.occurrenceKey),
    nativePerformanceSha256: hash(o.identity.nativePerformanceId),
    productionSha256: hash(o.identity.productionId),
    eventUrlSha256: hash(o.eventUrl),
    titleSha256: hash(o.facts.title),
    aliasKeyHashes: bounded(o.identity.aliases, hash),
    showDate: safeDate(o.facts.schedule.show?.localDate),
    showTime: safeTime(o.facts.schedule.show?.localTime),
    locations: bounded(o.facts.locationIds, safeId),
    health: ['current', 'missing', 'stale', 'unknown'].includes(health?.health)
      ? health.health
      : null,
    lastConfirmedRunId: o.lastConfirmedRunId == null ? null : safeId(o.lastConfirmedRunId),
    captureHashes: bounded(
      [...new Set(o.evidence.map((e) => e.captureHash).filter((v) => /^[a-f0-9]{64}$/.test(v)))],
      (v) => v,
    ),
  };
}
export function pairProjection(master, ids) {
  const occurrences = ids.map((id) => master.occurrences.find((c) => c.id === id));
  const observations = occurrences.map((c) =>
    c ? master.sourceOccurrences.filter((o) => c.sourceOccurrenceIds.includes(o.id)) : [],
  );
  const a = observations[0],
    b = observations[1];
  return {
    canonicalIds: ids.map(safeId),
    present: occurrences.map(Boolean),
    observations: observations.map((items) =>
      bounded(items, (o) => observationProjection(o, master)),
    ),
    // Equality is evidence to inspect, never a merge decision. Ignore nulls as shared identity evidence.
    shared: Object.fromEntries(
      ['nativePerformanceId', 'productionId', 'occurrenceKey'].map((field) => [
        field,
        a.some((x) =>
          b.some(
            (y) =>
              x.identity.sourceId === y.identity.sourceId &&
              x.identity[field] !== null &&
              x.identity[field] === y.identity[field],
          ),
        ),
      ]),
    ),
    sameEventUrl: a.some((x) => b.some((y) => x.eventUrl === y.eventUrl)),
    sameShow: a.some((x) =>
      b.some((y) => stableJson(x.facts.schedule.show) === stableJson(y.facts.schedule.show)),
    ),
  };
}

/** Pure historical replay; proposed state is deliberately never written. Random IDs are not historical identity evidence. */
export function replayReview(before, report, committed) {
  if (
    before.revision + 1 !== committed.revision ||
    stableJson(before.runs) !== stableJson(committed.runs.slice(0, -1)) ||
    stableJson(summarizeRun(report.collection)) !== stableJson(committed.runs.at(-1))
  )
    throw Error('Identity review history mismatch');
  const proposal = proposeReconciliation({ master: before, report: report.collection });
  const reviews = proposal.identity.reviews;
  return {
    reportedReviewCount: report.summary.identityReviews,
    reconstructedReviewCount: reviews.length,
    countMatches: reviews.length === report.summary.identityReviews,
    reviews: bounded(reviews, (r) => ({
      reason: ['weak-change', 'similar-cross-source', 'conflicting-strong-evidence'].includes(
        r.reason,
      )
        ? r.reason
        : null,
      observations: bounded(r.observationIds, (id) => {
        const o =
          proposal.identity.observations.find((o) => o.id === id) ??
          proposal.identity.quarantined.find((o) => o.id === id);
        if (!o) return { unavailable: true };
        const retained = committed.sourceOccurrences.filter(
          (x) =>
            x.identity.sourceId === o.identity.sourceId &&
            x.identity.occurrenceKey === o.identity.occurrenceKey,
        );
        return {
          facts: observationProjection(o, before),
          retainedMatches: bounded(retained, (x) => observationProjection(x, committed)),
        };
      }),
    })),
  };
}

export async function reviewIdentity(root, current, plan = reviewPlan) {
  const data = join(root, 'data');
  const committedBytes = await readFile(join(data, `master.json.backup-${plan.masterSha256}.json`));
  if (sha256(committedBytes) !== plan.masterSha256)
    throw Error('Pinned identity master hash mismatch');
  const committed = MasterSchema.parse(JSON.parse(committedBytes));
  const reportBytes = await readFile(join(data, 'runs', sha256(plan.runId) + '.json'));
  if (sha256(reportBytes) !== plan.reportSha256)
    throw Error('Pinned identity report hash mismatch');
  const report = DetailedReportSchema.parse(JSON.parse(reportBytes));
  if (
    !report.committed ||
    report.collection.runId !== plan.runId ||
    committed.runs.at(-1)?.runId !== plan.runId
  )
    throw Error('Pinned identity run mismatch');
  const baselines = [];
  for (const name of await readdir(data)) {
    if (!/^master\.json\.backup-[a-f0-9]{64}\.json$/.test(name)) continue;
    const bytes = await readFile(join(data, name));
    // Check the cheap envelope before full validation of a historical candidate.
    const candidate = JSON.parse(bytes);
    if (
      candidate.revision !== committed.revision - 1 ||
      stableJson(candidate.runs) !== stableJson(committed.runs.slice(0, -1)) ||
      stableJson(candidate.registry) !== stableJson(report.collection.registry)
    )
      continue;
    if (sha256(bytes) !== name.slice(19, -5)) throw Error('Identity baseline hash mismatch');
    baselines.push({ bytes, master: MasterSchema.parse(candidate) });
  }
  if (baselines.length !== 1) throw Error('Unique preceding identity master unavailable');
  const replay = replayReview(baselines[0].master, report, committed);
  const engineFiles = [];
  for (const [path, expected] of Object.entries(plan.engineFiles ?? {})) {
    const actual = sha256(await readFile(path));
    engineFiles.push({
      path,
      historicalSha256: expected,
      replaySha256: actual,
      matches: actual === expected,
    });
  }
  return {
    ticket: 'BLE-195',
    originalRunId: plan.runId,
    historicalMasterSha256: plan.masterSha256,
    historicalReportSha256: plan.reportSha256,
    baselineMasterSha256: sha256(baselines[0].bytes),
    replayQualification:
      'current-engine retained-input replay; reported count is historical; allocated replay IDs are not historical IDs',
    durableReviewQueue: false,
    engineFiles,
    ...replay,
    originalPairs: plan.pairs.map((ids) => pairProjection(committed, ids)),
    currentPairs: plan.pairs.map((ids) => pairProjection(current, ids)),
  };
}
