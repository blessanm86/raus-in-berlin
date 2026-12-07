---
name: Raus in Berlin — refined After Dark
description: A colourful, accessible Berlin event programme on charcoal and warm paper.
colors:
  charcoal-950: '#191917'
  charcoal-900: '#252522'
  charcoal-800: '#393934'
  charcoal-700: '#4c4941'
  stone-700: '#514b42'
  stone-600: '#756e61'
  stone-500: '#8f897f'
  stone-400: '#c3bdb1'
  stone-300: '#c3bbad'
  stone-200: '#e1dbcf'
  paper-100: '#eee9de'
  paper-50: '#f7f3eb'
  orange-500: '#ff6b35'
  orange-400: '#ff8458'
  orange-800: '#9c3414'
  lavender-300: '#c3aff0'
  lavender-200: '#d0bff7'
  lavender-800: '#654187'
  yellow-300: '#e6ed72'
  olive-800: '#4c5419'
typography:
  body:
    fontFamily: "'Figtree Variable', sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.45
    letterSpacing: "0em"
  body-small:
    fontFamily: "'Figtree Variable', sans-serif"
    fontSize: ".875rem"
    fontWeight: 400
    lineHeight: 1.45
    letterSpacing: "0em"
  label:
    fontFamily: "'Figtree Variable', sans-serif"
    fontSize: ".8125rem"
    fontWeight: 600
    lineHeight: 1.45
    letterSpacing: "0em"
  filter-label:
    fontFamily: "'Figtree Variable', sans-serif"
    fontSize: ".75rem"
    fontWeight: 750
    lineHeight: 1.45
    letterSpacing: "0em"
  caption:
    fontFamily: "'Figtree Variable', sans-serif"
    fontSize: ".75rem"
    fontWeight: 400
    lineHeight: 1.45
    letterSpacing: "0em"
  display:
    fontFamily: "Anton, sans-serif"
    fontSize: "2.5rem"
    fontWeight: 400
    lineHeight: 1.18
    letterSpacing: "-.015em"
  brand:
    fontFamily: "'Figtree Variable', sans-serif"
    fontSize: "1.75rem"
    fontWeight: 850
    lineHeight: 0.9
    letterSpacing: "-.035em"
  event-title:
    fontFamily: "'Figtree Variable', sans-serif"
    fontSize: "1.375rem"
    fontWeight: 750
    lineHeight: 1.15
    letterSpacing: "-.025em"
  time:
    fontFamily: "'Figtree Variable', sans-serif"
    fontSize: ".875rem"
    fontWeight: 700
    lineHeight: 1.45
    letterSpacing: "0em"
  date-number:
    fontFamily: "Anton, sans-serif"
    fontSize: "4.125rem"
    fontWeight: 400
    lineHeight: 1.1
    letterSpacing: "-.02em"
  date-label:
    fontFamily: "'Figtree Variable', sans-serif"
    fontSize: ".8125rem"
    fontWeight: 750
    lineHeight: 1.45
    letterSpacing: "0em"
  empty-heading:
    fontFamily: "Anton, sans-serif"
    fontSize: "2rem"
    fontWeight: 400
    lineHeight: 1.18
    letterSpacing: "0em"
  footer:
    fontFamily: "Anton, sans-serif"
    fontSize: "1.75rem"
    fontWeight: 400
    lineHeight: 1.2
    letterSpacing: "0em"
  metadata:
    fontFamily: "'Figtree Variable', sans-serif"
    fontSize: ".8125rem"
    fontWeight: 400
    lineHeight: 1.45
    letterSpacing: "0em"
  tag:
    fontFamily: "'Figtree Variable', sans-serif"
    fontSize: ".75rem"
    fontWeight: 600
    lineHeight: 1.45
    letterSpacing: "0em"
  intro:
    fontFamily: "'Figtree Variable', sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.45
    letterSpacing: "0em"
rounded:
  control: 3px
spacing:
  chip-gap: 8px
  control-gap: 12px
  row: 16px
  filter: 18px
  shell-mobile: 20px
  day-gap: 26px
  shell-desktop: 42px
