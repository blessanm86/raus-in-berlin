---
name: Was geht Berlin — Programme experiment
description: A cold, clear neighbourhood programme for scanning dates and events.
colors:
  cold-cloud: "#edf2f6"
  dusty-blue: "#cfdfec"
  navy-ink: "#213b53"
  muted-navy: "#496176"
  divider-blue: "#b7cad9"
  selected-lime: "#e2f99a"
  control-cloud: "#f7fafc"
  hover-cloud: "#e7eff5"
typography:
  display:
    fontFamily: "Figtree Variable, sans-serif"
    fontSize: "clamp(28px, 3.8vw, 44px)"
    fontWeight: 650
    lineHeight: 1.12
    letterSpacing: "-0.035em"
  title:
    fontFamily: "Figtree Variable, sans-serif"
    fontSize: "21px"
    fontWeight: 650
    lineHeight: 1.25
    letterSpacing: "-0.02em"
  body:
    fontFamily: "Figtree Variable, sans-serif"
    fontSize: "16px"
    lineHeight: 1.45
  label:
    fontFamily: "Figtree Variable, sans-serif"
    fontSize: "14px"
    fontWeight: 600
  calendar:
    fontFamily: "Figtree Variable, sans-serif"
    fontSize: "64px"
    fontWeight: 550
    lineHeight: 1.12
    letterSpacing: "-0.04em"
rounded:
  field: "6px"
  choice: "7px"
  panel: "12px"
spacing:
  compact: "8px"
  field: "12px"
  inset: "16px"
  row: "18px"
  section: "22px"
  grid: "24px"
components:
  period-choice:
    backgroundColor: "{colors.control-cloud}"
    textColor: "{colors.navy-ink}"
    rounded: "{rounded.choice}"
    padding: "10px 14px"
    typography: "{typography.label}"
  selected-choice:
    backgroundColor: "{colors.selected-lime}"
    textColor: "{colors.navy-ink}"
    rounded: "{rounded.choice}"
  choose-date:
    textColor: "{colors.navy-ink}"
    rounded: "{rounded.field}"
    padding: "8px 14px"
  date-input:
    textColor: "{colors.navy-ink}"
    rounded: "{rounded.field}"
    width: "152px"
    padding: "7px"
  filter-panel:
    backgroundColor: "{colors.dusty-blue}"
    rounded: "{rounded.panel}"
    padding: "22px 24px"
  recovery-button:
    backgroundColor: "{colors.navy-ink}"
    textColor: "{colors.cold-cloud}"
    rounded: "{rounded.field}"
    padding: "12px 18px"
---
# Design System: Was geht Berlin — Programme experiment

## Overview

**Creative North Star: "The neighbourhood cultural-centre programme"**

This is a disposable visual experiment scoped to `/experiments/impeccable/`, not the adopted identity of the application. Its cold cloud ground, dusty blue controls and navy typography make a shared local programme easy to scan. Pale lime communicates selection rather than promotion.

A single signature, the shared calendar block, introduces each date’s aligned event rows. The surface supports operating a list: choose a period or date, choose a genre, compare names, venues and showtimes. The grounded direction is candidate 4, recorded as `seed:57b7fa1e77b833cd`; its visual authority is the brief and implemented source, not an image comp.

**Key Characteristics:**
- Date-grouped rows with aligned showtimes.
- Flat colour fields and fine dividers.
- Local Figtree Variable and clear native controls.
- Initial HTML and small progressive filtering.

## Colors

The palette is cool and quiet, with a light selected-state accent.

### Primary
- **Navy Ink:** primary text, showtimes, focus outlines and recovery action.
- **Selected Lime:** checked choices and text selection.

### Secondary
- **Dusty Blue:** one shared filter panel, separating controls from the programme.

### Neutral
- **Cold Cloud:** page ground and recovery-button text.
- **Muted Navy:** venue, metadata and secondary copy; also field borders.
- **Divider Blue:** fine separators within and between dates and filter sections.
- **Control Cloud:** unselected period controls.
- **Hover Cloud:** hover feedback on choices and the Choose date button.

**The Selection Rule.** Reserve pale lime for checked choices and text selection; maintain navy text on it.

## Typography

**Display Font:** Figtree Variable, with sans-serif fallback.
**Body Font:** the same family. Local Latin WOFF2 comes from `@fontsource-variable/figtree` (5.3.0); the face declares weights (300–900), normal style and swap loading. There is no separate mono or label family.

**Character:** a friendly workhorse sans with tight title spacing and reliable numeric alignment.

### Hierarchy
- **Display:** the task heading uses the frontmatter’s fluid ramp and balanced wrapping.
- **Title:** event titles use the title token, reducing to (19px) on mobile; long names may wrap anywhere to protect the time column.
- **Body:** base text follows the body token; introductory copy is (18px), then (15px) on mobile.
- **Label:** period labels use the label token; legends are (12px), weight (750); genres use (13px), then (12px) on mobile. Small event genre text is (11px).
- **Calendar:** desktop day numbers use the calendar token and tabular numerals; mobile uses (20px), line height (1), letter spacing (-0.02em). Weekdays are (14px), weight (700), or (15px) on mobile.
- **Showtime:** (16px), weight (650), tabular numerals and right alignment; mobile uses (15px).
- **Wordmark:** (32px), weight (850), line height (0.88), letter spacing (-0.04em); mobile uses (28px).

