import type { SourceOccurrence } from '@raus-in-berlin/events';

export function requiredFieldLosses(before: SourceOccurrence, after: SourceOccurrence): string[] {
  const lost: string[] = [];
  if (before.facts.title.trim() && !after.facts.title.trim()) lost.push('title');
  if (before.facts.schedule.show && !after.facts.schedule.show) lost.push('show');
  if (before.facts.locationIds.length && !after.facts.locationIds.length) lost.push('location');
  return lost;
}

/** Optional drift may be reported without making the occurrence incomplete. */
export function optionalFieldLosses(before: SourceOccurrence, after: SourceOccurrence): string[] {
  const lost: string[] = [];
  if (before.facts.lifecycle !== 'unknown' && after.facts.lifecycle === 'unknown')
    lost.push('lifecycle');
  if (before.facts.availability !== 'unknown' && after.facts.availability === 'unknown')
    lost.push('availability');
  for (const n of before.facts.notices)
    if (
      !after.facts.notices.some(
        // Typing a retained literal is not a notice loss, including in the
        // collector's independent baseline review on the first run after upgrade.
        (next) => next.kind === n.kind || (n.kind === 'other' && n.text === next.text),
      )
    )
      lost.push('notice:' + n.kind);
  if (before.facts.schedule.doors !== null && after.facts.schedule.doors === null)
    lost.push('doors');
  if (before.facts.schedule.end !== null && after.facts.schedule.end === null) lost.push('end');
  if (before.facts.schedule.show?.localTime != null && after.facts.schedule.show?.localTime == null)
    lost.push('show-clock');
  return [...new Set(lost)];
}

// The independent baseline reviewer uses these losses to reproduce historical
// adapter diagnostics before it filters out nonblocking differences.
export { optionalFieldLosses as criticalFieldLosses };
