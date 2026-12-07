export function ResultsSummary({ count }: { count: number }) {
  return (
    <div className="wg-results">
      <p role="status" aria-live="polite" aria-atomic="true" data-result-count>
        {count} {count === 1 ? 'event' : 'events'}
      </p>
      <button type="button" data-reset hidden>
        Clear filters
      </button>
    </div>
  );
}

export function EmptyState({
  visible = false,
  genuine = false,
}: {
  visible?: boolean;
  genuine?: boolean;
}) {
  return (
    <div className="wg-empty" data-empty hidden={!visible}>
      <div data-filter-empty hidden={genuine}>
        <h2>Nothing on this list.</h2>
        <p>Try different filters, or see the whole programme.</p>
        <button type="button" data-reset>
          Show all events
        </button>
      </div>
      <div data-genuine-empty hidden={!genuine}>
        <h2>No upcoming events in this saved list.</h2>
        <p>Venues may have newer listings on their own websites.</p>
      </div>
    </div>
  );
}
