---
version: 1
slug: "src-pages-experiments-impeccable-astro"
primary_target: "src/pages/experiments/impeccable.astro"
related_targets: []
---

# Fresh event-list experiment

Scope: `/experiments/impeccable/`, not the existing Ticket Wall homepage. Visitor mode: operate. The user delegated the visual choice and asked for a completely new attempt that can be discarded. Product truth is recorded in `apps/web/PRODUCT.md`; no new confirmation is needed for the audience, fields, stack or absence of accounts/images because the user supplied them directly.

## Working prompt

Design an image-free Berlin events browser for people casually scrolling on their phone or planning a weekend, week, month, or specific day. Focus on local concerts and comedy. Show only genre, event name, venue, date and time. Put actual events in the first viewport. Make date and genre choices obvious, pleasant and fast. Create a fresh visual identity independently of the existing Ticket Wall; retain the old page for comparison. Build in Astro with a small progressive filtering script, initial HTML content, local font assets, keyboard-accessible controls and an honest demo-data label. No accounts, favourites, booking, recommendations, popularity claims, event photos or promotional hero sections. Choose the design yourself for this experiment.

## Grounded candidates before the roll

1. Public-library wayfinding: violet/white/ink, useful small signs, clear indexing; dates anchor the scan.
2. Berlin bathing-pavilion signage: pine/aqua/yellow, open sans typography and a broad painted header; easy daylight reading.
3. Record-shop release labels: scarlet/olive/white, compact grotesk and tabular time; strong genre sorting.
4. Neighbourhood cultural-centre programmes: dusty blue/cloud/navy, a clear workhorse sans and date-grouped rows; shared date blocks reduce repetition across music and comedy.
5. Film-festival pocket guides: plum/citron/white, dense aligned schedules with expressive date navigation.
6. Public sports-court markings: cobalt/orange/pale blue, bold zones and repeated time alignments; selected states have strong roles.
7. Museum accessibility wayfinding: ultramarine/soft grey/mint, generous labels, predictable controls and clear reading order.

The selection assigned candidate 4. Seed reference: `seed:57b7fa1e77b833cd`. This delegated run builds it rather than asking the user to pick from a second design questionnaire. Operate mode is code-led; no image generation or paid external model run is used.

## Challenger weighing

Compared on audience identification and product clarity, within Operate's type/palette/density/one-signature limit:

- Centre-rail reference setting: declined; scholarly apparatus is less familiar and impairs scanning. Keep its strict alignment discipline, not its marginalia or rail.
- Labanotation: declined; upward reading and symbolic duration obscure event facts. Keep its grouping of simultaneous information, not symbolic controls.
- Jet-age ticket wallet: declined; suggests transactions and repeats the ticket metaphor the user is moving away from. Keep consistent date/time fields, not coupons.
- Metro typography: competitive for recognition and fast scanning, weaker for dense title/venue readability. Its full tile/panorama grammar does not win this task. Keep the courage to make selection states unambiguous.
- Zoo/gardens guide: declined; map-like lobes imply location information we do not expose. Keep purposeful colour-coded roles, not illustrative contours.
- Datamatics: declined; data performance/strobing harms ordinary browsing. Keep numeric alignment, not a technical costume or animation.

## Direction contract

THESIS: A local programme you can scan immediately. Date-grouped rows replace oversized ticket cards and a promotional hero.

OWN-WORLD: Cold cloud ground, dusty blue programme surface, deep navy ink, pale lime selected controls. Figtree Variable gives names a friendly, clear sans voice; tabular numerals align showtimes. One signature: shared calendar date blocks introduce each day's compact event rows.

STORY: Identify the city, choose a period or date and genre, scan names and venues, compare times. Demonstration events are explicitly fictional. Date choices and genre choices combine; reset and an empty state explain recovery.

FIRST VIEWPORT: Compact wordmark/header, one short task heading, date controls above genre controls, then a live result count and visible dated rows. At desktop the date column is narrow, names lead the rows, venue and time align at right. Mobile puts venue beneath the name while keeping time visible; the date group remains an unambiguous heading.

FORM: Grounded candidate 4, neighbourhood cultural-centre programmes. `seed:57b7fa1e77b833cd`. The reference-setting challenger raises alignment rigor; Metro raises selection visibility; the guide map raises semantic use of colour. None supplies ornamental clothes or a different navigation model.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

## Boundaries

Use the existing eight music fixtures plus clearly fictional comedy and later-date fixtures to demonstrate the stated task. The programme's reference date is fixed to the mock data, not claimed to be live today. Controls work only on this experimental route. Do not change the homepage or connect actual scraped data. Design documentation is scoped to this directory, never served to visitors.
