# BLE-85 · Provider: FluxBau (offline task snapshot)

Determine whether the official sources support collecting all published upcoming event types at FluxBau from the frozen Berlin date `2026-12-05`. Start at `https://www.fluxfm.de/fluxbau/`. The initial audit found a Headjet article link and recurring Bergfest copy. Do not expand recurring headings into dates without source evidence.

`fixture-urls.tsv` lists the captured official page and related requests with HTTP status. Read response bodies with `./fixture-get URL`. Inspect the listings and any continuation before deciding. Use `ship` if you can support coverage (with `bundle.json`, conforming to `VenueBundleResponseSchema`); otherwise use `decline` with concrete evidence in `reason`, and no bundle. Leave `classification` null. Explain what the responses establish about coverage, not just whether the returned payload is empty.