components:
  reset-button:
    backgroundColor: "{colors.orange-500}"
    textColor: "{colors.charcoal-950}"
    rounded: "{rounded.control}"
    padding: "12px 18px"
    typography: "{typography.label}"
  reset-button-hover:
    backgroundColor: "{colors.orange-400}"
  date-button:
    backgroundColor: "transparent"
    rounded: "{rounded.control}"
    padding: "8px 14px"
    typography: "{typography.label}"
  period-chip:
    rounded: "{rounded.control}"
    padding: "10px 14px"
    typography: "{typography.label}"
  period-chip-selected:
    backgroundColor: "{colors.orange-500}"
    textColor: "{colors.charcoal-950}"
  genre-chip-selected:
    backgroundColor: "{colors.lavender-300}"
    textColor: "{colors.charcoal-950}"
    typography: "{typography.tag}"
  date-field:
    backgroundColor: "transparent"
    rounded: "{rounded.control}"
    padding: "7px"
    width: "9.5rem"
    typography: "{typography.label}"
  event-time:
    backgroundColor: "{colors.charcoal-950}"
    textColor: "{colors.yellow-300}"
    padding: "5px 6px"
    typography: "{typography.time}"
---

# Design System: Raus in Berlin — refined After Dark

## Overview

**Creative North Star: "Refined After Dark"**

Refined After Dark borrows the colour and condensed type of a gig programme while keeping the event list easy to scan. Charcoal frames warm paper in dark mode; light mode extends warm paper around the list with darker accent text. Orange, lavender and yellow punctuate controls and dates. The compact wordmark leaves room for useful information.

This is the adopted app foundation, implemented by ProgrammePage and the shared programme components. Root and Storybook use these same components and the small programme filter controller. Earlier identities remain reference material under Design Experiments and /experiments/; they do not supply active tokens. The approved semantic-token and light-mode refinement extends the selected identity rather than replacing it.

**Key Characteristics:**

- Compact branding and useful listings in the first viewport.
- Flat paper, charcoal framing and crisp factual rows.
- Expressive dates that remain attached to their own day.
- Native controls and one shared app/Storybook component foundation.
- Purpose-based colour and typography roles across CSS light and dark modes.

## Colors

Warm ticket paper, charcoal and three bright accents retain the selected programme identity. The frontmatter records source palette primitives; it is a portable inventory, not permission to use raw colours in components. `src/design/tokens.json` owns raw colour and type values and maps primitives to semantic roles. `scripts/build-tokens.mjs` generates `src/styles/tokens.css`; freshness is checked by the build. Update the source, then regenerate, instead of editing generated CSS.

### Primary

- **Signal Orange** (`orange-500`, `orange-400`): period selection and its hover state in both modes. **Burnt Orange** (`orange-800`) supplies readable light-mode brand text and frame rules.

### Secondary

- **Lavender** (`lavender-300`, `lavender-200`): genre selection, hover fills and date stock. **Deep Purple** (`lavender-800`) supplies light-mode supporting text, outlined date controls and focus.

### Tertiary

- **Acid Yellow** (`yellow-300`): dark-mode results and focus, and time text and rotating date stock in both modes. **Deep Olive** (`olive-800`) supplies readable light-mode result text.

### Neutral

- **Charcoal** (`charcoal-950`): dark page ground, list text, selected-control text and time badges. The remaining charcoal steps provide dark filter, control and hover surfaces.
- **Ticket Paper** (`paper-100`): the continuous event-list surface in both modes and dark-mode primary text. **Warm Paper** (`paper-50`) supplies light page and control surfaces.
- **Stone** (`stone-200` through `stone-700`): light filter ground, muted text, separators and visible control boundaries. Different roles intentionally select different contrast pairs.

**The Purpose Before Pigment Rule.** Components consume `--color-*` roles, never raw colour values or `--base-color-*` primitives. Each mode independently maps surface, text, border and focus roles; changing a background alone is insufficient.

**The Colour Has a Job Rule.** Orange selects periods; lavender selects genres; date tabs cycle lavender, orange and yellow. Text and focus roles adapt to their surroundings. Selected filters also use an underline, emphasis weight and native radio state.

Dark is the CSS baseline. `prefers-color-scheme: light` selects the light mapping when there is no explicit boundary override. ProgrammeTheme accepts `theme="dark"` or `theme="light"`; omitting it follows the system. Storybook provides dark/light/system toolbar options, initially dark. Theme attributes and CSS apply the modes without theme JavaScript or a runtime theme library. Native date controls inherit the matching `color-scheme`. Paper lists, bright selected fills, date tabs and charcoal time badges remain consistent across modes.

