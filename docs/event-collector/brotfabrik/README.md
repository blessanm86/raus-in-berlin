# Brotfabrik programme collector

[BLE-115](https://linear.app/blesscorp/issue/BLE-115/provider-brotfabrik) installs `provider:brotfabrik` with one combined, venue-owned Events Calendar REST source. The [public programme](https://brotfabrik-berlin.de/veranstaltungen/) is the fallback link, not a second inventory.

## Coverage

The 7 December 2026 Berlin audit found **151 distinct occurrences across four REST pages**. The upcoming links in the public programme, Bühne, Kino and Galerie pages were all present in REST; the additional Kino links were dated before the scope day. The REST route also included Atelier, workshops, literature and other categories without a category filter. The public Galerie programme publishes exhibition opening slots on separate days: for example, SOFT OPENING has a separate ID and permalink per day. Preserve those slots; do not infer extra daily openings or collapse a recurring series into its production. The default iCalendar export served only 30 entries, so it is not used as the inventory.

The first GET uses the site's current-day default, which must match the frozen Berlin day echoed in `rest_url`. The end value `9999-12-31` avoids the plugin's default two-year horizon; it is not an early stop. Every continuation must agree with the first page's date and total, have the expected page number and row count, and introduce unique WordPress event IDs. The last page must have no continuation; hitting a request, byte or time cap rejects instead of proving completion. Empty means an intact zero-total entry or a verified full sequence with no dated rows in the requested subset. Historical and all-published scopes are not supported.

## Facts and acceptance

- Use the WordPress event ID for identity, the decoded REST title, and the local Berlin start and end, keeping all-day slots date-only. The audit matched native date-specific permalinks and their displayed programme slots; optional ticket links are not needed to establish coverage.
- Use the published REST venue ID to select Bühne, Kino, Galerie or Atelier at Caligariplatz 1. Fall back to the main Brotfabrik only if none is stated; an unregistered explicit room invalidates the inventory rather than asserting the event is at the main venue.
- Use the official event permalink; only an absent permalink gets the public programme fallback. The host drops unresolved required fields and applies the shared field gate. WordPress `status: publish` is editorial, not the performance lifecycle. No explicit cancellation was present in the December audit; title notices use shared public lifecycle normalization (BLE-483), not a venue-specific copy.

`pnpm venue:accept brotfabrik --live` uses isolated state. Its saved graph controls cover a genuine two-response plan, date bounds, distinct room and URL fallbacks, a bad calendar date, an explicitly empty inventory, and rejection for a stale day or a repeated ID. A changed title in the successful prefix retains identity; an injected failure on the required second response must preserve previously accepted facts. Only minimized replay fixtures are kept in Git.
