import type { SourceOutcome } from '@raus-in-berlin/events';

/** Invalidate coverage proof without discarding captured records, diagnostics or terminal evidence. */
export function markSourceIncomplete(outcome: SourceOutcome): void {
  if (outcome.status !== 'failed') outcome.status = 'partial';
  outcome.scopeComplete = false;
  outcome.scopeEvidence = [];
  for (const partition of outcome.partitions) partition.complete = false;
}
