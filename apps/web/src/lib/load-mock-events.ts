import mockCatalogue from '../data/mock-events.json';
import type { EventCatalogue } from './events';

/** Build-time input only. Never falls back to live collector data or network IO. */
export function loadMockEvents(): EventCatalogue {
  const catalogue: EventCatalogue = mockCatalogue;
  const ids = new Set<number | string>();
  for (const event of catalogue.events) {
    if (ids.has(event.id) || !Number.isFinite(Date.parse(event.startsAt))) {
      throw new Error(`Invalid mock event: ${event.id}`);
    }
    ids.add(event.id);
  }
  return {
    ...catalogue,
    events: [...catalogue.events].sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt)),
  };
}
