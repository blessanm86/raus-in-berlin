import type { Diagnostic, EventFacts, EvidenceRef } from '@raus-in-berlin/events';

export type RowDropReason =
  'missing-title' | 'missing-date' | 'missing-event-url' | 'unresolved-relocation';

/** Use a one-based index in the captured listing, not text or URLs from the row. */
export function droppedRow(reason: RowDropReason, capture: EvidenceRef, index: number): Diagnostic {
  return {
    code: `row-dropped-${reason}`,
    message: reason.replaceAll('-', ' '),
    evidence: [{ ...capture, locator: `row:${index}`, excerpt: null }],
  };
}

/** Recognizers may still reject contradictory or invalid facts in a known notice. */
export function classifyNotice<T>(
  text: string,
  recognize: (text: string) => T | undefined,
  evidence: EvidenceRef,
): { recognized: T } | { notice: EventFacts['notices'][number]; diagnostic: Diagnostic } {
  const recognized = recognize(text);
  if (recognized !== undefined) return { recognized };
  return {
    notice: {
      kind: 'other',
      text,
      priorSchedule: null,
      priorLocationIds: [],
      replacementOccurrenceId: null,
      evidence: [evidence],
    },
    diagnostic: {
      code: 'unrecognized-status-notice',
      message: 'Unrecognized status text retained as a literal notice',
      evidence: [evidence],
    },
  };
}
