# Calendar prototype documentation evidence

This is an ordinary extension of Refined After Dark for Storybook evaluation. `PRODUCT.md`, `DESIGN.md` and `.impeccable/design.json` remain unchanged; this pass does not establish a new world, change active tokens or adopt the calendar in Astro.

The scoped README matches the implementation in `CalendarDateFilter.tsx`, `CalendarFilterPreview.tsx`, `CalendarDateFilter.stories.tsx` and `src/lib/date-range.ts`: one trigger opens a native modal; a completed range or shortcut closes it; the result is editable and separately clearable; incomplete dismissal preserves the committed value; focus returns to the trigger. Monday-first weeks, one/two-month presentation, Berlin today, inclusive six-month bounds with month-end clamping, and the fixed 8–10 November fictional preview are represented accurately. The README also retains the app-adoption boundary and library/asset provenance.

## Comparison with the incumbent system

- **Palette:** `calendar-date-filter.css` consumes existing semantic surface, text, border and state roles. Orange marks committed periods and endpoints; lavender marks range interiors. No raw palette values or historical experiment tokens are introduced.
- **Typography:** existing label, caption, body-small, event-title and display roles retain Figtree/Anton hierarchy. Calendar labels and controls pair semantic font and tracking. The preview reuses the shared programme header and event rows.
- **Shape:** controls and dialog use the incumbent compact 3px radius. The selected control's source class calls it a pill, but its geometry remains rectangular. No larger radius is promoted into the system.
- **Depth and layout:** the dialog uses flat surfaces, crisp one-pixel rules and no shadow. Its modal backdrop, 700px month-count threshold and narrow-screen shortcut grid are local prototype behavior, not additions to the canonical shell/breakpoint vocabulary.
- **Named rules:** the implementation carries forward Purpose Before Pigment, Colour Has a Job, Compact Brand and Flat Stock. The canonical sidecar still describes the adopted native-date foundation; no calendar snippet replaces it before adoption.

## Details not canonized

The preview intro paragraph, result count and empty-state paragraph set semantic font roles without their matching tracking declarations. Those roles currently use 0em tracking, matching the inherited body tracking; this is a maintenance detail rather than an observed visual divergence. Selected calendar days and the selected date control use a local inset 2px currentColor focus treatment instead of the foundation's external 3px semantic outline. Neither local treatment is recorded as a new system rule.

No pre-existing design drift was established in the sampled shared programme styles against the incumbent design files. The canonical document's story/test counts describe its earlier foundation baseline; this extension's validation belongs in its handoff. This pass reviewed source and documentation only and did not rerun browser tests or modify source/style files.
