import { parse } from '@rsql/parser';
import { shortcutRange, validDay, type DateRange, type DateShortcut } from './date-range.ts';

export interface FilterState {
  venues: string[];
  types: string[];
  genres: string[];
  query: string;
  when?: DateShortcut;
  range?: DateRange;
}
export interface FilterOptions {
  venues: { id: string; name: string }[];
  types: readonly { id: string; label: string }[];
  genres: readonly { id: string; label: string }[];
}
export interface FilterRecord {
  id: string;
  startDate: string;
  endDate: string;
  venues: string[];
  types: string[];
  genres: string[];
  text: string;
}
export const emptyFilters = (): FilterState => ({ venues: [], types: [], genres: [], query: '' });
export const normalizeSearch = (text: string) =>
  text.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('de');
export const shortcuts: Record<DateShortcut, string> = {
  today: 'Today',
  tomorrow: 'Tomorrow',
  weekend: 'This weekend',
  week: 'Next 7 days',
  month: 'Next 30 days',
};
export const filterRange = (state: FilterState, today: string) =>
  state.when ? shortcutRange(state.when, today) : state.range;
export const hasFilters = (state: FilterState) =>
  Boolean(
    state.venues.length ||
    state.types.length ||
    state.genres.length ||
    state.query ||
    state.when ||
    state.range,
  );
export function matchesFilters(record: FilterRecord, state: FilterState, today: string): boolean {
  const range = filterRange(state, today);
  return (
    record.endDate >= today &&
    (!range || (record.startDate <= range.to && record.endDate >= range.from)) &&
    (!state.venues.length || record.venues.some((id) => state.venues.includes(id))) &&
    (!state.types.length || record.types.some((id) => state.types.includes(id))) &&
    (!state.genres.length || record.genres.some((id) => state.genres.includes(id))) &&
    normalizeSearch(record.text).includes(normalizeSearch(state.query.trim()))
  );
}
const fields = { venueId: 'venues', eventType: 'types', musicGenre: 'genres' } as const;
const unique = (values: string[]) => [...new Set(values)].sort();
const quoted = (value: string) => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
/** Bounded RSQL profile, not a general query interpreter. Invalid links fail closed. */
export function readFilters(
  search: string,
  options: FilterOptions,
): { state: FilterState; error?: string } {
  const state = emptyFilters();
  try {
    const params = new URLSearchParams(search);
    for (const name of ['filter', 'q', 'when'])
      if (params.getAll(name).length > 1) throw Error('Duplicate parameter');
    state.query = params.get('q') ?? '';
    if (state.query.length > 200) throw Error('Search too long');
    const when = params.get('when');
    if (when !== null) {
      if (!Object.hasOwn(shortcuts, when)) throw Error('Unknown date shortcut');
      state.when = when as DateShortcut;
    }
    const filter = params.get('filter');
    if (filter === '') throw Error('Empty expression');
    if (filter) {
      if (filter.length > 4096) throw Error('Expression too long');
      const seen = new Set<string>();
      let from: string | undefined,
        to: string | undefined,
        nodes = 0;
      const walk = (node: ReturnType<typeof parse>, depth = 0) => {
        if (++nodes > 32 || depth > 12) throw Error('Expression too complex');
        if (node.type === 'LOGIC') {
          if (![';', 'and'].includes(node.operator)) throw Error('Use membership for choices');
          walk(node.left, depth + 1);
          walk(node.right, depth + 1);
          return;
        }
        const field = node.left.selector,
          operator = node.operator;
        if (seen.has(field)) throw Error('Repeated field');
        seen.add(field);
        const values = Array.isArray(node.right.value) ? node.right.value : [node.right.value];
        if (Object.hasOwn(fields, field)) {
          if (
            !['==', '=in='].includes(operator) ||
            (operator === '==' && values.length !== 1) ||
            !values.length ||
            values.length > 64
          )
            throw Error('Unsupported comparison');
          const key = fields[field as keyof typeof fields];
          const allowed = new Set(options[key].map((item) => item.id));
          if (values.some((value) => !allowed.has(value))) throw Error('Unknown choice');
          state[key] = unique(values);
        } else if (
          field === 'endDate' &&
          ['=ge=', '>='].includes(operator) &&
          values.length === 1 &&
          validDay(values[0]!)
        )
          from = values[0];
        else if (
          field === 'startDate' &&
          ['=le=', '<='].includes(operator) &&
          values.length === 1 &&
          validDay(values[0]!)
        )
          to = values[0];
        else throw Error('Unsupported field or operator');
      };
      walk(parse(filter));
      if (from || to) {
        if (!from || !to || from > to || when !== null)
          throw Error('Conflicting or incomplete dates');
        state.range = { from, to };
      }
    }
    return { state };
  } catch {
    return {
      state: emptyFilters(),
      error:
        'This filter link is invalid or uses options we don’t support. Clear the filters to browse events.',
    };
  }
}
/** Preserve unrelated query parameters and the fragment; omit all default constraints. */
export function filterUrl(current: string, state: FilterState): string {
  const url = new URL(current);
  for (const name of ['filter', 'q', 'when']) url.searchParams.delete(name);
  const clauses = Object.entries(fields).flatMap(([field, key]) =>
    state[key].length ? [`${field}=in=(${unique(state[key]).map(quoted).join(',')})`] : [],
  );
  if (!state.when && state.range)
    clauses.push(`endDate=ge=${state.range.from}`, `startDate=le=${state.range.to}`);
  if (clauses.length) url.searchParams.set('filter', clauses.join(';'));
  if (state.when) url.searchParams.set('when', state.when);
  if (state.query.trim()) url.searchParams.set('q', state.query.trim());
  return url.pathname + url.search + url.hash;
}
