import type { EventCatalogue } from '../../lib/events';
/** Routine collection details are console diagnostics; only actionable warnings belong here. */
export function PublicationNotice({
  publication,
}: {
  publication: NonNullable<EventCatalogue['publication']>;
}) {
  return (
    <>
      <p className="wg-publication wg-data-warning" data-stale-warning hidden={!publication.stale}>
        These listings may be out of date. Check the venue before travelling.
      </p>
      {publication.futureDated && (
        <p className="wg-publication wg-data-warning" data-future-warning>
          The saved data is dated ahead of this page’s clock. Freshness is uncertain.
        </p>
      )}
    </>
  );
}
export function ProgrammeNotices({ notices }: { notices: NonNullable<EventCatalogue['notices']> }) {
  return (
    notices.length > 0 && (
      <section className="wg-notices" aria-labelledby="undated-notices">
        <h2 id="undated-notices">Updates without a confirmed date</h2>
        <p>These updates are separate from the dated events and their filters.</p>
        <ul>
          {notices.map((notice) => (
            <li key={notice.id}>
              <h3>{notice.name}</h3>
              <p>{notice.venue}</p>
              {notice.text.map((text, i) => (
                <p key={i}>{text}</p>
              ))}
              {notice.links.map((link, i) => (
                <a key={i} href={link.url}>
                  {link.label}
                </a>
              ))}
            </li>
          ))}
        </ul>
      </section>
    )
  );
}
