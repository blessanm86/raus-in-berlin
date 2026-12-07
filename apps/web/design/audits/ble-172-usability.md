# BLE-172 — event-browsing usability acceptance

Audited 17 November 2026 from main `bb73572`, after the owner-approved filters and UI batch (PRs #136–138). This is acceptance of the current design, not another redesign. No collection, source classification, model calls, indexing change or new venue work.

## Verdict

The browsing workflow meets BLE-172's scope after one bounded empty-state correction. No blocking usability issue was reproduced. The current composition preserves the selected Refined After Dark system, shared components, semantic tokens and initial source-linked content. The Impeccable detector reported zero source/mobile-render findings; this supplements, rather than replaces, the rendered checks below.

| Dimension | Score / 4 | Evidence and limit |
| --- | --- | --- |
| Accessibility foundations | 3 | Existing contrast/axe gates, keyboard/observer-free loading, focus and reduced-motion paths; the dedicated manual/screen-reader audit is BLE-173. No conformance claim. |
| Performance | 3 | Bounded initial rows, measured script/HTML sizes and model-scale search; full fallback/model still transfer and revealed rows accumulate. |
| Theming | 4 | Semantic mappings, source detector, screenshots and browser checks in both modes; no new styling primitives introduced. |
| Responsive usability | 3 | 320/390/768/1280px dense/long-content passes, synthesized Chromium taps and existing text-enlargement stories; physical touch devices remain untested. |
| Implementation integrity | 4 | Shared real renderer, explicit synthetic fixtures, safe source text and reconciled architecture guidance. |
| **Total** | **17 / 20** | **Good within this bounded audit; not accessibility certification or a field-performance score.** |

## Findings and disposition

| Severity | Finding | User/maintainer impact | Resolution |
| --- | --- | --- | --- |
| P2 | Genuine-empty guidance said “Check the coverage above”, but BLE-235 removed that disclosure. | Visitors facing an empty/fully expired saved programme were directed to a nonexistent control. | `ResultsSummary.tsx` now says venues may have newer listings on their own websites. The failed-before/passed-after production regression covers both genuinely empty input and all saved dates expiring. Filtered-empty guidance now applies to every filter type. |
| P2 | Current README/product/query guidance still described no React runtime, toggled static rows and the old heading/visible coverage. | Future changes could follow obsolete integration assumptions and accidentally undo the approved interaction or misreport payload cost. | Current descriptions now match the initial batch, public-model JSON, list portal, complete no-JS fallback and console diagnostics. Historical cost baselines are identified as such. |

No P0/P1 finding was reproduced. No cosmetic redesign or speculative control was added. The audit phase identified the issues; the bounded hardening/documentation pass corrected them and repeated the relevant checks.

## Acceptance matrix

| BLE-172 requirement | Evidence / disposition |
| --- | --- |
| Phone/desktop, both themes, long names and dense dates | Production built-page test injects an explicitly synthetic public presentation model: 75 / 50 / 3 events on consecutive dates, unbroken long titles, long venues. Checked at 320/390/768/1280px in both themes: no horizontal page overflow, initial 75-event date intact, sticky date below the 56px progress strip, subsequent complete dates and unique IDs. Dense/sparse cases are active Storybook stories using `ProgressiveProgramme`, not the legacy page fixture. |
| Sparse/empty and unknown time/type | Three-event day has no unnecessary progress strip. Missing type/genre produces no row; missing time is N/A without a fabricated time element. Genuine-empty, expired and filtered-empty recovery are distinct. |
| Cancellation/uncertainty/freshness | Synthetic Cancelled/Postponed/Rescheduled/Sold out and DST-ambiguous time render literally without a Status prefix or ticket disclosure. Existing browser clock tests cover Berlin midnight/tab resume and stale warnings; undated notices retain separate real-data stories. Synthetic statuses prove display behavior, not real source facts. |
| Calendar adoption and date scope | Owner-approved DayPicker/Base UI calendar is already adopted (BLE-225–234). Explicit draft/apply/cancel, date-only clear, keyboard dismissal and real-scrollbar no-shift checks pass. Relative dates stay relative, custom bounds survive reload and can lie beyond current inventory. The old six-month horizon is superseded. Synthesized phone taps opened the anchored picker, selected Today without changing the applied URL, then applied and closed it. |
| Combined filters / counts / empty recovery | Existing production journeys cover venues, independent genre, search, draft cancellation, Clear all, invalid-URL alerts/recovery and complete-inventory search. OR within facets, AND across facets/date/search and calendar overlap are covered by filter-state tests. Counts represent all matches; the progress meter represents revealed matches. |
| URL/back/share | Shipped bounded RSQL profile plus `when` and `q`; tested reload, Back/Forward, draft disposal, escaped/invalid URLs and search-history grouping. No new query design needed. See the [query decision](../decisions/filter-query.md). |
| Official onward links and concise rows | Shared EventRow uses the primary official source link; title casing is presentation-only and unknown genre/routine status rows remain absent. No booking flow, details disclosure or inferred source facts. |
| JavaScript/no-JS and performance evidence | See measured costs below and [progressive decision](../decisions/progressive-programme.md). Complete no-JS inventory and unique IDs pass. Dates remain section-bounded and manual loading moves focus without auto-loading stealing it. |
| Findings, guidance and follow-ups | Two P2 findings resolved above. Broader accessibility is BLE-173, indexing/SEO BLE-175, feed/public access BLE-176. Classification improvements remain explicitly owner-deferred; they are not a new requirement for this usability audit. |

## Classification assessment

The saved 914-event model has known event types for 347 entries and music genres for 80. Date, venue and title search therefore remain the dependable discovery paths. Type/genre matching intentionally excludes unknown labels and shows the existing conditional warning; the unfiltered programme keeps them. No title-based inference or silent taxonomy expansion was introduced. Improving classifications is the owner’s deferred data-quality discussion, rather than a reason to keep this UI acceptance open.

## Measured costs and scale limits

Current production graph: **4 requested JavaScript files, 136,514 gzip bytes**, under the existing 200 KiB budget. The pre-calendar graph was 1,175 bytes and initial calendar adoption 134,891 bytes; retaining the accessible libraries is a deliberate substantial cost. These are requested-module measurements, not a claim that only a tiny controller is shipped.

Current built HTML: **1,440,101 bytes raw / 180,039 gzip**. This includes the initial rendered batch, full public presentation JSON and complete no-JavaScript HTML. Initial connected event rows are **62 / 914**, rather than 914 hidden rows. Full data transfer remains; the improvement is bounded initial rendering. The build's date/copy can change exact byte counts.

Local unthrottled Chromium sanity check on the owner's Mac:

| Model | Initial connected event rows | Search to one distant matching event |
| --- | --- | --- |
| Current 914 events | 62 | 24 ms |
| Synthetic 5,000 | 100 | 52 ms |
| Synthetic 10,000 | 100 | 83 ms |

Synthetic scale models use 50 events/date, so the nominal 60-event cutoff completes the second date. The figures include Playwright input/wait overhead and are single observations, not performance thresholds. Only the inline model was substituted: the scale experiment does **not** benchmark a full 10,000-row no-JS download, a throttled network, a physical phone or scrolling to mount every row. The dense-layout model similarly replaces the model after the real SSR layout; initial SSR/fallback behavior is independently covered by the unchanged real built-page checks.

Progressive rendering is not virtualization. All revealed rows remain mounted; particularly dense dates can exceed a batch, and browser Find sees revealed rows while in-app search sees all events. Keep these constraints explicit. Reconsider server pagination/virtualization only with evidence of a real bottleneck and a separate scope; this audit found no need to redesign that behavior.

## Evidence and reproducibility

- `scripts/production-filters.test.mjs`: ten built-site journeys, including new dense layout and genuine-empty/expired regressions. Ordinary tests use local assets; no live venue access.
- `src/lib/usability-fixture.ts` and `Components/Progressive programme`: explicitly synthetic 75/50/3 display stress cases. They are imported by tests/stories only and never added to production data.
- Existing unit/filter/public-snapshot and Storybook accessibility gates remain enabled; no rule was excluded to pass. Local validation passed: typecheck, production/Storybook builds, 47 unit checks, ten production-browser journeys, 252 Storybook/accessibility checks and five packaging checks. CI/preview and production acceptance are recorded in the PR and Linear handoff.
- Ignored evidence outside the disposable worktree: primary checkout `.local/web/ble172-usability/` contains eight dense/eight sticky captures, touch-calendar and empty-state captures, detector JSON, before/after test logs and `audit-measurements.json`. No source captures or secrets.
- Visual review inspected desktop dark, narrow light sticky context and genuine-empty screenshots. Chromium emulated viewports and synthesized taps were used; physical devices, other browser engines and screen-reader announcements remain outside this bounded acceptance.

BLE-173 should audit the **current** integrated filters/progressive list, including result announcements, popup focus/return, manual-load focus, sticky occlusion under zoom and forced-colour/reduced-motion behavior. Legacy ProgrammePage/RealProgramme stories alone do not represent the production composition. The existing automated coverage is a baseline for that work, not a substitute for its manual assistive checks.
