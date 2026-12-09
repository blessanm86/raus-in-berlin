import { VenueIdSchema } from '@raus-in-berlin/events';
import type { WeeklyStatusHistory } from '../../../../../../packages/events/weekly-status.ts';
import { statusBulletin } from '../../../lib/status-bulletin.ts';

const venueNames = [
  'Ackerlicht',
  'Am Kanal',
  'Ankerzimmer',
  'August Bühne',
  'Bahnwerk Nord',
  'Beton & Samt',
  'Blaue Treppe',
  'Block 17',
  'Brückenhalle',
  'Dachgarten Ost',
  'Das Hinterhaus',
  'Die kleine Welle',
  'Eckbühne',
  'Eisenhof',
  'Fabrikfenster',
  'Federhaus',
  'Feierabend am Ufer',
  'Fernlicht',
  'Fuchsbau am Ring',
  'Garten der Geräusche',
  'Gelbe Halle',
  'Glashof',
  'Gleis 8',
  'Hafensaal',
  'Halle um die Ecke',
  'Haus am Platz',
  'Hof im Hof',
  'Inselzimmer',
  'Kabinett West',
  'Kanaltheater',
  'Kellertakt',
  'Kiezklang',
  'Klangbogen',
  'Kranhaus',
  'Kronensaal',
  'Kupferhof',
  'Lagerraum 9',
  'Laternenhof',
  'Lichtschleuse',
  'Linienbühne',
  'Luftschloss Süd',
  'Mauerzimmer',
  'Mitternachtshof',
  'Mosaiksaal',
  'Nachtfenster',
  'Nebensaal',
  'Neonhof',
  'Nordpassage',
  'Offene Werkstatt',
  'Parketthaus',
  'Plattenraum',
  'Quertakt',
  'Rote Stufe',
  'Salon am Bogen',
  'Seitenflügel',
  'Signalraum',
  'Spreebogen Bühne',
  'Südhof',
  'Tanzboden West',
  'Treppenhaus 13',
  'Wellenkeller',
  'Zinkhalle',
];

export type Scenario =
  | 'healthy'
  | 'first-run'
  | 'venue-failed'
  | 'missed'
  | 'new-venue'
  | 'count-drop'
  | 'run-failed'
  | 'unavailable';

export const fixtureVenues = venueNames.map((name, i) => ({
  id: VenueIdSchema.parse(`venue:${i + 1}`),
  name,
}));
export const fixtureBuildTime = '2026-12-09T08:30:00Z';

export function fixtureHistory(scenario: Scenario): WeeklyStatusHistory | null {
  if (scenario === 'unavailable') return null;
  return {
    schemaVersion: 1,
    runs: Array.from(
      { length: scenario === 'first-run' ? 1 : 27 },
      (_, week): WeeklyStatusHistory['runs'][number][] => {
        if (scenario === 'missed' && (week === 0 || week === 5)) return [];
        const runId = String(1000 - week);
        const failed = scenario === 'run-failed' && week === 0;
        const date = week === 0 ? 9 : 6 - 7 * (week - 1);
        const startedAt = new Date(Date.UTC(2026, 11, date, 7, 14)).toISOString();
        const finishedAt = new Date(Date.UTC(2026, 11, date, 7, 39)).toISOString();
        return [
          {
            runId,
            actionsUrl: `https://github.com/blessanm86/raus-in-berlin/actions/runs/${runId}`,
            trigger: 'vercel',
            startedAt,
            finishedAt,
            outcome: failed ? 'failed' : 'published',
            stopCode: failed ? 'collection-failed' : null,
            backfilled: week > 0,
            venues: failed
              ? []
              : fixtureVenues.flatMap(({ id: venueId, name }, venue) => {
                  if (scenario === 'new-venue' && venue === 1 && week > 2) return [];
                  const drop = scenario === 'count-drop' && venue === 4 && week < 2;
                  const health =
                    (venue === 7 && week === 0 && scenario === 'venue-failed') ||
                    (venue === 3 && week === 6)
                      ? 'failed'
                      : venue === 0 && week === 4
                        ? 'degraded'
                        : venue === 1 && week === 7
                          ? 'blocked'
                          : venue === 2 && week === 9
                            ? 'not-collected'
                            : 'healthy';
                  const acceptedEventCount =
                    health === 'blocked' || health === 'not-collected'
                      ? null
                      : health === 'failed'
                        ? 0
                        : drop
                          ? week === 0
                            ? 3
                            : 80
                          : 15 + ((venue * 19 + week * 7) % 56);
                  return [
                    {
                      venueId,
                      name,
                      health,
                      acceptedEventCount,
                      lastAcceptedAt: acceptedEventCount ? finishedAt : null,
                    },
                  ];
                }),
          },
        ];
      },
    ).flat(),
  };
}

export const statusFixture = (scenario: Scenario) =>
  statusBulletin(fixtureHistory(scenario), fixtureVenues, fixtureBuildTime);
