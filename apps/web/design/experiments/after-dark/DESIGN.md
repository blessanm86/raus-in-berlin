---
name: "Was geht, Berlin? — After Dark experiment"
description: "Record-shop dividers for a compact fictional Berlin event programme."
colors:
  orange: "#ff6b35"
  orange-hover: "#ff8458"
  lavender: "#c3aff0"
  lavender-hover: "#d0bff7"
  acid-yellow: "#e6ed72"
  charcoal: "#191917"
  paper: "#eee9de"
  filter-surface: "#252522"
  control: "#393934"
  control-hover: "#4c4941"
  muted-dark: "#c3bdb1"
  muted-paper: "#605b52"
  event-secondary: "#514b42"
  rule-dark: "#55534c"
  rule-paper: "#c3bbad"
typography:
  display:
    fontFamily: "Anton, sans-serif"
    fontSize: "76px"
    fontWeight: 400
    lineHeight: 1
    letterSpacing: "-.025em"
  headline:
    fontFamily: "Anton, sans-serif"
    fontSize: "40px"
    fontWeight: 400
    lineHeight: 1.18
    letterSpacing: "-.015em"
  date:
    fontFamily: "Anton, sans-serif"
    fontSize: "66px"
    fontWeight: 400
    lineHeight: 1.1
    letterSpacing: "-.02em"
  title:
    fontFamily: "'Figtree Variable', sans-serif"
    fontSize: "22px"
    fontWeight: 750
    lineHeight: 1.15
    letterSpacing: "-.025em"
  body:
    fontFamily: "'Figtree Variable', sans-serif"
    fontSize: "16px"
    lineHeight: 1.45
  label:
    fontFamily: "'Figtree Variable', sans-serif"
    fontSize: "13px"
    fontWeight: 600
  time:
    fontFamily: "'Figtree Variable', sans-serif"
    fontSize: "14px"
    fontWeight: 700
rounded:
  square: "0"
  control: "3px"
spacing:
  xs: "8px"
  sm: "12px"
  md: "14px"
  row: "16px"
  lg: "20px"
  group: "24px"
components:
  clear-filters:
    backgroundColor: "transparent"
    textColor: "{colors.paper}"
    padding: "6px 0"
  period-choice:
    backgroundColor: "{colors.control}"
    textColor: "{colors.paper}"
    rounded: "{rounded.control}"
    padding: "10px 14px"
  period-selected:
    backgroundColor: "{colors.orange}"
    textColor: "{colors.charcoal}"
    rounded: "{rounded.control}"
    padding: "10px 14px"
  genre-selected:
    backgroundColor: "{colors.lavender}"
    textColor: "{colors.charcoal}"
    rounded: "{rounded.control}"
    padding: "8px 10px"
  choose-date:
    backgroundColor: "transparent"
    textColor: "{colors.paper}"
    rounded: "{rounded.control}"
    padding: "8px 14px"
  date-input:
    backgroundColor: "transparent"
    textColor: "{colors.paper}"
    rounded: "{rounded.control}"
    padding: "7px"
    width: "152px"
  reset-button:
    backgroundColor: "{colors.orange}"
    textColor: "{colors.charcoal}"
    rounded: "{rounded.control}"
    padding: "12px 18px"
  event-row:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.charcoal}"
    padding: "16px 0"
  date-tab:
    backgroundColor: "{colors.lavender}"
    textColor: "{colors.charcoal}"
    padding: "12px 14px"
  time-badge:
    backgroundColor: "{colors.charcoal}"
    textColor: "{colors.acid-yellow}"
    padding: "5px 6px"
  comparison-nav:
    textColor: "{colors.paper}"
---

# Design System: Was geht, Berlin? — After Dark

## Overview

**Creative North Star: "The After-Dark Record Shop"**

The After-Dark Record Shop gives a practical event list the confidence of condensed shop labels and gig bills. Charcoal surrounds a continuous warm-paper programme; substantial coloured date dividers make the list immediately recognisable. Compact rows and aligned facts keep the browsing task in charge.

This records the implemented comparison route only. It is not an adopted app-wide identity and does not replace the Ticket Wall or first Impeccable programme. The user delegated the darker, more playful direction after finding the first programme functional but boring; the build expresses that choice through typography, useful colour and one indexing signature.

