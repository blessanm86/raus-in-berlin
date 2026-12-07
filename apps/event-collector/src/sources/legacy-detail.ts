import type { CollectionScope, SourceOccurrence } from '@raus-in-berlin/events';

const berlinDay = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Berlin',
  dateStyle: 'short',
});

/** Only for legacy crawls that independently verify show time in the detail, not just the listing. */
export function startedDuringDetail(
  { facts }: SourceOccurrence,
  scope: CollectionScope | undefined,
  runStartedAt: string,
  observedAt: string,
) {
  const instant = facts.schedule.show?.instant;
  return (
    scope?.kind === 'date-bounded' &&
    scope.from !== null &&
    scope.from >= berlinDay.format(new Date(runStartedAt)) &&
    facts.kind === 'performance' &&
    facts.locationIds.length > 0 &&
    facts.lifecycle !== 'cancelled' &&
    facts.lifecycle !== 'postponed' &&
    facts.notices.length === 0 &&
    !!instant &&
    Date.parse(instant) >= Date.parse(runStartedAt) &&
    Date.parse(instant) <= Date.parse(observedAt)
  );
}
