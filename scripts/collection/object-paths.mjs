import { sha256 } from '../checkpoints/store.mjs';
import { latestCollectionRun } from './source-run.mjs';
export const reportPath = (runId) => `data/runs/${sha256(runId)}.json`;
const stable = (value) =>
  JSON.stringify(value, (_key, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
export function berlinDate(now) {
  if (!Number.isFinite(Date.parse(now))) throw Error('Invalid operation time');
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(now));
}
/** Required reports only; never historic masters, captures or arbitrary archive traversal. */
export function operationReportPaths(master, { mode, now, venueId = '' }) {
  const ids = new Set();
  const latest = latestCollectionRun(master);
  if (latest) ids.add(latest.runId);
  if (mode === 'collect-and-publish') {
    const scope = { kind: 'date-bounded', from: berlinDate(now), to: null };
    for (const provider of master.registry.providers.filter((p) =>
      venueId ? p.venueId === venueId : p.state === 'enabled',
    )) {
      for (const sourceId of provider.sourceIds) {
        const prior = [...master.runs]
          .reverse()
          .find((r) =>
            r.results.some(
              (p) =>
                p.providerId === provider.id &&
                p.disposition === 'accepted' &&
                p.sources.some(
                  (s) => s.sourceId === sourceId && stable(s.requestedScope) === stable(scope),
                ),
            ),
          );
        if (prior) ids.add(prior.runId);
      }
    }
  }
  if (mode === 'verify-state' && latest) {
    for (const provider of latest.results.filter((p) => p.disposition !== 'accepted'))
      for (const source of provider.sources) {
        if (!source.diagnostics.some((d) => d.code === 'critical-field-loss-review')) continue;
        const prior = [...master.runs]
          .reverse()
          .find(
            (r) =>
              r.runId !== latest.runId &&
              r.results.some(
                (p) =>
                  p.providerId === provider.providerId &&
                  p.disposition === 'accepted' &&
                  p.sources.some(
                    (s) =>
                      s.sourceId === source.sourceId &&
                      stable(s.requestedScope) === stable(source.requestedScope),
                  ),
              ),
          );
        if (prior) ids.add(prior.runId);
      }
  }
  return [...ids].map(reportPath).sort();
}
