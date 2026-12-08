import { Dialog } from '@base-ui/react/dialog';
import { useLayoutEffect, useRef, useState, type ComponentProps } from 'react';
import { emptyFilters, hasFilters, type FilterState } from '../../lib/filter-state';
import { ProgrammeFilterControls } from './ProgrammeFilterControls';

export function MobileFilterPanel({
  state,
  onChange,
  error,
  countFor,
  open,
  onOpenChange,
  ...controls
}: Pick<
  ComponentProps<typeof ProgrammeFilterControls>,
  'state' | 'error' | 'countFor' | 'options' | 'today' | 'maximum'
> & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChange: (state: FilterState) => void;
}) {
  const [draft, setDraft] = useState(state);
  const [portalHost, setPortalHost] = useState<HTMLDivElement | null>(null);
  const [top, setTop] = useState(0);
  const trigger = useRef<HTMLButtonElement>(null);
  const pendingApply = useRef<FilterState | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const bar = trigger.current!.closest('.fp-live-bar')!;
    const update = () => setTop(bar.getBoundingClientRect().bottom);
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [open]);
  const count =
    state.venues.length +
    state.types.length +
    state.genres.length +
    Number(Boolean(state.when || state.range)) +
    Number(Boolean(state.query.trim()));
  const matching = open ? countFor(draft) : 0;
  const apply = (next: FilterState) => {
    pendingApply.current = next;
    onOpenChange(false);
  };
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (next) setDraft(state);
        onOpenChange(next);
      }}
      onOpenChangeComplete={(next) => {
        // Restore the list and its live region before announcing a new result count.
        if (next || !pendingApply.current) return;
        const applied = pendingApply.current;
        pendingApply.current = null;
        onChange(applied);
      }}
    >
      <Dialog.Trigger
        ref={trigger}
        className="fp-trigger fp-mobile-trigger"
        aria-label={count ? `Filters, ${count} active` : 'Filters'}
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          aria-hidden="true"
        >
          <path d="M4 7h16M4 17h16M8 4v6m8 4v6" />
        </svg>
        Filters {count > 0 && <span className="fp-count">{count}</span>}
      </Dialog.Trigger>
      <div ref={setPortalHost} className="fp-panel-portal" />
      <Dialog.Portal container={portalHost}>
        <Dialog.Backdrop className="fp-panel-backdrop" style={{ top }} />
        <Dialog.Popup className="fp-panel" style={{ top, maxHeight: `calc(100dvh - ${top}px)` }}>
          <div className="fp-popup-heading">
            <Dialog.Title className="fp-title">Filters</Dialog.Title>
            <Dialog.Close className="fp-icon" aria-label="Close filters">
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
            </Dialog.Close>
          </div>
          <ProgrammeFilterControls
            {...controls}
            state={draft}
            onChange={setDraft}
            countFor={countFor}
            panelFooter={
              <div className="fp-popup-actions fp-popup-actions--inline fp-panel-actions">
                <button
                  type="button"
                  className="fp-link"
                  disabled={!error && !hasFilters(state) && !hasFilters(draft)}
                  onClick={() => apply(emptyFilters())}
                >
                  Clear all
                </button>
                <button type="button" className="fp-apply" onClick={() => apply(draft)}>
                  Show {matching} {matching === 1 ? 'event' : 'events'}
                </button>
              </div>
            }
          />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