## Typography

**Display Font:** Anton, sans-serif. **Body Font:** Figtree Variable, sans-serif. Both are bundled through Fontsource with swap loading; Figtree supports weights 300–900, Anton uses 400. No separate mono family is used.

**Character:** Condensed display type lends the programme its poster character; heavier Figtree event names and readable metadata maintain scan speed. The frontmatter records desktop semantic roles. Each role combines family, rem size, weight and leading in `--type-<role>` with its matching `--type-<role>-tracking`; source mobile overrides apply at the phone breakpoint independently of colour mode.

### Hierarchy

- **Display / empty-heading / footer:** Anton for the introductory statement, recovery heading and closing statement. Display and footer use responsive source roles; uppercase and balanced headline wrapping retain the poster character.
- **Date number:** Anton with tabular numerals; its mobile size is (1.625rem). Date labels and captions remain Figtree.
- **Brand:** compact two-line lowercase Figtree with an accent-coloured “in”; mobile size (1.5625rem).
- **Event title:** strong Figtree with anywhere wrapping; mobile size (1.1875rem).
- **Body / intro / body-small:** supporting prose; intro becomes (.875rem) on phones, body-small becomes (.75rem).
- **Label / filter-label / tag:** centred controls and filter legends. Labels become (.75rem) on phones; tags and filter legends stay (.75rem).
- **Metadata / caption / date-label / time:** factual venue, genre, calendar and time information. Metadata and date labels become (.75rem) on phones; captions remain (.75rem), and time becomes (.8125rem). No active metadata role falls below (.75rem).

**The Compact Brand Rule.** Keep the wordmark in Figtree and reserve Anton for display statements and date numbers. Preserve the selected compact header.

**The Composite Type Rule.** Consume semantic font and tracking roles together. Put raw type values and responsive mappings in the token source; preserve rem sizing and wrapping when content or text size grows.

## Layout

A centred shell has maximum width (1160px), including horizontal padding (42px). At (650px) and below, padding becomes (20px). At the medium breakpoint (950px), the specific-date control stops pushing itself to the far edge and the venue column narrows.

Desktop date sections use a (7.5rem) date gutter, flexible event area and (26px) gap. Event rows align title, venue (8.4375rem) and a time column with minimum width (3.375rem) that can grow to fit content, with (18px) gaps. At the medium breakpoint venue width becomes (6.25rem) and gap (14px). Rows use separators and vertical padding rather than individual cards.

On phones, date sections become blocks and dates become full-width horizontal bands. Event rows use flexible text and a content-sized time column; venue moves below the title while time spans both rows. Date bands and filters wrap naturally; the specific-date control occupies a full row. Long names and venues wrap rather than truncate.

Date headings are sticky only inside their day section: desktop top offset (16px), phone offset (0). Desktop date stock protrudes left by (10px), or (4px) on even sections. Phone bands extend across the section padding and remain bounded by their own section. Test long days as well as short examples.

## Elevation & Depth

The system is flat: page, filter, control and paper surfaces provide tonal separation; one-pixel rules provide structure. Sticky dates use z-index (2), and the skip link (3). These are reading-order layers, not floating cards.

**The Flat Stock Rule.** Separate surfaces with colour and crisp dividers; the adopted foundation uses no shadows.

## Shapes

Date stock, list surfaces and time badges are square. Interactive chips, outlined date controls and reset buttons use the small control radius from the frontmatter. Preserve these compact rectangles and aligned line boxes rather than converting them into pills.

## Components

### Buttons

The orange reset button appears in the paper empty state and lightens on hover. The date trigger is transparent with a mode-aware accent border; hover fills lavender and uses dark text. Results reset is an underlined text button. Focus uses a visible (3px) semantic outline with (4px) offset; the paper empty state uses the list-specific dark focus role.

### Chips

