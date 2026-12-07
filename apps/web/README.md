# Static Astro frontend

One Nx application, `@raus-in-berlin/web`, contains the Astro site, React presentation components, Tailwind 4 and Storybook. **Refined After Dark is the adopted design**. The real-data homepage and Storybook use the same components and stylesheet. Earlier designs remain separate references.

## Run locally

Use the repository's [pinned Node and pnpm toolchain](../../docs/getting-started.md):

```sh
mise exec -- pnpm install --frozen-lockfile
mise exec -- pnpm dev                 # http://127.0.0.1:4321
mise exec -- pnpm storybook           # http://127.0.0.1:6006
```

Root commands route through Nx. The normal Astro dev server includes development tooling; judge browser JavaScript from the production build.

```sh
mise exec -- pnpm exec nx run @raus-in-berlin/web:build
mise exec -- pnpm exec nx run @raus-in-berlin/web:typecheck
mise exec -- pnpm exec nx run @raus-in-berlin/web:test
mise exec -- pnpm build-storybook
mise exec -- pnpm exec nx run @raus-in-berlin/web:preview
```

Builds write `dist/` and `storybook-static/` separately; they do not deploy. Stop the dev server before starting preview on the same port.

## Foundation and components

- `src/components/programme/`: ProgrammeTheme, ProgrammePage, ProgrammeHeader/Footer, FilterChip, EventFilters, EventRow, DateHeading/EventDay, ResultsSummary and EmptyState. Stories live alongside them; StoryPreview contains Storybook-only hooks.
- `src/styles/programme.css`: adopted semantic colour tokens, self-hosted Figtree/Anton, component states and responsive rules. Its `wg-` boundary is independent of archived experiment styles. Filter chip content is flex-centred inside the existing touch area.
- `src/pages/index.astro`: validates `src/data/events.public.json` with the shared public schema and renders the initial whole-date batch, safe public-model JSON and complete no-JavaScript fallback; one LiveProgrammeFilters island owns the progressive list portal.
- `src/lib/public-events.ts`: pure public-snapshot adapter with injected clock, Berlin dates, uncertainty/status handling and coverage. It never imports collector runtime or reads a master.
- `src/lib/programme-filters.ts`: legacy native date/genre filtering for retained fixture stories and historical experiments. Production uses `LiveProgrammeFilters`, `filter-state.ts` and `filter-dom.ts`.
- `src/data/busy-weekend.json`: 150 fictional events, fifty on each of three dates, with fixed reference date 30 October 2026. This remains the fictional Storybook/experiment scale fixture.
- `src/styles/global.css`: Tailwind base. Ticket Wall's tokens/artwork live separately in `ticket-wall.css` and are imported by its archived components.

The initial batch (approximately 60 events, completing the final date) and official links arrive in HTML. One React controls island filters the entire safe public presentation model and appends whole-date batches through a portal. A sticky revealed/total meter animates with reduced-motion support; Show more is the keyboard/observer-free fallback. Without JavaScript the complete programme remains visible and filters are hidden. This reduces initial connected rows, not total HTML/JSON transfer, and does not virtualize already-revealed rows. See [progressive rendering](design/decisions/progressive-programme.md). Meaningful freshness warnings remain visible; routine saved-date/coverage information is console diagnostics. No runtime backend, accounts or fictional production fallback. The canonical URL is https://rausinberlin.de. Only explicit production builds index the real homepage; previews/local builds and experiments retain noindex. See [SEO policy](../../docs/web-seo.md).

## Storybook

- **Foundations / After Dark**: colours, typography, layout and accessibility conventions.
- **Components**: filter chip states, filters, event row, fifty-event day, header/footer, results and empty state. **Date filter prototype** contains the calendar composition now adopted by production; see [its behavior and scope](design/calendar-prototype/README.md).
- **Pages / Programme** and **Real programme**: retained legacy fixture compositions, with their native controller; they are not the current production filter shell. **Components / Progressive programme** uses the current renderer with synthetic dense/sparse states. **Pages / Filter proposal** uses the shared production controls. Built-page browser tests cover the integrated production composition.
- **Design Experiments**: Ticket Wall page/components/foundations, quiet Impeccable programme, earlier After Dark, paired volume refinements, and all six untouched original directions.

The original Ticket Wall has moved from `/` to `/experiments/ticket-wall/`. Existing `/experiments/impeccable/`, `/experiments/after-dark/`, `/experiments/after-dark-refined/` and `/experiments/ticket-wall-refined/` remain available. The refined preview is retained as a historical comparison; active product work belongs in `components/programme/`.

