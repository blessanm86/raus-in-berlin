import music from '../data/mock-events.json';
import extra from '../data/impeccable-events.json';
import type { EventCatalogue } from './events';

export const impeccableCatalogue: EventCatalogue = {
  referenceDate: music.referenceDate,
  events: [...music.events, ...extra].sort(
    (a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt),
  ),
};
