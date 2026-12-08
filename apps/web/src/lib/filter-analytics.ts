import type { FilterState } from './filter-state';

declare global {
  interface Window {
    umami?: { track: (name: string, data: Record<string, string>) => Promise<unknown> };
  }
}

export function trackFilterChanges(
  previous: FilterState,
  next: FilterState,
  continuingSearch: boolean,
) {
  if (!window.umami) return;
  const track = (facet: string, value: string) => {
    void window.umami?.track('filter', { facet, value }).catch(() => {});
  };
  for (const [key, facet] of [
    ['types', 'event_type'],
    ['genres', 'genre'],
    ['venues', 'venue'],
  ] as const) {
    if (
      previous[key].length !== next[key].length ||
      next[key].some((id) => !previous[key].includes(id))
    ) {
      track(facet, [...next[key]].sort().join(',') || 'cleared');
    }
  }
  if (
    previous.when !== next.when ||
    previous.range?.from !== next.range?.from ||
    previous.range?.to !== next.range?.to
  ) {
    const days =
      next.range && (Date.parse(next.range.to) - Date.parse(next.range.from)) / 86400000 + 1;
    track('date', next.when ?? (days ? `custom:${days} days` : 'cleared'));
  }
  const before = previous.query.trim();
  const after = next.query.trim();
  if (before !== after && (!before || !after || !continuingSearch)) {
    track('search', after ? 'used' : 'cleared');
  }
}