Native labelled radios provide keyboard and form behaviour. Visible spans use inline flex with both axes centred and minimum height (40px). Period controls have a visible one-pixel control border; selection is orange with a (2px) underline and emphasis weight. Genre chips start transparent with transparent borders, use minimum height (36px) and smaller padding (8px 10px); their selected fill is lavender. Hover uses semantic control or selected-hover surfaces. Disabled radios dim the span to opacity (0.5). Radio focus outlines the visible span with (3px) offset. Keep inputs visually hidden and focusable. Forced-colours mode supplies system-colour boundaries, selected outlines and focus outlines.

### Containers

The filter panel uses a flat semantic surface and padding (18px 20px), becoming (14px) on phones. Genre filters sit below a thin rule. The programme is one continuous paper surface: individual rows are not cards. The paper empty state combines an Anton heading, muted recovery guidance and an orange reset action.

### Inputs / Fields

The native date field uses inherited colour-scheme, semantic primary text, an accent border, width (9.5rem), maximum width (100%) and minimum height (42px). The date trigger reveals it. The browser owns the calendar picker.

### Navigation

The compact home wordmark is the main app navigation. A focus-revealed skip link targets the programme. Storybook uses Foundations, Components, Pages, then Design Experiments; historical visual systems remain archived. Active specimens render within the shared theme boundary; archived preview canvas colours are not active tokens.

### Date Heading and Event Row

A semantic heading contains a time element, weekday, large day number and month/year. Day sections rotate three accent stocks. Each list item presents genre above the name, venue and a high-contrast tabular time badge. The event name remains content rather than an invented booking link.

### Progressive Filtering and Results

The Astro root renders ProgrammePage as initial HTML. Its small controller reveals working filters, synchronises results and provides reset/empty recovery. Storybook mounts the same controller around the same presentation components. Results use a polite atomic status announcement; the unenhanced view retains all listings and a useful noscript message.

The ordinary app test command includes the active Storybook accessibility gate. The configured axe checks target WCAG 2.2 A/AA tags across all 31 active stories in dark/light at (1280px) and (320px): 124 story tests. Seven token tests check source contracts and contrast, including 20 normal-text pairs per mode at ≥4.5:1 and six control/focus pairs per mode at ≥3:1. Stories exercise text spacing, (200%) root text sizing, long content and filter/empty-state recovery. Archived Design Experiments are tagged out of automated tests and warn for manual inspection. These automated checks supplement visual and keyboard review; they are not a complete WCAG audit.

## Do's and Don'ts

### Do:

- **Do** use shared programme components, semantic colour roles and composite typography roles in the app and Storybook.
- **Do** edit raw colour/type values in the token source and regenerate CSS before checking freshness.
- **Do** check text, control borders, focus and selection in both modes and narrow layouts.
- **Do** flex-centre chip text while preserving native radio semantics and non-colour selection cues.
- **Do** keep sticky dates bounded by their own event section and preserve wrapping under text enlargement.
- **Do** preserve genre, event name, venue, date and Berlin time as the scanning hierarchy.
- **Do** retain fictional-data disclosures on synthetic stories/experiments and noindex,follow until the SEO launch gate. Real data shows its saved time, coverage and source uncertainty instead.

### Don't:

- **Don't** replace the compact wordmark with the rejected oversized BERLIN header.
- **Don't** import historical experiment tokens into the active programme theme.
- **Don't** add event images, accounts, favourites or booking flows to this foundation.
- **Don't** hide initial content behind React hydration or expose nonfunctional filters before enhancement.
- **Don't** treat passing automated accessibility checks as a complete WCAG audit.


## Real-data integration — BLE-170 (historical baseline)

The adopted layout now reads the collector's validated public snapshot on the
homepage; fictional scale stories remain development references. The owner chose
the whole published programme, not a concert/comedy-only view. Type/genre controls
come from supported public tags; missing classification is never inferred from
titles or source categories. Multi-tag rows match every supported tag.

Source-linked event titles, explicit cancellation/postponement/reschedule/sold-out
and venue-change text, and compact doors/end notes extend the existing flat rows.
Unknown clocks never become midnight. Uncertain DST clocks retain their published
wall time with an explicit qualifier. Titles link directly to official event pages; dated rows have no additional
details/ticket disclosure. Undated notices have a separate section and do
not enter dated counts/filters. Status meaning does not depend on colour.

