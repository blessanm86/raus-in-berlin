# Raus in Berlin

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

People in Berlin looking for something to attend, especially concerts and comedy shows. They may be casually scrolling on a phone or planning a weekend, week, month, or a specific date.

## Product Purpose

Bring event listings scraped from local venues together so visitors can quickly find something relevant in one place. The primary task is scanning and narrowing a list, not reading editorial articles or maintaining an account.

## Capabilities and Constraints

- Show genre, event name, venue, date, and time. Keep additional information minimal.
- Date ranges/relative shortcuts, venues, event types and independent music genres, plus title/venue search, narrow the programme. Applied constraints survive reload/share/back through the documented RSQL URL profile.
- No accounts, favourites, booking flows, event images, or invented popularity claims.
- Astro, React presentation components, Tailwind and Storybook in one Nx application. Keep initial events/source links in static HTML and the complete programme available without JavaScript. One controls island uses Base UI/DayPicker and a portal to progressively render whole-date batches from the public presentation model.
- The homepage validates a versioned public collector snapshot at build time. It shows the whole collected programme, including theatre, readings and parties; unclassified events remain visible.
- The saved public programme now contains multiple collected venues. Keep routine snapshot time/coverage in console diagnostics and meaningful stale/future-date warnings visible; this is not a live source-checking service. Today’s listings remain through the Berlin calendar day.
- Fictional fixtures remain in Storybook and archived experiments; production has no fictional fallback.
- Refined After Dark is the adopted app and Storybook design. Preserve earlier designs under Design Experiments and `/experiments/` routes for reference.

## Brand Commitments

Use the name Raus in Berlin and production domain https://rausinberlin.de (canonical apex; www redirects to apex under BLE-174). The user selected refined After Dark as the product foundation: charcoal ground, paper event list, orange/lavender/yellow accents, compact Figtree wordmark, Anton display type, and section-bounded sticky dates. Use `src/components/programme/` and `src/styles/programme.css` for new work. Raw colour/type primitives live in `src/design/tokens.json`; components consume semantic colour and composite typography roles. Support CSS system light/dark modes and explicit Storybook overrides. Maintain readable text, sufficient contrast, keyboard focus, resizing and wrapping; active stories have enforced accessibility checks.

The user found the first cold-blue programme easy to skim but boring and insufficiently colourful or playful. The next experiment should retain its hierarchy while exploring Berlin after-dark/gig-poster character: darker ground, punchy colours and expressive dates. That experiment led to the selected refined After Dark design.

The user expects around 40–50 events per date. Date context must remain clear during long scrolling. They like After Dark's protruding date but reject its oversized BERLIN header; preserve these decisions in the adopted foundation. The previous paired comparison remains archived.

## Evidence on Hand

`src/data/mock-events.json`, the existing Astro page and Storybook, and the original ChatGPT template under `.storybook/reference/`. The user supplied the audience and task description in this session. No real event photographs or self-hosted brand fonts were supplied.

## Product Principles

- Put useful event information in the first viewport.
- Support a quick scan and spontaneous discovery as well as date-based planning.
- Keep content available in initial HTML and controls understandable on mobile.
- Label synthetic listings honestly and keep experiments easy to discard.
