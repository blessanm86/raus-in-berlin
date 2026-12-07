import type { EventCatalogue } from '../lib/events';
import { referenceLabel } from '../lib/events';
import { TicketTheme } from './TicketTheme';
import { SiteHeader } from './layout/SiteHeader';
import { SiteFooter } from './layout/SiteFooter';
import { TicketHero } from './hero/TicketHero';
import { EventList } from './events/EventList';

/** Pure presentation: Astro renders this to HTML, with no client hydration. */
export function EventPage({ catalogue }: { catalogue: EventCatalogue }) {
  return (
    <TicketTheme>
      <a className="tw-skip-link" href="#events">
        Skip to events
      </a>
      <div className="mx-auto max-w-[1600px] px-[22px] min-[701px]:px-9 min-[1101px]:px-16">
        <SiteHeader />
        <main>
          <TicketHero eyebrow={referenceLabel(catalogue.referenceDate)} />
          <div id="events">
            <EventList events={catalogue.events} />
          </div>
        </main>
        <SiteFooter />
      </div>
    </TicketTheme>
  );
}