**Key Characteristics:**
- Compressed display lettering with readable event copy.
- Flat charcoal and paper with purposeful saturated colour.
- One signature: stepped date tabs indexing continuous rows.
- Dense desktop alignment and mobile venue stacking with visible times.

Source of truth: `../../../src/styles/after-dark.css` over `../../../src/styles/impeccable.css`, `../../../src/components/experiments/impeccable/Programme.tsx` with `appearance="after-dark"`, and `../../../src/pages/experiments/after-dark.astro`. Product constraints are recorded in `../../../PRODUCT.md`. The own-world was grounded in record-shop dividers, candidate 3 (`seed:f164d03a3e2cc7e8`); [brief](brief.md) records the delegated choice. The frontmatter records observed values rather than a newly imposed global scale.

## Colors

Saturated index colours sit between inky stock and warm reading paper. Frontmatter is the normative value inventory; the roles below explain its application. The sidecar’s eight-step OKLCH ramps are generated panel aids, not additional source colours or approved UI tokens.

### Primary
- **Punch orange:** brand lettering, selected period controls, reset action and header/footer rules; the lighter orange is their hover state.

### Secondary
- **Divider lavender:** selected genres, specific-date borders, secondary brand text, selection highlight and the first date tab. Its lighter variant is the selected-genre hover state.

### Tertiary
- **Acid yellow:** showtimes, result count, focus outlines on charcoal and every third date tab.

### Neutral
- **Charcoal / warm paper:** outer ground and inverted event list respectively; also reverse foregrounds.
- **Filter surface / control / control hover:** distinct flat tonal steps for controls on the dark ground.
- **Muted dark:** supporting copy on charcoal. **Muted paper** supports empty-state copy; **event secondary** supports genres and venues on paper.
- **Dark rule / paper rule:** quiet dividers calibrated to their respective grounds.

**The The Useful Colour Rule.** Orange identifies the brand and selected periods; lavender identifies selected genres and native-date affordances; acid yellow calls out results and showtimes. Date tabs cycle lavender, orange and yellow to index groups.

## Typography

**Display Font:** Anton, sans-serif fallback. Self-hosted `@fontsource/anton@5.3.0`, normal Latin 400 WOFF2 (18,612 bytes), SIL OFL-1.1. The build loads only its real 400 weight.

**Body Font:** Figtree Variable, sans-serif fallback. Self-hosted `@fontsource-variable/figtree@5.3.0`, Latin variable 300–900 WOFF2. Neither face requires a runtime font service.

**Character:** Anton compresses the brand and date index into confident labels. Figtree keeps multi-line event names and small factual text open.

### Hierarchy
- **Display:** wordmark city uses the display token; mobile becomes (54px). The small wordmark is Figtree (25px, 750), becoming (20px) on mobile.
- **Headline:** introduction uses the headline token; mobile becomes (28px). Empty heading is Anton (32px). Footer statement is Anton (28px, 1.2), becoming (25px).
- **Date:** large Anton day number uses the date token; mobile becomes (30px, 1). Weekday is Figtree (13px, 750), then (12px) on mobile.
- **Title:** event names use the title token, becoming (19px) on mobile; long titles wrap anywhere instead of clipping.
- **Body:** inherited body token; intro copy becomes (14px) on mobile. Venue copy is (13px), then (12px); genre metadata is (11px), then (10px).
- **Label / time:** period labels use the label token; selected periods use (750). Time uses the time token and tabular numerals, becoming (13px) on mobile. No separate mono face is used.

**The The Compressed Index Rule.** Keep Anton on the wordmark, headline, date numbers, empty heading and footer statement; keep event names and factual metadata in Figtree.

## Layout

A centred shell has a maximum width of (1160px) including side padding (42px). Header and introduction remain compact above a square filter field. Controls wrap naturally; radio labels retain familiar hit areas (40px minimum for periods, 36px for genres). Reused gaps and padding are recorded as observed spacing steps, not a universal arithmetic scale.

