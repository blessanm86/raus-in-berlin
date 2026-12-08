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

export const labels = {
  healthy: 'Healthy',
  degraded: 'Degraded',
  failed: 'Failed',
  blocked: 'Blocked',
  'not-collected': 'Not collected',
  'no-run': 'No run',
  'before-added': 'Before venue was added',
};

type Health = keyof typeof labels;
export type Week = { sunday: Date; health: Health; accepted: number | null };
export type Scenario =
  'healthy' | 'venue-failed' | 'missed' | 'new-venue' | 'count-drop' | 'run-failed';

const sundayAt = (weeksAgo: number) => new Date(Date.UTC(2026, 11, 6 - 7 * weeksAgo));
export const latestSunday = sundayAt(0);
export const previousSunday = sundayAt(1);
export const oldestSunday = sundayAt(26);
const earlierSundays = Array.from({ length: 26 }, (_, i) => sundayAt(i + 1));

export function statusFixture(scenario: Scenario) {
  const venues = venueNames.map((name, venue) => {
    const recent = scenario === 'new-venue' && venue === 1;
    const drop = scenario === 'count-drop' && venue === 4;
    function collect(sunday: Date, week: number): Week {
      if (recent && week > 2) return { sunday, health: 'before-added', accepted: null };
      if (scenario === 'missed' && (week === 0 || week === 5)) {
        return { sunday, health: 'no-run', accepted: null };
      }
      if (scenario === 'run-failed' && week === 0) {
        return { sunday, health: 'not-collected', accepted: null };
      }
      if (venue === 7 && week === 0 && scenario === 'venue-failed') {
        return { sunday, health: 'failed', accepted: 0 };
      }
      if (venue === 0 && week === 4) return { sunday, health: 'degraded', accepted: 12 };
      if (venue === 1 && week === 7) return { sunday, health: 'blocked', accepted: null };
      if (venue === 2 && week === 9) return { sunday, health: 'not-collected', accepted: null };
      if (venue === 3 && week === 6) return { sunday, health: 'failed', accepted: 0 };
      const accepted =
        drop && week < 2 ? (week === 0 ? 3 : 80) : 15 + ((venue * 19 + week * 7) % 56);
      return { sunday, health: 'healthy', accepted };
    }
    return {
      name,
      latest: collect(latestSunday, 0),
      history: earlierSundays.map((sunday, i) => collect(sunday, i + 1)),
      recent,
      drop,
    };
  });

  const headline = {
    healthy: 'Weekly collection succeeded',
    'venue-failed': 'Collection finished with issues',
    missed: 'Sunday’s collection did not run',
    'new-venue': 'Weekly collection succeeded',
    'count-drop': 'Weekly collection succeeded',
    'run-failed': 'Weekly collection failed',
  }[scenario];
  return { venues, headline };
}

export type VenueFixture = ReturnType<typeof statusFixture>['venues'][number];
