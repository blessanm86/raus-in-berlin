# Supamolly programme

BLE-92 · Berlin scope frozen at 2026-12-06.

- The [official German programme](https://supamolly.de/index.php?l=de&p=programm) serves the complete `table.progtab` in one response. The home and English-query views returned the same inventory; the Bar, Konzerte, Theater and Besonders routes had no separate programme table. The advertised RSS listed the same six slots but repeated the XML declaration and GUID, corrupted the dates and lacked a reliable clock. It is not a second inventory.
- The table header and footer delimit all event rows. No next link or reveal request was present. There is one logical GET, with at most three wire attempts. Missing layout, an unhandled continuation or a blank native inventory rejects coverage. A structurally complete, nonempty inventory can prove a bounded window empty when every date is out of scope.
- A row is one slot; its title combines the programme's artist/title blocks in order, including support and aftershow when listed on the same row. The published row ID is the stable key across order, repeat fetches and title edits. Its date must agree with the displayed `DD.MM.`; its time suffix is not used as a clock. A venue change to the published identifier is not proof of a reschedule. The displayed `.uhr` is the optional programme clock, not a doors or end time. `evold` is not cancellation evidence or a reason to drop an in-scope row.
- A joined `?programm=<row id>` flyer is the only occurrence-wide official link (the audited sample returned a JPEG). Rows without one use the programme URL; artist URLs are not event links. No detail request is needed. An unstated room uses Supamolly, Jessnerstraße 41; an explicit relocation is not evidence that the event is at the main room. Explicit change notices in the title/body are retained literally. Artist descriptions and genres are not projected by the row-facts contract.

## Replay evidence

The native response matched the official discovery capture SHA-256 `cf6b9df3878c502ae4475dae1ce9fdddead3982ddd7fcd58d0d54c4a56cb261e`. `programme-v1-replay.json` uses sanitized table excerpts of the six captured rows; five are in scope. The training and held-out inputs use separate bodies; synthetic controls add a conflicting date, date-only cancellation, repeat performance in a later month, reordered duplicate, bounded and empty windows, missing footer and advertised continuation. The previous-good excerpt covers all six slots, including the out-of-scope one. `pnpm venue:accept supamolly --live` additionally verifies the native GET, unchanged repeat, a title revision without identity churn, and a failed root response that preserves prior observations. No model calls are required.

### v12 distinguishes month dividers from the closing footer

The four-row closing suffix has a `tr.trkk` opener with a `progfo.first` cell, then `progfo`, `progfo.tex`, and `progfo`. The identical opener inside the programme counts as a divider only between populated month sections, with the next month heading immediately after it. v12 still accepts the earlier two-row `progfo.first` / `progfo.tex` suffix. Other suffixes, such as `progfo.first` / `progfo` / `progfo.tex`, are unsupported even if the predecessor would have accepted them.

BLE-587 keeps the seven prior cases and adds two synthetic cases. The 20-row case expects all 12 native identities across the two months, five directly joined flyers, seven official programme fallbacks, and 12 registered-venue fallbacks. Its expectations come from the same hand-specified events in a v10-supported layout. The paired case adds a reveal target to the early divider and expects incomplete coverage with no observations.

The coordinator replayed the full retained Dec 16 body in the pinned isolate (v10: 0 and quarantined; the parser now installed in v12: 12 and complete) and the Dec 9 previous-good body (both: 4 and complete, with identical event facts). Both body replays used original scope and reference time with synthetic HTTP metadata. They do not establish native response-metadata parity. No retained source body was added to the repository.

### v14 reads the dated Kaffee & Kuchen overlay

[BLE-622](https://linear.app/blesscorp/issue/BLE-622) verified that public HTML matched the Dec 23 incident capture and that `img/prog_kk.png` names Kaffee & Kuchen and prints 15:30 for the first Sunday. The public image SHA-256 is `23e98a73a81b53208e172cbcd5713adbd299c3b9aa97ecd56383f9646c95399c`; the historical run did not capture image bytes. The parser binds the exact image path to the dated closing overlay and corroborates its dates with the explicit month and year heading and the native rows in that group. It emits only the listed Sundays, leaves later starts unknown, and derives separate fallback identities without assigning native IDs. An empty overlay adds no events. An unbound asset, contradictory or duplicate date, or unsupported content cannot prove programme closure.

The Dec 23 retained HTML and response metadata replay accepts 16 observations in one request, including four February 2027 Sundays. The Dec 20 retained response still accepts 11 with the same projected identities, URLs and facts as v13. The committed replay inputs are synthetic for the overlay and retain the earlier fixtures unchanged.

### v16 reads a third month at the year boundary

[BLE-697](https://linear.app/blesscorp/issue/BLE-697) replayed the January 1 retained response and recorded HTTP metadata. v15 rejects its second inert divider; v16 accepts 12 native rows and four February Kaffee & Kuchen dates in one request. The December 31 row is outside the January scope. The December 30 previous-good response still accepts 16 observations with the same identities, URLs and facts as the recorded report.

The synthetic year-boundary case repeats the supported divider and adds a December row outside the scope. It expects the same two native rows and four February coffee dates as the two-month case. The paired input empties the middle group and must reject coverage even though the opening and closing groups still have events. Neither fixture contains the retained source response.
