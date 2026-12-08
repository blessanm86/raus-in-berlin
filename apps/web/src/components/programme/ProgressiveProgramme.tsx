import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { EventPreview } from '../../lib/events';
import { eventDay, PROGRAMME_BATCH_SIZE, programmeBatchEnd } from '../../lib/programme-batches';
import { ProgrammeChunkMissing, type ProgrammeListing } from '../../lib/programme-delivery';
import { EventDay } from './EventDay';
import './progressive-programme.css';

export function ProgressiveProgramme({
  events,
  enhanced = false,
  total = events.length,
}: {
  events: EventPreview[];
  enhanced?: boolean;
  total?: number;
}) {
  return (
    <ProgrammeList
      enhanced={enhanced}
      total={total}
      listings={events.map((event) => ({ day: eventDay(event), read: () => event }))}
    />
  );
}

const listingDay = (listing: ProgrammeListing) => listing.day;

export function ProgrammeMeter({ revealed, total }: { revealed: number; total: number }) {
  return (
    <>
      <span className="wg-progress-track" aria-hidden="true">
        <span className="wg-progress-fill" style={{ transform: `scaleX(${revealed / total})` }} />
      </span>
      <progress value={revealed} max={total} aria-label="Events revealed" />
    </>
  );
}

export function ProgrammeList({
  listings,
  enhanced,
  total = listings.length,
  onReveal,
}: {
  listings: ProgrammeListing[];
  enhanced: boolean;
  total?: number;
  onReveal?: (revealed: number) => void;
}) {
  const [request, setRequest] = useState<{ limit: number; focusDay?: string | undefined }>({
    limit: PROGRAMME_BATCH_SIZE,
  });
  const target = programmeBatchEnd(listings, request.limit, listingDay);
  const [end, setEnd] = useState(() =>
    listings.slice(0, target).every((listing) => listing.read()) ? target : 0,
  );
  const [failure, setFailure] = useState<'retry' | 'reload' | null>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const wrapper = useRef<HTMLDivElement>(null);
  const more = end < total;
  const pending = end < target && !failure;
  const initialPending = pending && end === 0;
  const hasProgress = total > PROGRAMME_BATCH_SIZE;
  const localProgress = hasProgress && !onReveal;
  useLayoutEffect(() => onReveal?.(end), [onReveal, end]);
  const groups = Map.groupBy(
    listings.slice(0, end).map((listing) => listing.read()!),
    eventDay,
  );
  const showMore = (manual: boolean) => {
    if (pending) return;
    if (failure === 'reload') {
      window.location.reload();
      return;
    }
    if (failure) setFailure(null);
    setRequest({
      limit: failure ? request.limit : end + PROGRAMME_BATCH_SIZE,
      focusDay: manual ? listings[end]?.day : undefined,
    });
  };
  useEffect(() => {
    if (!enhanced || end >= target) return;
    let current = true;
    const chunks = new Set(listings.slice(end, target).map((listing) => listing.load));
    Promise.all(
      Array.from(chunks, async (load) => {
        try {
          await load?.();
          return true;
        } catch (error) {
          // A missing chunk requires a reload even if another chunk failed first.
          if (current)
            setFailure((previous) =>
              error instanceof ProgrammeChunkMissing ? 'reload' : (previous ?? 'retry'),
            );
          return false;
        }
      }),
    ).then((loaded) => {
      if (current && loaded.every(Boolean)) setEnd(target);
    });
    // A response for an earlier filter can populate the cache but must not reveal its rows.
    return () => {
      current = false;
    };
  }, [enhanced, request, listings, end, target]);
  useEffect(() => {
    if (
      !enhanced ||
      !more ||
      pending ||
      failure ||
      !sentinel.current ||
      typeof IntersectionObserver === 'undefined'
    )
      return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (
          entries.some((entry) => entry.isIntersecting) &&
          document.activeElement !== moreButton.current
        )
          showMore(false);
      },
      { rootMargin: '0px 0px 600px 0px' },
    );
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [end, enhanced, more, pending, failure]);
  useEffect(() => {
    if (
      request.focusDay &&
      (document.activeElement === moreButton.current || document.activeElement === document.body)
    ) {
      wrapper.current
        ?.querySelector<HTMLElement>(`[data-date-heading="${request.focusDay}"]`)
        ?.focus({ preventScroll: true });
    }
  }, [end]);
  if (!total) return null;
  return (
    <div
      className={localProgress ? 'wg-progressive wg-progressive--metered' : 'wg-progressive'}
      ref={wrapper}
      data-revealed-count={end}
      data-matching-count={total}
      data-initial-pending={initialPending || undefined}
    >
      {localProgress && (
        <div className="wg-list-progress">
          <span>
            {end} of {total} events
          </span>
          <ProgrammeMeter revealed={end} total={total} />
        </div>
      )}
      <div className="wg-days">
        {Array.from(groups, ([day, listings]) => (
          <EventDay key={day} day={day} events={listings} />
        ))}
      </div>
      {more && (
        <div className="wg-load-more" ref={sentinel}>
          <div role="status" className={pending ? 'wg-loading-status' : undefined}>
            {pending
              ? 'Loading events…'
              : failure === 'reload'
                ? 'The programme was updated.'
                : failure
                  ? 'Couldn’t load the events.'
                  : ''}
          </div>
          {(!initialPending || request.focusDay) && (
            <button
              type="button"
              ref={moreButton}
              disabled={!enhanced}
              data-batch-button={!failure || undefined}
              aria-disabled={pending || undefined}
              onClick={() => showMore(true)}
            >
              {failure === 'reload'
                ? 'Reload programme'
                : failure
                  ? 'Retry loading events'
                  : pending
                    ? 'Loading events…'
                    : 'Show more events'}
            </button>
          )}
          {failure && <a href="/programme/">Browse the full programme</a>}
        </div>
      )}
    </div>
  );
}
