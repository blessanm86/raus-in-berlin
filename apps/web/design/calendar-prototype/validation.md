# Validation — 8 November 2026

Scope: Storybook-only one-button calendar experiment on the existing design-exploration worktree, based on merged PR #74 (`e4ed7c3`). Linear remains skipped by explicit user instruction. No app adoption, deployment, collection or paid work.

## Automated evidence

Node 24.22.0 / pnpm 12.14.0:

- Astro diagnostics and TypeScript: 59 files, zero errors/warnings/hints.
- Astro static build: six routes. Existing homepage remains 150 events / three day groups in initial HTML, no React hydration. Existing filtering graph remains 1774 bytes. Frozen references and experiment isolation pass the unchanged static verifier.
- Storybook production build: passes after final CSS correction. Standard dev-tool bundle-size warning remains.
- Frontend `test`: static verifier and 16 Node checks pass; 168 browser cases pass (42 stories × dark/light × 1280/320). No active rule or component excluded. Six new unit checks cover inclusive bounds, month-end/leap-year clamping, invalid/past/reversed/over-limit dates, Berlin UTC/DST boundaries, stale drafts and shortcuts.
- Browser interactions cover disabled dates, two-click completion, same day, shortcuts/edit, clear, draft cancellation, backdrop, focus return, final month, narrow overflow, text spacing and doubled text.
- Final browser run: 168 passed in 48.15s. The first local rerun was blocked by sandbox loopback binding (`listen EPERM`); the unchanged command passed with normal local-test execution permission. An earlier synthetic long Tab loop was replaced by a bounded test plus trusted native keyboard inspection; synthetic events do not establish native focus wrapping.
- `git diff --check`: passes. Lockfile additions are confined to the new dev-only calendar and its dependencies; existing backend dependency resolutions are unchanged. Backend tests were not rerun for this Storybook-only addition.

## Rendered and native checks

Inspected actual Brave/Chromium UI through CUA: two-month dark/light desktop calendar, one-month 390×844 Storybook phone viewport, bottom shortcuts, selected orange control, and clear. Manually choosing 8–9 November closes the modal and shows 100 events; clear restores 150 and trigger focus. Escape after an incomplete selection cancels and restores focus. Trusted Tab from a clicked day reaches navigation and shortcuts, then Close and the selected day; browser chrome can receive focus. This is bounded keyboard evidence, not a complete screen-reader/browser audit.

Validated captures are local ignored evidence in `apps/web/.impeccable/review/calendar-prototype/`: dark-desktop.png, light-desktop.png, mobile.png and mobile-selected.png. Reopened every capture to confirm target, theme and state. Open dialog captures were refreshed after the radius correction; the closed selected state is unaffected.

## Design review

One detector pass reported only an advisory dialog radius outside the current scale. Independent Impeccable finish review requested that same correction (8px to existing 3px). The verdict pass scored the fix resolved and returned **ship**, scoped to that fix. No second detector or unrelated redesign was performed. Existing semantic tokens and typography are reused; no active DESIGN.md or palette changes.

Axe and contrast-contract passes do not certify full WCAG conformance. Screen-reader usability, additional browsers and actual touch hardware still require broader testing before production adoption. The component is intentionally not imported by the Astro app.

## BLE-225 refinement — 17 November 2026

The owner selected the MIT community range-picker composition. The Storybook control now uses typed From/To fields, upcoming presets (including Tomorrow), draft Apply/Cancel and Base UI dialog management with existing DayPicker 10. Attribution is retained; comparison/history UI and the old manual root-overflow mutation are omitted. Production does not import this proposal.

Classic-scrollbar reproduction used Playwright Chromium with its default `--hide-scrollbars` argument explicitly removed, plus a 16px scrollbar. On the old real-programme proposal the root client width changed 1264→1280→1264 and the centred shell x changed 52→60→52 when opening/closing. With the library-managed scroll lock the client width still changes, but compensation holds the shell at x=52, width=1160 and scrollY=0 throughout. The integrated Storybook regression additionally checks x/width/scroll stability at scrollY=120 in both themes and desktop/320px. Browser-test launch now retains visible scrollbars so this regression cannot pass merely because the gutter is hidden.

Rendered default/date states reviewed at 1280/390/320 in light/dark; no overflow blocker. The calendar, labelled date fields, presets and actions fit the viewport; the body scrolls when needed while Apply/Cancel remain accessible. Fresh independent finish review returned SHIP with no required fixes. Duplicate style/import and stale Storybook-description cleanup was applied without visual change. Mechanical detector reported no findings. Automated build/typecheck/unit/browser results and merge/check links are recorded in the ticket/PR handoff.

Local captures and raw measurement JSON are retained outside disposable worktrees under `.local/web/ble225-date-picker/`; no bulky screenshots or raw logs are committed. These checks do not certify complete WCAG conformance or real-device screen-reader behavior.
