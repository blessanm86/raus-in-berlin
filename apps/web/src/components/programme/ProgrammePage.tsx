import type { EventCatalogue } from '../../lib/events';
import { ProgrammeTheme } from './ProgrammeTheme';
import { ProgrammeHeader, ProgrammeFooter } from './ProgrammeHeader';
import { EventFilters } from './EventFilters';
import { EventDay } from './EventDay';
import { EmptyState, ResultsSummary } from './ResultsSummary';
import { PublicationNotice } from './PublicationNotice';

export function ProgrammePage({
  catalogue,
  liveClock = false,
}: {
  catalogue: EventCatalogue;
  liveClock?: boolean;
}) {
  const groups = Map.groupBy(catalogue.events, (event) => event.day ?? event.startsAt.slice(0, 10));
  const publication = catalogue.publication;
  return (
    <ProgrammeTheme
      referenceDate={catalogue.referenceDate}
      liveClock={liveClock}
      {...(publication
        ? { generatedAt: publication.generatedAt, renderedAt: publication.renderedAt }
        : {})}
    >
      <a className="wg-skip" href="#programme">
        Skip to events
      </a>
      <div className="wg-shell">
        <ProgrammeHeader />
        <main id="programme">
          <div className="wg-intro">
            <h1>What’s on in Berlin</h1>
          </div>
          {publication ? (
            <PublicationNotice publication={publication} />
          ) : (
            <div className="wg-demo">
              <span>Fictional volume test</span>
              <p>50 events per day · browsing from Friday, 30 October 2026.</p>
            </div>
          )}
          <EventFilters
            {...(catalogue.filterOptions ? { options: catalogue.filterOptions } : {})}
          />
          <noscript>
            <p className="wg-nojs">
              {publication
                ? 'Events and venue links are available below. Enable JavaScript to filter the saved list.'
                : 'All sample events are listed below. Enable JavaScript to filter them.'}
            </p>
          </noscript>
          <ResultsSummary count={catalogue.events.length} />
          <div className="wg-days">
            {Array.from(groups, ([day, events]) => (
              <EventDay key={day} day={day} events={events} />
            ))}
          </div>
          <EmptyState
            visible={catalogue.events.length === 0}
            genuine={Boolean(publication && catalogue.events.length === 0)}
          />
          {Boolean(catalogue.notices?.length) && (
            <section className="wg-notices" aria-labelledby="undated-notices">
              <h2 id="undated-notices">Updates without a confirmed date</h2>
              <p>These updates are separate from the dated events and their filters.</p>
              <ul>
                {catalogue.notices!.map((notice) => (
                  <li key={notice.id}>
                    <h3>{notice.name}</h3>
                    <p>{notice.venue}</p>
                    {notice.text.map((text, i) => (
                      <p key={i}>{text}</p>
                    ))}
                    {notice.links.map((link, i) => (
                      <a key={i} href={link.url}>
                        {link.label}
                      </a>
                    ))}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </main>
        <ProgrammeFooter real={Boolean(publication)} />
      </div>
    </ProgrammeTheme>
  );
}
