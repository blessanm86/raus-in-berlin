import { SourceOutcomeSchema, type Diagnostic, type SourceOutcome } from '@raus-in-berlin/events';
import { optionalFieldLoss } from '../parsing/event-rows.js';
import { crawlSource, presence, type CrawlRequest, type CrawlServices } from './coverage.js';
import { optionalFieldLosses, requiredFieldLosses } from './critical-fields.js';
import { markSourceIncomplete } from './incomplete.js';

const finding = (code: string, evidence: Diagnostic['evidence'] = [], blocking = true) => ({
  diagnostic: { code, message: code.replaceAll('-', ' '), evidence },
  blocking,
});

/** Compare observations after the caller has validated the baseline binding. */
export function* legacyBaselineFindings(outcome: SourceOutcome, baseline: SourceOutcome) {
  const current = new Map(outcome.observations.map((row) => [row.identity.occurrenceKey, row]));
  for (const old of baseline.observations) {
    const row = current.get(old.identity.occurrenceKey);
    if (!row) continue;
    if (requiredFieldLosses(old, row).length)
      yield finding('critical-field-loss-review', row.evidence);
    if (optionalFieldLosses(old, row).some((field) => field.startsWith('notice:')))
      yield finding('optional-field-loss', row.evidence, false);
    for (const diagnostic of optionalFieldLoss(old, row)) yield { diagnostic, blocking: false };
  }
  if (baseline.observations.length >= 10) {
    if (outcome.observations.length < baseline.observations.length * 0.7)
      yield finding('count-drop-review');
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
        yield finding(`field-regression-${field}`, [], field === 'location' || field === 'show');
  }
}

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
  const mismatch =
    baseline.sourceId !== request.source.id ||
    baseline.adapterVersion !== request.source.adapterVersion ||
    baseline.status !== 'success' ||
    before.kind !== after.kind ||
    (before.kind === 'date-bounded' &&
      after.kind === 'date-bounded' &&
      (before.from !== after.from || before.to !== after.to));
  const findings = mismatch
    ? [finding('baseline-scope-mismatch')]
    : legacyBaselineFindings(outcome, baseline);
  for (const { diagnostic, blocking } of findings) {
    outcome.diagnostics.push(diagnostic);
    outcome.partitions[0]?.warnings.push(diagnostic);
    if (blocking) markSourceIncomplete(outcome);
  }
  return outcome;
}