Original reference: [ChatGPT Site](https://berlin-events-six-directions-bm.classysnow16384.chatgpt.site/?v=3), [design conversation](https://chatgpt.com/c/6ae4e95e-f204-83ed-b50a-3f99ca2a60d6), source commit `19d48be3c311f2da4f85826dd381a4ae0fa9a90d`. Its three frozen files and SHA-256 provenance remain unchanged under `.storybook/reference/`, served only by Storybook. Archived Ticket Wall uses the original system font stacks; the adopted app uses local OFL-licensed webfonts. See [DESIGN.md](DESIGN.md) for the active system and `design/experiments/` for historical briefs.

## Next worktree

Use the adopted components and existing validated snapshot adapter for scoped follow-ups, reusing `packages/events` contracts where appropriate. Do not import collector runtime into the frontend. URL state and official event links are shipped; indexing and any detail routes remain separately scoped. Keep the event content available in initial HTML.

The app pins TypeScript 6.0.3 for Astro diagnostics; existing backend packages keep their repository toolchain. Storybook's accessibility addon is available for inspection; viewport checks are not a full browser/accessibility audit.

## Semantic tokens, themes and accessibility

`src/design/tokens.json` is the source for raw colour/font primitives, dark/light semantic colour mappings and composite typography roles. `scripts/build-tokens.mjs` writes `src/styles/tokens.css`; run `pnpm --filter @raus-in-berlin/web tokens` after editing the source. The build and tests reject stale generated CSS. Component rules use `--color-*` and `--type-*` roles; palette names and raw typography values stay out of component styling. Font-face declarations describe the actual font resources. Foundations intentionally shows both palette primitives and semantic roles for documentation. This is a small local schema, not a claim of DTCG interchange compatibility.

The app follows `prefers-color-scheme` without a theme script. Explicit `theme="dark"` / `theme="light"` on ProgrammeTheme overrides system preference; Storybook's Theme toolbar supplies dark/light/system for every active story. Native date controls and browser theme metadata follow the mode. Typography roles use rem and responsive mappings independently of colour mode. The paper event surface and coloured dates/time badges retain the adopted character in either mode.

The accessibility addon is configured to fail active stories for axe's WCAG 2.0/2.1 A/AA and 2.2 AA rules. The official Vitest addon runs active stories in **both themes at 1280px and 320px**; it also asserts the intended semantic theme actually applies. TextSpacing and DoubledText exercise user overrides/reflow, while FilterRecovery exercises date/genre/empty/reset behaviour. Archived experiments are tagged `design-experiment` / `!test`, excluded from this active quality gate and retain warning-level manual inspection. No active rules or components are excluded to obtain a pass.

Install the pinned browser once after installing dependencies:

```sh
pnpm --filter @raus-in-berlin/web install-test-browser
pnpm exec nx run @raus-in-berlin/web:test:a11y
```

Ordinary app `test` now includes this browser accessibility gate, plus static-output and unit checks covering tokens/contrast/architecture, public snapshots, title presentation, date ranges, RSQL filtering and progressive batches. It does not download browsers or access live listings. In CI, install Chromium during setup, then run the same test command. The web test targets set Nx `parallelism: false`, so the normal root test command gives browser tests their own machine slot and avoids competing with collector subprocess tests. No collector timeout was loosened.

The contrast contracts check twenty text/background pairs per mode at ≥4.5:1 (including hover, selection, dates and time badges), plus six focus/control boundary pairs per mode at ≥3:1. Small metadata uses at least .75rem, chosen for this interface rather than presented as a WCAG minimum. Selected chips use an underline and weight as well as colour; native radio state remains available to assistive technology. Forced-colour styling uses system colours. Keyboard, composition, native date entry and sticky dates are also inspected manually.

A passing axe scan and contrast matrix do not certify full WCAG conformance. They cannot establish every screen-reader experience, all user text settings, every browser or physical touch use. Guidance: [WCAG text contrast](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html), [text spacing](https://www.w3.org/WAI/WCAG22/Understanding/text-spacing.html), [Storybook accessibility tests](https://storybook.js.org/docs/writing-tests/accessibility-testing).

## Hosting

`pnpm run build:web` builds the adopted real-data site and stages a separate static
artifact without archived experiment routes. See the [Vercel runbook](../../docs/web-hosting.md)
for project configuration, Git previews, noindex policy and rollback.


## Real snapshot input

See [the integration contract](../../docs/web-data-integration.md). The initial integration used the retained 49-event BLE-144 Astra export; current `src/data/events.public.json` and its provenance are the reviewed multi-venue publication. Build/schema
failures never fall back to mock data. Snapshot updates go through review and use
the same data path; BLE-171 owns the repeatable publication/refresh workflow.

## Approved production filters — BLE-234

The homepage now uses the approved Dates / Event type / Genre / Venues controls and title/venue search. One `LiveProgrammeFilters` island hydrates and owns the progressive list portal; initial source links, the complete no-JavaScript fallback, meaningful publication warnings and undated notices remain static HTML. Historical experimental routes retain their original controllers. RSQL URL state, relative date intent, validation/recovery and browser history are documented in [the query decision](design/decisions/filter-query.md). Earlier URL/filter-adoption deferrals above are superseded. No collection, classifications or source facts are generated by frontend filtering.


## Usability audit

[BLE-172 acceptance](design/audits/ble-172-usability.md) records the final UI audit, synthetic stress cases, measured costs and remaining accessibility/SEO/classification scope. Current test counts are recorded there rather than the historical baseline counts above.


## Accessibility acceptance — BLE-173

[The bounded accessibility report](design/audits/ble-173-accessibility.md) records the real VoiceOver/Brave check, keyboard and user-display evidence and limitations. The built-page suite now includes 15 journeys: reverse focus stays clear of sticky headers, short-height popups keep their content scrollable, reset/chip removal focuses a surviving visible control, and page/date/venue states retain WCAG axe rules with 200% text, text spacing, forced colours and short reflow. Existing 252 Storybook/accessibility checks remain enabled. This evidence is not a full WCAG-conformance claim.

## CI phase timing

`web:test` still runs the complete HTML/unit, production-browser and Storybook accessibility suites. CI exposes `web:test:unit`, `web:test:browser` and `web:test:a11y` as separate timed phases under the stable Web validation check. The first phase builds the site; the immediately following browser phase reuses that exact build. Standalone browser targets retain their build dependency. See [CI baseline, decisions and measurements](../../docs/ci/performance.md).
