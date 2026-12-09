import { useId, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { BulletinVenue, Health, StatusBulletin, Week } from '../../../lib/status-bulletin';
import '../../../styles/programme.css';
import './status-page.css';

const labels = {
  healthy: 'Healthy',
  degraded: 'Degraded',
  failed: 'Failed',
  blocked: 'Blocked',
  'not-collected': 'Not collected',
  'no-run': 'No run',
} satisfies Record<Health, string>;

const shortDate = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});
const longDate = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});
const glyphs = {
  healthy: 'm2.5 6 2.3 2.3 4.7-4.7',
  degraded: 'M6 2.6v4M6 9v.2',
  failed: 'm3.2 3.2 5.6 5.6m0-5.6L3.2 8.8',
  blocked: 'M4 5V4a2 2 0 0 1 4 0v1M3 5h6v5H3z',
  'not-collected': 'M3 6h6',
  'no-run': 'm3 9 6-6',
};

function Mark({ health }: { health: Week['health'] }) {
  return (
    <svg className="sp-mark" data-health={health} viewBox="0 0 12 12" aria-hidden="true">
      <path
        d={glyphs[health]}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function weekText({ day, health, accepted }: Week) {
  return `${longDate.format(new Date(day))} · ${labels[health]} · ${accepted === null ? 'No event count' : `${accepted} accepted events`}`;
}

function History({ venue }: { venue: BulletinVenue }) {
  const [cursor, setCursor] = useState(0);
  const [hovered, setHovered] = useState<number | null>(null);
  const [focused, setFocused] = useState<number | null>(null);
  const [pinned, setPinned] = useState<number | null>(null);
  const active = hovered ?? focused ?? pinned;
  const weeks = venue.weeks;
  const reading = active === null ? undefined : weeks[active];
  const newest = shortDate.format(new Date(weeks[0].day));
  const oldest = shortDate.format(new Date(weeks.at(-1)!.day));

  function move(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      setPinned(null);
      setFocused(null);
      setHovered(null);
      return;
    }
    const next = { ArrowLeft: cursor - 1, ArrowRight: cursor + 1, Home: 0, End: weeks.length - 1 }[
      event.key
    ];
    if (next === undefined) return;
    event.preventDefault();
    event.currentTarget
      .querySelectorAll('button')
      [Math.min(weeks.length - 1, Math.max(0, next))]?.focus();
  }

  return (
    <div className="sp-history">
      <div
        className="sp-strip"
        role="group"
        aria-label={`${venue.name}: scheduled collections, newest first`}
        onKeyDown={move}
      >
        {weeks.map((week, i) => (
          <button
            key={week.day}
            type="button"
            className="sp-cell"
            tabIndex={i === cursor ? 0 : -1}
            aria-label={`${i === 0 ? 'Latest: ' : ''}${weekText(week)}`}
            aria-pressed={pinned === i}
            onFocus={() => {
              setCursor(i);
              setFocused(i);
            }}
            onBlur={() => setFocused(null)}
            onPointerEnter={(event) => {
              if (event.pointerType === 'mouse') setHovered(i);
            }}
            onPointerLeave={() => setHovered(null)}
            onClick={() => setPinned(pinned === i ? null : i)}
          >
            <Mark health={week.health} />
          </button>
        ))}
      </div>
      <p className="sp-reading">
        {reading
          ? weekText(reading)
          : weeks.length === 1
            ? newest
            : `${newest} to ${oldest} · newest first`}
      </p>
    </div>
  );
}

function Latest({ venue }: { venue: BulletinVenue }) {
  const [latest] = venue.weeks;
  return (
    <span className="sp-latest">
      <span>
        <Mark health={latest.health} />
        <strong>{labels[latest.health]}</strong>
      </span>
      {latest.accepted !== null && <span>{latest.accepted} accepted</span>}
      {venue.drop && (
        <span className="sp-warning">
          <Mark health="degraded" /> Count drop: {venue.drop.baseline} to {venue.drop.accepted}
        </span>
      )}
    </span>
  );
}

function VenueRow({ venue }: { venue: BulletinVenue }) {
  return (
    <div className="sp-row">
      <div>
        <h4 className="sp-venue">{venue.name}</h4>
        <Latest venue={venue} />
      </div>
      <History venue={venue} />
    </div>
  );
}

export function StatusPage({
  bulletin,
  timeZone,
  fixture = false,
  theme,
}: {
  bulletin: StatusBulletin;
  timeZone: string;
  fixture?: boolean;
  theme?: 'dark' | 'light';
}) {
  const titleId = useId();
  return (
    <div className="wg-programme sp" data-theme={theme}>
      <div className="sp-shell">
        <header className="sp-masthead">
          <a className="sp-brand" href="/" aria-label="Raus in Berlin Home">
            Raus in <strong>Berlin</strong>
          </a>
          {fixture && <p className="sp-fixture">Fixture data</p>}
        </header>
        <main aria-labelledby={titleId}>
          <h1 id={titleId}>Collection status</h1>
          {bulletin ? (
            <Bulletin bulletin={bulletin} timeZone={timeZone} />
          ) : (
            <section className="sp-dispatch" aria-label="Status history">
              <div className="sp-outcome">
                <h2>
                  <Mark health="not-collected" /> Status history is unavailable
                </h2>
                <p>There are no scheduled collection results to show in this build.</p>
              </div>
            </section>
          )}
        </main>
        <footer>
          {fixture ? (
            'Raus in Berlin · Fictional venues and weekly results.'
          ) : (
            <a href="/">Browse upcoming events</a>
          )}
        </footer>
      </div>
    </div>
  );
}

function Bulletin({
  bulletin,
  timeZone,
}: {
  bulletin: NonNullable<StatusBulletin>;
  timeZone: string;
}) {
  const { venues, outcome, day, startedAt, lastRecordedAt } = bulletin;
  const missed = outcome === 'no-run';
  const hasResults = !missed && venues.some(({ weeks }) => weeks[0].health !== 'not-collected');
  const issue = (venue: BulletinVenue) => venue.weeks[0].health !== 'healthy';
  const exceptions = hasResults ? venues.filter((venue) => issue(venue) || venue.drop) : [];
  const remaining = venues.filter((venue) => !exceptions.includes(venue));
  const outcomes: Record<typeof outcome, Health> = {
    published: venues.some(issue) ? 'degraded' : 'healthy',
    'guard-stopped': 'blocked',
    failed: 'failed',
    stopped: 'degraded',
    'no-run': 'no-run',
  };
  const result = outcomes[outcome];
  const headline = {
    published:
      result === 'healthy' ? 'Weekly collection succeeded' : 'Collection published with issues',
    'guard-stopped': 'Weekly collection blocked publication',
    failed: 'Weekly collection failed',
    stopped: 'Weekly collection stopped',
    'no-run': 'This week’s collection did not run',
  }[outcome];
  const counts = (Object.keys(labels) as Health[])
    .map((health) => ({
      health,
      total: venues.filter(({ weeks }) => weeks[0].health === health).length,
    }))
    .filter(
      ({ health, total }) =>
        total ||
        (!missed &&
          hasResults &&
          (health === 'healthy' || health === 'degraded' || health === 'failed')),
    );
  const runDate = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  const runTime = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const groups = [
    { label: 'Needs a look', rows: exceptions },
    { label: exceptions.length ? 'Other venues' : 'All venues', rows: remaining },
  ];

  return (
    <>
      <section className="sp-dispatch" aria-label="Latest scheduled collection">
        <div className="sp-outcome">
          <h2>
            <Mark health={result} />
            {headline}
          </h2>
          <p>
            {startedAt ? (
              <time dateTime={startedAt}>
                {runDate.format(new Date(startedAt))} · {runTime.format(new Date(startedAt))} Berlin
                time
              </time>
            ) : (
              <time dateTime={day}>{longDate.format(new Date(day))}</time>
            )}
          </p>
          {missed && <p>Last recorded run: {runDate.format(new Date(lastRecordedAt))}.</p>}
          {!missed && !hasResults && <p>No venue results were recorded.</p>}
          {result === 'healthy' && <p>Scheduled collection of Berlin venue listings.</p>}
        </div>
        <ul className="sp-totals" aria-label="Venue results for the latest scheduled collection">
          {counts.map(({ health, total }) => (
            <li key={health}>
              <Mark health={health} /> <strong>{total}</strong> {labels[health].toLowerCase()}
            </li>
          ))}
        </ul>
      </section>

      <section className="sp-venues" aria-label="Venue results and history">
        <div className="sp-section-head">
          <h2>
            Venue history <span>{venues.length}</span>
          </h2>
          <p>
            The outlined cell shows the latest scheduled collection.{' '}
            {venues.some(({ weeks }) => weeks.length > 1)
              ? 'Scroll for older runs, or use the arrow keys when a cell has focus.'
              : 'Only one collection is available in this history.'}
          </p>
          <ul className="sp-key" aria-label="History key">
            {Object.entries(labels).map(([health, label]) => (
              <li key={health}>
                <Mark health={health as Week['health']} /> {label}
              </li>
            ))}
          </ul>
        </div>
        {groups
          .filter(({ rows }) => rows.length)
          .map(({ label, rows }) => (
            <section key={label} className="sp-group" aria-label={label}>
              <h3>
                {label} <span>{rows.length}</span>
              </h3>
              {rows.map((venue) => (
                <VenueRow key={venue.id} venue={venue} />
              ))}
            </section>
          ))}
      </section>
    </>
  );
}
