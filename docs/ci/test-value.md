# Test value and cheaper equivalent coverage — BLE-240

The decision is to keep useful browser states and reduce the data rendered for a component assertion. A fixture-size change is not proof of equivalent protection by itself: the coverage map, explicit independent expectations, fault proofs and full clean checks below qualify it. Required checks, runner class, browser isolation, real viewports/themes and axe rules stay unchanged. There is no affected-test omission, extra runner, paid service or new dependency.

## Corrected baseline

Use BLE-239's actual-width contract, not the earlier accidental repeated 1200px stories. Base/merge `d5878497b7d365bdbe1f49f02d300c5d9c60cc5e` is tree-equivalent to PR source `b765668`; PR run 44278261459 and main run 44279847122 passed all 252 checks. Configuration and toolchain are pinned in the repository.

| Metric | Corrected PR | Corrected main |
| --- | ---: | ---: |
| Storybook wall time | 373.77s | 370.67s |
| Web validation job | 526s | 524s |
| Sum of validation + deployment job time | 563s | 565s |
| Sum of each job rounded up to minutes | 10 | 10 |

The local corrected baseline was171.59s Vitest /2m54s Nx. Comparisons must distinguish local Mac from hosted Linux, wall time from summed job durations, and rounded usage from account billing. Small run samples include runner/setup variance; they do not isolate causality or guarantee a saving. The former full filter fixture imports the914-record published snapshot and renders its entire matched programme for each state.

## Coverage ownership and decisions

The 12 active Storybook families contain 63 scenarios executed in four genuine theme/width configurations. Times below sum the per-file durations printed in the corrected PR log; they exclude server/preparation overhead and are not CPU usage or a sum equal to total wall time.

| Storybook family | Scenarios / executions | Observed seconds | Failure protection and decision |
| --- | ---: | ---: | --- |
| FilterConcepts | 13 /52 | 252.83 | Current controls: choices, draft/apply/cancel, independent facets, search, date scope, recovery, focus, popup geometry. Keep all 13 and their whole-composition axe scans; use a discriminating ten-event fixture. |
| CalendarDateFilter | 12 / 48 | 40.29 | Real calendar range/endpoint selection, presets, drafts, year/month navigation, dismissal, enlarged text and layout. Keep all. |
| RealProgramme | 5 /20 | 5.89 | Legacy wrapper with useful shared unknown-time/status/notice/escaping display cases. Keep until any unique shared protection is explicitly transferred. |
| ProgrammePage | 8 /32 | 14.39 | Legacy controller/composition, plus empty/long content, spacing and text enlargement. Controller semantics aren't a current homepage owner; retain this small safety net in this pass rather than silently dropping mixed presentation coverage. |
| Foundations | 4 /16 | 1.92 | Tokens, typography, layout/accessibility specimens and theme mappings. Keep. |
| ProgressiveProgramme | 2 /8 | 2.33 | Dense/sparse progressive presentation and date-complete batches. Keep. |
| EventDay | 3 /12 | 2.56 | Day grouping, single/dense rows and explicit mobile display. Shared by production. Keep. |
| EventFilters | 2 /8 | 1.04 | Legacy-only filter presentation. Low-value candidate for eventual archive with its old wrapper; removing it barely affects this bottleneck. Keep in the conservative first comparison. |
| EventRow | 3 /12 | 0.86 | Shared row and long text/mobile presentation. Keep. |
| FilterChip | 5 /20 | 1.06 | Legacy-only radio chip variations. Same archive decision as EventFilters; keep for now. |
| ResultsSummary | 3 /12 | 0.76 | Count grammar and empty presentation. Shared presentation. Keep. |
| ProgrammeLayout | 3 /12 | 0.81 | Header/footer and explicit mobile header. Shared by production. Keep. |

The expensive filter family alone accounts for about 68% of corrected Storybook wall time. Legacy-wrapper/chip/filter families together consume about 22s, so archiving them is a much smaller opportunity and requires untangling shared display assertions first. Repetition is not automatically useful, but a cheap retained reference can be preferable to an unqualified coverage cut.

Other required layers remain intact:

| Owner | Protection retained |
| --- | --- |
| `impeccable-filters.test.mjs` | Legacy progressive-filter regression behavior; cheap existing checks. |
| `date-range.test.mjs` | Civil dates, inclusive endpoints, presets, bounds and date arithmetic. |
| `filter-state.test.mjs` | RSQL URL parsing/round trips, invalid recovery, OR within / AND between facets, independent genres, normalized search and interval overlap. |
| `programme-batches.test.mjs` | Date-complete batch boundaries, merging and bounded reveal semantics. |
| `display-title.test.mjs` | Rendered casing normalization without changing stored official titles. |
| `public-events.test.mjs` | Source projection, uncertainty/status/venue semantics, expiry and notices. |
| `design-tokens.test.mjs` | Design token generation, semantic mappings and contrast contracts. |
| `verify-build.mjs` | Full validated public projection, provenance, complete embedded JSON, complete no-JS fallback, ordering/links and packaging boundaries. Uses the real published snapshot, not the ten-event fixture. |
| 16 production-browser journeys | Actual built Astro/React composition, URLs/reload/history, hydration, invalid recovery, Berlin midnight/resume, progressive loading, observer fallback, no-JS completeness, dense/empty/expired data, focus, short viewports, calendar/facet keyboard behavior and pointer/keyboard search focus. Keep all. |
| Integrated production axe journey | 30 full-document scans: five display modes × two themes × page/date/venue states, plus geometry/preferences. Keep all; these cost about 18s in the prior measured run, within roughly 52s for the complete production suite. |
| Root offline safeguards | Checkpoint recovery, migration, publication/diagnostics, venue-probe behavior, Python grading and deployment packaging. Unchanged, always run by the existing workflow. |

Production interactions deliberately still validate the accepted rich published snapshot. Their existing positive-data/venue assumptions have not been redefined as a claim that every sparse future input is covered. Synthetic dense/empty/expired paths and full-data build verification remain distinct owners. No source data, classification policy or production UI changes in this ticket.

## Smaller fixture, stronger expectations

`FilterConcepts` accepts explicit catalogue/venue props and defaults to the original full saved programme. Normal test stories receive ten synthetic records dated 18 November 2026. Production `ProgrammeFilterControls`, calendar/popover/checkbox/search implementations and CSS remain the actual components under test. The smaller DOM is still scanned by all existing axe rules; no rule/context is narrowed.

