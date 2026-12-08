import { SourceOutcomeSchema, type Diagnostic } from '@raus-in-berlin/events';
import { optionalFieldLoss } from '../parsing/event-rows.js';
import { crawlSource, presence, type CrawlRequest, type CrawlServices } from './coverage.js';
import { optionalFieldLosses, requiredFieldLosses } from './critical-fields.js';
import { markSourceIncomplete } from './incomplete.js';

/** Keep legacy baseline policy outside the byte-pinned generated runtime. */
export async function crawlLegacyCoverage(
  { previous, ...request }: CrawlRequest,
  services: CrawlServices,
) {
  const outcome = await crawlSource(request, services);
  if (!previous || outcome.status === 'blocked') return outcome;

  const baseline = SourceOutcomeSchema.parse(previous);
  const before = baseline.requestedScope;
  const after = request.scope;
  const add = (code: string, evidence: Diagnostic['evidence'] = [], blocking = true) => {
    const diagnostic = { code, message: code.replaceAll('-', ' '), evidence };
    outcome.diagnostics.push(diagnostic);
    outcome.partitions[0]?.warnings.push(diagnostic);
    if (blocking) markSourceIncomplete(outcome);
  };
  if (
    baseline.sourceId !== request.source.id ||
    baseline.adapterVersion !== request.source.adapterVersion ||
    baseline.status !== 'success' ||
    before.kind !== after.kind ||
    (before.kind === 'date-bounded' &&
      after.kind === 'date-bounded' &&
      (before.from !== after.from || before.to !== after.to))
  ) {
    add('baseline-scope-mismatch');
    return outcome;
  }

  const current = new Map(outcome.observations.map((row) => [row.identity.occurrenceKey, row]));
  for (const old of baseline.observations) {
    const row = current.get(old.identity.occurrenceKey);
    if (!row) continue;
    if (requiredFieldLosses(old, row).length) add('critical-field-loss-review', row.evidence);
    if (optionalFieldLosses(old, row).some((field) => field.startsWith('notice:')))
      add('optional-field-loss', row.evidence, false);
    const warnings = optionalFieldLoss(old, row);
    outcome.diagnostics.push(...warnings);
    outcome.partitions[0]?.warnings.push(...warnings);
  }
  if (baseline.observations.length >= 10) {
    if (outcome.observations.length < baseline.observations.length * 0.7) add('count-drop-review');
    const old = presence(baseline.observations);
    const next = presence(outcome.observations);
    for (const field of [
      'location',
      'show',
      'description',
      'lifecycle',
      'availability',
      'showTime',
    ] as const)
      if (
        outcome.observations.length &&
        old[field] / baseline.observations.length - next[field] / outcome.observations.length > 0.3
      )
        add(`field-regression-${field}`, [], field === 'location' || field === 'show');
  }
  return outcome;
}