**The Shared Date Rule.** Give each day one calendar heading; retain a visible right-hand time when venue text moves beneath the name.

## Layout

A centred shell caps at (1200px) with horizontal padding (48px). The header uses (32px) top and (28px) bottom padding; the compact introduction follows. The filter panel groups period/date choices above genres, separated by a fine rule. Controls wrap with (8px) gaps; the main control row uses (12px) horizontal gaps. The repeated spacing tokens describe the common rhythm, not a universal arithmetic scale.

Desktop day sections use a (148px) date column, a flexible event column and (24px) gap. Event rows use a flexible name column, (145px) venue and (54px) time columns, with (20px) gaps and (18px) vertical padding. At the first breakpoint (950px), venue/time columns become (110px)/(48px) with (14px) gaps and the date control stops auto-aligning right.

At the mobile breakpoint (650px), shell padding becomes (20px), filter padding (16px), date groups become blocks, and calendar labels run horizontally. Rows become a flexible name column and (48px) time column with (4px 16px) gaps. Venue sits below the name; time spans both rows. Date controls occupy their own row. The footer becomes a single column. No fixed navigation or sticky filter layer is implemented.

## Elevation & Depth

There are no elevation shadows. Tonal grouping and (1px) divider rules define the surface. Checked controls carry an inset navy (1px) stroke, expressed in CSS as a box shadow; it is a state marker, not a raised card. Focus uses a navy (3px) outline with (4px) offset, or (3px) offset on radio-label spans.

**The Flat Programme Rule.** Use colour fields and fine rules for grouping; the selected inset stroke denotes state rather than elevation.

## Shapes

The filter panel has the broad panel radius, choices the intermediate choice radius, and native-date/recovery controls the field radius. Event rows remain open and square, bounded by fine horizontal rules rather than independent rounded cards. No ornamental clipping, textures or raster imagery occurs.

## Components

### Buttons

Choose date is a transparent bordered action with a minimum height (42px), muted border and hover-cloud feedback. Clear filters is an underlined text action. The empty-state Show all events action uses navy fill and cloud text, with weight (600). Focus follows the shared outline. No custom transition or active transform is declared.

### Chips

Period and genre choices are native radio inputs wrapped by labels; visually hidden inputs preserve keyboard behavior. Checked labels show lime with the inset state stroke. Periods have minimum height (42px); genre choices have transparent backgrounds and minimum height (38px). Genre rows use (20px) top margin and (16px) top padding on desktop. Mobile reduces inter-genre gaps to (2px). Hover leaves checked choices lime.

### Cards / Containers

The dusty blue filter panel is the only rounded shared container. Event entries are ruled list rows, not cards. The footer remains part of the same ground, separated by a rule.

### Inputs / Fields

Specific date is a native light-scheme date input, minimum height (42px), with transparent background and a muted (1px) border. Initially it is hidden behind Choose date. Intentional activation populates it with the fixed reference date (2026-10-30), clears period selection and focuses it. A chosen date overrides period filtering; a period choice or reset restores the unchosen presentation. Date and genre filtering combine.

### Navigation

The compact two-line wordmark links to this experiment. A skip link becomes visible on keyboard focus. The footer includes an underlined comparison link to the Ticket Wall. There is no application navigation bar or menu.

### Shared calendar programme

Semantic date sections contain event lists; each row exposes genre, title, venue and time. All (14) fictional events are in initial HTML. Astro renders the React presentation component without client hydration; a small DOM script reveals filters, hides nonmatches and empty date groups, updates a polite result status, and provides reset/empty recovery. With JavaScript absent, filters remain hidden and all events remain readable with a noscript explanation. The fictional sample disclosure and Berlin times are visible.

## Do's and Don'ts

### Do:
- **Do** preserve date grouping and tabular date/time numerals.
- **Do** keep navy keyboard outlines visible on controls.
- **Do** keep the unchosen date state explicit and restore it on period changes and reset.
- **Do** keep this experimental system within its route and documentation boundary.

### Don't:
- **Don't** treat a browser’s empty native-date presentation as an applied date.
- **Don't** hide the initial event catalogue behind client hydration.
- **Don't** turn this experiment into the application-wide brand without a separate decision.


Documentation evidence: stylesheet, Programme component, Astro route and filter script; PRODUCT.md, brief.md and review.md. Review disposition is ship after resolution of the date-state contradiction. That verdict assesses the scored fix rather than a new full review. Desktop and 390px mobile evidence is viewport-based with supplemental footer views, not full-page captures. No raster assets or generated images require provenance here. No craft-floor defect is canonized; the resolved date placeholder is recorded only as a behavior guardrail.
