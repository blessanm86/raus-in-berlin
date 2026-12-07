# Semantic themes validation — 8 November 2026

Base `ff83660d3bcce64d93e36574a02c553a32597e25` (adopted refined After Dark). Existing user-authorized branch/worktree; Linear remains skipped.

## Implemented contract

- `src/design/tokens.json`: 20 colour primitives, raw font scales, 34 semantic colour roles per theme and 16 composite typography roles. Component CSS consumes semantic roles; raw values are limited to primitives and font-resource declarations. Generated CSS freshness, mode completeness and component use are tested.
- Light/dark mode follows system preference in CSS. Explicit ProgrammeTheme props and Storybook toolbar override it. Native controls and browser theme metadata follow the mode. Themes add no browser JavaScript; all enhanced routes still share the same 1,774-byte filtering module graph and require no React hydration. All 150 mock events remain in initial HTML. Frozen reference hashes and historical routes pass.
- Accessible refinements retain the selected world: visible control boundaries, underlined/weighted selections, rem typography, ≥.75rem metadata, flexible time columns and wrapping dates. Test-only user text-spacing styles never enter the production page.

## Checks

- Repository `pnpm build` and `pnpm typecheck` passed. App diagnostics: 54 files, zero errors/warnings/hints. Final Storybook production build passed with 63 stories (31 active, 32 archived). Development-tool chunk warnings do not affect production app payload.
- Ordinary app tests now include seven token/architecture checks, three date-period tests, static HTML/module graph/reference checks and the browser gate. Twenty text/background pairs in each mode meet ≥4.5:1; six meaningful focus/boundary pairs in each mode meet ≥3:1. Typography roles contain all attributes and use rem; generated CSS must match its source.
- Official Storybook/Vitest browser tests: **124 passed**, every active story in dark/light × 1280px/320px Chromium contexts. Each also checks that its actual semantic theme mapping matches the requested mode. Axe runs WCAG 2.0/2.1 A/AA and 2.2 AA with failures enabled. TextSpacing and DoubledText assert no horizontal overflow; FilterRecovery verifies Today50, Comedy9, chosen-date zero and reset150. Archived reference-only stories are tagged out; no active rule/component is suppressed.
- A temporary unnamed-button story failed with axe `button-name`, proving the gate was running and failures propagate. It was removed before the passing run; its local log is `/private/tmp/wgb-a11y-negative-probe.log`.
- Repository tests initially ran browser/collector workers together and six collector cases hit their existing 5s timeout. Sequential execution passed all tests. Web test targets now use Nx `parallelism: false` to reserve their own machine slot. A subsequent **uncached normal Nx schedule** passed: shared package105 + collector921 + frontend Node10 + browser124. No timeout or collector test was changed. Nx retains the earlier flaky-task diagnostic history; the final execution passed.
- Native Safari desktop/390×844: explicit light/dark toolbar changes; app's system preference resolves light on this machine; readable list and date tab, keyboard focus, selected underlines; light Today50/Comedy9, native keyboard date 5November →0 and Show all →150; sticky Friday after three pages. At 320px, doubled text reflows through branding, controls and the list. User text-spacing story was also inspected. Renewed Storybook server exposes Run tests; Accessibility panel shows Violations0.
- One Impeccable detector pass returned `[]`. Active DESIGN.md and sidecar were merged from shipped tokens/components and validated; archived design records were untouched. A fresh finish review is recorded alongside this validation.
- Fresh finish disposition: `ship`, no material fixes. Final source review tightened inherited selectors so an explicit component mode wins over a surrounding mode. Every story now asserts both explicit overrides and restores its prior attribute. Frontend build, typecheck, Storybook build and all 10 Node/124 browser tests passed again after that narrow fix; no palette or layout change.

## Scope of evidence

Viewport captures/crops live locally under `.impeccable/review/themes/`, ignored from Git. They are not full-page automation. Phone default captures were refreshed after final type calibration; earlier desktop/focus/stress captures remain scoped evidence. Browser tests are Chromium; native inspection is Safari. Forced-colour styles exist, but physical touch, Windows forced-colour operation and a full screen-reader/browser matrix were not audited. Automated checks and pairwise contrast contracts are not a WCAG conformance certification.

No live event collection, paid generation, deployment, accounts or persistent site theme toggle. Browser tooling is development-only; Chromium is installed once during setup and ordinary tests run offline. The app's indexing/noindex and fictional-data constraints remain.
