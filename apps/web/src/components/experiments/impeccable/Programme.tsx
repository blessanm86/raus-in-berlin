import type { EventCatalogue } from '../../../lib/events';
import '../../../styles/impeccable.css';
import '../../../styles/ticket-wall.css';
import { EventCard } from '../../events/EventCard';

const dayFormat = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', weekday: 'long' });
const monthFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Berlin',
  month: 'long',
  year: 'numeric',
});
const timeFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Berlin',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
const genres = ['Electronic', 'Indie', 'Jazz', 'Comedy', 'Experimental', 'Disco', 'Soul'];

export type ProgrammeAppearance =
  'programme' | 'after-dark' | 'after-dark-refined' | 'ticket-wall-refined';
export function Programme({
  catalogue,
  appearance = 'programme',
}: {
  catalogue: EventCatalogue;
  appearance?: ProgrammeAppearance;
}) {
  const afterDark = appearance.startsWith('after-dark');
  const refined = appearance.endsWith('-refined');
  const tickets = appearance === 'ticket-wall-refined';
  const groups = Map.groupBy(catalogue.events, (event) => event.startsAt.slice(0, 10));
  return (
    <div
      className={`ip-programme${afterDark ? ' nd-programme' : ''}${refined ? ' vr-programme' : ''}${tickets ? ' wt-programme' : ''}`}
      data-programme
      data-reference-date={catalogue.referenceDate}
    >
      <a className="ip-skip" href="#programme">
        Skip to events
      </a>
      <div className="ip-shell">
        <header className="ip-header">
          <a
            className="ip-wordmark"
            href={
              refined
                ? `/experiments/${appearance}/`
                : afterDark
                  ? '/experiments/after-dark/'
                  : '/experiments/impeccable/'
            }
            aria-label="Raus in Berlin Home"
          >
            {refined ? (
              <>
                raus<span> in</span>
                <br />
                berlin
              </>
            ) : afterDark ? (
              <>
                <span className="nd-wordmark-small">raus in</span>
                <span className="nd-wordmark-city">berlin</span>
              </>
            ) : (
              <>
                raus in
                <br />
                berlin
              </>
            )}
          </a>
          <p>
            One city.
            <br />
            Plenty going on.
          </p>
        </header>
        <main id="programme">
          <div className="ip-intro">
            <h1>
              {tickets
                ? 'Your next good night.'
                : afterDark
                  ? 'Good nights. Zero excuses.'
                  : 'Find your next night out.'}
            </h1>
            <p>Concerts, comedy and a reason to leave the house.</p>
          </div>
          <div className="ip-demo">
            <span>{refined ? 'Fictional volume test' : 'Sample programme'}</span>
            <p>
              {refined
                ? '50 events per day · browsing from Friday, 30 October 2026.'
                : 'Fictional events · browsing from Friday, 30 October 2026.'}
            </p>
          </div>
          <form
            className="ip-filters"
            data-filters
            hidden
            onSubmit={(event) => event.preventDefault()}
          >
            <fieldset>
              <legend>When</legend>
              <div className="ip-control-row">
                <div className="ip-periods">
                  {[
                    ['all', 'All dates'],
                    ['today', 'Today'],
                    ['weekend', 'Weekend'],
                    ['week', 'Next 7 days'],
                    ['month', 'Next 30 days'],
                  ].map(([value, label]) => (
                    <label key={value} className="ip-choice">
                      <input
                        type="radio"
                        name="period"
                        value={value}
                        defaultChecked={value === 'all'}
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                </div>
                <div className="ip-date-control">
                  <button type="button" className="ip-choose-date" data-choose-date>
                    Choose date
                  </button>
                  <label className="ip-date" data-date-control hidden>
                    Specific date
                    <input type="date" name="date" aria-label="Specific date" />
                  </label>
                </div>
              </div>
            </fieldset>
            <fieldset className="ip-genres">
              <legend>What</legend>
              <div className="ip-control-row">
                {['All genres', ...genres].map((genre, index) => (
                  <label key={genre} className="ip-choice ip-genre">
                    <input
                      type="radio"
                      name="genre"
                      value={index === 0 ? 'all' : genre}
                      defaultChecked={index === 0}
                    />
                    <span>{genre}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          </form>
          <noscript>
            <p className="ip-nojs">
              All sample events are listed below. Enable JavaScript to filter them.
            </p>
          </noscript>
          <div className="ip-results">
            <p role="status" aria-live="polite" aria-atomic="true" data-result-count>
              {catalogue.events.length} events
            </p>
            <button type="button" data-reset hidden>
              Clear filters
            </button>
            <span>All times Berlin</span>
          </div>
          <div className="ip-days">
            {Array.from(groups, ([day, events]) => {
              const date = new Date(`${day}T12:00:00+01:00`);
              return (
                <section className="ip-day" data-day-group key={day} aria-labelledby={`day-${day}`}>
                  <h2 id={`day-${day}`} className="ip-calendar">
                    <time dateTime={day}>
                      <span className="ip-weekday">{dayFormat.format(date)}</span>
                      <span className="ip-day-number">{day.slice(8)}</span>
                      <span className="ip-month">{monthFormat.format(date)}</span>
                    </time>
                  </h2>
                  <ul className="ip-event-list">
                    {events.map((event, index) => (
                      <li
                        className="ip-event"
                        data-event-day={day}
                        data-genre={event.genre}
                        key={event.id}
                      >
                        {tickets ? (
                          <EventCard event={event} color={(index % 4) as 0 | 1 | 2 | 3} />
                        ) : (
                          <>
                            <div className="ip-event-main">
                              <span className="ip-event-genre">{event.genre}</span>
                              <h3>{event.name}</h3>
                            </div>
                            <p className="ip-venue">{event.venue}</p>
                            <time className="ip-time" dateTime={event.startsAt}>
                              {timeFormat.format(new Date(event.startsAt))}
                            </time>
                          </>
                        )}
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>
          <div className="ip-empty" data-empty hidden>
            <h2>Nothing on this list.</h2>
            <p>Try another date or genre, or see the whole programme.</p>
            <button type="button" data-reset>
              Show all events
            </button>
          </div>
        </main>
        <footer className="ip-footer">
          <p>
            A little less searching.
            <br />
            <strong>A little more going out.</strong>
          </p>
          {refined ? (
            <nav aria-label="Compare designs">
              <a
                href={
                  tickets ? '/experiments/after-dark-refined/' : '/experiments/ticket-wall-refined/'
                }
              >
                {tickets ? 'Refined After Dark' : 'Refined Ticket Wall'}
              </a>
              <a href={tickets ? '/experiments/ticket-wall/' : '/experiments/after-dark/'}>
                {tickets ? 'Original Ticket Wall' : 'Original After Dark'}
              </a>
            </nav>
          ) : afterDark ? (
            <nav aria-label="Compare designs">
              <a href="/experiments/impeccable/">The quieter programme</a>
              <a href="/experiments/ticket-wall/">The Ticket Wall</a>
            </nav>
          ) : (
            <a href="/experiments/ticket-wall/">Compare the Ticket Wall design</a>
          )}
          <span>Design experiment · demo data</span>
        </footer>
      </div>
    </div>
  );
}
