# Validation — 8 November 2026

Base: `c6dac517b4552d22ccaef52c35c63118feb30927`, merged first Impeccable experiment. Existing Orca worktree/task branch retained and Linear skipped under the user's standing instructions.

- All three Nx projects: `pnpm exec nx run-many --targets=build,typecheck --output-style=static` passed; Astro reports no errors, warnings or hints.
- `pnpm exec nx run-many --target=test --maxWorkers=2 --output-style=static` passed: 105 shared-contract tests, 921 collector tests, three frontend date-boundary tests and static-output/reference checks. Valid Nx cached tasks were reused. An initial simultaneous build/test run read shared output during writes; rerunning after build completed passed. This is an orchestration issue, not a backend code change.
- `pnpm --filter @was-geht-berlin/web build-storybook` passed. Existing large Storybook tooling chunk warnings remain separate from the public app.
- Root homepage still has eight HTML events, no browser JavaScript/hydration, mock noindex and intact original-template hashes. Both experimental routes deliver fourteen events in initial HTML and share identical filtering source. New styles apply only under the explicit `nd-programme` class.
- Astro now extracts filtering to local ES modules shared between the two experiments: a 110-byte entry plus 1,665-byte shared module, **1,775 bytes total per route**, no React hydration. The architecture check follows the full static import graph and enforces the existing 8 KB budget, rather than accepting a tiny entry that might hide a large dependency. The earlier single-route build used an inline 1,707-byte script; source behavior is unchanged.
- Font: Anton 5.3.0 normal Latin WOFF2, 18,612 bytes, OFL-1.1. Figtree remains local. No images, paid generation, live collection or deployment.
- Native Safari desktop: combined Weekend + Comedy gives two events; Today + Experimental gives zero with visible recovery; reset restores fourteen. Mobile native Choose date initially gives 30 October/four events; keyboard date entry of 5 November gives one event; reset returns fourteen.
- Visual captures cover desktop and 390×844 mobile first viewports, combined filters, empty state, specific date, long name/venue stress and programme endings. Captures are ignored locally under `.impeccable/review/after-dark/`; these are viewport evidence, not complete full-page automation or a full accessibility audit.
- Impeccable source detector ran once: `[]`. A fresh full reviewer returned `disposition: ship`, with no material fixes. Review scope and reasoning are recorded in [review.md](review.md). Scoped DESIGN.md and `.impeccable/design.json` complete the documenter handoff.

Intentional limits: fictional catalogue, fixed reference day, no URL persistence or collector integration; earlier designs preserved for comparison. This is not an adopted global brand replacement.
