---
version: 1
slug: "ts-experiments-status-page-statuspage-tsx-2621dd88"
primary_target: "src/components/experiments/status-page/StatusPage.tsx"
related_targets: ["src/components/experiments/status-page/StatusPage.stories.tsx","src/components/experiments/status-page/status-page.css"]
---

# Sunday Bulletin

Mode: Read. The owner selected Sunday Bulletin in BLE-496. `/status` uses the staged weekly history from BLE-498; Storybook uses the same schema with fictional venues.

## Direction contract

THESIS: Answer whether the latest scheduled collection worked and put venues that need a look before the full list.

OWN-WORLD: Refined After Dark: Anton and Figtree, charcoal and warm paper, and flat yellow and lavender section bands. Pair health color with distinct marks and labels.

STORY: Read the latest scheduled collection verdict, spot a failed venue or healthy count drop, then compare visible histories. A missed run, an early failure and unavailable history stay distinct.

FIRST VIEWPORT: The wordmark and a full-width verdict with Berlin run time lead into the venue list. Each row shows its latest result first; the strip sits to the right on desktop and below on a phone.

FORM: Exception-first bulletin with always-visible strips. The outlined first cell shows the latest scheduled slot; hover, focus or tap reads the selected slot inline. seed: none (unavailable)

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
