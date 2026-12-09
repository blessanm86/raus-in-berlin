import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ProgrammeList, ProgrammeMeter } from '../programme/ProgressiveProgramme';
import type { EventCatalogue } from '../../lib/events';
import { berlinToday } from '../../lib/date-range';
import { trackFilterChanges } from '../../lib/filter-analytics';
import {
  emptyFilters,
  filterUrl,
  hasFilters,
  matchesFilters,
  readFilters,
  type FilterOptions,
  type FilterState,
} from '../../lib/filter-state';
import { updateEmptyState, updatePublication } from '../../lib/filter-dom';
import { PROGRAMME_BATCH_SIZE } from '../../lib/programme-batches';
import { programmeRecords, type ProgrammeData } from '../../lib/programme-delivery';
import { MobileFilterPanel } from './MobileFilterPanel';
import { ProgrammeFilterControls } from './ProgrammeFilterControls';
import './live-filter-bar.css';

/** Shared filters coordinate a progressively rendered list outside the controls island. */
export function LiveProgrammeFilters({
  options,
  referenceDate,
  maximum,
  diagnostics,
}: {
  options: FilterOptions;
  referenceDate: string;
  maximum: string;
  diagnostics: NonNullable<EventCatalogue['publication']>;
}) {
  const host = useRef<HTMLDivElement>(null);
  const initialList = useRef<HTMLElement | null>(null);
  const loadedEntries = useRef<ReturnType<typeof programmeRecords>>(undefined);
  const [entries, setEntries] = useState<ReturnType<typeof programmeRecords>>([]);
  const [ready, setReady] = useState(false);
  const [indexFailed, setIndexFailed] = useState(false);
  const [listHost, setListHost] = useState<HTMLElement | null>(null);
  const [state, setState] = useState(emptyFilters);
  const applied = useRef(state);
  const [today, setToday] = useState(referenceDate);
  const [error, setError] = useState<string>();
  const searchSession = useRef(false);
  const [revision, setRevision] = useState(0);
  const [wide, setWide] = useState(false);
  const [triggerShown, setTriggerShown] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [revealed, setRevealed] = useState(0);
  const bar = useRef<HTMLDivElement>(null);
  const scrollAfterChange = useRef(false);
  const change = (next: FilterState, mode: 'push' | 'search' = 'push') => {
    const results = listHost?.parentElement;
    if (
      bar.current &&
      results &&
      results.getBoundingClientRect().top < bar.current.offsetHeight &&
      getComputedStyle(bar.current).position === 'sticky'
    )
      scrollAfterChange.current = true;
    const method = mode === 'search' && searchSession.current ? 'replaceState' : 'pushState';
    const url = filterUrl(window.location.href, next);
    if (url !== window.location.pathname + window.location.search + window.location.hash)
      window.history[method](window.history.state, '', url);
    trackFilterChanges(applied.current, next, mode === 'search' && searchSession.current);
    applied.current = next;
    searchSession.current = mode === 'search';
    setError(undefined);
    setState(next);
  };
  useEffect(() => {
    const controller = new AbortController();
    let cancelIdle = () => {};
    let dispose = () => {};
    const initialize = (root: HTMLElement, records: ReturnType<typeof programmeRecords>) => {
      setEntries(records);
      const list = root.querySelector<HTMLElement>('[data-progressive-root]')!;
      const initial =
        root.querySelector<HTMLElement>('[data-progressive-initial]') ?? initialList.current!;
      const shell = list.parentElement!;
      initialList.current = initial;
      setListHost(list);
      console.info('[Raus in Berlin] Collection diagnostics', diagnostics);
      root.querySelector<HTMLElement>('[data-static-summary]')!.hidden = true;
      const restore = () => {
        const restored = readFilters(window.location.search, options);
        setPanelOpen(false);
        applied.current = restored.state;
        setState(restored.state);
        setError(restored.error);
        searchSession.current = false;
        setRevision((value) => value + 1);
      };
      const tick = () => {
        setToday(berlinToday());
        updatePublication(root);
      };
      restore();
      tick();
      setReady(true);
      const onVisible = () => {
        if (document.visibilityState === 'visible') tick();
      };
      const reset = (event: Event) => {
        if ((event.target as Element).closest('[data-reset]')) {
          change(emptyFilters());
          host.current?.querySelector<HTMLInputElement>('.fp-search input')?.focus();
        }
      };
      window.addEventListener('popstate', restore);
      window.addEventListener('pageshow', restore);
      window.addEventListener('focus', tick);
      document.addEventListener('visibilitychange', onVisible);
      root.addEventListener('click', reset);
      const timer = window.setInterval(tick, 30000);
      dispose = () => {
        if (!initial.isConnected) shell.insertBefore(initial, list);
        root.querySelector<HTMLElement>('[data-static-summary]')!.hidden = false;
        clearInterval(timer);
        window.removeEventListener('popstate', restore);
        window.removeEventListener('pageshow', restore);
        window.removeEventListener('focus', tick);
        document.removeEventListener('visibilitychange', onVisible);
        root.removeEventListener('click', reset);
      };
    };
    const start = () => {
      const root = host.current!.closest<HTMLElement>('[data-programme]')!;
      // Reinitializing the island for this document keeps the index and any loaded detail chunks.
      if (loadedEntries.current) {
        initialize(root, loadedEntries.current);
        return;
      }
      const load = async () => {
        try {
          const data = root.querySelector<HTMLScriptElement>('[data-programme-data]')!.textContent!;
          const { initial, indexPath }: { initial: ProgrammeData['initial']; indexPath: string } =
            JSON.parse(data);
          const response = await fetch(indexPath, { signal: controller.signal });
          if (!response.ok) throw new Error(`Programme index returned ${response.status}`);
          const index: ProgrammeData['index'] = await response.json();
          const records = programmeRecords({ initial, index });
          if (controller.signal.aborted) return;
          loadedEntries.current = records;
          initialize(root, records);
        } catch {
          if (!controller.signal.aborted) setIndexFailed(true);
        }
      };
      // A shared search/filter URL needs its index immediately; the plain list can paint first.
      if (window.location.search) void load();
      else if (typeof window.requestIdleCallback === 'function') {
        const idle = window.requestIdleCallback(load, { timeout: 500 });
        cancelIdle = () => window.cancelIdleCallback(idle);
      } else {
        const frame = window.requestAnimationFrame(() => void load());
        cancelIdle = () => window.cancelAnimationFrame(frame);
      }
    };
    if (document.readyState === 'loading')
      document.addEventListener('DOMContentLoaded', start, { once: true });
    else start();
    return () => {
      document.removeEventListener('DOMContentLoaded', start);
      cancelIdle();
      controller.abort();
      dispose();
    };
  }, [options, diagnostics]);
  const listings = useMemo(
    () =>
      error
        ? []
        : entries
            .filter(({ record }) => matchesFilters(record, state, today))
            .map(({ listing }) => listing),
    [entries, state, today, error],
  );
  const everything = useMemo(
    () => entries.filter(({ record }) => matchesFilters(record, emptyFilters(), today)).length,
    [entries, today],
  );
  const upcoming = entries.some(({ record }) => record.endDate >= today);
  useLayoutEffect(() => {
    const wideScreen = matchMedia('(min-width: 951px)');
    const shortScreen = matchMedia('(max-height: 30rem)');
    const update = () => {
      setWide(wideScreen.matches);
      if (wideScreen.matches || shortScreen.matches) setPanelOpen(false);
    };
    update();
    wideScreen.addEventListener('change', update);
    shortScreen.addEventListener('change', update);
    return () => {
      wideScreen.removeEventListener('change', update);
      shortScreen.removeEventListener('change', update);
    };
  }, []);
  useEffect(() => {
    const node = bar.current;
    if (!node || wide) return;
    // The pinned trigger stands in for the inline filters only once they have scrolled away.
    const update = () => {
      const inline = host.current?.querySelector('.fp-live-layout > .fp-controls .fp-toolbar');
      setTriggerShown(
        (!inline || inline.getBoundingClientRect().bottom <= 0) &&
          window.innerHeight - node.getBoundingClientRect().bottom >= 280,
      );
    };
    update();
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    return () => {
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [ready, wide, state, error]);
  useEffect(() => {
    if (!scrollAfterChange.current) return;
    scrollAfterChange.current = false;
    // The dialog's scroll lock and focus restoration finish before moving to the new list.
    const frame = requestAnimationFrame(() => {
      const results = listHost?.parentElement;
      if (results && bar.current) {
        window.scrollBy({
          top: results.getBoundingClientRect().top - bar.current.offsetHeight,
          behavior: 'instant',
        });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [state, listHost, error]);
  useLayoutEffect(() => {
    if (ready) initialList.current?.remove();
    if (ready || indexFailed)
      host.current?.closest('[data-shared-loading]')?.removeAttribute('data-shared-loading');
  }, [ready, revision, indexFailed]);
  useEffect(() => {
    if (!ready) return;
    const root = host.current!.closest<HTMLElement>('[data-programme]')!;
    updateEmptyState(root, listings.length, upcoming, Boolean(error));
  }, [ready, listings.length, upcoming, error]);
  const controls = {
    state,
    today,
    maximum: maximum > today ? maximum : today,
    options,
    error,
    countFor: (candidate: FilterState) =>
      entries.filter(({ record }) => matchesFilters(record, candidate, today)).length,
  };
  const total = listings.length;
  const metered = total > PROGRAMME_BATCH_SIZE;
  const renderBar = (toolbar?: ReactNode) => (
    <div
      className="wg-list-progress fp-live-bar"
      ref={bar}
      data-filters-ready="true"
      data-trigger-shown={triggerShown}
    >
      {toolbar && <div className="fp-bar-row">{toolbar}</div>}
      <div className="fp-bar-status">
        <span className="fp-bar-count">
          {hasFilters(state) || error ? `${total} of ` : ''}
          {everything} {everything === 1 ? 'event' : 'events'}
        </span>
        {metered && <ProgrammeMeter revealed={revealed} total={total} />}
        {!toolbar && (
          <MobileFilterPanel
            {...controls}
            open={panelOpen}
            onOpenChange={setPanelOpen}
            onChange={(next) => {
              if (next === state && !error) return;
              scrollAfterChange.current = true;
              change(next);
            }}
          />
        )}
      </div>
    </div>
  );
  // A history restore also remounts open drafts; they must not outlive the restored applied state.
  return (
    <div ref={host} className="fp-live-controls">
      <div className="fp-live-layout" inert={!ready} hidden={indexFailed}>
        <ProgrammeFilterControls
          {...controls}
          enhanced={ready}
          key={revision}
          onChange={change}
          wrapToolbar={ready && wide ? renderBar : undefined}
        />
      </div>
      {ready && !wide && renderBar()}
      {indexFailed && (
        <div className="wg-nojs">
          <p role="status">Couldn’t load filters.</p>
          <button type="button" className="fp-link" onClick={() => window.location.reload()}>
            Reload programme
          </button>{' '}
          <a href="/programme/">Browse the full programme</a>
        </div>
      )}
      {ready &&
        listHost &&
        createPortal(
          <ProgrammeList
            key={JSON.stringify(state) + today + (error ?? '')}
            enhanced
            listings={listings}
            onReveal={setRevealed}
          />,
          listHost,
        )}
    </div>
  );
}
