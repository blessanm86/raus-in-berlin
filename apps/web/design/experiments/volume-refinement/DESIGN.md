---
name: "Was geht, Berlin? — paired volume refinements"
description: "Scoped After Dark and Ticket Wall refinements for persistent dates and dense event browsing."
colors:
  nd-orange: "#ff6b35"
  nd-orange-hover: "#ff8458"
  nd-lavender: "#c3aff0"
  nd-yellow: "#e6ed72"
  nd-charcoal: "#191917"
  nd-paper: "#eee9de"
  nd-filter: "#252522"
  nd-control: "#393934"
  nd-muted: "#c3bdb1"
  nd-secondary: "#514b42"
  nd-rule: "#c3bbad"
  wt-coral: "#e95448"
  wt-ticket-coral: "#e85b4e"
  wt-butter: "#f7cf6a"
  wt-rose: "#dfadae"
  wt-lavender: "#c9c0dd"
  wt-paper: "#f0e9df"
  wt-ink: "#2d1729"
  wt-muted: "#67485c"
  wt-control: "#e5dcd2"
  wt-rule: "#b7a3aa"
typography:
  wordmark:
    fontFamily: "'Figtree Variable', sans-serif"
    fontSize: "28px"
    fontWeight: 850
    lineHeight: 0.9
    letterSpacing: "-.035em"
  nd-headline:
    fontFamily: "Anton, sans-serif"
    fontSize: "40px"
    fontWeight: 400
    lineHeight: 1.18
    letterSpacing: "-.015em"
  wt-headline:
    fontFamily: "Anton, sans-serif"
    fontSize: "42px"
    fontWeight: 400
    lineHeight: 1.1
    letterSpacing: "-.02em"
  nd-date:
    fontFamily: "Anton, sans-serif"
    fontSize: "66px"
    fontWeight: 400
    lineHeight: 1.1
    letterSpacing: "-.02em"
  wt-date:
    fontFamily: "Anton, sans-serif"
    fontSize: "34px"
    fontWeight: 400
    lineHeight: 1
    letterSpacing: "-.02em"
  nd-title:
    fontFamily: "'Figtree Variable', sans-serif"
    fontSize: "22px"
    fontWeight: 750
    lineHeight: 1.15
    letterSpacing: "-.025em"
  wt-title:
    fontFamily: "Anton, sans-serif"
    fontSize: "23px"
    fontWeight: 400
    lineHeight: 1.15
    letterSpacing: "0"
  nd-body:
    fontFamily: "'Figtree Variable', sans-serif"
    fontSize: "16px"
    lineHeight: 1.45
  wt-body:
    fontFamily: "Arial, Helvetica, sans-serif"
    fontSize: "16px"
    lineHeight: 1.45
rounded:
  square: "0"
  control: "3px"
  reset: "6px"
spacing:
  xs: "8px"
  sm: "12px"
  md: "14px"
  row: "16px"
  lg: "20px"
  group: "24px"
components:
  nd-period-selected:
    backgroundColor: "{colors.nd-orange}"
    textColor: "{colors.nd-charcoal}"
    rounded: "{rounded.control}"
    padding: "10px 14px"
  wt-period-selected:
    backgroundColor: "{colors.wt-coral}"
    textColor: "{colors.wt-ink}"
    rounded: "{rounded.control}"
    padding: "10px 14px"
  nd-date-input:
    backgroundColor: "transparent"
    textColor: "{colors.nd-paper}"
    rounded: "{rounded.control}"
    padding: "7px"
    width: "152px"
  nd-reset:
    backgroundColor: "{colors.nd-orange}"
    textColor: "{colors.nd-charcoal}"
    rounded: "{rounded.control}"
    padding: "12px 18px"
  wt-reset:
    backgroundColor: "{colors.wt-ink}"
    textColor: "{colors.wt-paper}"
    rounded: "{rounded.reset}"
    padding: "12px 18px"
  nd-row:
    backgroundColor: "{colors.nd-paper}"
    textColor: "{colors.nd-charcoal}"
    padding: "16px 0"
  wt-ticket:
    backgroundColor: "{colors.wt-butter}"
    textColor: "{colors.wt-ink}"
    padding: "15px 18px"
  nd-date-tab:
    backgroundColor: "{colors.nd-lavender}"
    textColor: "{colors.nd-charcoal}"
    padding: "12px 14px"
  wt-date-strip:
    backgroundColor: "{colors.wt-paper}"
    textColor: "{colors.wt-ink}"
    padding: "12px 6px"
  comparison-nav:
    textColor: "{colors.nd-paper}"
---
# Design System: Was geht, Berlin? — paired volume refinements

## Overview

**Creative North Star: "Two familiar worlds, one persistent date"**

