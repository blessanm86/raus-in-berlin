# Progressive programme — BLE-236

Owner approved progressively revealing the programme, keeping date groups together, and a top-of-list bar representing revealed results. The owner approved the consolidated UI batch for PR and production shipment on 17 November 2026.

- Start at approximately 60 matching listings and complete the final date group. Current saved programme: 62 active rows out of 914. Particularly dense individual dates can exceed the target; dates are intentionally not split.
- Append approximately 60 more as the bottom approaches (IntersectionObserver, 600px bottom margin). This adds actual rows, rather than keeping every result hidden in the connected document.
- A Show more events button works without IntersectionObserver. Manual loading moves keyboard focus to the first newly added date without scrolling the page unexpectedly. Automatic loading does not move focus and pauses while that button has keyboard focus.
- The sticky filter bar's bottom line shows the count beside the meter: “914 events” without filters and “62 of 914 events” with them (matching of all upcoming). The meter and its native progress element show revealed/matching, not scroll position or network loading. It never retreats merely because the document gets taller. The visual fill eases to each new value over 600ms; the count and accessible native progress value update immediately. Reduced-motion preference disables the transition. Progress reaches 100% when complete; small result sets that fit in one batch do not need a strip.
- The sticky strip background bleeds through the shell gutters with 12px vertical padding and a 56px height. Date headings stick below the strip so it cannot cover their date context. The strip uses mode-aware primary/track roles with measured contrast. Both themes and reduced-width layouts remain supported.
- Filters/search still match the complete public programme. The total result count is independent of the revealed count. Applied filters, history restores and a new Berlin day reset to the first batch; draft edits do not. Scrolling does not create URL/history entries.

## Rendering and fallback

Astro renders the initial batch immediately and embeds details for that batch plus a compact filter index for the entire validated upcoming programme. The index contains title/venue search text, date intervals and facet memberships, not row details or links. Less-than signs are escaped so source text cannot close the JSON script element.

After the controls mount, their React portal owns the progressively rendered list in its dedicated container outside the Astro controls island. The bounded initial SSR placeholder is detached before paint; it is restored on teardown. Shared EventDay/EventRow components produce both the initial and appended listings. This deliberately extends the earlier controls-only design to client-render batches, while avoiding hydration/rendering of all 914 rows up front.

No later details are requested until scrolling, Show more, or an applied filter exposes matching rows from later dates. Whole-date JSON chunks come from the same frozen build projection; content-derived URLs keep the index and row positions tied to the correct payload. The browser reuses completed and in-flight chunks across filter changes. A failed request leaves already revealed dates intact and offers retry or the full programme. Result counts describe all matches even when some details have not arrived.

Without JavaScript, the initial dates remain readable and a link opens the full server-rendered programme at `/programme/`, with source links, status and date uncertainty intact. Normal browser Find searches the revealed document (or all rows on the full page); the app search searches all entries. This is progressive delivery, not virtualization: scrolling through the entire programme eventually mounts every matching row.

## Validation

Batch tests cover date boundaries, dense dates, complete coverage across many batches, reset/empty cases and safe embedded JSON. The build checks that initial HTML is below 300 KB and the initial payload, index, chunks and fallback account for the full public projection. Built-site browser tests cover automatic append, observer-free manual loading/focus, exact later matches without unrelated requests, retry and stale responses, and the full no-JavaScript route. Existing reload/history/date rollover/draft/layout and packaging checks remain in place.
