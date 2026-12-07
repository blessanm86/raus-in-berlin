# Public feeds and machine-readable access — BLE-176

Evaluation date: 18 November 2026. Repository evidence: `73b4528daeb18e01b7b06a1c86f1f0fe0a851e92`.

## Decision

The owner accepted the evaluation recommendation on 18 November 2026: defer RSS, Atom, a stable public JSON endpoint and `llms.txt` for the initial launch. Finish crawlable HTML, canonical URLs, the sitemap and production indexability under BLE-175. This is an evaluation outcome, not an implemented feed or a claim that feeds have no users. The implementation remains deferred; this ticket records the evaluated decision and conditions for revisiting it.

The ticket has not established a reader-subscription requirement or a named data consumer. That is an unknown, not evidence of zero demand. Creating a format alone does not settle what users would subscribe to: newly discovered shows, changed shows, or an upcoming programme are different products.

## User value and discoverability

| Option | Concrete value if requested | Current fit and decision |
| --- | --- | --- |
| RSS 2.0 | Follow additions in a feed reader without revisiting the website. | Technically simple, but an upcoming-inventory dump is different from a stream of additions/changes. Defer until that behavior is chosen. |
| Atom 1.0 | Follow updates with explicit entry identity and modification semantics. | Preferred candidate for a future change subscription, subject to target-reader testing and trustworthy entry timestamps. Defer alongside RSS; do not launch both formats by default. |
| Public JSON | Let a named tool or integration consume structured event facts. | The app already validates a safe public snapshot, but a supported endpoint needs a versioning, expiry and refresh contract. Keep it an internal build input for now. |
| `llms.txt` | Help an agent navigate a site with a useful curated guide. | Possible later agent guidance; little additional navigation to explain on this single-list site. Defer rather than describe nonexistent feeds or promise visibility. |

Google accepts RSS/Atom feeds as sitemap inputs for discovering page URLs; this is not a ranking guarantee. Our event links currently go to official venue pages and we have one canonical programme page, rather than local event-detail URLs. **Inference:** an event feed would add little local URL-discovery value beyond the homepage sitemap in this architecture. It may still serve subscribers independently of search. See [Google's sitemap formats](https://developers.google.com/search/docs/crawling-indexing/sitemaps/build-sitemap).

The current `llms.txt` proposal describes agent-oriented guidance and links; it is distinct from robots rules and sitemaps. Google's own guide explicitly says Search ignores these files, including for its generative features. That does not establish what every other agent does, or rule out a future navigation benefit. Sources: [llms.txt proposal](https://llmstxt.org/), [Google's generative-search guidance](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide).

## Repository findings

- `apps/web/src/pages/index.astro` uses the validated saved snapshot through `snapshotToCatalogue`; it embeds a presentation model and includes a complete no-JavaScript programme. That embedded data is not a documented stable API.
- `EventRow.tsx` links titles to `sourceLinks[0]`, an official venue source. Local row anchors are not independent event-detail pages.
- `packages/events/src/public.ts` exposes snapshot `generatedAt` and record confirmation/attempt/check times. It does not expose first-publication or significant-public-content-change timestamps. Those clocks are not interchangeable.
- The private canonical schema has `createdAt`, `updatedAt` and revisions (`packages/events/src/records.ts`). A future subscription must deliberately project suitable public publication/change metadata; it must not publish the private master to obtain it. Even private timestamps need their semantics checked before using them as feed-publication dates.
- The current deployment allowlist (`prepare-hosting.mjs`) ships HTML, compiled assets and a favicon. A new route in an Astro build would not automatically become a published endpoint. There are no added endpoints or discovery links in this evaluation.

## Atom versus RSS

[Atom RFC 4287](https://www.rfc-editor.org/rfc/rfc4287) defines permanent entry IDs and requires `updated` on entries; `published` is optional and describes initial availability, while `updated` represents a significant modification. These semantics make Atom a reasonable future default for changed-event subscriptions, provided we maintain those clocks. An entry ID is not required to be a local event page.

[RSS 2.0](https://www.rssboard.org/rss-specification) permits omitting `pubDate` and supports a non-permalink `guid`. We can therefore publish a valid upcoming-inventory RSS feed without inventing publication dates. That technical feasibility does not make it a useful new-event notification stream. The official [Astro RSS recipe](https://docs.astro.build/en/recipes/rss/) supports static generation, so neither format requires a runtime subscription backend. Format choice does not solve change tracking or reader behavior.

## Reopen triggers and implementation contract

Reopen implementation when a reader asks to follow a clearly defined stream, or a named integration needs structured inventory. For subscriptions, first choose inventory versus additions/changes, desired venue/type scope, and whether a one-time large initial import is acceptable. Prototype in the intended reader: entry ordering, update visibility and retained old items are client behavior, not a cancellation/removal guarantee.

If approved later:

1. Use the same validated public snapshot and canonical origin (`https://rausinberlin.de/`). Keep stable occurrence identity across title/date/status edits; explain alias/replacement behavior. Never derive identity from a mutable title or list position.
2. For inventory, define a build-time Berlin-date window, ordering, item limit/pagination and expiry. Explicitly label it inventory; rebuilding does not imply every show is newly published. For additions/changes, persist public first-publication and meaningful-change metadata keyed by occurrence, with a content-diff policy and a retention window. Do not use event start, confirmation, collection or rebuild time as a fabricated entry publication timestamp.
3. Preserve cancellations, reschedules, replacements, sold-out and undated notices truthfully. Test how subscribers see changes to already-read entries; disappearance from the current document cannot be assumed to erase an item a reader already stored. Do not invent midnight/instants for date-only or ambiguous times.
4. Define a versioned JSON contract separately from feed formatting, with collection/build freshness and Europe/Berlin context. Reuse public validation and reject private or credential-bearing fields. Serialize source text safely and include canonical programme and official-source links.
5. Add only the selected endpoints to the hosting allowlist and homepage discovery links. Specify media type (`application/atom+xml`, `application/rss+xml`, or `application/json`), cache/revalidation behavior and refresh only on approved publication/deployment. A static endpoint does not run collection or expire itself between deployments.
6. Verify parseability, identities, meaningful updates, Berlin/DST/unknown-time cases, cancellations, escaping, expiry and private-field exclusion offline, then verify deployed status/content type when authorized. No tests or endpoint checks are claimed for this documentation-only evaluation.

`llms.txt` can be reconsidered independently if the site grows useful agent-facing documentation or consumers demonstrably need a guided entry point. Link only real public resources and evaluate navigation outcomes; do not treat the file as access control or an SEO release gate.