After Dark remains a record-shop index: charcoal surrounds warm paper, coloured date dividers index aligned factual rows, and condensed numerals give the day a clear presence. Ticket Wall remains coloured ticket stock: cream, plum, coral and pastels, condensed names, side notches and perforated time areas. These are paired refinements of existing worlds, not a combined identity.

This document applies only to `/experiments/after-dark-refined/` and `/experiments/ticket-wall-refined/`. The compact wordmark and persistent date answer the user’s volume feedback; the incumbent routes and their design documents retain their authority. The shared 150-event synthetic fixture tests fifty events per date without implying live listings or global adoption.

**Key Characteristics:**
- Distinct palettes and event silhouettes remain separate.
- Compact branding makes room for useful event facts.
- Semantic day headings persist within their own groups.
- Initial HTML and native filters support dense browsing.

Source: `../../../src/styles/volume-refinement.css`, inheriting `after-dark.css` and `impeccable.css`; Ticket Wall primitives come from `../../../src/styles/global.css`. `Programme.tsx` selects the two refined appearances and reuses `events/EventCard.tsx` for tickets. [Brief](brief.md) contains the authorized direction contracts; [review](review.md) records the ship verdict and its evidence limits. This is a scoped extraction, not an overwrite of the incumbent After Dark system.

## Colors

Frontmatter records the applied source colours. The sidecar’s eight-step OKLCH ramps are panel aids, not additional UI tokens.

### Primary
- **After Dark punch orange:** punctuation, selected periods, reset and rules; its lighter variant supports hover.
- **Ticket Wall coral:** selected periods and punctuation; the separate ticket-coral token is the fourth ticket stock.

### Secondary
- **After Dark lavender:** selected genres, date affordances and the first date tab.
- **Ticket Wall rose and lavender:** recurring ticket stock; lavender also identifies selected genres.

### Tertiary
- **After Dark acid yellow:** times, results, dark-ground focus and every third date tab.
- **Ticket Wall butter:** first ticket stock and date-button hover.

### Neutral
- **After Dark charcoal / paper:** outer ground and continuous reading plane. Filter and control tones distinguish controls; muted text belongs on charcoal, secondary event text and rules on paper.
- **Ticket Wall cream / deep plum:** ground and ink. Deep plum replaces the incumbent lighter ink locally to support small copy on coral; muted plum, warm control stock and fine rules support filters and metadata.

**The Separate Worlds Rule.** Keep After Dark’s palette on its continuous programme and Ticket Wall’s palette on its ticket stock; shared mechanics do not merge their visual identities.

## Typography

**Display Font:** locally hosted Anton, sans-serif fallback, real weight (400).
**Body Font:** After Dark uses locally hosted Figtree Variable, sans-serif; Ticket Wall uses Arial, Helvetica, sans-serif. Both compact wordmarks use Figtree Variable.

**Character:** condensed headlines and date numbers retain the poster/index character while open factual copy supports long lists. Ticket Wall keeps its original condensed intent through Anton rather than relying on installed Impact.

### Hierarchy
- **Wordmark:** frontmatter wordmark token; mobile (25px). One balanced two-line name, with accent punctuation.
- **Headline:** separate frontmatter tokens for each world; mobile After Dark (28px), Ticket Wall (30px).
- **Date:** After Dark’s large gutter numeral becomes (26px) on mobile; Ticket Wall keeps its compact (34px) numeral in a horizontal date line.
- **Title:** After Dark uses Figtree, becoming (19px) on mobile; Ticket Wall uses Anton, becoming (22px). Titles wrap rather than truncate.
- **Body:** each world’s body token. Intro copy becomes (14px) on mobile. After Dark venues use (13px/12px desktop/mobile); Ticket Wall venues use (12px, line-height 1.4).
- **Labels / times:** After Dark genre uses (11px/10px), time (14px/13px, weight 700); Ticket Wall genre uses (10px, .04em tracking) and time (16px, weight 800). Times use tabular numerals. Genre labels are factual metadata, not decorative kickers.

**The Compact Brand Rule.** Use the compact Figtree wordmark in these refinements; reserve Anton for headlines, date numerals and Ticket Wall event titles.

## Layout

After Dark’s centred shell is (1160px) maximum including (42px) side padding; Ticket Wall uses the base (1200px) maximum with (48px) padding. Both use (20px) side padding at (650px) and below. Header padding is (22px 0), then (18px 0) on mobile. Filters wrap naturally; fields keep explicit labels.

After Dark retains a (120px) date gutter, (26px) gap and fluid list. Rows align name, venue and time with `minmax(0, 1fr) 135px 54px`; at (950px) the venue becomes (100px). Mobile stacks venue beneath the title while a (54px) time column remains separate.

Ticket Wall uses two equal columns with (16px 20px) gaps and (6px) inset padding; at (650px) it becomes one column with (14px) gaps. Tickets have minimum height (128px), padding (15px 18px), a flexible fact column and (62px) time area. Mobile minimum height is (116px) with (14px 16px) padding. These are minima: long content grows naturally.

