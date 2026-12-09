import type { WeeklyStatusHistory } from '../../../../packages/events/weekly-status.ts';
import hosting from '../../../../vercel.json' with { type: 'json' };

type Run = WeeklyStatusHistory['runs'][number];
export type Health = Run['venues'][number]['health'] | 'no-run';
export type Week = { day: string; health: Health; accepted: number | null };

const schedule = hosting.schedules['weekly-collection'];
export const statusTimeZone = schedule.timezone;
const cron = /^(\d+) (\d+) \* \* ([0-6])$/.exec(schedule.schedule);
if (!cron) throw new Error('The status bulletin requires a single weekly schedule');
const dueTime = `${cron[2]!.padStart(2, '0')}:${cron[1]!.padStart(2, '0')}`;
const weekday = Number(cron[3]);
const cutover = '2026-12-09'; // BLE-479: first run on the new schedule.
const lastLegacySlot = '2026-12-06';
const previousWeekday = new Date(lastLegacySlot).getUTCDay();
const berlinClock = new Intl.DateTimeFormat('sv-SE', {
  timeZone: statusTimeZone,
  dateStyle: 'short',
  timeStyle: 'short',
});

// Operate on Berlin calendar dates, represented as UTC midnights so adding a day
// never shifts the cutoff by an hour at daylight saving transitions.
function scheduledDay(day: string) {
  const date = new Date(day);
  const expectedWeekday = day >= cutover ? weekday : previousWeekday;
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() - expectedWeekday + 7) % 7));
  const slot = date.toISOString().slice(0, 10);
  return day >= cutover && slot < cutover ? lastLegacySlot : slot;
}

export function statusBulletin(
  history: WeeklyStatusHistory | null,
  currentVenues: readonly { id: Run['venues'][number]['venueId']; name: string }[],
  renderedAt: string,
) {
  if (!history?.runs.length) return null;

  const buildTime = Date.parse(renderedAt);
  const localBuildTime = berlinClock.format(buildTime);
  const today = localBuildTime.slice(0, 10);
  const runs = new Map<string, Run>();
  const firstSeen = new Map<string, string>();
  for (const run of [...history.runs].sort(
    (a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt),
  )) {
    if (Date.parse(run.startedAt) > buildTime) continue;
    const day = berlinClock.format(new Date(run.startedAt)).slice(0, 10);
    const slot = scheduledDay(day);
    runs.set(slot, run);
    for (const { venueId } of run.venues) {
      if (!firstSeen.has(venueId)) firstSeen.set(venueId, slot);
    }
  }

  const oldest = runs.keys().next().value;
  if (!oldest) return null;
  const days: string[] = [];
  let day = scheduledDay(today);
  if (day === today && localBuildTime.slice(11) < dueTime && !runs.has(day))
    day = previousSlot(day);
  while (day >= oldest && days.length < 27) {
    days.push(day);
    day = previousSlot(day);
  }
  const [latest, ...older] = days.map((day) => {
    const run = runs.get(day);
    return { day, run, venues: new Map(run?.venues.map((venue) => [venue.venueId, venue])) };
  });
  if (!latest) return null;
  const venues = currentVenues.map(({ id, name }) => {
    const week = ({ day, run, venues }: typeof latest): Week => {
      const venue = venues.get(id);
      return {
        day,
        health: venue?.health ?? (run ? 'not-collected' : 'no-run'),
        accepted: venue?.acceptedEventCount ?? null,
      };
    };
    const first = firstSeen.get(id);
    const past = first ? older.filter(({ day }) => day >= first).map(week) : [];
    const newest = week(latest);
    const { accepted } = newest;
    const baseline = past.find((week) => week.accepted !== null)?.accepted;
    // Surface sharp drops without flagging ordinary movement in small programmes.
    const drop =
      accepted !== null &&
      baseline != null &&
      baseline >= 10 &&
      accepted <= baseline / 4 &&
      newest.health === 'healthy'
        ? { baseline, accepted }
        : null;
    const weeks: [Week, ...Week[]] = [newest, ...past];
    return { id, name, weeks, drop };
  });

  return {
    day: latest.day,
    outcome: latest.run?.outcome ?? ('no-run' as const),
    startedAt: latest.run?.startedAt ?? null,
    lastRecordedAt: [...runs.values()].at(-1)!.startedAt,
    venues: venues.sort((a, b) => a.name.localeCompare(b.name, 'en-GB')),
  };
}

function previousSlot(day: string) {
  const previous = new Date(day);
  previous.setUTCDate(previous.getUTCDate() - 1);
  return scheduledDay(previous.toISOString().slice(0, 10));
}

export type StatusBulletin = ReturnType<typeof statusBulletin>;
export type BulletinVenue = NonNullable<StatusBulletin>['venues'][number];
