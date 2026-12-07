import { z } from 'zod';
import {
  CoveragePartitionSchema,
  InstantSchema,
  ProviderIdSchema,
  ProviderResultSchema,
  RunIdSchema,
  type CollectionReport,
  type ProviderRegistry,
} from '@raus-in-berlin/events';
import { presence } from '../sources/coverage.js';
import type { SourceRedirectObservation } from '../collector/report.js';

const rowsPerProvider = 16;
const termination = CoveragePartitionSchema.shape.termination;
const version = z.string().regex(/^[a-zA-Z0-9._-]{1,64}$/);
const ratio = z.number().min(0).max(1);
const providerRow = z.strictObject({
  providerId: ProviderIdSchema.refine((id) => id.length <= 130),
  status: ProviderResultSchema.shape.disposition,
  recordCount: z.int().nonnegative(),
  fieldPresence: z
    .strictObject({
      description: ratio,
      location: ratio,
      lifecycle: ratio,
      availability: ratio,
      showTime: ratio,
      show: ratio,
      // Old checkpoints never measured these; absence is not zero presence.
      doors: ratio.optional(),
      end: ratio.optional(),
      tickets: ratio.optional(),
      labels: ratio.optional(),
    })
    .nullable(),
  terminationReasons: z.array(termination).min(1).max(termination.options.length),
  adapterVersions: z.array(version),
  durationMs: z.int().nonnegative(),
  redirectHops: z.int().nonnegative().optional(),
});
type HealthRow = z.infer<typeof providerRow>;
const unique = (ids: readonly string[]) => new Set(ids).size === ids.length;
export const VenueHealthRunSchema = z
  .strictObject({
    runId: RunIdSchema.refine((id) => id.length <= 125),
    finishedAt: InstantSchema,
    providers: z.array(providerRow).min(1),
  })
  .refine((run) => unique(run.providers.map((p) => p.providerId)));
export const VenueHealthHistorySchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    runs: z.array(VenueHealthRunSchema),
  })
  .refine((history) => unique(history.runs.map((run) => run.runId)))
  .refine((history) => {
    const counts = new Map<HealthRow['providerId'], number>();
    for (const run of history.runs) {
      for (const row of run.providers) {
        const count = (counts.get(row.providerId) ?? 0) + 1;
        if (count > rowsPerProvider) return false;
        counts.set(row.providerId, count);
      }
    }
    return true;
  }, 'Too many venue health rows for one provider');

export type HealthRun = z.infer<typeof VenueHealthRunSchema>;
type HealthHistory = z.infer<typeof VenueHealthHistorySchema>;

/** Project the validated final report, never the previous good programme or raw diagnostics. */
export function venueHealthRun(
  report: CollectionReport,
  sourceRedirects: readonly SourceRedirectObservation[] = [],
): HealthRun {
  return VenueHealthRunSchema.parse({
    runId: report.runId,
    finishedAt: report.finishedAt,
    providers: report.results.map((provider) => {
      const observations = provider.sources.flatMap((s) => s.observations);
      const counts = {
        ...presence(observations),
        doors: observations.filter((o) => o.facts.schedule.doors != null).length,
        end: observations.filter((o) => o.facts.schedule.end != null).length,
        tickets: observations.filter((o) => (o.currentTicketUrls ?? o.ticketUrls).length > 0)
          .length,
        labels: observations.filter((o) => o.facts.sourceLabels.length > 0).length,
      };
      const definition = report.registry.providers.find((p) => p.id === provider.providerId)!;
      const sources = definition.sourceIds.map((id) =>
        provider.sources.find((s) => s.sourceId === id),
      );
      const reasons = sources.flatMap((s) =>
        s?.partitions.length ? s.partitions.map((p) => p.termination) : ['unknown'],
      );
      const versions = report.registry.sources
        .filter((s) => definition.sourceIds.includes(s.id))
        .map((s) => s.adapterVersion)
        .filter((v) => version.safeParse(v).success);
      const redirects = sourceRedirects.filter((row) => row.providerId === provider.providerId);
      return {
        providerId: provider.providerId,
        status: provider.disposition,
        recordCount: observations.length,
        fieldPresence: observations.length
          ? Object.fromEntries(
              Object.entries(counts).map(([field, count]) => [field, count / observations.length]),
            )
          : null,
        terminationReasons: [...new Set(reasons)].sort(),
        adapterVersions: [...new Set(versions)].sort(),
        durationMs: Date.parse(provider.finishedAt) - Date.parse(provider.startedAt),
        ...(redirects.length
          ? { redirectHops: redirects.reduce((sum, row) => sum + row.redirectHops, 0) }
          : {}),
      };
    }),
  });
}