Desktop day groups use a (120px) date gutter, a (26px) gap and a fluid event column. Event rows use `minmax(0, 1fr) 135px 54px`, an (18px) gap and (16px) vertical padding; the first row removes top padding. At (950px) the venue column narrows to (100px) with (14px) gaps; date controls stop pushing to the right.

At (650px) and below, shell padding becomes (20px); each day becomes a block. Date text runs across a tab with an (8px) gap. Rows use `minmax(0, 1fr) 54px`, venue sits on the second line, and time spans the name/venue rows. Mobile row gaps are (5px 12px) with (14px) vertical padding. The footer becomes one column and comparison links align left.

## Elevation & Depth

No shadows are used. The dark shell, slightly lighter filters and paper reading plane establish tonal depth. Date tabs overlap the paper edge by a small controlled amount; this is indexing geometry rather than a floating-card effect. State changes are immediate colour/outline changes: no animation or transition tokens exist in the sampled styles.

**The The Flat Stock Rule.** Separate surfaces with contrasting stock and crisp rules. Do not add shadows or simulated distress to this experiment.

## Shapes

Main surfaces and tabs have square corners. Familiar controls use a small radius from the control token. Fine (1px) rules separate rows; no rounded event cards are present. The date tab is the sole repeating silhouette: desktop left margins alternate (-10px / -4px); mobile margins alternate (-22px / -18px) inside the padded day group. Colours repeat by source group position in a lavender/orange/yellow cycle; filtering does not recalculate the pattern.

## Components

### Buttons
Compact and explicit. The native-date reveal button is transparent with a lavender border; hover fills lavender with charcoal text. Empty recovery uses orange, charcoal text and (12px 18px) padding; hover uses the lighter orange. Clear filters is an underlined text button. Keyboard focus uses a (3px) outline with (4px) offset; the paper empty state changes the focus colour to charcoal for contrast.

### Chips
Native radio inputs drive period and genre choices. Periods use tonal control stock and orange selection; genre choices are transparent at rest with lavender selection. Hover uses the corresponding lightened active colour. Hidden inputs transfer focus to their visible labels with a (3px) outline and (3px) offset. The active state remains visibly filled.

### Cards / Containers
The square filter surface uses (18px 20px) padding, becoming (14px) on mobile. Genre controls have a ruled separator above them. The paper programme is continuous; individual event rows remain unboxed. Empty recovery uses the same paper and typography as the reading plane.

### Inputs / Fields
The native date input remains dark-scheme, transparent, lavender-bordered and minimally rounded, with width (152px), minimum height (42px), and padding (7px). Its label remains explicit. Error and disabled appearances are not defined by this build and are not invented here.

### Navigation
The wordmark links to the experiment itself. The footer comparison navigation is a vertical stack with a (12px) gap, right-aligned on desktop and left-aligned on mobile. Links remain underlined, change to lavender on hover, and share visible keyboard focus. The skip link moves into view on focus.

### Stepped date index and event row
Tabs contain weekday, day and month/year rather than decorative lettering. Large condensed numbers establish the group anchor. Genre metadata precedes the dominant event title; venue and tabular time align to stable columns. Time is a charcoal badge with yellow numerals. These static rows have no invented click, hover or expansion behavior.

## Do's and Don'ts

### Do:
- **Do** preserve genre, title, venue and time as distinct readable facts.
- **Do** keep the stepped date gutter as the single recurring signature.
- **Do** retain tabular numerals for dates and times and visible keyboard focus.
- **Do** stack venue below the event name on mobile while retaining a separate right-hand time column.

### Don't:
- **Don't** rotate event copy or disturb the aligned fact columns.
- **Don't** add decorative grit, arbitrary stickers, gradients or large ticket cards to this world.
- **Don't** hide event facts until hover or replace native date selection with a decorative control.
- **Don't** treat this experiment as the adopted visual identity of other routes.


[Finish review](review.md): disposition `ship`, no material fixes. The supplied desktop/mobile top/footer, combined-filter, empty, native-date and long-title captures establish their stated viewport scope (mobile 390×844), not full-page coverage or a complete accessibility audit. No raster assets or paid generation were used. Filtering behavior remains unchanged; the production route loads 1,775 bytes of local ES modules (1,665-byte shared module plus 110-byte route entry), with no React hydration. No detected craft defect is being promoted into a reusable rule.