Both use the existing semantic day heading as a sticky anchor (z-index 2), bounded by its own section. After Dark sticks at (16px) on desktop, (0) on mobile; mobile becomes an opaque full-width strip using `width: calc(100% + 28px)` and (-14px) left margin. Ticket Wall sticks at (0) with opaque cream stock, `width: calc(100% + 12px)` and horizontal margins (-6px), covering the ticket-notch overhang. No JavaScript manages scrolling.

## Elevation & Depth

Flat stock and crisp rules create depth. After Dark’s coloured gutter tabs overlap its reading plane; Ticket Wall cuts circular notches into coloured rectangles and divides time with a dashed rule. There are no offset card shadows or motion tokens in these refinements. Ticket Wall’s selected period uses an inset (1px) outline, a selection cue rather than raised depth.

**The Flat Stock Rule.** Use stock, rules, notches and perforation to establish structure; these refinements add no offset shadows.

## Shapes

Programme surfaces and tickets are square. Filter and date controls use the control radius; Ticket Wall’s recovery button retains the inherited reset radius. After Dark’s desktop tabs protrude with alternating left margins (-10px / -4px); mobile intentionally normalizes the strip edge. Ticket Wall retains (1px) borders, (14px) circular side notches and a vertical (1px) dashed time division. These cut-outs belong to Ticket Wall and should not migrate into After Dark.

## Components

### Buttons
Date reveal is transparent and bordered: lavender on After Dark, deep plum on Ticket Wall. Hover fills lavender or butter respectively. Empty recovery uses orange/charcoal for After Dark and deep-plum/cream for Ticket Wall. Clear filters remains an underlined text action. Focus is a (3px) outline with (4px) offset; After Dark uses yellow on charcoal and charcoal in the paper empty state, while Ticket Wall uses deep plum.

### Chips
Native radio labels represent periods and genres. After Dark selected periods are orange and selected genres lavender; Ticket Wall selected periods are coral and selected genres lavender. Hidden native inputs transfer focus to labels with (3px) outlines and (3px) offset. After Dark periods have a (40px) minimum hit height and genres (36px); Ticket Wall inherits (42px)/(38px). Checked labels remain filled through hover.

### Cards / Containers
After Dark’s paper plane contains unboxed ruled rows, with a dark badge for the time. Ticket Wall reuses the original EventCard markup in a compact grid, retaining four stock colours and notches. Ticket colours cycle butter/rose/lavender/ticket-coral within each source date. Hidden rows do not recalculate the cycle. The stable time area spans all fact rows; serial and repeated card-date text are hidden because the group heading supplies date context. Static listings have no invented card click or hover action.

### Inputs / Fields
Native date fields are transparent, (152px) wide, at least (42px) tall, padded (7px), and minimally rounded. After Dark uses a lavender border and dark native colour scheme; Ticket Wall uses deep plum and light native colour scheme. No error or disabled variant is defined by this build.

### Navigation
The compact wordmark links to its own refined route. Footer comparison links stack with (12px) gaps; the footer becomes a single column on mobile. Links retain underlines and keyboard focus. After Dark hover is lavender; Ticket Wall hover is a darker coral. The skip link becomes visible on focus.

### Persistent day index
The heading contains weekday, day, month and year in one semantic time element. After Dark cycles lavender/orange/yellow tabs by source group; Ticket Wall uses a horizontal cream heading with a (2px) plum bottom rule. It remains readable during a fifty-event day and yields to the next group. No duplicate fixed label, observer, virtualisation or scroll event handler is involved.

## Do's and Don'ts

### Do:
- **Do** keep genre, name, venue, date and time readable, allowing long names and venues to wrap.
- **Do** keep each sticky date inside its semantic day section so the next day replaces it.
- **Do** preserve visible keyboard focus, native date selection and explicit empty/reset recovery.
- **Do** retain both original routes as independent comparisons.

### Don't:
- **Don't** adopt this paired experiment as a product-wide identity.
- **Don't** restore the oversized BERLIN or large promotional ticket hero in these refined routes.
- **Don't** add serial clutter, hard offset shadows, scroll listeners or duplicate fixed date labels to these refinements.
- **Don't** interpret synthetic fixtures, panel tonal ramps or representative snippets as new live data or global UI tokens.

The fresh [review](review.md) has disposition `ship`, no material fixes. Its named desktop/mobile viewport captures establish the stated scroll, boundary, filter and empty-state scope, not exhaustive full-page or accessibility coverage. No raster assets, new dependencies, new fonts or paid calls were introduced. Filtering retains the unchanged (1,775-byte) local module payload; sticky positioning adds no JavaScript. No detected defect is promoted into a reusable rule; the originals’ oversized brand/hero, serial clutter and offset shadows are not inherited here.
