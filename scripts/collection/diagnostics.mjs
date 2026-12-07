import { createHash } from 'node:crypto';
import { eventRowCounts } from '../../apps/event-collector/dist/parsing/event-rows.js';
import { criticalFieldLosses } from '../../apps/event-collector/dist/sources/critical-fields.js';
import { stableJson } from '../../apps/event-collector/dist/storage/master.js';
import { optionalPresenceFields } from '../../apps/event-collector/dist/observability/telemetry.js';
import { incidentCodePriority, validTraceId } from './incident-triage.mjs';
import { firstIncidentFailure } from './incident-evidence.mjs';
// The projection excludes raw messages, URL queries, excerpts and response content.
const identifier = (value) =>
  typeof value === 'string' && /^[a-z0-9][a-z0-9:._-]{0,127}$/.test(value) ? value : '[redacted]';
const code = (value) =>
  typeof value === 'string' && /^[a-z][a-z0-9-]{0,95}$/.test(value) ? value : '[redacted]';
const uniqueDiagnostics = (diagnostics) => [
  ...new Map(diagnostics.map((d) => [code(d.code), d])).values(),
];
const hash = (value) => (typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) ? value : null);
export const safeDiagnosticCodes = (reasons) =>
  [...new Set(reasons.map((reason) => code(reason.code)))].slice(0, 32);

export function eventRowsMarkdown(collection, registry) {
  const counts = new Map();
  for (const provider of collection.results) {
    const venue = registry.providers.find((p) => p.id === provider.providerId).venueId;
    const rows = counts.get(venue) ?? { listed: 0, accepted: 0, dropped: 0 };
    const { listed, accepted, dropped } = eventRowCounts(provider.sources);
    rows.listed += listed;
    rows.accepted += accepted;
    rows.dropped += dropped.length;
    counts.set(venue, rows);
  }
  return [
    '### Event rows by venue',
    '',
    '| Venue | Listed | Accepted rows | Dropped |',
    '| --- | ---: | ---: | ---: |',
    ...[...counts].map(
      ([venue, { listed, accepted, dropped }]) =>
        `| ${identifier(venue)} | ${listed} | ${accepted} | ${dropped} |`,
    ),
    '',
    'Accepted rows passed row validation; a venue-level rejection can still prevent promotion.',
    '',
    '',
  ].join('\n');
}

export function compareFieldPresence(current, previousRuns) {
  const drops = new Map();
  const deltas = new Map();
  for (const row of current.providers) {
    if (row.status !== 'accepted' || !row.fieldPresence || !row.recordCount) continue;
    const prior = previousRuns
      .findLast((run) =>
        run.providers.some((p) => p.providerId === row.providerId && p.status === 'accepted'),
      )
      ?.providers.find((p) => p.providerId === row.providerId);
    if (!prior?.fieldPresence || !prior.recordCount) continue;
    const fields = [];
    const changes = {};
    for (const field of optionalPresenceFields) {
      const before = prior.fieldPresence[field];
      const after = row.fieldPresence[field];
      if (before === undefined || after === undefined) continue;
      // Health stores ratios. Compare counts to make exactly 50 points non-alerting.
      const beforeCount = Math.round(before * prior.recordCount);
      const afterCount = Math.round(after * row.recordCount);
      const difference = afterCount * prior.recordCount - beforeCount * row.recordCount;
      const denominator = row.recordCount * prior.recordCount;
      changes[field] = difference / denominator;
      if (2 * difference < -denominator) fields.push({ field, before, after });
    }
    if (fields.length) drops.set(row.providerId, fields);
    if (Object.keys(changes).length) deltas.set(row.providerId, changes);
  }
  return { drops, deltas };
}

