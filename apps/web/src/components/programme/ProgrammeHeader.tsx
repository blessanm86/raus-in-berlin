export function ProgrammeHeader({ punchline = false }: { punchline?: boolean }) {
  return (
    <header className="wg-header">
      <a className="wg-wordmark" href="/" aria-label="Raus in Berlin Home">
        raus<span> in</span>
        <br />
        berlin
      </a>
      {punchline && (
        <h1 className="wg-punchline">
          Make plans.
          <br />
          Go out.
        </h1>
      )}
    </header>
  );
}

export function ProgrammeFooter({ real = false }: { real?: boolean }) {
  return (
    <footer className="wg-footer">
      <p>
        A little less searching.
        <br />
        <strong>A little more going out.</strong>
      </p>
      <span>
        {real
          ? 'Listings from official venue sources. Check the venue before making plans.'
          : 'Demo data · fictional events'}
        {real && (
          <>
            {' '}
            · <a href="/status">Collection status</a>
          </>
        )}
      </span>
    </footer>
  );
}
