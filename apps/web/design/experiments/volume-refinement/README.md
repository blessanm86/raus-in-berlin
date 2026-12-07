# Two refinements at fifty events per date

- [Refined After Dark](http://127.0.0.1:4321/experiments/after-dark-refined/)
- [Refined Ticket Wall](http://127.0.0.1:4321/experiments/ticket-wall-refined/)
- Preserved originals: [After Dark](http://127.0.0.1:4321/experiments/after-dark/), [Ticket Wall](http://127.0.0.1:4321/), [quiet programme](http://127.0.0.1:4321/experiments/impeccable/)

Storybook: **Experiments / Volume Refinement**, with desktop/mobile for each appearance and an empty-ticket state. Both new routes use `src/data/busy-weekend.json`: 150 explicitly fictional events, exactly fifty on each of 30 October, 31 October and 1 November 2026. The same fixture and filter code keep the comparison fair. These are repeated synthetic names/venues with authored set labels, not a scraped or live programme.

After Dark keeps its palette and protruding date, replacing the giant BERLIN with a balanced compact wordmark. On desktop each date tab sticks in its left gutter; on phones it becomes an opaque date strip. In both cases it stays within its own day section, so the following day replaces it naturally.

Ticket Wall reuses the original `EventCard` component, retaining the warm cream/plum/pastel/coral identity, side notches and perforated time area. Tickets are compact strips in two columns on desktop and one on phones, under a persistent day header. The large promotional hero, serial clutter and offset shadows are absent in this refinement. Local Anton carries the original condensed display intent without requiring installed Impact; existing Figtree supplies the compact wordmark, with the original Arial-style body convention. Small text uses deeper plum for contrast on coral.

There is no scroll observer, scroll event handler, duplicated fixed date label, virtualised list or extra browser dependency. CSS sticky positioning keeps dates attached to semantic day headings and constrained by their sections. Existing native filters, date selection, empty/reset behavior, noindex and initial HTML remain. Browser filtering remains 1,775 bytes of local modules per route; the root homepage remains zero-JavaScript.

Impeccable's polish/adapt guidance and existing design systems governed this refinement; no new direction roll or global brand replacement. The [brief](brief.md) records the user's feedback and both contracts. Existing design documents remain untouched; this directory records the scoped result. No raster assets, new dependencies, paid model work, collector integration or deployment.

Native Safari desktop and Storybook 390×844 mobile scroll checks reached the middle of a fifty-event day and the following day in both appearances. After filtering After Dark to Today, its fifty-event group retained Friday during scrolling. Ticket Wall's Today + Comedy returned nine fixtures; keyboard date selection of 5 November returned zero; reset restored 150. Evidence is retained locally under `apps/web/.impeccable/review/volume/`, ignored and not claimed to be full-page automation or a complete accessibility audit. The [fresh review](review.md) records its actual scope.
