---
version: 1
slug: "e-filter-prototype-calendardatefilter-tsx-0557d669"
primary_target: "src/components/date-filter-prototype/CalendarDateFilter.tsx"
related_targets: ["src/components/date-filter-prototype/CalendarFilterPreview.tsx","src/components/date-filter-prototype/calendar-date-filter.css","src/components/date-filter-prototype/CalendarDateFilter.stories.tsx","src/lib/date-range.ts"]
---

# One-button calendar prototype

The user steered the in-progress native From/To implementation to a Storybook component experiment: one trigger opens a calendar/date dialog, shortcuts such as Today/Weekend sit below it, a completed range or shortcut closes the dialog, and the resulting pill can be cleared to restore all events. User supplied a two-month calendar screenshot as a structural reference and authorized choosing a React library. Keep the previous requirement: today through six calendar months ahead, inclusive. The interrupted native draft is preserved locally; do not adopt a new app flow before this prototype is reviewed.

Mode: Operate. Extend the approved After Dark world with existing semantic colour/typography roles. No new visual identity, seed roll, imagery, flexibility tabs or flight-specific controls.

THESIS: One compact date entry point keeps event browsing visible, revealing detailed date selection only when requested.
OWN-WORLD: Existing Figtree/Anton, charcoal/paper and purposeful orange/lavender accents, semantic tokens, flat surfaces and crisp controls.
STORY: Dates → dialog → start/end or shortcut → closed dialog and editable, separately clearable pill → all events after clear. Incomplete selections remain drafts; Escape/close discard them and restore focus.
FIRST VIEWPORT: A single date button and result count above a small realistic event-list preview. The dialog shows two months on wide layouts and one on phones, then shortcuts underneath.
FORM: Native modal dialog plus DayPicker's calendar keyboard behaviour. Disabled past/over-limit dates, Monday-first weeks and Berlin timezone. Two clicks complete a range, including two clicks on the same day; shortcuts commit immediately. Shared semantic styling in both modes. The library is Storybook-only; app HTML and browser payload stay unchanged.
FINISH: Native visual/keyboard/selection inspection, browser interaction and accessibility tests at desktop/320px in both modes, calendar-boundary unit tests, one detector pass, fresh finish review and scoped documentation. No app adoption, live collection, deployment or paid assets.