/** History is ordered by checkpoint append, not by a provider or runner clock. */
export function appendVenueHealth(
  history: HealthHistory,
  run: HealthRun,
  registry: ProviderRegistry,
  maxBytes: number,
): HealthHistory {
  if (history.runs.some((existing) => existing.runId === run.runId)) return history;
  let bytes = Buffer.byteLength(JSON.stringify({ schemaVersion: 1, runs: [run] })) + 1;
  if (bytes > maxBytes) throw new Error('Current venue health run exceeds checkpoint file limit');

  // After the current run, offer every active depth before any disabled depth.
  // Within each group, break ties by newest checkpoint first.
  const activeVenues = new Set(
    registry.venues.filter((v) => v.state === 'enabled').map((v) => v.id),
  );
  const priorityOffset = new Map(
    registry.providers.map((p) => [
      p.id,
      p.state === 'enabled' && activeVenues.has(p.venueId) ? 0 : rowsPerProvider,
    ]),
  );
  const depth = new Map(run.providers.map((p) => [p.providerId, 1]));
  const byPriority: { index: number; row: HealthRow }[][] = Array.from(
    { length: 2 * rowsPerProvider },
    () => [],
  );
  for (let index = history.runs.length - 1; index >= 0; index--) {
    for (const row of history.runs[index]!.providers) {
      const offset = priorityOffset.get(row.providerId);
      if (offset === undefined) continue;
      const rank = depth.get(row.providerId) ?? 0;
      if (rank >= rowsPerProvider) continue;
      byPriority[offset + rank]!.push({ index, row });
      depth.set(row.providerId, rank + 1);
    }
  }

  const kept = new Map<number, Set<HealthRow>>();
  const truncated = new Set<HealthRow['providerId']>();
  for (const { index, row } of byPriority.flat()) {
    if (truncated.has(row.providerId)) continue;
    const rows = kept.get(index);
    // Count either a row separator or a run separator plus the run envelope.
    const cost =
      Buffer.byteLength(JSON.stringify(row)) +
      1 +
      (rows ? 0 : Buffer.byteLength(JSON.stringify({ ...history.runs[index]!, providers: [] })));
    if (bytes + cost > maxBytes) {
      truncated.add(row.providerId); // Keep a suffix, not a gap followed by an older row.
      continue;
    }
    bytes += cost;
    if (rows) rows.add(row);
    else kept.set(index, new Set([row]));
  }
  const runs = history.runs.flatMap((previous, index) => {
    const rows = kept.get(index);
    return rows
      ? [{ ...previous, providers: previous.providers.filter((row) => rows.has(row)) }]
      : [];
  });
  return VenueHealthHistorySchema.parse({ schemaVersion: 1, runs: [...runs, run] });
}

export function venueHealthMarkdown(history: HealthHistory): string {
  const byProvider = new Map<HealthRow['providerId'], HealthRow[]>();
  for (const run of [...history.runs].reverse()) {
    for (const provider of run.providers) {
      const recent = byProvider.get(provider.providerId);
      if (!recent) byProvider.set(provider.providerId, [provider]);
      else if (recent.length < 8) recent.push(provider);
    }
  }
  const width = Array.from(byProvider.values()).reduce(
    (max, recent) => Math.max(max, recent.length),
    0,
  );
  const columns = Array.from({ length: width }, (_, i) => (i === 0 ? 'Latest' : `−${i}`));
  const rows = [...byProvider.keys()].sort().map((id) => {
    const recent = byProvider.get(id)!;
    const latest = recent[0]!;
    const cells = columns.map((_, i) => {
      const row = recent[i];
      return row ? `${row.status} / ${row.recordCount}` : '—';
    });
    const fields =
      latest.status === 'accepted'
        ? '—'
        : latest.fieldPresence
          ? Object.entries(latest.fieldPresence)
              .flatMap(([field, fraction]) =>
                fraction === undefined ? [] : [`${field} ${(100 * fraction).toFixed(1)}%`],
              )
              .join(', ')
          : 'Unavailable';
    return `| \`${id}\` | ${[...cells, fields].join(' | ')} |`;
  });
  return [
    '### Venue health (status / records, newest first)',
    '',
    `| Provider | ${[...columns, 'Latest field presence (not accepted)'].join(' | ')} |`,
    `| ${Array.from({ length: width + 2 }, () => '---').join(' | ')} |`,
    ...rows,
    '',
    '',
  ].join('\n');
}

/** Record current-run points only. History is used to classify a repeat rejection, not exported. */
export function venueHealthGaugePoints(run: HealthRun, previousRuns: readonly HealthRun[] = []) {
  return run.providers.flatMap((p) => {
    const labels = { 'collector.provider.id': p.providerId };
    const previous = previousRuns
      .findLast(
        (r) => r.runId !== run.runId && r.providers.some((q) => q.providerId === p.providerId),
      )
      ?.providers.find((q) => q.providerId === p.providerId);
    const point = (
      name: string,
      value: number,
      unit: '1' | 'ms',
      attributes: Record<string, string> = labels,
    ) => ({ name: `collector.provider.run.${name}`, value, unit, attributes });
    return [
      point('records', p.recordCount, '1'),
      point('duration', p.durationMs, 'ms'),
      point(
        'rejectionStreak',
        p.status === 'accepted' ? 0 : !previous || previous.status === 'accepted' ? 1 : 2,
        '1',
      ),
      point('info', 1, '1', {
        ...labels,
        'collector.provider.status': p.status,
        'collector.termination.reason': p.terminationReasons.join(','),
        ...(p.adapterVersions.length
          ? { 'collector.adapter.version': p.adapterVersions.join(',') }
          : {}),
      }),
      // One instrument per fixed field so the meter's per-instrument label cap
      // does not multiply provider cardinality by the number of fields.
      ...Object.entries(p.fieldPresence ?? {}).flatMap(([field, value]) =>
        value === undefined ? [] : [point(`presence.${field}`, value, '1')],
      ),
    ];
  });
}
