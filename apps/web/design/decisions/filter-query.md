# Filter query contract — BLE-234

Decision: use a bounded **RSQL** expression in `filter`, alongside application parameters `when` and `q`. This is the public v1 contract for the homepage, not a new backend/API or a claim of full RSQL support. RSQL is an open community specification based on FIQL, not an IETF/OASIS-ratified standard. Parse using pinned `@rsql/parser` 1.6.0; do not create a new query language or evaluate input as code.

The owner requested research into RSQL, OData, SCIM and Google AIP-160, with reload/share/back support. Earlier BLE-224 recorded that requirement but did not deliver an implemented URL contract. Research checked official sources on 17 November 2026:

| Candidate | Fit for this website |
| --- | --- |
| [RSQL grammar](https://github.com/jirutka/rsql-parser#grammar-and-semantic) and [TypeScript/browser implementation](https://github.com/piotr-oles/rsql) | Compact `=in=` membership and AND express the approved facet model directly. Existing browser parser; explicit field semantics remain our responsibility. Chosen for this bounded client-side use. |
| [OData 4.01 URL conventions](https://docs.oasis-open.org/odata/odata/v4.01/odata-v4.01-part2-url-conventions.html) | Formal OASIS standard with `$filter`, collection lambdas, functions and a wider data-service model. More machinery and URL verbosity than these fixed controls need. No OData service is being built. |
| [SCIM RFC 7644 §3.4.2.2](https://www.rfc-editor.org/rfc/rfc7644.html#section-3.4.2.2) | Formal IETF standard; multi-valued attribute comparisons and boolean grouping could express these filters. Designed for identity-resource protocols; adopting only its filter grammar is possible, but offers no compelling benefit over compact membership here. |
| [Google AIP-160](https://google.aip.dev/160) | Public API design guidance with structured search, implicit matching and OR-before-AND precedence. Its fuzzy/ranked-search orientation and wider expression surface are unnecessary for deterministic fixed-facet filtering. |
| Plain named URL parameters | The simplest transport, using WHATWG URL/URLSearchParams. Parameter names and array semantics alone would be our own contract rather than the requested structured query grammar. Retained for the two UI concepts that RSQL does not standardize: relative shortcut intent and free-text search. |

## Wire format

Decoded example (URLSearchParams percent-encodes it in actual links):

```text
/?filter=venueId=in=("venue:astra");eventType=in=("concert");musicGenre=in=("rock")&when=weekend&q=artist
```

The venue identifier above illustrates syntax; generated links always use the actual canonical ID from the published registry, never a label or an invented slug.

| Parameter/selector | Accepted values and meaning |
| --- | --- |
| `filter` | AND (`;` or `and`) of the comparisons below. Parenthesized AND is allowed. |
| `venueId` | `==` one canonical venue ID or `=in=(...)`; matches any venue attached to the occurrence. |
| `eventType` | `==` one supported taxonomy ID or `=in=(...)`; any matching known type. |
| `musicGenre` | `==` one supported taxonomy ID or `=in=(...)`; any matching known genre, independently of type. |
| `endDate=ge=YYYY-MM-DD` | Lower bound of a custom date interval. `>=` is accepted. |
| `startDate=le=YYYY-MM-DD` | Upper bound of a custom date interval. `<=` is accepted. Both bounds are required; from ≤ to. |
| `when` | `today`, `tomorrow`, `weekend`, `week`, `month`; recomputed using the current Berlin calendar day. Cannot coexist with explicit date bounds. |
| `q` | Literal title-or-venue substring search, trimmed for the URL, case/diacritic insensitive for matching; not natural-language date parsing or an RSQL expression. |

OR within each facet; AND between facets/date/search. A custom range includes an occurrence when its published start/end date interval overlaps either included endpoint. Missing end means the show date. Upcoming eligibility uses the final published calendar day, not the start clock: today's programme stays available all day; known multi-day/overnight intervals remain until their final Berlin day ends. This does not imply continuous attendance or that an event is still happening.

No filters means no owned query parameters and the full upcoming programme, including unlabelled/cancelled/sold-out listings. Relative shortcuts stay relative on reload/share/midnight; custom dates remain fixed, including old dates or dates beyond current inventory (zero matches, no silent clipping). Choosing a genre does not require a known event type. The conditional classification warning remains.

## Validation and canonicalisation

Only the listed fields/operators are supported. Cross-facet OR, NOT, negative operators, wildcards, custom operators, duplicate selectors, missing date bounds, unknown IDs, repeated owned URL parameters and conflicting relative/fixed dates are rejected. General RSQL expressions that the controls cannot faithfully represent are not silently approximated. Invalid links show an explicit alert, zero filtered rows and Clear all recovery; they do not silently become an unfiltered view.

Limits: filter string 4096 decoded characters, at most 32 AST nodes / 12 depth, at most 64 values per comparison, search 200 characters. UI-generated arrays are deduplicated and sorted. Facet values are RSQL-quoted/escaped before standard URL encoding. Parameter order is stable on writes: unrelated parameters retain their order; owned values are filter, when, q. Clearing preserves unrelated parameters and the fragment. No persistent local-storage filters or user tracking are introduced.

Applied changes create browser history entries; search typing creates one entry then replaces that entry during the editing session, rather than an entry per character. Non-search actions and history restores end the search session. Back/Forward restores applied state and discards open drafts. Opening, selecting draft checkboxes or cancelling does not change the URL. An explicit apply or clear does. Fresh `/` visits have no remembered constraints.

## Production architecture and limits

The Astro homepage renders an initial whole-date batch and official links immediately, plus the complete programme in a no-JavaScript fallback. Only `LiveProgrammeFilters` is an Astro hydration island. It reads the safe inline public presentation model, filters the complete inventory and owns a `ProgressiveProgramme` React portal in a dedicated container outside that island. Rows are appended in whole-date batches rather than toggling all pre-rendered rows. Source links/fields are escaped; no collector code, raw captures or private snapshot fields enter the browser. Shared `ProgrammeFilterControls` supplies the approved Storybook/production UI; Base UI and DayPicker are deliberate runtime dependencies. See [progressive rendering](progressive-programme.md) for data-transfer, browser Find and eventual DOM-growth limits.
The static host does not render query-specific HTML. Without JavaScript, all build-time upcoming events/source links remain accessible and the noscript message explicitly says filtering/shared-link constraints require JavaScript. Filters are not displayed until mounted. The canonical URL remains `/` and existing noindex policy remains. A 30-second timer and tab/focus return refresh Berlin dates and publication warnings; they do not fetch new collector data. Snapshot redeployment still controls inventory freshness.

Validation includes RSQL round-trip/encoding/invalid cases, independent genre matching, date overlap/Sunday/DST/midnight, built-site reload/history/search/no-JS/mobile/theme tests, full existing Storybook/a11y checks, and static assertions that exactly one controls island precedes the event list. Browser-requested JS gzip is measured with a 200 KiB ceiling; the actual measurement and baseline comparison belong in the PR handoff. That budget makes the explicit library cost reviewable rather than treating calendar adoption as free.

## Measured adoption cost

The previous production script graph (entry plus imported basic-filter chunk) was 1,175 bytes gzip. The adopted production build requests four JS files totaling 134,891 bytes gzip, measured from actual requested script files rather than all archived build assets. This is approximately 132 KiB for React, Base UI, DayPicker and URL/model code; the difference is substantial and retained as an explicit cost of the approved accessible calendar/popover design. At adoption, controls alone hydrated while the complete inventory remained static HTML. BLE-236 subsequently added progressive client rendering as described above. Browser regression checks enforce a 200 KiB gzip ceiling to catch accidental additions. These are compressed-byte measurements, not device CPU or user-performance benchmarks.

## Measured validation baseline

On 17 November 2026, the previous live page requested two JavaScript modules totalling 1,175 gzip bytes. The built production filter page requests four modules totalling 134,891 gzip bytes (about 132 KiB). This is a substantial, explicit cost for React, Base UI, DayPicker and the RSQL parser. This adoption baseline predates BLE-236’s public-model serialization and progressive portal. The current browser graph is 136,514 gzip bytes; the complete JSON/no-JavaScript fallback still transfers. The production browser test measures actually requested module files and enforces a 200 KiB gzip ceiling. CSS/font/HTML transfer sizes are separate from this JavaScript comparison.

Validation covers URL escaping/round trips, invalid/unknown/oversized links, history and search-entry grouping, draft cancel without URL writes, fixed ranges beyond inventory, Berlin midnight/tab resume, freshness rollover, OR/AND/overlap semantics, no-JavaScript content, real classic-scrollbar layout stability, both themes at desktop/390/320 and existing Storybook accessibility journeys. Static packaging now permits only the named controls island and requires initial rows outside that island and still rejects arbitrary page islands, private roots, source maps and symlinks.