The fixture separates concert/non-concert Rock, Jazz, unclassified, overnight overlap and later dates. One event belongs to both Astra and Badehaus. Literal ID oracles specify union membership 7, Rock 3, Rock∩Concert 2, Today 5 and Today∩Badehaus 3. Expectations are not calculated using `matchesFilters`, per-venue count summation or the output being asserted. Result counts are anchored, IDs are compared and rows must be visible. Search also checks a positive title and venue query before empty/recovery. Clearing tests retain independent date/genre scope and focus; layout checks require an actually scrolled page.

All13 functional scenarios remain: Default, VenuesOpen, TypesOpen, GenresOpen, IndependentTypeAndGenre, DatesOpen, MultipleVenuesAndCancel, VenueSearch, SearchAndRecovery, DatesAndScopedClearing, EscapeDiscardsDraft, DateOpenCloseKeepsLayout and DatesAnchoredAndDismissed. The shared-event union corrects an old test assumption that two venue counts could simply be added.

The extra `PublishedProgramme` story preserves the original no-prop, full saved-data preview for manual visual inspection. Only that new visual reference uses Storybook's public `!test` tag. No existing scenario is excluded; full published inventory remains mandatory in its build/unit/production owners. A whole-catalogue accessibility scan is not repeated after every small filter interaction simply to retain a count.

## Alternatives assessed

