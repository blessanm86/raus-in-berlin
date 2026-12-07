# Standard filter proposal — BLE-224

The owner chose official shadcn/ui with Base UI primitives and reuse of the existing one-button DayPicker prototype on 17 November 2026. Open **Pages → Filter proposal → Default** in Storybook (port 6011 in the retained ticket worktree).

The earlier A/B exercise is superseded: no large inline editor, alternative From/To flow or bespoke combined panel. One conventional toolbar provides Dates, Event type, Genre and Venues, alongside a labelled show/venue search field. Date ranges and common presets remain inside the existing date control. On phones the four controls form a two-column grid; library popovers position within the viewport without a second filtering system.

- Existing calendar: choose range/preset, commit and close, edit or clear. A new optional `maximum` permits navigation through the latest published event date in this proposal; older calendar stories keep their original six-month fixture/default. The calendar's primitives/appearance are not rebuilt. That work is deferred.
- Venue/type/genre selectors: official shadcn Base UI Popover/Checkbox compositions, scoped to existing semantic tokens. Venue options have their own search. Draft selections apply together using Show N events. Close, Escape and outside dismissal discard unapplied changes. Clearing a facet preserves the others.
- Genre is an independent facet with its own count, draft/apply/cancel and scoped Clear. Selections use OR within each facet and AND between facets. Event type is not required to choose a genre. Classification improvements remain later work; the page retains its incomplete-label warning.
- Active selections, count, individual removal, Clear all and empty recovery remain visible. Default includes unknown classifications. Search normalises case/diacritics. Canonical venue IDs drive matching; published date interval overlap is included.
- The snapshot reference date freezes the preview to its export day. This is saved source evidence, not a promise of live status. No collector/model run occurs.

## Component foundation

`src/components/ui/` contains the narrow copied/adapted shadcn wrappers and MIT notice/provenance. `@base-ui/react` is pinned as a **dev dependency** because this proposal is only imported by Storybook. No shadcn init/theme injection, paid examples or second overlay engine were added. Existing After Dark palettes/type roles remain authoritative. A portal host inside the themed boundary keeps popups in the current theme.

Production adoption is a separate scoped change: move actual runtime dependencies deliberately, measure a bounded hydrated filter island, preserve initial event HTML, implement URL/back/relative-date state and live date refresh, and resolve final genre/unknown/multi-day semantics. This PR does not hydrate or change production filters. The original date prototype remains independently available under Components.

## Validation and owner review

Stories exercise default/open surfaces, multiple venue union, cancel/Escape, option search, date-plus-venue/scoped clearing and empty recovery. Validate real browser keyboard focus/positioning, dark/light at desktop/390/320, date integration and full web gates. Library accessibility support does not certify the final app.

Review the proposal by finding today/weekend listings, choosing several venues, filtering event types, clearing one facet while retaining another, and recovering from no results. This is a concrete proposal for owner feedback, not user-testing evidence or production acceptance.

## Date picker refinement — BLE-225

The date control now adapts the community range-picker composition: typed date entry and upcoming presets with Apply/Cancel, backed by Base UI dialog and the already installed DayPicker. The manual root scroll lock was removed; classic-scrollbar regression verifies stable shell/scroll geometry on open/close. See `../calendar-prototype/README.md` for current behavior. This supersedes the earlier immediate-commit/no-calendar-rebuild description above; production remains unchanged.

## Facet refinement — BLE-231

Event type and Genre use the accepted Venue pattern: no redundant instruction copy, padded full-row hover, and Clear left / Show N events right in a single footer row. Clear appears only when that facet has draft selections and preserves other facets. Music genres are no longer nested under Event type.

## Date popup alignment — BLE-232

Dates now uses the same anchored Base UI Popover as the other toolbar facets. Calendar/presets and draft/apply behaviour are preserved, with collision-aware viewport fitting and no centred modal/backdrop. Opening another facet dismisses unapplied date changes.

## Copy cleanup — BLE-233

The approved programme heading is “What’s on in Berlin”, without the header slogan or category subtitle. Search uses one visible placeholder and the same accessible name: “Search events or venues”. Results show only the count; chosen dates remain in the date control. “Berlin time” is removed. Conditional type/genre guidance reads “Some events aren’t labelled yet and won’t appear with these filters.” Prototype/frozen-date/URL limitations live in Storybook documentation, not the browsing UI. The integrated snapshot still freezes today to its export date; production freshness/coverage warnings remain. Shared production heading/header copy is updated without adopting the proposed filter implementation.

## Production adoption — BLE-234

The approved controls are now shared with the real homepage through a bounded React controls island; initial event HTML, notices, source links and publication warnings remain outside hydration. Frozen Storybook examples remain for design regression. Earlier proposal-only/runtime-dependency/URL deferral notes above are historical and superseded by this adoption. See [the researched URL contract](../decisions/filter-query.md) for RSQL profile, relative/fixed dates, validation, history and no-JS behavior. Classification improvements remain deferred.
