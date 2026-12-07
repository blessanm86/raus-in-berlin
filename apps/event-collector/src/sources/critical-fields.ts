import type { SourceOccurrence } from '@raus-in-berlin/events';
/** Required-fact loss gate; optional booking URL presence is not event coverage. */
export function criticalFieldLosses(before: SourceOccurrence, after: SourceOccurrence): string[] {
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