// The incident handoff gets safe identities, codes, counts and opaque hashes;
// request URLs, diagnostic text and response content stay in the checkpoint.
export function incidentSummary(
  collection,
  registry,
  dossierKeys = new Map(),
  presenceDrops = new Map(),
  traceId,
  failedRequests,
) {
  const providers = new Map(registry.providers.map((p) => [p.id, p]));
  const sources = new Map(registry.sources.map((s) => [s.id, s]));
  return {
    schemaVersion: 1,
    ...(validTraceId(traceId) ? { traceId } : {}),
    providers: collection.results.map((p) => {
      const definition = providers.get(p.providerId);
      const accepted = p.disposition === 'accepted';
      const sourceFailures = p.sources
        .filter((s) => s.status !== 'success')
        .flatMap((s) => s.diagnostics)
        .filter((d) => incidentCodePriority(d.code));
      // Transport symptoms can be omitted by the whole-provider gate. Keep them
      // ahead of secondary coverage warnings so truncation cannot hide a block.
      const transport = [...p.reasons, ...sourceFailures]
        .filter((d) => incidentCodePriority(d.code) > 1)
        .sort((a, b) => incidentCodePriority(b.code) - incidentCodePriority(a.code));
      const codes = accepted
        ? p.sources.some((s) =>
            s.diagnostics.some((d) => d.code === 'baseline-review-auto-accepted'),
          )
          ? ['baseline-review-auto-accepted']
          : []
        : safeDiagnosticCodes([
            ...p.reasons.filter((d) => d.code === 'baseline-review'),
            ...transport,
            ...p.reasons,
            ...sourceFailures,
          ]);
      const reviews =
        !accepted && p.disposition === 'quarantined' && codes.includes('baseline-review')
          ? p.reasons.filter((d) => d.code === 'baseline-review')
          : [];
      const fingerprint = reviews.length === 1 && hash(reviews[0].message);
      const versions = new Set(p.sources.map((s) => s.adapterVersion));
      const [version] = versions;
      // A dossier can contain only a sample. Use the report's own affirmative
      // coverage proof for every required source, never the presence of a dossier.
      const completeGraph =
        !accepted &&
        definition.sourceIds.length > 0 &&
        definition.sourceIds.every((id) =>
          p.sources.some(
            (s) =>
              s.sourceId === id &&
              s.scopeComplete &&
              s.scopeEvidence?.length &&
              s.partitions?.length &&
              s.partitions.every((partition) => partition.complete),
          ),
        );
      const identity =
        versions.size === 1 &&
        typeof version === 'string' &&
        /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(version) &&
        definition.sourceIds.every((id) =>
          p.sources.some(
            (s) => s.sourceId === id && s.adapterVersion === sources.get(id)?.adapterVersion,
          ),
        )
          ? { adapterVersion: version }
          : {
              providerDefinitionSha256: createHash('sha256')
                .update(stableJson([definition, definition.sourceIds.map((id) => sources.get(id))]))
                .digest('hex'),
            };
      const { accepted: observations, dropped } = eventRowCounts(p.sources);
      const fieldDrops = presenceDrops.get(p.providerId);
      const { url: _privateRequestUrl, ...firstFailure } = accepted
        ? {}
        : firstIncidentFailure(p, failedRequests?.get(p.providerId));
      return {
        providerId: p.providerId,
        venueId: definition.venueId,
        accepted,
        codes,
        ...(!accepted && { firstFailure }),
        ...identity,
        ...(completeGraph ? { completeGraph: true } : {}),
        ...(fingerprint ? { baselineFingerprint: fingerprint } : {}),
        ...(!accepted && hash(dossierKeys.get(p.providerId))
          ? { dossierKey: dossierKeys.get(p.providerId) }
          : {}),
        observations,
        requests: p.sources.reduce((count, source) => count + source.requestCount, 0),
        ...(dropped.length
          ? {
              droppedRows: dropped.map((row) => {
                const evidence = row.evidence[0];
                return {
                  code: code(row.code),
                  sourceId: identifier(evidence.sourceId),
                  row: Number(evidence.locator.slice('row:'.length)),
                  captureHash: hash(evidence.captureHash),
                };
              }),
            }
          : {}),
        ...(fieldDrops && { fieldDrops }),
      };
    }),
  };
}

export function sourceDiagnostics(collection) {
  const rejected = collection.results.filter((p) => p.disposition !== 'accepted');
  return {
    runId: identifier(collection.runId),
    rejectedProviderCount: rejected.length,
    providersTruncated: rejected.length > 32,
    providers: rejected.slice(0, 32).map((p) => ({
      providerId: identifier(p.providerId),
      disposition: code(p.disposition),
      sourcesTruncated: p.sources.length > 16,
      sources: p.sources.slice(0, 16).map((s) => ({
        sourceId: identifier(s.sourceId),
        status: code(s.status),
        scopeComplete: s.scopeComplete,
        requestCount: s.requestCount,
        observationCount: s.observations.length,
        diagnosticCount: s.diagnostics.length,
        distinctDiagnosticCount: uniqueDiagnostics(s.diagnostics).length,
        diagnosticsTruncated: uniqueDiagnostics(s.diagnostics).length > 32,
        diagnostics: uniqueDiagnostics(s.diagnostics)
          .slice(0, 32)
          .map((d) => ({
            code: code(d.code),
            evidenceCount: d.evidence.length,
            evidenceTruncated: d.evidence.length > 4,
            evidence: d.evidence.slice(0, 4).map((e) => ({ captureHash: hash(e.captureHash) })),
          })),
      })),
    })),
  };
}

/** Only dates, loss categories and hashed identity/evidence escape; no raw facts. */
export function criticalLossProjection(source, baseline) {
  const prior = new Map(baseline.observations.map((o) => [o.identity.occurrenceKey, o]));
  const losses = [];
  const inside = (day, scope) =>
    day === null
      ? null
      : scope.kind === 'all-published' ||
        ((scope.from === null || day >= scope.from) && (scope.to === null || day <= scope.to));
  for (const after of source.observations) {
    const before = prior.get(after.identity.occurrenceKey);
    if (!before) continue;
    const fields = criticalFieldLosses(before, after);
    if (!fields.length) continue;
    const beforeDate = before.facts.schedule.show?.localDate ?? null,
      afterDate = after.facts.schedule.show?.localDate ?? null;
    losses.push({
      identitySha256: createHash('sha256').update(after.identity.occurrenceKey).digest('hex'),
      beforeDate,
      afterDate,
      beforeInRequestedScope: inside(beforeDate, source.requestedScope),
      afterInRequestedScope: inside(afterDate, source.requestedScope),
      lostFields: fields,
      beforeCaptureHashes: [...new Set(before.evidence.map((e) => hash(e.captureHash)))].slice(
        0,
        4,
      ),
      afterCaptureHashes: [...new Set(after.evidence.map((e) => hash(e.captureHash)))].slice(0, 4),
    });
  }
  return {
    baselineRunId: identifier(baseline.runId),
    lossCount: losses.length,
    truncated: losses.length > 16,
    records: losses.slice(0, 16),
  };
}
