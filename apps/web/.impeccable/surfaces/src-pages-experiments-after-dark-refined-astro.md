---
version: 1
slug: "src-pages-experiments-after-dark-refined-astro"
primary_target: "src/pages/experiments/after-dark-refined.astro"
related_targets: ["src/styles/volume-refinement.css","src/pages/experiments/ticket-wall-refined.astro"]
---

# Refining both event browsers for real list volume

User feedback: After Dark is an improvement and the protruding date is appealing, but a day may contain 40–50 events and the date disappears during scrolling. The oversized BERLIN header looks weird. They asked Impeccable to improve After Dark and also the original Ticket Wall design.

This is refinement/adaptation, not a new visual identity or direction roll. Preserve existing routes and both visual worlds. Build separate `/experiments/after-dark-refined/` and `/experiments/ticket-wall-refined/` previews. Both use the exact same fictional 150-event JSON: fifty events on each of three consecutive dates. Label it as a synthetic volume test. No collector integration, deployment, paid assets or new dependencies.

## Working prompt

Refine two existing Berlin event-browser designs against realistic daily volume, while retaining their identities. After Dark keeps its charcoal, paper, orange/lavender/yellow, aligned event rows and protruding date tabs; make dates useful all the way through a fifty-event day and reduce the brand to a compact wordmark. Ticket Wall keeps its cream/plum/coral/pastel palette, condensed display type and recognisable ticket cut-outs/perforation, but removes the large hero and makes the tickets dense enough to scan many events. Keep genre, name, venue, date and time; no photos or account features. Put useful events in the first viewport. Use native filters, initial HTML and CSS sticky positioning; don't add scroll listeners or virtualisation. Make transitions between dates, date filtering, empty/reset and long titles work on phones and desktop. Choose implementation details autonomously within these established worlds.

## Direction contracts

### After Dark refinement

THESIS: Keep the playful date index and skimmable facts, but retain the date while reading a full day's listings.

OWN-WORLD: Existing charcoal, paper, orange, lavender and yellow with Anton/Figtree. The header becomes one balanced, modest wordmark; BERLIN no longer dominates. No new palette, typeface, hero, texture or decoration.

STORY: Recognise the browser, filter, scan fifty events without losing their day, then see the next day's date take over. Same accessible native filtering and fictional-data truth.

FIRST VIEWPORT: Compact brand above brief purpose and filters; visible events. Desktop keeps the protruding coloured date in its left gutter, sticky inside that day. Mobile makes it a compact opaque strip at the top of the viewport while its group scrolls, with enough surface to prevent event text showing through. New date replaces the previous one at the section boundary.

FORM: Refine the existing record-shop divider system. CSS `position: sticky` on the date's existing semantic heading, constrained by each section. No scroll-dependent JavaScript or DOM duplication.

### Ticket Wall refinement

THESIS: Ticket personality, programme density. Familiar coloured tickets become compact strips rather than large promotional cards.

OWN-WORLD: Existing warm cream, dark plum, coral, butter, rose and lavender; preserved notches and dashed separation. Local Anton preserves the condensed display intent across devices, rather than depending on installed Impact. Slightly deeper plum ink keeps small text readable on coral. No unrelated dark theme.

STORY: Same fifty-per-day catalogue and filters make a fair comparison. Shared sticky day headers provide context; each ticket foregrounds name and venue with a stable time area. No fake serial clutter, giant hero ticket or decorative eyebrow.

FIRST VIEWPORT: Small original-style wordmark, compact YOUR NEXT GOOD NIGHT heading, functional filters and tickets. Desktop uses two compact ticket columns under a full-width sticky date header. Phone uses one column; date remains visible, each card's name and time stay untruncated and venue wraps.

FORM: Reuse original EventCard markup in a scoped compact treatment; preserve the ticket system while adapting its density. Group by date before rendering. The day header sticks within its own group and is replaced at the next boundary. No nested ticket cards, hard offset shadows or new artwork.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

## Verification

Native Safari desktop and Storybook mobile: start, middle of fifty-event first day, first-to-second-day boundary, filtered long day, empty/reset and long copy. Observe actual scrolling, not just `sticky` declarations. Static-output checks assert 150 initial events/fifty per day, local small filtering payloads, no hydration, original routes preserved. One source detector pass, fresh reviewer and scoped documentation under this new directory. Existing design files are not overwritten. No raster assets.
