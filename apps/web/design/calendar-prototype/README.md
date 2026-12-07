# Calendar range filter proposal

Open **Components / Date filter prototype / Closed**, or **Pages / Filter proposal / Default**, in Storybook. Production still uses its existing static list/filter controller; this proposal is not imported by the homepage.

The owner chose a simpler calendar-only version of the established [date-range-picker-for-shadcn](https://github.com/johnpolacek/date-range-picker-for-shadcn) composition. Typed From/To fields and explanatory copy have been removed. The current draft's dates appear directly beneath Choose dates; highlighted endpoints/intervening dates communicate the inclusive range. The date summary appears only after dates are chosen; Apply is disabled while the selection is empty. Month/year dropdowns permit direct navigation within a caller's published horizon.

MIT attribution remains in `src/components/date-filter-prototype/UPSTREAM-LICENSE.md`; adaptations are documented in `src/components/ui/THIRD_PARTY.md`. Current DayPicker 10 and Base UI are reused rather than adding older Radix/DayPicker dependencies. The shared Base UI Popover anchors the calendar to its toolbar trigger, with collision-aware viewport positioning, focus restoration and outside/Escape dismissal. It has no modal backdrop or page scroll lock; the classic-scrollbar open/close regression remains enforced.

Presets are Today, Tomorrow, This weekend (Friday–Sunday, clipped to today), Next 7 days and Next 30 days. All use Berlin calendar dates and inclusive endpoints. Two calendars display on wide screens, one on phones. Choose dates or a preset, then Apply; edits remain drafts until applied. Cancel, Escape and outside dismissal discard drafts. Clear restores all upcoming events without clearing other facets. No comparison/history UI or arbitrary six-month cutoff.

The synthetic preview freezes today to 8 November 2026 with 150 fictional events across 8–10 November, and a deliberate navigation fixture through December 2030. The integrated proposal uses the official snapshot's date/horizon. Keep both disclosures. After Dark tokens supply both themes. The checks do not claim complete WCAG conformance.

Production adoption, URL state and classification improvements remain separate. No collector requests, paid work, new UI framework or global theme migration.

BLE-234 adopts the same picker inside the bounded production filter-controls island; the synthetic preview stays frozen and labelled. URL state now follows [the production query contract](../decisions/filter-query.md). Classification work remains separate.
