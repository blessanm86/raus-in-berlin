# BLE-173 — bounded accessibility audit

18 November 2026. Audited the current production `index.astro` / `LiveProgrammeFilters` / `ProgressiveProgramme` composition, based on main `a57360c` and BLE-172 acceptance. The adopted design, source data, classification and indexing policy are preserved.

## Result and limits

Five concrete findings were corrected. The scope combines built-page WCAG-tagged axe scans, existing contrast/Storybook gates, keyboard and display-setting checks, and an actual VoiceOver session. This is a bounded product audit, **not a claim of full WCAG 2.2 AA conformance**. Physical touch devices, other operating-system contrast themes and other browser/AT combinations remain untested.

The implementation remains coherent with the adopted semantic tokens and shared controls. Scope scores are accessibility foundations 3/4, performance 3/4, theming 4/4, responsive usability 3/4 and implementation integrity 4/4 (17/20, Good); these are review judgments, not a conformance or field-performance score.

## Findings and fixes

| Severity | Observed failure | Fix / regression |
| --- | --- | --- |
| P1 | Shift+Tab could leave a focused event link completely behind the sticky progress/date context. Reproduced in both themes and narrow/desktop layouts; the normal automated axe scan did not detect it. | CSS scroll padding reserves sticky context for native focus/fragment scrolling. Fifteen-case production suite includes reverse traversal at 320/1280px, both themes and 200% root text. On short viewports, progress/date headings become static instead of consuming the reading area. Relevant: [WCAG 2.4.11 / F110](https://www.w3.org/WAI/WCAG22/Techniques/failures/F110.html), [C43 scroll padding](https://www.w3.org/WAI/WCAG22/Techniques/css/C43) and [C34 short-height treatment](https://www.w3.org/WAI/WCAG21/Techniques/css/C34). |
| P1 | At 320×256 CSS px the date popup body was **0px high**: the heading/footer consumed its available height, leaving no usable calendar/presets. Facets used the same constrained-body pattern. | At short heights the entire popup scrolls and the body keeps its natural height. Keyboard tests select Today/apply and a venue/apply through these short popups. Normal-height anchored popup composition is unchanged. Relevant: keyboard operation and [WCAG 1.4.10 reflow](https://www.w3.org/WAI/WCAG22/Understanding/reflow). |
| P2 | Activating Clear all removed its own focused button. Actual VoiceOver then reported a stale “no action available button”; keyboard focus returned to the page. Removing chips and hiding filtered-empty recovery had the same lifecycle risk. | Reset/query removal returns focus to search; a removed facet chip returns to its trigger. Native focus scrolling remains enabled so the survivor is visible even at 320×256. Before/after regressions cover Clear all, Show all events, search-chip removal and genre-chip removal. Actual VoiceOver recheck identified the surviving search field. Relevant: focus order/orientation and status-message handling. |
| P2 | Custom calendar day labels lacked weekdays. VoiceOver's table-coordinate announcement for leading hidden days was insufficient weekday context. | Day-button labels now include the weekday explicitly, retaining date, today and range/selection states. Actual VoiceOver read the selected 18 November date with Wednesday, today and selected-day state. Existing prefix-based stories remain compatible; the production keyboard test requires a weekday. No visible copy was added. |
| P2 | The forced-colour progress fill and track lost their visual distinction. | System-colour track border/fill and explicit system mappings for the semantic roles preserve the user palette across dark/light overrides. The progress strip also scales with root text instead of compressing its fill at 200%. Tests check the visible track/fill, native progress name/value and reduced-motion behavior. The numeric revealed/total text remains available. |

The initial forced-colour axe contrast reports were **not** treated as proof of unreadable text: screenshots showed system-painted readable glyphs while axe compared authored palette values. The system-role mapping removes that mismatch without excluding rules. The independently observed missing progress graphic was the actual visual finding.

## Coverage and evidence

| Area | Checks and result |
| --- | --- |
| Landmarks/headings/links | Actual built page has one main and h1, section-labelled dates and source links; integrated axe checks retain all selected WCAG A/AA rules. Source titles remain meaningful links. Missing times remain N/A without invented time elements. Status text carries meaning without colour. |
| Filters / popups | Real controls have names/expanded state and named non-modal anchored dialogs. Keyboard checks cover opening, calendar arrow/PageDown navigation, checkbox Space, draft discard, Escape and focus return. Popovers are not misrepresented as modal dialogs; outside content is not declared inert. Existing backdrop/cancel tests remain. |
| Results / recovery | Live result count is a stable polite status. Actual VoiceOver announced zero matches without moving focus, and restored results on clear. Self-removing controls now focus a surviving visible control. Invalid-link alerts and recovery remain covered by existing tests. Relevant: [WCAG 4.1.3](https://www.w3.org/WAI/WCAG22/Understanding/status-messages.html). |
| Progressive list | Reverse keyboard focus, manual-load heading focus, auto-load not stealing focus, complete dates/unique IDs, progress name/value and no-JavaScript access remain covered. No new live region announces every inserted row. |
| Display settings | Normal, 200% root text, WCAG text spacing, forced colours and 320×256 short-height reflow, each in dark/light, with page/date/venue states: **30 integrated axe scans**. Horizontal overflow remains absent. Reduced-motion transitions are disabled. Effective CSS viewport/text-enlargement evidence is distinguished from a physical phone or a verified native browser-zoom percentage. |
| Targets / semantics | Primary controls are ≥40px high; calendar cells remain above the 24px minimum at 320px. Small checkbox graphics have their full labelled option-row target; text links have spacing/inline context. Selected range and checkbox states remain non-colour cues. [WCAG 2.5.8](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html) allows spacing/equivalent/inline exceptions; no blanket 44px AA claim. |
| Theme/contrast baseline | Existing twenty text-pair and six focus/control-pair contracts per mode remain enabled, together with all 252 Storybook/accessibility checks. No exclusions were introduced to make scans pass. Forced-colour checks use Chromium emulation, not a claim about every user palette. |

## Actual screen-reader check

Environment: **macOS 27.0.1, built-in VoiceOver 10, Brave bundle version 155.1.97.57**. Tested a separate local built-site window with real saved events. VoiceOver's own cursor/navigation/action API and actual last-spoken-phrase output were used after the user granted OS control permission; an accessibility-tree snapshot was not substituted for speech. Native keyboard/AX input was also used where appropriate. This is an automated operator driving real AT, not a study with a blind participant.

Observed output and behavior:

- Entering the filter group identified Choose dates as a collapsed dialog button. Activation announced the named dialog and Cancel date changes; month/year controls and the calendar table were reachable.
- Calendar selection after the fix identified **18 Nov 2026, Wednesday, today, selected day**. Escape announced the collapsed date trigger again; no draft date was applied.
- A no-match search produced **0 events** while the VoiceOver cursor stayed at the date control, demonstrating an actual status announcement without a focus jump.
- Activating Clear all before the focus fix left a stale unavailable button, followed by the restored count. The recheck identified **Search events or venues** as the surviving search field.
- Real saved event **Sobredosis de Soda** was read with its dated section, title, doors note, Badehaus venue and **N/A** clock. The unknown start was not announced as midnight. This is source-backed presentation evidence, not a new collection or inferred start time.
- The venue field was named and Astra Kulturhaus was read as unchecked; VoiceOver activation changed its spoken state to checked. The draft remained distinct from applied filters. Keyboard/DOM focus-return tests cover cancellation; only speech actually captured is claimed here.

Temporary VoiceOver runtime and its internal AppleScript-control switch were restored to their original **off** states, verified after reopening the utility. The separate browser/utility windows were closed and chat focus restored. OS permission prompts were handled by the user; this report does not claim those user-granted permissions were revoked. The native UI endpoint had a timeout, so the check used the existing bounded helper/VoiceOver API instead; failed/unverified native zoom shortcuts are not counted as zoom acceptance.

## Validation and handoff

- `scripts/production-filters.test.mjs`: **15** built-page journeys, including reverse focus, short popup access, 30-state axe/display matrix, calendar/facet keyboard operation and self-removing-action focus visibility.
- Ordinary offline gates: typecheck, production build, **47** unit checks, **252** Storybook/accessibility checks, Storybook build and **5** packaging checks. Final configured PR/main checks and live acceptance are recorded in Linear/PR handoff.
- Requested JavaScript remains under the existing 200 KiB gzip ceiling. Complete JSON/no-JS transfer and progressive-rendering limits from BLE-172 are unchanged.
- Primary-checkout ignored evidence: `.local/web/ble173-accessibility/` holds before/after screenshots and JSON, regression logs, environment metadata and actual VoiceOver transcript. Incidental initial-window captures were removed; source captures/secrets are not committed.

Keep the integrated production tests as the baseline for future filter/list work; the retained legacy ProgrammePage stories alone are insufficient. SEO/indexing remains BLE-175, feed/public access BLE-176, and classifications remain the owner's deferred data-quality discussion. No new feature or redesign is required by these findings.
