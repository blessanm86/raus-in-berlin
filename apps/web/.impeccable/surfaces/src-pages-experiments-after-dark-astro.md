---
version: 1
slug: "src-pages-experiments-after-dark-astro"
primary_target: "src/pages/experiments/after-dark.astro"
related_targets: ["src/styles/after-dark.css","src/components/experiments/impeccable/AfterDark.stories.tsx"]
---

# After Dark — a second Impeccable experiment

The user's response to the first programme: functional, easy to skim and correctly hierarchical, but boring, barely coloured and without playfulness. Berlin feels dark and dingy; the earlier Ticket Wall had welcome personality. They asked to use Impeccable again after the proposed direction: keep the scan structure, add gig-poster energy, inky charcoal, dirty paper, punchy colour, expressive dates and deliberate irregularity. This is an authorized new visual world, not a narrow polish of the cold blue palette.

Scope: new `/experiments/after-dark/` route and Storybook variant. Preserve `/`, `/experiments/impeccable/`, their content, fixtures and interaction behavior. Continue the user's delegation of the visual choice; no repeated questionnaire. PRODUCT.md remains factual authority. Mode: Operate; code-led. No paid assets, raster imagery or model calls.

## Working prompt

Build a Berlin event browser that looks like it belongs outside a small music venue after dark. Give it attitude and a visibly committed palette, without sacrificing the first experiment's scanability. Preserve compact date-grouped rows, obvious genre/name/venue/time hierarchy, native date controls, combined filtering, empty/reset recovery and all events in initial HTML. Use a dark inky ground, warm paper, saturated colour and expressive typography; let playful date markers carry the signature. Do not build an oversized poster hero, rotation on event copy, fake wear, decorative grit, random stickers, account features or images. At mobile width actual events must appear within the first screen. The surface should feel like a working event browser with gig-poster energy. Choose the visual details autonomously.

## Grounded candidates before the roll

1. Small-venue gig bills: ink/paper/punch orange, condensed lettering, dense title rows; shared coloured date blocks borrow the impact of a show date.
2. Late-night Späti shelves: black/acid yellow/bright blue, bold sans and tight ordering; narrow coloured date bands give a familiar quick choice.
3. Record-shop dividers: charcoal/orange/lavender, sturdy condensed labels and compact rows; oversized date tabs index the list.
4. U-Bahn station ceramic lettering: soot/cream/cobalt, condensed signage and reliable alignment; large colour-backed dates signpost each day.
5. Club cloakroom tags: near-black/coral/yellow, bold numbers and friendly sans names; shared dates act as useful high-visibility markers without ticket-card containers.
6. Risograph music zines: black/off-white/hot pink, condensed headlines and dense sans copy; pink day blocks carry the palette's single signature.
7. Weathered venue door lettering: charcoal/bone/red-orange, broad compressed letters and large numerals; painted-looking date fields without simulated texture.

All candidates retain familiar filters and event rows. User-pinned dark/colourful/playful qualities prevail over the roll's free dimensions. The world supplies type, palette, density and one signature; it does not invent controls or impede legibility.

## Roll and challenger verdicts

Assigned candidate 3, record-shop dividers. `seed:f164d03a3e2cc7e8`. CLI roll output retained locally at `/private/tmp/wgb-after-dark-seed.txt`; no seed key is committed. The user already delegated implementation; this is not an attended option-choice round and no anonymous choice telemetry is submitted.

- Timetable slide rack: declined; uniform type size and raked containers weaken the already praised hierarchy. Raise: stricter cross-row time alignment, without glass, rakes or a single-size type restriction.
- Cassette j-card: declined; handwritten text and flipping sides slow event scanning. Raise: tightly ordered venue/time columns and a clear uninterrupted list, without tape controls.
- Airport yellow signage: declined; transport language is less culturally relevant and a single next-destination emphasis does not suit casually scanning many events. Raise: oversized useful date anchors and strong contrast, without arrows or airport chrome.
- Streaming title-card wall: declined; hidden metadata, horizontal rails and posters directly conflict with the brief. Raise: a committed dark ground and visible hierarchy, without artwork or focus-only facts.
- Lexicon shoulder plates: declined; book apparatus and cream text columns are too scholarly and would repeat the rejected polite programme. Raise: disciplined use of the date gutter as indexing, without guide words or plates.
- Emission rail: declined; instrument costume and near-monochrome fine lines repeat the rejected neutrality. Raise: precise alignment, but colour stays substantial and meaningful.

No catalogue world won or remained a serious alternate; no catalogue quality card or approved comp applies. The assigned own-world is judged against the contract below and the user's explicit rejection of blandness.

## Direction contract

THESIS: A record-shop index for nights out: compact legible event rows with the confidence and colour of gig bills. Keep the useful list; replace the municipal atmosphere.

OWN-WORLD: Near-black charcoal shell, warm-paper reading surfaces, saturated orange brand/selection, lavender date tabs and acid-yellow times. Anton's compressed display lettering belongs to the brand and date numbers; Figtree remains the readable event/venue voice. Flat surfaces, crisp rules, no distressed texture, gradients, ticket punches, shadows, invented icons or scattered decoration.

STORY: Recognise Berlin and the event purpose; choose when and what; scan names, venues and aligned times. Fictional-data disclosure remains visible. Native filters, specific date, empty and reset behavior remain the same as the functional programme.

FIRST VIEWPORT: A compact broad wordmark header, one short title and useful filters lead straight into events. No oversized promotional hero. Desktop date tabs share the left gutter, event names lead a dense paper panel and times align at right. Mobile places date tabs across each group, venue below the name and time at right. First event must appear within 390×844.

FORM: Candidate 3, record-shop dividers; `seed:f164d03a3e2cc7e8`. One signature: stepped colour date tabs visibly index a continuous run of compact event rows. Date position uses a small deliberate offset, never rotated titles or irregular columns. Orange anchors identity and active controls; lavender and yellow make the date/time system visibly playful. Source disciplines above strengthen alignment and contrast without importing their costumes.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

## Validation and documentation boundary

New docs and token sidecar live only under `design/experiments/after-dark/`; no overwrite of either existing design. Build/typecheck, both existing static-output contracts, new route artifact checks and Storybook build. Native desktop/mobile and filter-state screenshots supplement source review; captures are viewports, not falsely labelled full-page automation. One source detector run and fresh reviewer/documenter complete the experiment. No paid/live operation or deployment.
