# Validation — 8 November 2026

Base: `8c14b840f420f9e186ca3286aea6d05f28ea0c02` (merged Astro scaffold). This experiment continues the existing Orca worktree and task branch at the user's request; Linear remains skipped at their explicit request.

Passed with the repository's pinned Node 24.22.0 and pnpm 12.14.0:

- `pnpm exec nx run-many --targets=build,typecheck --output-style=static`: all three projects; Astro reports zero errors, warnings or hints.
- `pnpm exec nx run-many --target=test --maxWorkers=2 --output-style=static`: 105 shared-contract tests, 921 collector tests, three frontend date-boundary tests, plus static-output architecture checks. The sandboxed attempt could not inspect local processes/create sockets; the ordinary offline suite passed when rerun with that access. No collection or paid model execution was performed.
- `pnpm --filter @was-geht-berlin/web build-storybook`: successful. Storybook retains its existing large development-tool chunk warnings; these bundles are separate from the public site.
- Static assertions preserve eight ordered homepage events, zero homepage scripts/hydration, mock noindex and the original reference's SHA-256 hashes. The experimental route includes all fourteen sorted events in initial HTML, one inline 1,707-byte progressive filter script, no React hydration and a self-hosted 20.15 KB WOFF2.
- Impeccable source detector ran once on the new UI: `[]`. All 63 installed upstream skill files match the pinned source; LICENSE and NOTICE were added alongside them.
- Native Safari: combined Weekend + Comedy gives two events; Today + Experimental gives zero and recovery restores all fourteen. Explicit Choose date activates 30 October/four events; keyboard selection of 5 November gives one comedy event. Selecting Today restores Choose date/four events; clearing filters restores fourteen.
- Visual evidence: desktop and 390×844 Storybook mobile first viewports, empty state, selected date and supplemental programme/footer viewports. These are native viewport captures, not a full-page browser automation or complete accessibility audit. Captures remain ignored locally under `apps/web/.impeccable/review/`.
- Fresh Impeccable reviewer requested a date-state fix; its verdict scored that fix resolved, `disposition: ship`. Scoped DESIGN.md and its token sidecar were then created by the documenter. No raster assets were used.

Fictional fixtures, fixed reference day, no real collector integration, no URL filter persistence and no deployment are intentional experiment boundaries.