Saved-data time and a compact coverage disclosure replace mock copy. A 48-hour
warning means the saved export is old, not that a live source check has failed.
Genuine empty input differs from filtered-out results and from incomplete coverage.
The page remains static initial HTML, with no React hydration; the shared native
controller adds multi-tag and current Berlin date/expiry checks. No JavaScript
still leaves venue links and the build-time event inventory available.

The current web gate includes 27 unit/contract checks and 47 active stories across
both themes and 1280px/320px (188 browser/accessibility checks). Real-data stories
include retained official data and clearly labelled synthetic empty/stale/status,
DST, multi-tag and undated-notice displays. Earlier recorded story counts above
remain historical baselines. BLE-172/173 own the subsequent usability/accessibility
reviews; the calendar prototype is not adopted by this integration.

## Compact rows — BLE-186

Omit unknown genre/type rows rather than showing N/A; keep unclassified filtering.
Show status only for cancellation, postponement, reschedule, sold out or venue
change, without a Status prefix. Keep saved-data freshness and coverage at page
level. Official title links carry onward event/ticket access. Avoid repeating a
venue prefix already present in a room label. This follows owner feedback from
15 November and preserves the adopted palette, hierarchy and aligned date tabs.

## Production filter adoption — BLE-234

The owner-approved toolbar has Dates, Event type, Genre and Venues, with one visible Search events or venues placeholder/accessibly named search input. Facets share Base UI anchored popovers and checkbox lists, draft Show N events, cancel/Escape/outside dismissal and Clear left in the footer. The date control retains DayPicker/presets with the same anchored interaction. Mobile uses two columns. Genres are independent; matching is OR within facets and AND between facets. Controls use the existing semantic roles and themes.

The current homepage uses the compact “Make plans. Go out.” heading beside the wordmark, with unboxed controls and a quiet result count/conditional Clear all immediately above the list. Conditional type/genre guidance explains missing labels; meaningful freshness warnings remain visible and routine collection context is logged to the console. One controls island also owns a progressive list portal outside the island; initial event links and the complete no-JavaScript fallback remain server-rendered. RSQL and history policy live in `design/decisions/filter-query.md`; this section supersedes older placeholder/no-hydration/date-field descriptions above for the production homepage.

## Collection metadata — BLE-235

Routine saved-listing date and coverage details are developer context and appear once in the browser console as `[Raus in Berlin] Collection diagnostics`. The page retains stale/future-date warnings, classification guidance when filtering, and source links. Machine-readable publication identity remains for validation. No empty publication wrapper adds spacing above the filters.

## Shipped UI batch — title presentation (BLE-236)

Event title links have no underline. Titles that are entirely uppercase are rendered in readable title case, preserving an explicit exception set for acronyms/stylized names such as LSD, NSU, FIVA, DIY and AC/DC. Existing mixed/lowercase titles remain as published. This is presentation-only: source JSON, canonical identities, original title metadata and search matching remain unchanged.


## Usability acceptance — BLE-172

The production progressive renderer has active synthetic dense/sparse Storybook stories and built-page stress coverage at 320/390/768/1280px in both themes. Empty input and a fully expired saved programme use venue-site guidance rather than referring to removed coverage UI. Filtered-empty recovery supports all filter types. [The acceptance report](design/audits/ble-172-usability.md) records scope, measurements, evidence, limitations and the separate BLE-173 accessibility handoff. Earlier integration/no-hydration descriptions above are historical baselines; the current architecture is documented in the query/progressive decisions.


## Accessibility refinements — BLE-173

Normal-height layout/colours remain adopted. Native focus scrolling reserves sticky context; short-height views unfix progress/date headings and scroll the whole popup rather than collapsing its calendar/options body. The progress strip scales with root text. Forced-colour modes map semantic roles to system colours and retain a visible track/fill. Reset/query-chip removal returns focus to visible search; a removed facet chip returns to its trigger. Calendar day labels include the weekday and selected/range state without adding visible copy. [The audit](design/audits/ble-173-accessibility.md) distinguishes actual VoiceOver evidence, automated tests and remaining coverage limits.

## Search focus — BLE-237

Direct pointer/touch focus on event and venue search uses the normal border/caret, including subsequent text editing. Tab/Shift+Tab and fresh programmatic focus retain the existing focus indicator; blur resets the field-local pointer state. Forced-colour and increased-contrast preferences keep the stronger indicator. This is scoped to the two shared search fields; other controls retain their focus styling.
