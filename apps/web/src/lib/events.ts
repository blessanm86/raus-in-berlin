/** Shared presentation model; optional source fields keep fictional stories explicit. */
export interface EventPreview {
  id: number | string;
  name: string;
  venue: string;
  startsAt: string;
  genre: string;
  day?: string;
  timeLabel?: string;
  timeDateTime?: string | null;
  tags?: string[];
  sourceLinks?: { url: string; label: string }[];
  ticketUrls?: string[];
  statusLabels?: string[];
  notices?: string[];
  scheduleNote?: string;
  venueIds?: string[];
  endDay?: string;
  expiresAt?: string;
  expiresOn?: string;
}

export interface EventCatalogue {
  referenceDate: string;
  events: EventPreview[];
  filterOptions?: { value: string; label: string }[];
  notices?: {
    id: string;
    name: string;
    venue: string;
    text: string[];
    links: { url: string; label: string }[];
  }[];
  publication?: {
    generatedAt: string;
    renderedAt: string;
    stale: boolean;
    futureDated: boolean;
    covered: number;
    total: number;
    coverage: {
      venue: string;
      status: string;
      lastAttemptAt?: string | null;
      lastAcceptedAt?: string | null;
    }[];
    taggingIncomplete: boolean;
  };
}

const format = (date: Date, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', ...options }).format(date);

export function eventLabels(event: EventPreview) {
  const date = new Date(event.day ? `${event.day}T12:00:00Z` : event.startsAt);
  return {
    day: format(date, { weekday: 'short' }).toUpperCase(),
    date: format(date, { day: '2-digit', month: 'short' }).toUpperCase(),
    time: event.timeLabel ?? format(date, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
  };
}

export function referenceLabel(referenceDate: string) {
  return format(new Date(`${referenceDate}T12:00:00Z`), {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).toUpperCase();
}

export function dateRangeLabel(events: EventPreview[]) {
  const times = events.map((event) => Date.parse(event.startsAt));
  if (times.length === 0) return 'NO DATES';
  const start = format(new Date(Math.min(...times)), { day: '2-digit', month: 'short' });
  const end = format(new Date(Math.max(...times)), {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
  return `${start} — ${end}`.toUpperCase();
}