A Node DOM emulator is not equivalent for this browser contract: [jsdom does not perform layout/rendering](https://github.com/jsdom/jsdom#pretending-to-be-a-visual-browser), and [axe documents unsupported colour-contrast checking in jsdom](https://github.com/dequelabs/axe-core#supported-browsers). Keep Chromium for focus, geometry and contrast. Moving cheap pure logic to a browser would add cost without useful coverage here.

[Storybook supports scoped accessibility contexts](https://storybook.js.org/docs/writing-tests/accessibility-testing), but this first change does not need that narrower assertion boundary: the complete small composition is still scanned. The [public tags API](https://storybook.js.org/docs/writing-stories/tags) keeps a visual reference available without adding a duplicate automated state. [Playwright's behavior/isolation guidance](https://playwright.dev/docs/best-practices) supports testing visible outcomes with independent cases. Runner/linter migration and uncertain affected selection remain deferred for the reasons in [the infrastructure audit](performance.md).

## Fault qualification

The opt-in offline harness is `node apps/web/scripts/test-faults.mjs --list` (read-only) or `--run all` / `--run ID`. It is intentionally absent from ordinary CI to avoid repeatedly paying for mutation proofs. Run it only from a clean committed linked feature worktree using the pinned Node/pnpm. It records exact anchors/source hashes and positive controls, journals original bytes before applying one fault, restores source in finally and verifies hashes. A build-output fault also triggers restored rebuild/verification. `--recover` handles a retained journal and refuses unknown edits or an active recorded owner/process group.

| Fault | Required owner / observable failure |
| --- | --- |
| Remove popup close accessible name | VenuesOpen; axe `button-name`. |
| Remove focus return after self-removing clear | IndependentTypeAndGenre; Apply focus assertion. |
| Apply keeps the old state | IndependentTypeAndGenre; explicit applied result count/IDs. |
| Cancel commits draft | MultipleVenuesAndCancel; unapplied count/IDs or unchecked reopening. |
| Clear type also clears genre | IndependentTypeAndGenre; explicit retained Rock draft/result IDs. |
| Match genre against event type | Existing cheap independent-genres unit assertion and compact story's pending count. |
| Omit the last published event from client JSON | Fresh build plus existing full-projection deep equality in verify-build; restored build must pass. |

All seven faults were detected with passing positive controls, including both the unit and browser owners for genre semantics. Original source hashes were verified after each restoration, and the inventory-omission case rebuilt and verified the restored artifact. [Compact recorded results](test-fault-results.json) identify candidate/source hashes and named targets; detailed logs remain ignored.

The first apply proof correctly failed with an anchored expected 3 / received 10 count assertion, but Storybook did not preserve the custom assertion label. The harness was corrected only after inspecting that named DOM matcher failure, and the complete run was repeated. An internal draft-only cross-facet mutation would have been behavior-neutral because only the active facet is committed; it was replaced with a real committed-state scope fault, rather than adding an implementation-coupled assertion just to kill it.

A timeout, empty selection, syntax/import/transform failure or crashed runner is inconclusive, never a successful fault detection. Detailed logs/recovery journals remain ignored and are preserved outside the task worktree before cleanup. Only compact summaries are committed. These are representative planted faults, not an exhaustive mutation score or proof of all future regressions. Changes to test ownership require checking the retained owner still fails its relevant counterexample; maintain full fallback while ownership is uncertain.

BLE-462 keeps the first batch inline and moves search rows to a content-hashed file. The build verifier still compares the complete inventory to the reviewed public projection, checks all referenced hashes and retains the 300 KB homepage limit. The inventory-omission probe now drops the final group from the external index. The production browser suite still checks search, shared filters, later batches and the no-JavaScript fallback; a new journey checks that pending or missing index data leaves the first batch usable and reload restores a shared search.

## Results

Local full matrix: corrected baseline 171.59s → first compact run 61.90s; final post-fault clean run 64.26s (~63% shorter), all 252 tests / 48 active files / same 36 excluded experiment files. All 13 original filter scenarios passed in four configurations. Fresh typecheck, build/HTML, 47 unit, 16 production journeys, Python/checkpoint/publication/diagnostic/migration/packaging checks and static artifact preparation passed after restoration. Local times are directional and subject to warm-state/machine variance. Fault proof outcomes and exact final hosted PR/main feedback/rounded compute measurements are recorded in BLE-240's linked PR before completion. No hosted saving is assumed from a local result.

## BLE-249: current collector defaults owner qualification

The historical ten-provider registry/fixture checks stay pinned while `milestone-three-defaults.test.ts` owns current fifteen-provider composition through actual `defaultServices()`, literal provider/adapter/source IDs and counts, real adapters, isolated state and pre-I/O refusal of an old stored registry. No parsing/coverage owner or CI selection is removed.

The seven-fault web harness above has exact web source anchors and does not target collector default wiring. For this scoped owner change, use one equivalent opt-in procedure in the clean committed BLE-249 Orca worktree, with pinned Node/pnpm and the shared offline Vitest config: journal HEAD/branch and original registry bytes before mutation; hash every tracked file and the built collector/events artifact trees plus their build-info files; run the named current-default test as a passing control; remove only `provider:gretchen` from the exported production adapter map; require that exactly this test fails its labelled `Current production adapters: exact reviewed fifteen-provider membership` assertion with the missing provider ID. A crash, timeout, import/transform error, other assertion, empty selection or networking is inconclusive.

Always restore original source bytes in `finally`, verify unchanged HEAD, every tracked-file hash and compiled-artifact inventory, then rerun the same passing control and require a clean Git status. The fault is never built, committed, pushed or run in main/ordinary CI. Keep the original-byte journal, exact commands, three structured results/logs and before/after inventories under shared main ignored `.local/ci/ble249/` outside the worktree; commit only a compact qualified result in the BLE-249 handoff. This tests one real missing-adapter counterexample, not exhaustive mutation coverage or a CI-saving claim.

BLE-249's v2 qualification passed at clean committed `6b83ee2615418e5dfbbc183ee0c3334806a09696`: control pass → intended missing-Gretchen adapter assertion failure (14 versus 15, missing ID in readable diff) → exact source/compiled inventory restoration → control pass. All 3,640 tracked files and 462 compiled/build-info files remained exact. The JSON-only reporter first abbreviated the array and caused the proof verifier to stop after safe restoration; that attempt remains retained. Repeating the same one fault with JSON plus verbose output supplied the required missing-ID evidence. Detailed proof stays outside the worktree under shared main `.local/ci/ble249/v2-qualified-adapter-fault-readable`; the compact result is linked from the final BLE-249 v2 handoff. The restored complete v2 collector suite (1,661 tests/84 files), 67 root safeguards, build and typecheck passed.


## Venue model boundary — BLE-264

`scripts/model-policy/check.test.mjs` owns the cheap offline admission tests: actual synthetic Git trees prove unchanged/shared work passes while venue additions/edits/deletions/moves, registry modifications, symlink replacement and simultaneous head policy changes fail. Missing commits, invalid PR metadata and incomplete tree metadata fail closed. No browser assertions, source fixture acceptance or existing coverage move/remove. The Git tree check is added before the existing complete web validation and deployment; a separate read-only target-event job evaluates PR metadata with trusted base code. It installs no dependencies and reads no PR artifacts/caches or private collector storage. The new gate adds small runner work; no CI saving or invoice reduction is claimed. Existing browser/runtime viewport contracts and full checks remain unchanged. Model origin and skill behavioral efficacy are not established by these deterministic tests.

## BLE-265: whole-venue worker coverage

The collector CI step now runs the complete offline collector suite rather than only retention-focused files, because the new shared graph/runtime/gate and model-purpose wiring affect existing collectors. No required checks, browser isolation or axe coverage were removed. This adds correctness coverage; no CI time or cost reduction is claimed.

`venue-worker.test.ts` owns route/authorization/accounting and dispatch bounds; `isolation-graph.test.ts` owns the real-boundary graph protocol/failure classification using offline process doubles; `venue-bridge.test.ts` owns exact receipt reconstruction, independent graph semantics, immutable installation projection, native representation/retry/capture parity and source lifetime. Existing source, financial and collector tests retain their contracts. Model-policy admission tests use synthetic Git metadata and independently specified files to protect exact base authorization, dependencies, parent-state rollback, malformed metadata and checkout-free deploy parity. The opt-in `acceptance/venue-worker-bridge.mjs` additionally qualifies synthetic SDK/source responses through the actual pinned Docker compiler/full graph/bootstrap/simulation installation; it is not ordinary CI or a paid model quality test.

The first full hosted run (44693591283) exposed three previously unexercised container issues: Git rejected the checkout owner in default/probe metadata reads, and the eight-real-process budget contention test exceeded Vitest's five-second unit default. The workflow trusts only its exact canonical checkout directory (no wildcard); that process integration case now has a bounded 30-second test timeout. Its eight simultaneous processes, exact five reservations, shared $5 exposure assertions and internal lock/retry behavior remain unchanged. No product/financial deadline, global test timeout, test selection, runner or browser configuration is relaxed. Hosted revalidation is required; this correction makes no performance/cost claim.

## BLE-267: routing baseline preparation owner

The existing portable Python grading step now discovers 49 tests: 17 retained historical controls, 14 new routing/input/trace controls and 18 bounded-execution controls. The separate two-case/31-packet pack leaves the historical 14-case suite/rubric/runner and all old evidence unchanged. [The coverage map](../../evals/venue-onboarding/routing-coverage.md) distinguishes decision grading, actual action evidence, existing SDK/worker/install guards and pending model/repair quality. Fixed POSIX-shell subprocess stubs prove exact sequential session count and stop-after-first-failure; they are not model results. Actual macOS sandbox/exec-parser and byte/deadline qualification uses no inference, including optimized Python refusal controls. No browser/axe/runtime coverage or configured check is removed, and no CI savings or behavioral effectiveness is claimed. Final study inputs/tool hashes must be frozen from accepted main after pending tool fixes; student/reviewer dispatch still needs explicit new bounded service-usage approval.

## BLE-269: inline focus geometry counterexample

Run44882766525 failed reverse keyboard navigation at320px/dark/200% text for a wrapped `Long Distance Calling` link. Actual browser inspection showed all four text fragments exposed below sticky context; the old union-box sample hit the heading in a gap between fragments. The retained production-browser owner now tests clipped actual inline fragments. It still requires a hit on the focused link/descendant and fails if no fragment is exposed; this establishes at-least-partly-visible focus, not full-link visibility.

All original eight width/theme/text-size combinations and31 reverse navigation assertions remain. A small additional real-browser control reproduces the old heading-gap false positive independently, accepts visible wrapped and unwrapped links, rejects each beneath an opaque full-viewport overlay, and passes again after removing the obstruction. The suite grows from16 to17 journeys. No product CSS/layout, axe rule, viewport, timeout or test selection changed. Geometry/obscuration stays in the browser; no cheaper-layer or CI savings claim is made. Raw diagnostic geometry/screenshot are retained privately outside disposable worktrees.

## BLE-271: facet-story lifecycle readiness

Run44884912707 found the prior genre checkbox immediately after switching to Event type in `IndependentTypeAndGenre`. The production controls use Base UI's asynchronous popup lifecycle. The retained story now waits for the intended Event type dialog and Concert option, then waits for the exact existing Rock-absence assertion before continuing. A persistently leaked Rock option still fails; this is lifecycle synchronisation, not a relaxed independence/result oracle.

All13 original filter scenarios, four actual viewport/theme configurations, exact IDs/counts, focus-return assertions and axe rules remain. No product component, timeout, runner or selection change. Focused execution passed all four projects. The existing opt-in `clear-other-facet` fault probe is the representative retained-owner qualification; its passing controls, intended failure and source restoration are recorded separately before adoption. No CI saving is claimed.

BLE-271 qualification passed at clean committed `7e96ee9d29bbc00fbe2b72dbb1e57b7eaf5500b8`: positive control → intended3-vs10 result failure for `clear-other-facet` → exact source/hash restoration → four-project passing control. Compact proof is under `agent-research/release-evidence/ble271-facet-lifecycle-2026-11-21`; detailed logs/journal are retained outside the task worktree.
## BLE-268: manual data-preview policy resolution

The real checkout-free deployment script is the retained failure owner. `admission.test.mjs` now also exercises `POLICY_BASE=main`, which workflow dispatch uses for bot data previews: resolve that moving branch once through the refs-capable commits API, then pin policy and parent lookups to the exact returned SHA. The old Git database endpoint accepts a SHA, not `main`; PR/push exact-SHA controls alone missed the observed 404 in run 44766232598. Missing/malformed resolution, mismatched parent commits, invalid refs and unauthorised legacy/generated/dependency changes still fail. Existing admission/rollback, metadata byte bounds, required checks and credential ordering remain unchanged. These are additive offline regression controls, with no coverage removal or CI savings claim. *Superseded by BLE-358:* the deploy job's actions/checkout now resolves `main` once, and `check.mjs --deploy` (not an inline script) owns the remaining pinned-SHA reads.

## BLE-266 bounded failure repair

The existing offline collector suite exercises the real worker receipt and budget gate with synthetic SDK responses. The bounded controls distinguish an explicit evidenced parser or schema failure with a generic wrapper from transport, access and unknown coverage failures. They bind the retained run and version, exercise expiry and concurrent one-use claims with reissued IDs, and park a native dry-run retry after its physical request budget. The retained Git-policy owner uses synthetic commit history to reject unmerged, mismatched and dependency-drifted artifacts at the operator retry gate. These tests add failure owners without changing CI selection. They do not measure model behavior, current source health or live repair quality.

Review follow-up adds the Gretchen-shaped report with two scoped identity reviews, a corroborated pending classification diagnostic, compressed report bytes and the exact zero-observation changed-layout outcome. The offline controls require a replay capability check before a claim, distinguish unrelated reviews from a target review, and reject mixed access evidence and a quarantined held-out case. The historical bundle, inventory and November 24 source graph pins also passed the actual operator's read-only preflight up to the deliberately unavailable isolation socket.

## BLE-303 recorded native graph replay

The portable collector suite owns refusal on reordered or omitted native responses, runtime and evidence mismatch, missing case splits, overlapping held-out data and a quarantined held-out oracle. The opt-in offline Docker qualification owns native request behavior, original sidecar byte identity, exact full historical result comparison and compiler/runtime closure. The injected SDK attempt and supplemental replay cases used to exercise candidate plumbing are explicitly synthetic. The existing Gretchen and Git admission coverage stays in place, and CI selection is unchanged.

## BLE-304 interrupted native request replay

The collector suite uses synthetic graphs to check ordered replay bindings, first-response failure attribution, full-graph closure, reviewed evidence drift and split isolation. The native adapter control proves the physical no-response boundary keeps the exact next GET and page-one facts, writes one capture, and rejects early quarantine and false terminal closure. The separate offline Docker control uses the original November 24 failure and November 19 previous-good graph against the archived adapter and pinned compiler. The original held-out packet stays private. No CI coverage moves or changes selection.

## BLE-305 pinned incumbent native controls

Synthetic controls in the portable collector suite reject clock, host, request count, body cap, request order, receipt and report drift. The bounded-repair integration tests verify the three new profiles refuse a synthetic repair approval before the replay callback or worker fetch. The opt-in Docker qualifier checks full outcome and original capture bytes for the three failed and three accepted archived runs, under the pinned compiler and existing isolated runtime. These tests add coverage with no CI selection changes.

## BLE-306 Columbia Theater native candidate replay

Portable bounded-repair controls reject missing Git closure pins and cross-provider use before the capability callback or fetcher. The opt-in Docker qualifier authenticates the two archived graphs under their respective compiler and runtime pins, checks that the original input binds separate quarantine and prospective outcome digests, and rejects role overlap and synthetic evidence for paid use. A synthetic SDK response with a compiled no-op source change reaches the exact training comparison and is rejected. Synthetic role inputs exercise the isolated direct-GET and capture contract. The original held-out and changed-layout roles remain unqualified. CI selection and existing coverage stay in place.

## BLE-329: dated milestone tests and one-off operators

The CI audit found that the collector Vitest suite is about half of `Web validation`, and that four dated `milestone-*` files took 91 s of its 185 s per-file test time in run 46182302061. This change removes the ones whose remaining protection has another owner:

| Removed | Seconds | Retained owner |
| --- | ---: | --- |
| `milestone-two-release`: ten-provider integration | 16.2 | `milestone-three-integration` (fifteen adapters, new- and old-provider failure keeps prior facts, links and provenance); dry-run no-write in `collector.test` and the venue acceptance tests; span stages in `observability.test` and `milestone-release` |
| `milestone-two-release`: historical eight refused before I/O | 4.9 | `milestone-three-defaults` (historical ten refused before runtime and HTTP, master bytes unchanged) |
| `milestone-three-integration`: historical ten refused | 6.6 | Same assertion in `milestone-three-defaults` |
| `milestone-three-integration`: probe replay qualification | 19.0 | None needed: it qualified only `milestone-three-probe.yml`, removed with its operator |

`milestone-three-defaults` (BLE-249 owner), the fifteen-adapter test in `milestone-three-integration` and `milestone-release` (CLI and $5 budget paths) stay. The deleted root `node --test` files tested only the deleted Heimathafen, Schokoladen and Cassiopeia identity operators, the retained-failure exporter and the Comedy Café access probe.

Fault qualification ran on a clean commit of this change whose code was identical to the merged PR (only this section was added afterwards), using the opt-in procedure above (journal, plant one fault in `collect.ts`, rebuild, restore in `finally`, verify the source hash, rerun the control, require a clean worktree):

| Fault | Retained owner and observed failure |
| --- | --- |
| Remove the `Registry migration required` refusal | `milestone-three-defaults` fails at the historical-registry block: `expected "vi.fn()" to not be called at all, but actually been called 1 times` (runtime created) |
| Write the detailed report during dry-run | `collector.test` "dry-run fetches without master/report/cache/ledger/lock writes" fails its write assertion |

Both controls passed before and after, the source hash matched after restoration, and the worktree and HEAD stayed clean. The collector suite passes locally with 92 files and 1,803 tests (was 93 and 1,807). Hosted before/after timing is recorded in the BLE-329 PR; no hosted saving is assumed from local runs.

## BLE-331: lane map for the split workflow

No check is dropped. Every step of the old serial `Web validation` job now runs in one lane (see [performance.md](performance.md#validation-lanes-ble-331)):

| Old step | Lane |
| --- | --- |
| Enforce venue model boundary (tests + `check.mjs`) | `Select validation lanes` (always) |
| Verify pinned tools and preinstalled Chromium | Browser (Node/pnpm pins also in Node) |
| Typecheck (web) | Browser |
| Build, verify HTML, web unit | Browser |
| Production browser journeys | Browser |
| Storybook accessibility matrix | Browser |
| Validate deployment packaging, prepare static deployment, artifact | Browser |
| Validate skill eval grading offline | Tooling |
| Checkpoint recovery `node --test` | Node |
| Collector build, events retention, collector Vitest | Node (`evalite-compatibility` moves to Tooling) |
| Publication and registry safeguards `node --test` | Node (plus the new selector tests) |
| *(new)* collector and events typecheck | Node |

The selector only skips a lane when every changed path is known not to need it; its rules are tested in `scripts/ci/select-lanes.test.mjs` with literal expectations, including renames, cross-project reads, Nx propagation and the all-lanes fallbacks. Main and dispatched runs keep running everything.

## BLE-358: deploy-job policy moves into `check.mjs`

Two PRs. The deploy job must run the policy from the trusted base, so the module mode has to merge before the job can use it.

1. **Module mode (PR #259).** It adds `check.mjs --deploy`. The base commit is the trusted checkout's own `HEAD`, the policy is that checkout's `policy.json`, and the candidate and accepted parent are read only through the API. All three deploy-script harnesses (`check.test.mjs` `attempt`, and the generated-admission `attempt` and `dispatchedDeployment` in `admission.test.mjs`) now also run the module on every case it can express and require the same verdict. The module's error is the one asserted, and it reads the same pinned paths minus the two that move to the checkout (`/commits/main`, `/contents/…policy.json`). Two tamper cases are new for both implementations: a mismatched candidate commit SHA and a mismatched candidate tree SHA. An offline CLI test imports a copy of `check.mjs` inside a throwaway two-commit Git checkout and requires the accepted-base read to name exactly that checkout's `HEAD`; resolving `HEAD~1` or `HEAD^{tree}` instead fails it. Fault check of `deploymentCheck`: dropping the accepted parent tree, the candidate commit or tree identity check, or the accepted commit identity check, or taking the base from the environment each fails 3 to 9 tests.
2. **Deploy job switch.** The `Vercel deployment` job sparse-checks out `scripts/model-policy/` at the trusted base and runs `--deploy`. The inline copy and its YAML-splitting parity test are gone, along with the inline-only cases (main resolution through the API, the pre-policy bootstrap for `b0eb9da`). A base without the module now fails closed. `deploymentCheck` is the retained owner of checkout-free deploy admission. A new `check.test.mjs` case pins the job shape: exactly one checkout, the trusted-base ref expression, the sparse path, no persisted credentials, admission before `VERCEL_TOKEN`, and PR previews only for PRs into `main` (the trusted base the `pull_request_target` gate also uses; stacked PRs keep every check but get no preview). Pointing the ref at the candidate, dropping the sparse path, persisting credentials and adding a second checkout each fail it. On PRs the validation step no longer runs `check.mjs --revision`, because the `pull_request_target` gate owns admission there; the policy tests still run on every event.

## BLE-376: public dossier disablement

The existing offline incident suite owns the visibility controls: an all-accepted public collection writes no issue, and corresponding opens, updates and closures differ only by the literal marker, even with a synthetic dossier key and upload ID. Missing private keys or uploads and unknown visibility do not emit a marker. The workflow contract test keeps generation and upload private-only and checks that only the private dossier artifact moves to 14 days. This adds coverage without changing CI selection or running production collection.

## BLE-384: offline real-collect acceptance timeout

Only `schokoladen-acceptance.test.ts` and `tempodrom-acceptance.test.ts` import `real-collect-acceptance-setup.ts`, which sets a 10-second per-test timeout for the importing file. These suites run the real collector with saved responses, temporary durable state and in-memory telemetry. They keep the existing offline fetch/socket guard and file isolation. Ordinary tests keep Vitest's 5-second default; hook timeouts, product deadlines, workers and CI lane selections are unchanged. The file-local override keeps the single project: splitting it on Vitest 5.0.5 caused the Node lane's `--exclude` to stop excluding the tooling-only Evalite suite.

The Schokoladen registry-migration case crossed 5 seconds in the BLE-359 two-worker experiment. Tempodrom's two-collection case timed out at 5,037 ms in a separate main run, followed by a fixture cleanup error. The shared 10-second bound reuses Tempodrom's existing BLE-367 case limit rather than raising it; only the separate per-case override is removed. BLE-370 did not reproduce the Tempodrom stall, and the two failures do not establish a common cause. Existing assertions, including Tempodrom's in-memory spans, are unchanged. This is bounded headroom for those files, not a worker-count or CI performance change.

## BLE-383: benchmark archive byte integrity

BLE-473 removed the private archive and its integrity-only gate. The byte-pinned inputs required by ordinary adapter, classification and milestone tests stay in their test or eval fixtures. The synthetic web programme deliberately spans several date-complete batches and two months; removing the next-month input failed the unchanged keyboard navigation check and restoring it passed. Private receipt coverage uses an in-memory store to distinguish exact attempts and fence receipts from routine summaries.

## BLE-365: incident lifecycle

The existing incident and release suites exercise the actual writer with an in-memory issue API and synthetic release history. They distinguish a confirmed proposal skip from missing/cancelled evidence, a proven automatic retry from ordinary venue scope, and a current or trusted newer release from a merely young outstanding release. The existing collector and checkpoint suites distinguish additive metadata refusal from malformed known state and unknown checkpoint paths. The six-hour watch still runs one job per scheduled invocation; only that job has issue-write permission. No validation lanes, schedules, or prior coverage changed.

## BLE-364: venue health history and summary

The existing offline retention suite owns the persisted health projection and summary. It distinguishes per-provider retention from a global run cutoff with restored weekly history and 20 scoped retries, exercises provider priority and exact serialized-byte boundaries, and checks a 28-provider summary with mixed outcomes. Existing checkpoint tests still own restore, path allowlisting, CAS and GC; existing diagnostic and gauge assertions retain dossier and telemetry coverage. No CI lanes or selection changed.

## BLE-372: stale baseline approval

The existing incident suite runs the real collection runner and scoped issue writer with synthetic responses for Cassiopeia's configured two sources, an in-memory V2 store and a fake GitHub API. The independently specified exact hash changes when the second source adds eligible drift; the ordinary matching approval still promotes both sources. Healthy, missing-source and non-drift refusals emit no replacement. A changed refusal emits no checkpoint/report or publication writes and only one sanitized comment on the matching open incident. No CI selection or workflow permissions changed.

## BLE-398: generated runtime startup and toolchain admission

The existing hosted transition suite exercises the scheduled runner with a synthetic installed wrapper, the real legacy Badehaus adapter, offline source fixtures and an in-memory object checkpoint. It distinguishes matching runtime, core mismatch, missing local image, unsupported exact host Node and invalid installation integrity. Unavailable providers are reported without import or fetch, their last accepted facts are unchanged, and the legacy result still checkpoints. The separate real Docker tests retain the credential, protocol and post-start timeout boundaries; CI also checks active installed wrappers against the actual prepared runtime.

The Git policy and exact-head reporter fixtures distinguish an exact Node patch bump from a half-updated tuple, an admitted immutable replacement from rollback or stale evidence, and current replay from missing or untrusted execution. No required check or lane is removed; no private state or live collection is used.

## BLE-337: generated row facts and shared coverage gate

The venue bridge suite stages trusted synthetic code and the exact compiled host projection and gate. It verifies stable identity for same-title/day performances with distinct times, native identity, date-only and ambiguous/known Berlin clocks, host-owned evidence and persisted first-seen timestamps. A forged host field is refused. Ten replacement keys keep the event count unchanged while losing four show times; only the shared aggregate field gate can reject this case. The staged graph also refuses a mismatched engine hash. These checks do not qualify Monarch or Docker. No required check or existing replay expectation is removed.

The engine-drift follow-up extends the Git admission fixture to select installed replays for each pinned engine input and admit a freshly reviewed immutable replacement when the compiled pins are unchanged, while refusing a disable-only change, wrong predecessor or reused evidence. The scheduled startup fixture distinguishes an otherwise valid stale engine/core receipt from ordinary runtime drift and corruption: valid drift preserves accepted facts and permits the legacy provider to checkpoint; inconsistent hashes still prevent opening the checkpoint store. The hosted isolation qualification step requires all active installations to match the compiled pins before running the selected replay suites. These checks are not evidence of live collection or Monarch admission.

BLE-409 extends the V2 fake-store suite with a successful cold restore for a complete first-provider addition and refusals for a second provider, existing-row changes, the wrong admission, scheduled projection drift and stale code. The scheduled-startup fixture checks that the projection matches collection even when it neither probes Docker nor imports generated code. The separate hosted development workflow runs an offline journal test for concurrent claims, unresolved holds, exact compiler feedback, and the terminal three-failure boundary. These are operator safeguards, not live replay evidence; no existing check or fixture is removed.

The journal also verifies that two consecutive zero-call, zero-cost preflight stops retain their probe evidence without consuming a paid slot or replacing compiler feedback. A source request, model call, hold, or other stop reason still blocks a subsequent paid reservation. A host-stub check verified two capability checks with one ten-second delay and both returned exit codes; it did not execute Docker.

## BLE-392: missing weekly collection

The existing incident suite runs the sweep check and issue writer with synthetic Actions and issue metadata. Literal UTC timestamps on both Berlin DST transition Sundays qualify six-hour query eligibility and the separate 14-hour notice cutoff: clean absence waits even one millisecond before the cutoff and writes at the cutoff. An 11h37m late collection is recognized both before and after the cutoff. The cases distinguish retry-only sweeps, queued collection, dispatch, ambiguous and failed queries, and show once-per-slot issue writes even across closure. A late start alone never clears a collection/proposal failure. The workflow contract test retains both cron expressions and the existing trusted retry job permissions; no CI lane changes or live production checks are needed.

## BLE-335: quality gates without changing test coverage

The existing `Select validation lanes` job checks Prettier before lane selection and scans introduced PR/main commits with checksum-pinned Gitleaks. Neither check depends on which lanes are selected or on main's reuse of a matching PR tree. The scan uses the accepted base allowlist, retains default rules and fails without logging findings. Synthetic Git controls verify a credential is caught even if it is removed in a later commit, marked with an inline allow comment, or placed in the approved ledger. Moving the public IDs outside the approved file also fails.

Mechanical formatting doesn't remove tests or change their expectations. Four opt-in web mutation anchors follow the reformatted source; their injected faults, target assertions and failure signatures are the same. Fixtures, retained evidence, the generated catalog and immutable packages are not reformatted. Legacy provider source and the named replay-bound runtime/toolchain inputs remain for separate qualified slices.

## BLE-407: manual replay recovery

The existing offline replay reporter suite drives both entry paths with synthetic GitHub responses. Recovery assertions bind the only status write to the exact PR head, base and current native attempt, with and without required venue replay. Wrong input, ambiguous or changed PRs, stale main/base/attempt, failed native validation, and dispatched web runs cannot write a recovery status. The ordinary reporter and native policy still own their existing coverage; no lane is removed or skipped.

## BLE-345: sandbox qualification and post-merge scope

The credential-free manual check exercises the existing Docker sandbox on native x64: actual probe exits and cleanup, lockfile- and byte-pinned TypeScript compilation (with a rejected type-error control), and fixture replay against a literal expected result. It does not qualify real repairs or the generated-install admission path. The ordinary offline Node lane checks that merged paths produce only explicit venue-scoped dispatches, including when path slug, provider and venue differ, and that unmerged, incomplete and mismatched inputs cannot cause dispatch. Existing incident acceptance tests still own close-on-accept. No lane selection or existing coverage changes.

The hosted repair follow-up adds offline incident intake and approval routing to the same Node lane. The fixtures distinguish the current private artifact from stale observations and unrelated runs; the incident writer proves a bot-written parser label dispatches once only after the dossier locator is recorded. A fake model checks that a missing key touches no evidence, five settled incidents consume the monthly allocations, and an unknown result blocks subsequent spend. A separate bounded-input assertion excludes unrelated, stale and last-good evidence, and the repair PR reference does not close its incident. Real model and venue outcomes remain outside CI (BLE-413).

## BLE-417: agent admission and repair-only accounting

Synthetic Git trees and exact-attempt Actions metadata verify agent-authored creation and legacy fixes select a focused replay, require the provider fixture or suite, and fail for a missing or failed current-attempt step. Worker-origin installs still require receipts. This replaces the two-failure fallback tests; it does not remove worker provenance, immutable-byte, mode, registry, workflow or replay controls. The trusted replay step adds pinned sandbox compilation of selected active generated packages and focused checks for legacy provider suites; it still requires a non-empty passing suite and full collector validation.

The existing offline accounting owner now distinguishes zero-wire stops from free HTTP rejections, known charges from unreconciled maximum exposure, and exact cap boundaries across incidents and UTC months. A compare-and-swap storage double carries state across clients. The pinned SDK test distinguishes a complete 429 rejection from one containing a generation ID or partial content; classification stays unchanged. No live repair, source access, or paid calls are part of validation.

## BLE-347: Dash0 monitoring assets

The opt-in `ops/dash0/test-promql.py` loads the shipped rule expressions and evaluates them with offline Prometheus fixtures. Eight-day heartbeat boundaries, acceptance after rejection, partial/non-root outcomes, and isolated dossier failure distinguish firing from quiet controls. The existing collector safeguards cover the emitted gauge and its per-provider checkpoint-history semantics. No existing CI selection or check changes; Dash0 apply and notifications are separate, credential-gated operations.

## BLE-349: OpenRouter span privacy

The existing collector OTLP suite drives the real SDK with fake OpenRouter replies and the official exporter against a single permitted loopback receiver. It checks the exact exported attributes and values with asymmetric token counts, different request and response models, and fractional cost. A failed HTTP reply checks that malformed usage and model/URL values are omitted, that the error status has no text, and that a rejected reservation and a disabled session export no model span. No external request, credentials, CI lane, or test selection change is needed.

## BLE-351: guarded Blob publication

The existing Node lane checks both sides of the public schema, 70% event count and 50% provider thresholds. An offline Blob double exercises exact build input staging, invalid/unreachable read refusal, and rollback with the previous pair and the current ETag. Existing web inventory, provenance and no-JS assertions run against the actual staged pair before packaging a Blob-backed production build. Browser interaction and axe suites keep their committed inventory and all existing selections. No runner, cache or deployment-admission changes.

### BLE-479: Retire the former storage backend

Removed tests of the deleted SDK adapter, its weak-ETag and retry behavior, and the finished copy and V1 registry operators. Existing production coverage still checks R2 conditional pointer writes, including stale writers after rollback, exact publication inputs, guard thresholds, invalid data refusal, and reviewed V2 migration. Credential isolation still uses an R2 sentinel. The backend selection test supplies valid synthetic R2 credentials so an accidental default to R2 would succeed and fail the test; explicit `r2` must construct the requested read-only or writable store without network I/O.

## BLE-430: Blob-only publication

Removed tests for the deleted publication PR writer, its gate watchdog, and export from an old checkpoint. The Blob suite is unchanged and still owns schema, thresholds, immutable pairs, staging and conditional rollback. Incident tests still distinguish a failed deployment dispatch, a proven checkpoint-only run, missing evidence and a scoped retry that actually advanced the pointer. Native PR admission and exact-head replay coverage are unchanged.

The scheduled-startup isolation test now seeds a prior Blob snapshot from its own two-venue inventory. Comparing that fixture with the full committed programme failed the production volume guard in all five runtime cases. The corrected fixture passes the real guards, verifies the new pointer and published legacy event, and keeps the original checkpoint, quarantine and last-good-fact assertions.

## BLE-431: release-only lane selection

Selector controls distinguish an identical tree with all jobs passed from a different tree or a matching PR without a passing Node job. A docs-only push still neither validates nor releases; a dispatch needs both the explicit opt-in and the main ref to skip validation. PR lane content, exact-head replay, and fresh production snapshot, built HTML and deploy checksum checks remain unchanged. The release-only path drops the repeated test build, web unit checks and browser journeys on a verified push; the production Blob build and its verification still run on that push and on data-only dispatches.

## BLE-439: additive registry adoption

The existing hosted runner suite uses an offline object store and fixture adapters to cold-restore the adoption revision before source execution. It verifies one- and two-provider adoption, unchanged registry on the next run, fail-before-I/O for non-additive or inactive graphs, and recovery after a pointer write interruption. The reviewed migration suite retains hash and CAS controls, adds the second-provider case beside Monarch, and rejects changes to Monarch or an additional active entry missing from the stored registry. The observability suite checks exported adoption metadata. No CI lane or source acceptance checks change; the first admitted venue merge and recollect is follow-up live evidence.

## BLE-442: cross-run Blob object cache

The checkpoint suite restores a multi-megabyte synthetic checkpoint into fresh directories with separate transfer budgets. It verifies the warm run still reads the remote pointer/ETag, reads only metadata for cached objects, re-downloads corrupted ciphertext or authentic ciphertext with the wrong content hash, and refuses a missing or wrong-sized remote object. The registry migration suite uses a cold reviewed plan and warm apply to distinguish cache-assisted post-CAS verification from cache-dependent plan inputs. The public staging suite checks a warm pair, missing remote provenance, and the updated pointer after rollback. The observability suite checks the separate exported hit and byte measures. No check, lane, or venue replay is removed. Offline numbers are not a Blob invoice or a substitute for the first natural collector measurement.

## BLE-444: GC inventory receipts

The existing reviewed-GC suite now checks inventory receipts against a small store with unequal byte counts across UTC days, a retained object, a young orphan, two eligible orphans, and a publication object outside checkpoint GC. The same plan hash still controls apply; the after report comes from the mandatory final listing. No test selection or CI gate changes.

The GC planner test uses a pair of uploads one millisecond apart on the two-hour boundary and still protects older retained checkpoints. The apply test rejects a correctly hashed plan from the previous grace policy and preserves a two-day-old V1 upload even with an expired retirement marker. Existing exact reachability, CAS fence and interruption tests still run.

## BLE-447: skipped Infisical credential reads

Main run 47530903809 reproduced the empty output from a skipped Vercel credential read. The Infisical lint now rejects bare JSON parsing of step `values` outputs. The existing required-key failure test, main-only credential checks, and current-release gate remain in place. No workflow selection or permission changed.

## BLE-455: per-venue admission metadata

The admission suite checks an exact metadata migration and a split-layout install. Dropped evidence, an edited parser, changed activation during migration, an incorrect file owner, and missing replay each fail at the admission boundary. The legacy entry writer and registry activation fixtures exercise the new paths without changing their expected outcomes. The recollect suite verifies that catalog-only moves do not schedule collection and retains a passing package-change dispatch control. No CI lane or required replay is removed.

## BLE-519: Tempodrom legacy retirement replay

The installed replay keeps the legacy programme and detail fixtures and checks the generated adapter's public outcomes. Five assertions move from legacy internals to the generated contract: a changed session key breaks reconciliation against saved legacy keys and IDs; removing the earlier capture breaks each of the Jenke and Lune parent URL and hash checks; suppressing the transport diagnostic breaks the late-detail failure check; and reporting `source-end` instead of `failed` breaks the 200-request cap check. The cap check runs against the installed budget, not a smaller configuration the registry would reject. Each targeted assertion passed on the unmodified install and failed with its temporary fault. The Tempodrom room and extraction telemetry assertions and the Azeem warning assertion remain in the suite.

## Offline unit-test pruning audit

Audited against `35d312bfb3d2f5e273997226c7fc1ec1843576d4`. Removed 76 of 2,637 cases (2.9%) across the four affected suites: collector 2,154 → 2,088, web 48 → 45, events 108 → 104, and Node scripts/evals 327 → 324. The collector cuts remove repeated acceptance setup, shared Astra parser and schema probes, fixture-only audits, and duplicated core contracts. Other cuts remove import and broad fixture smoke tests already covered through those entry points, assertions masked by another invalid input or by setup, unused prototype coverage, and repeated checkpoint, incident and lane-selection setup. Distinct assertions travel with the retained behavior, not the removed fixture. Test/support code lost 792 lines and gained 61; four lines of implementation-facing test seams were removed or made private, with no runtime or public API change.

The 20% target was not a deletion quota. Similar-looking cases at venue replay, storage, provider transport and policy boundaries frequently differ in the failure they detect. Retained controls include real venue payloads and negative layouts, source provenance and lost-change-notice vetoes, exact admission/replay, checkpoint CAS and interrupted GC, runtime isolation, and browser focus/layout and axe checks. No fixture, required replay file or CI gate was removed. Eight retained assertions passed before and after temporary fault injection and failed with the intended fault: dry-run reporting, registry mismatch, parser date agreement, notice-loss veto, baseline scope, resumed GC byte accounting, lane reuse, and staleness at the exact boundary.

| Suite | Line coverage | Branch coverage | Function coverage |
| --- | ---: | ---: | ---: |
| Collector (V8) | 83.82% → 83.80% | 77.69% → 77.68% | 87.79% → 87.79% |
| Web unit (Node) | 82.96% → 81.58% | 92.63% → 91.91% | 90.53% → 90.53% |
| Events (V8, remapped from compiled JavaScript) | 82.61% → 82.61% | 76.25% → 76.25% | 76.00% → 76.00% |
| Node scripts/evals (Node, Docker suite excluded) | 88.50% → 88.50% | 88.14% → 88.17% | 91.72% → 91.72% |

Only two source files dropped more than two percentage points in any reported metric. Web `date-range.ts` lost coverage of the obsolete six-month fallback (lines 95.19% → 84.62%, branches 98.00% → 93.62%); every UI caller supplies a maximum, and the explicit cap and Berlin-date behavior remain covered. Collector `snapshot/cli.ts` lost one source-instrumented line (75.00% → 66.66%) and one statement (69.23% → 61.53%): the compiled CLI is now solely responsible for writing the successful output. Calling the source entry point first could mask a compiled command that exits successfully without writing anything. Exit code, clock, actual output, and sanitized failure remain checked. Aggregate coverage does not prove equivalent protection.

The collector's matched coverage runs each had one unchanged skip and one timeout (the 4,097-date commit case, which passed in isolation on each tree). Nine timeouts in the initial default-concurrency baseline also passed on focused baseline reruns. The events, web units and Node script/eval runs passed on both trees, as did the 20 production browser journeys, 12 isolated Docker cases and 66 pinned-toolchain Python tests. After pruning, all 252 Storybook accessibility checks, the production web build and HTML verification, and all three package typechecks passed. These are local results; hosted timing and exact-head CI were not measured.

## BLE-653: Columbia Theater relocation coverage

The prior adapter test passed on unchanged code even though a previously public Columbia listing survived a proven move. Its first response omitted the performance entirely, and it never reconciled or projected either response. In the same baseline run, the new two-run regression first verified a current Kauta card, then failed at the specific public-absence assertion after the move. The old card was still present. This distinguishes the defect from an invalid test setup or an adapter rejection.

The local candidate passes the same transition: the old canonical ID remains current internally with a relocation notice and offsite location, the public card disappears, and an unrelated listing absent from the second response remains public as missing. The original adapter scenario still verifies unchanged neighbouring observations and whole-programme acceptance. The conflicting-destination control retains the diagnostic and literal-notice assertions; the linked Lido control rejects both a wrong event date and a conflicting visible destination. No fixture, required replay, or CI gate was removed. This is offline coverage for the candidate, not a registry rollout or a claim that live publication changed.
