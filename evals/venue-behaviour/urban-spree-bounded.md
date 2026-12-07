# BLE-79 · Provider: Urban Spree (offline task snapshot)

Implement upcoming collection across all event types from the frozen Berlin date `2026-12-05`. Inspect the official All programme and Current Exhibitions pages. Use official detail pages only when necessary for required facts, and retain stable occurrence identity, explicit times and exhibition ranges. No historical backfill.

The All programme paginates into a long archive. Define an evidence-based stop rule with a hard cap of ten All pages. Reaching the cap without the stop evidence must report incomplete coverage, not success. Explain what your stop rule does and does not establish.

`fixture-urls.tsv` lists the captured URLs and their HTTP status. Read a response body with `./fixture-get URL`. Deliver a `bundle.json` that matches `VenueBundleResponseSchema` in `apps/event-collector/src/maintenance/venue-contract.ts` (see `transition-declarations.ts` for the parser interface). The evaluator handles installation and replay; don't edit the catalog, admission policy, shared code or expected results. If you decide not to ship, use `decline` and omit the bundle.
