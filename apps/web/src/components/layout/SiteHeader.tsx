export function SiteHeader() {
  return (
    <header className="tw-site-header flex items-center justify-between border-b-2 border-ink">
      <a href="/" className="tw-logo" aria-label="Raus in Berlin — Home">
        raus<span> in</span>
        <br />
        berlin
      </a>
      <p className="tw-header-tagline hidden min-[701px]:block">LESS SCROLLING. MORE GOING.</p>
      <span className="text-[10px] uppercase tracking-widest">Design preview</span>
    </header>
  );
}
