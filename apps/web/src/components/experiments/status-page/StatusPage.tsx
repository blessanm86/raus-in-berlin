import { useId, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { labels, latestSunday, oldestSunday, previousSunday, statusFixture } from './fixtures';
import type { Scenario, VenueFixture, Week } from './fixtures';
import '../../../styles/programme.css';
import './status-page.css';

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
  'before-added': 'M6 6v.1',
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

function weekText({ sunday, health, accepted }: Week) {
  return `${longDate.format(sunday)} · ${labels[health]} · ${accepted === null ? 'No event count' : `${accepted} accepted events`}`;
}

function History({ venue }: { venue: VenueFixture }) {
  const [cursor, setCursor] = useState(0);
  const [hovered, setHovered] = useState<number | null>(null);
  const [focused, setFocused] = useState<number | null>(null);
  const [pinned, setPinned] = useState<number | null>(null);
  const active = hovered ?? focused ?? pinned;
  const weeks = venue.history;
  const reading = active === null ? undefined : weeks[active];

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
        aria-label={`${venue.name}: previous Sundays, newest first`}
        onKeyDown={move}
      >
        {weeks.map((week, i) => (
          <button
            key={week.sunday.getTime()}
            type="button"
            className="sp-cell"
            tabIndex={i === cursor ? 0 : -1}
            aria-label={weekText(week)}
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
          : venue.recent
            ? '2 past Sundays · 3 weeks incl. latest'
            : `${shortDate.format(previousSunday)} to ${shortDate.format(oldestSunday)} · newest first`}
      </p>
    </div>
  );
}

function Latest({ venue }: { venue: VenueFixture }) {
  const { latest } = venue;
  return (
    <span className="sp-latest">
      <span>
        <Mark health={latest.health} />
        <strong>{labels[latest.health]}</strong>
      </span>
      {latest.accepted !== null && <span>{latest.accepted} accepted</span>}
      {venue.drop && (
        <span className="sp-warning">
          <Mark health="degraded" /> Count drop: 80 to 3
        </span>
      )}
      {venue.recent && <span>3 weeks tracked</span>}
    </span>
  );
}

function VenueRow({ venue }: { venue: VenueFixture }) {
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

export function StatusPage({ scenario, theme }: { scenario: Scenario; theme?: 'dark' | 'light' }) {
  const { venues, headline } = statusFixture(scenario);
  const titleId = useId();
  const missed = scenario === 'missed';
  const failed = scenario === 'run-failed';
  const result = missed
    ? 'no-run'
    : failed
      ? 'failed'
      : scenario === 'venue-failed'
        ? 'degraded'
        : 'healthy';
  const counts = (['healthy', 'degraded', 'failed'] as const).map((health) => ({
    health,
    total: venues.filter((venue) => venue.latest.health === health).length,
  }));
  const exceptions = venues.filter(
    ({ latest, drop }) => !missed && !failed && (latest.health !== 'healthy' || drop),
  );
  const remaining = venues.filter((venue) => !exceptions.includes(venue));
  const groups = [
    ...(exceptions.length ? [{ label: 'Needs a look', rows: exceptions }] : []),
    { label: exceptions.length ? 'Other venues' : 'All venues', rows: remaining },
  ];

  return (
    <main className="wg-programme sp" data-theme={theme} aria-labelledby={titleId}>
      <div className="sp-shell">
        <header className="sp-masthead">
          <p className="sp-brand">
            Raus in <strong>Berlin</strong>
          </p>
          <p className="sp-fixture">Fixture data</p>
        </header>
        <h1 id={titleId}>Collection status</h1>
        <section className="sp-dispatch" aria-label="Latest scheduled collection">
          <div className="sp-outcome">
            <h2>
              <Mark health={result} />
              {headline}
            </h2>
            <p>
              <time dateTime="2026-12-06">{longDate.format(latestSunday)}</time>
              {!missed && ' · 06:00 Berlin time'}
            </p>
            {missed && <p>Last completed: {longDate.format(previousSunday)}.</p>}
            {failed && <p>Stopped before venue results were recorded.</p>}
            {scenario === 'venue-failed' && (
              <p>One venue failed. The other venues were collected.</p>
            )}
            {result === 'healthy' && <p>Scheduled collection of Berlin venue listings.</p>}
          </div>
          <ul className="sp-totals" aria-label="Venue results for the latest scheduled Sunday">
            {counts.map(({ health, total }) => (
              <li key={health}>
                <Mark health={health} /> <strong>{total}</strong> {labels[health].toLowerCase()}
              </li>
            ))}
            {(missed || failed) && (
              <li>
                <Mark health={missed ? 'no-run' : 'not-collected'} />{' '}
                <strong>{venues.length}</strong> {missed ? 'no run' : 'not collected'}
              </li>
            )}
          </ul>
        </section>

        <section className="sp-venues" aria-label="Venue results and history">
          <div className="sp-section-head">
            <h2>
              Venue history <span>{venues.length}</span>
            </h2>
            <p>
              Latest result first, then the previous 26 Sundays. Scroll the strip for older weeks.
              With a keyboard, use the arrow keys.
            </p>
            <ul className="sp-key" aria-label="History key">
              {Object.entries(labels).map(([health, label]) => (
                <li key={health}>
                  <Mark health={health as Week['health']} /> {label}
                </li>
              ))}
            </ul>
          </div>
          {groups.map(({ label, rows }) => (
            <section key={label} className="sp-group" aria-label={label}>
              <h3>
                {label} <span>{rows.length}</span>
              </h3>
              {rows.map((venue) => (
                <VenueRow key={venue.name} venue={venue} />
              ))}
            </section>
          ))}
        </section>
        <footer>
          Raus in Berlin · Storybook experiment with fictional venues and weekly results.
        </footer>
      </div>
    </main>
  );
}
