import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  CalendarDateFilter,
  type DateFilterValue,
} from '../date-filter-prototype/CalendarDateFilter';
import { Popover, PopoverContent, PopoverTrigger, PopoverTitle, PopoverClose } from '../ui/popover';
import { Checkbox } from '../ui/checkbox';
import { SearchInput } from './SearchInput';
import { compactRange } from '../../lib/date-range';
import {
  emptyFilters,
  filterRange,
  hasFilters,
  normalizeSearch,
  shortcuts,
  type FilterState,
  type FilterOptions,
} from '../../lib/filter-state';
import '../filter-concepts/filter-concepts.css';
function Cross() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <path d="m6 6 12 12M18 6 6 18" />
    </svg>
  );
}
function Chevron() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

function AppliedTags({
  children,
  action,
  draft,
}: {
  children: ReactNode[];
  action?: ReactNode;
  draft: boolean;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const tags = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState(0);
  const update = () => {
    const { scrollLeft, scrollWidth, clientWidth } = scroller.current!;
    setEdges(Number(scrollLeft > 1) + 2 * Number(scrollLeft + clientWidth < scrollWidth - 1));
  };
  useLayoutEffect(() => {
    const observer = new ResizeObserver(update);
    observer.observe(scroller.current!);
    observer.observe(tags.current!);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="fp-applied">
      <div
        className="fp-tag-window"
        data-fade-start={Boolean(edges & 1)}
        data-fade-end={Boolean(edges & 2)}
      >
        <div className="fp-tag-scroll" ref={scroller} onScroll={update}>
          <div
            className="fp-active"
            ref={tags}
            role={children.length ? 'group' : undefined}
            aria-label={
              children.length ? (draft ? 'Selected filters' : 'Applied filters') : undefined
            }
          >
            {children}
          </div>
        </div>
      </div>
      {action}
    </div>
  );
}
type Facet = 'venues' | 'types' | 'genres';
export function ProgrammeFilterControls({
  state,
  onChange,
  today,
  maximum,
  options,
  countFor,
  error,
  enhanced = true,
  wrapToolbar,
  panelFooter,
}: {
  state: FilterState;
  onChange: (state: FilterState, mode?: 'push' | 'search') => void;
  today: string;
  maximum: string;
  options: FilterOptions;
  countFor: (state: FilterState) => number;
  error?: string | undefined;
  enhanced?: boolean;
  wrapToolbar?: ((toolbar: ReactNode) => ReactNode) | undefined;
  panelFooter?: ReactNode;
}) {
  const searchInput = useRef<HTMLInputElement>(null);
  const dateTrigger = useRef<HTMLButtonElement>(null);
  const facetButtons = useRef<Partial<Record<Facet, HTMLButtonElement | null>>>({});
  const [draft, setDraft] = useState(state);
  const [open, setOpen] = useState<Facet>();
  const [venueQuery, setVenueQuery] = useState('');
  const [portalHost, setPortalHost] = useState<HTMLDivElement | null>(null);
  const range = filterRange(state, today);
  const date: DateFilterValue | undefined = range
    ? { range, ...(state.when ? { label: shortcuts[state.when] } : {}) }
    : undefined;
  const dateLabel = date && (date.label ?? compactRange(date.range, today));
  const changeDate = (value?: DateFilterValue) => {
    const next: FilterState = { ...state };
    delete next.when;
    delete next.range;
    const shortcut = Object.entries(shortcuts).find(
      ([, label]) => label === value?.label,
    )?.[0] as FilterState['when'];
    if (value) {
      if (shortcut) next.when = shortcut;
      else next.range = value.range;
    }
    onChange(next);
  };
  const values = (key: Facet) =>
    key === 'venues'
      ? options.venues.map((venue) => ({ id: venue.id, label: venue.name }))
      : options[key];
  const choices = (key: Facet) => (
    <div className="fp-options">
      {values(key)
        .filter(
          (item) =>
            key !== 'venues' || normalizeSearch(item.label).includes(normalizeSearch(venueQuery)),
        )
        .map((item) => (
          <label key={item.id}>
            <Checkbox
              checked={draft[key].includes(item.id)}
              onCheckedChange={(checked) =>
                setDraft((current) => ({
                  ...current,
                  [key]: checked
                    ? [...current[key], item.id]
                    : current[key].filter((id) => id !== item.id),
                }))
              }
            />
            <span>{item.label}</span>
          </label>
        ))}
    </div>
  );
  const pending = (key: Facet) => countFor({ ...state, [key]: draft[key] });
  const facet = (key: Facet, label: string) => (
    <Popover
      open={open === key}
      onOpenChange={(next) => {
        if (next) {
          setDraft(state);
          setVenueQuery('');
        }
        setOpen(next ? key : undefined);
      }}
    >
      <PopoverTrigger
        ref={(element: HTMLButtonElement | null) => {
          facetButtons.current[key] = element;
        }}
        className="fp-trigger"
      >
        <span className="fp-trigger-label">{label}</span>
        <span className="fp-count">{state[key].length || ''}</span>
        <Chevron />
      </PopoverTrigger>
      <PopoverContent container={portalHost} className="fp-popup fp-popup--facet">
        <div className="fp-popup-heading">
          <PopoverTitle className="fp-title">{label}</PopoverTitle>
          <PopoverClose className="fp-icon" aria-label={`Cancel ${label.toLowerCase()} changes`}>
            <Cross />
          </PopoverClose>
        </div>
        {key === 'venues' && (
          <div className="fp-option-search">
            <SearchInput
              aria-label="Find a venue"
              value={venueQuery}
              placeholder="Venue name"
              onChange={(event) => setVenueQuery(event.target.value)}
            />
          </div>
        )}
        <div className="fp-popup-body">
          {choices(key)}
          {key === 'venues' &&
            !options.venues.some((venue) =>
              normalizeSearch(venue.name).includes(normalizeSearch(venueQuery)),
            ) && <p className="fp-help">No venues match that name.</p>}
        </div>
        <div className="fp-popup-actions fp-popup-actions--inline">
          {draft[key].length > 0 && (
            <button
              type="button"
              className="fp-link"
              aria-label={`Clear ${label.toLowerCase()}`}
              onClick={(event) => {
                setDraft((current) => ({ ...current, [key]: [] }));
                event.currentTarget.parentElement
                  ?.querySelector<HTMLButtonElement>('.fp-apply')
                  ?.focus({ preventScroll: true });
              }}
            >
              Clear
            </button>
          )}
          <button
            type="button"
            className="fp-apply"
            onClick={() => {
              onChange({ ...state, [key]: draft[key] });
              setOpen(undefined);
            }}
          >
            Show {pending(key)} events
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
  const search = (
    <div className="fp-search">
      <SearchInput
        ref={searchInput}
        maxLength={200}
        aria-label="Search events or venues"
        value={state.query}
        placeholder="Search events or venues"
        onChange={(event) => onChange({ ...state, query: event.target.value }, 'search')}
      />
      {state.query && (
        <button
          type="button"
          className="fp-search-clear"
          aria-label="Clear search"
          onClick={() => {
            onChange({ ...state, query: '' });
            searchInput.current?.focus();
          }}
        >
          <Cross />
        </button>
      )}
    </div>
  );
  const toolbar = (
    <div className="fp-toolbar" role="group" aria-label="Filter events">
      <CalendarDateFilter
        value={date}
        onChange={changeDate}
        today={today}
        maximum={maximum}
        portalContainer={panelFooter ? portalHost : undefined}
        appliedTagTrigger={dateTrigger}
      />
      {facet('types', 'Event type')}
      {facet('genres', 'Genre')}
      {facet('venues', 'Venues')}
    </div>
  );
  const feedback = (
    <>
      <AppliedTags
        draft={Boolean(panelFooter)}
        action={
          enhanced &&
          !panelFooter &&
          (hasFilters(state) || error) && (
            <button
              type="button"
              className="fp-link"
              onClick={() => {
                onChange(emptyFilters());
                searchInput.current?.focus();
              }}
            >
              Clear all
            </button>
          )
        }
      >
        {[
          ...(dateLabel
            ? [
                <button
                  key="date"
                  type="button"
                  aria-label={`Clear date filter: ${dateLabel}`}
                  onClick={() => {
                    changeDate();
                    dateTrigger.current?.focus();
                  }}
                >
                  {dateLabel}
                  <Cross />
                </button>,
              ]
            : []),
          ...(['types', 'genres', 'venues'] as const).flatMap((key) =>
            state[key].map((id) => {
              const label = values(key).find((item) => item.id === id)?.label ?? id;
              return (
                <button
                  key={`${key}:${id}`}
                  type="button"
                  aria-label={`Remove ${label} filter`}
                  onClick={() => {
                    onChange({ ...state, [key]: state[key].filter((value) => value !== id) });
                    facetButtons.current[key]?.focus();
                  }}
                >
                  {label}
                  <Cross />
                </button>
              );
            }),
          ),
        ]}
      </AppliedTags>
      {error && (
        <p role="alert" className="fp-help">
          {error}
        </p>
      )}
      {panelFooter && Boolean(state.types.length || state.genres.length) && (
        <p className="fp-help">
          Some events aren’t labelled yet and won’t appear with these filters.
        </p>
      )}
    </>
  );
  const controls = (
    <div className="fp-controls">
      {search}
      {toolbar}
    </div>
  );
  return (
    <>
      {panelFooter ? (
        <>
          {search}
          <div className="fp-panel-body">
            {toolbar}
            {feedback}
          </div>
          {panelFooter}
        </>
      ) : (
        <>
          {wrapToolbar ? wrapToolbar(controls) : controls}
          {feedback}
        </>
      )}
      {enhanced && !panelFooter && (
        <div className="fp-result">
          <p role="status" aria-live="polite" aria-atomic="true">
            {error ? 0 : countFor(state)} {(error ? 0 : countFor(state)) === 1 ? 'event' : 'events'}
          </p>
          {Boolean(state.types.length || state.genres.length) && (
            <Popover>
              <PopoverTrigger className="fp-info-trigger">
                <span>Some events hidden</span>
              </PopoverTrigger>
              <PopoverContent container={portalHost} className="fp-popup fp-info-popup">
                <div className="fp-popup-heading">
                  <PopoverTitle className="fp-title">Some events hidden</PopoverTitle>
                  <PopoverClose className="fp-icon" aria-label="Close filter information">
                    <Cross />
                  </PopoverClose>
                </div>
                <p className="fp-help">
                  Some events aren’t labelled yet and won’t appear with these filters.
                </p>
              </PopoverContent>
            </Popover>
          )}
        </div>
      )}
      <div ref={setPortalHost} />
    </>
  );
}
