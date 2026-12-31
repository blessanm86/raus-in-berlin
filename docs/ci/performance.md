# CI feedback and compute — BLE-238

The web workflow is the automatic PR/main gate. The other three workflows collect live venue data, migrate private registry state or probe venue access; those have different authorization and correctness boundaries and are not run as performance benchmarks.

## Baseline (18 November 2026)

Source `096a39ae20315c27a53fdacdbec38ef2c8f26755`, GitHub-hosted `ubuntu-24.04`. Complete PR/main runs, no retries removed. Times below come from Actions job/step `started_at` and `completed_at`; job seconds exclude queue gaps. Rounded minutes sum `ceil(job_seconds / 60)` for each job, including deployment. They are a billing proxy, not an invoice or CPU utilization measurement.

| Run | Trigger | Validation seconds | Web build/tests seconds | Total job seconds | Rounded runner minutes |
| --- | --- | ---: | ---: | ---: | ---: |
| 44239757350 | main | 631 | 545 | 669 | 12 |
| 44238537444 | PR | 566 | 481 | 601 | 11 |
| 44235020776 | main | 827 | 361 | 869 | 15 |
| 44233905265 | PR | 511 | 420 | 552 | 10 |
| 44184277829 | main | 374 | 301 | 413 | 8 |
| 44182954451 | PR | 368 | 301 | 422 | 8 |

These historical runs have differing code/test inventories and variable runner/setup times; their median is context, not a controlled speedup denominator. The latest main run is the closest baseline: 252 Storybook checks in **476.12s**, 16 production browser journeys in **57.43s**, unit checks in **1.37s**, typecheck **26s**, dependency install **8s**, browser installation **28s**. Storybook is configured as four dark/light × 1280/320 projects with one worker; see the runtime viewport caveat below. No existing Oxlint/ESLint phase exists.

To reproduce, use `gh run view RUN --log` and `gh api repos/blessanm86/raus-in-berlin/actions/runs/RUN/jobs`. Compute each step/job duration from its timestamps; report workflow creation→completion separately from summed job durations. Preserve the exact source SHA, suite counts, runner label and retry attempt. For local comparisons use the pinned Node/pnpm, `CI=true NX_DAEMON=false NX_NO_CLOUD=true`, an idle machine and `--skip-nx-cache`; local Mac time does not predict Linux runner time.

## Decisions

1. Expose build/HTML/unit, production-browser and full Storybook phases as separately timed steps under the existing **Web validation** check. Preserve the `web:test` local aggregate. Browser targets still build when run standalone; CI explicitly reuses the build from its immediately preceding required phase. Keep time-dependent web builds and browser/aggregate results uncached.
2. Share one Vite server per theme across two named browser instances instead of starting a server for every theme/instance pair. Keep one browser worker on the existing two-core runner, all four executions, stories, assertions, axe rules, browser isolation and timeouts. No extra Actions jobs/runners. The two-worker-only experiment was rejected after hosted measurement.
3. Run the complete current suite on every PR/main/manual workflow. Nx affected selection is deferred: root publication/checkpoint/Python safeguards are outside the project graph, shared inputs are broad, and the date-dependent output must stay fresh. Unknown ownership is a reason to run all checks, never an empty pass. A future selector needs fixture/deletion/rename/shared/workflow/unknown-change regression cases and shadow comparisons before omission.
4. Keep the token-bearing deployment job checkout-free, consuming only source/checksum-bound validated static artifacts. Do not reuse PR caches/artifacts as proof of a new revision. *Narrowed by BLE-357 (owner-approved, 28 Nov 2026):* a main push may reuse a PR run's **check results**, never its caches or artifacts, when the Git tree is identical (see below). Preserve check names, concurrency cancellation and stale-main protection.

## External approaches assessed

- [OpenClaw article](https://vincent.build/openclaw-ci-cost-reduction/) and [linked pinned workflow](https://github.com/openclaw/openclaw/blob/a7d05c7af04aa17ac57c994da238d0c60f058ca6/.github/workflows/ci.yml): measure equivalent work, avoid duplicate setup, make selection deterministic with broad fallbacks, distinguish latency from summed/rounded compute. Its sponsored-compute trend and very different workload are not a forecast for this repository. Do not port its broad main-skip or large custom planning harness without qualification.
- [Nx affected](https://nx.dev/docs/features/ci-features/affected): use sufficient history and the last successful main as the comparison base if selection is introduced. [Cache contracts](https://nx.dev/docs/features/ci-features/remote-cache) must include complete inputs/outputs. Here `index.astro` embeds current time, so source-only web build caching is invalid. Nx 23.3 is already installed; no upgrade or cloud service is necessary for this experiment.
- [Blacksmith quickstart](https://docs.blacksmith.sh/introduction/quickstart) limits support to GitHub organizations, excluding this personal repository. [Pricing](https://www.blacksmith.sh/pricing) advertises 3,000 free minutes/month and paid 2-vCPU x64 at $0.004/minute; [spending alerts](https://docs.blacksmith.sh/introduction/settings) do not establish a hard cap. No provider installation, repository transfer, card or paid plan is proposed.
- [Oxc tsrs](https://oxc.rs/blog/2026-11-17-faster-type-aware-linting-with-tsrs) accelerates existing Oxlint type-aware linting. There is no such phase here; replacing Astro/TypeScript diagnostics would require a separate compatibility evaluation and would target a small part of this baseline.

At the documented [GitHub standard Linux rate](https://docs.github.com/en/billing/reference/actions-runner-pricing) of $0.006/minute, the latest main run's 12 rounded minutes represent $0.072 **if entirely outside the account's included allowance**. Account allowance/spending was not inspected; actual marginal cash cost may be $0. Fewer elapsed minutes are accepted only with equal coverage and comparison of rounded total runner minutes. Rates/allowances can change.

## Results

The first experiment only raised the shared worker limit to two. Local task time fell from **2m53s to 1m38s** (all 252 tests passed), but hosted run 44268535544 used **664s validation / 702s summed jobs / 13 rounded minutes**, versus previous PR 566s/601s/11 minutes. The Storybook phase itself took 470s (Vitest 464.83s), while browser setup rose 28s→63s. This was not a demonstrated hosted win, so the two-worker setting was rejected. Local hardware/warm-state results are not a Linux forecast.

The next candidate reduces repeated Vite work using the [supported shared parent server for browser instances](https://vitest.dev/config/browser/instances). There are two theme projects with two named instances each and one shared worker. Four executions remain; no selection or assertion is removed. The complete local matrix passed all 252 tests in 162.14s (Nx task 2m44s versus original 2m53s, a modest ~5% difference subject to warm-state variance). Full hosted results are recorded in the BLE-238 handoff and linked PR before shipping.

A bounded runtime probe also found a pre-existing coverage defect: the nominal 320 project rendered the ordinary FilterConcepts Default story at **innerWidth 1200**. Storybook 10.6.6 resets its viewport from Storybook globals/parameters, falling back to 1200×900 even when Vitest config names 320/1280. Thus the table describes four configured executions, not proof of four actual widths. BLE-239 tracks a separate supported viewport-contract fix and runtime assertions after this config work. Explicit production-browser tests still exercise 320/390/1280. Do not report a corrected-width workload as an equivalent-work speedup against the old repeated 1200px cases.

To roll back server sharing, restore four per-theme/per-width project definitions with one worker. Keep the separate timings. Reconsider selective execution only when its dependency contracts and regression/fallback tests are ready.


## Viewport correction prerequisite — BLE-239

[The viewport contract](viewport-contract.md) corrects the nominal-width defect described above and records the negative controls. Supported per-project viewport globals require four project configurations again, replacing the two-server optimization with verified dimensions. BLE-240 must use the corrected workload as its baseline before assessing cheaper fixtures or removal of redundant tests. This is a coverage correction, not a speedup against the old repeated 1200px workload.


## Test-value follow-through — BLE-240

[The test-value audit](test-value.md) maps all existing browser families, cheap unit checks and integration safeguards to their failure protections. The high-value replacement retains the filter scenarios but uses ten discriminating synthetic records; full published-data integrity stays in required build/production checks. [Representative fault results](test-fault-results.json) qualify retained assertion ownership before accepting runtime gains. No affected selection, rule weakening or paid service is introduced.


## Official browser image evaluation — BLE-247

BLE-247 was pulled forward after the required BLE-252 validation run 44481078375 (attempt 1) stalled in Ubuntu Noble apt package retrieval for almost 19 minutes. The retained log shows `Ign` package fetches in the browser OS dependency step; it had not reached a Playwright browser download. The canceled run is reliability evidence, not a completed performance baseline.

The candidate changes only the validation job environment to Microsoft's official `mcr.microsoft.com/playwright:v1.63.0-noble@sha256:eff16c30e6f3f4af0a03fa4b706120d5e9b0891c344a27d64559aff5900a4a27`. Anonymous registry metadata verified on 19 November 2026 resolves this index to Linux amd64 manifest `sha256:bc6ab0d6d44ff4826e4cb8c1e6d801e185bfc42bb0753f8e2a30efc70db054c7`. Its seven compressed layers total 955,790,767 bytes (~912 MiB). Pull/extraction/init replace per-run apt and browser downloads; this is a new network dependency and no improvement is assumed.

The [official tagged Dockerfile](https://github.com/microsoft/playwright/blob/v1.63.0/utils/docker/Dockerfile.noble) bakes browser dependencies and all browsers into Ubuntu 24.04, with `/ms-playwright` resolution. The repository still installs Node 24.22.0, pnpm 12.14.0 and frozen workspace dependencies. The short startup probe requires Playwright 1.63.0, Chromium/headless-shell revision 1243, executable resolution under that image path and a real Chromium 153.0.8010.12 launch. Browser installation is removed. Bash is explicit; `--init --ipc=host` follows [Playwright guidance](https://playwright.dev/docs/docker). The default root user permits the existing global pnpm installation; these checks load local application/test fixtures. No privileged capabilities are added. The image does not promise Python, so the official SHA-pinned setup-python action supplies 3.12.12 for the unchanged offline grading owner.

All existing phases, full Storybook runtime viewport/theme checks and explicit overrides, browser isolation, axe rules, production journeys, offline safeguards, artifact binding and check names remain. Local Figtree/Anton assets stay the same; full browser checks must qualify differences in fallback fonts and environment. Deployment remains a separate checkout-free host job with credentials scoped only to its existing deploy step.

The comparison baseline is BLE-249 commit `49c5172ef21ca1cfd7ba32543c5dd9533613d0e3` / tree-equivalent main `1e7c9c1dbc58e893c60387a6640cf15e905b2836`, run 44472922984: Web validation 554s, preview deployment 37s (591s summed jobs; 11 per-job rounded minutes; workflow feedback 613s including queue gaps). The candidate starts from `1e7c9c1`, with the same UI, package, data and 67 root safeguards. Record exact full source SHAs, attempts, image initialization/setup, suite counts, job timestamps and workflow creation-to-completion before drawing conclusions. If another merge changes the test inventory, identify that difference instead of calling it equivalent work. Canceled/stalled runs are not successful denominators; rounded runner minutes are not an invoice. Hosted candidate results and independent review are required before adoption.

### Hosted results and adoption decision

The initial candidate run 44484837937, attempt 1 at `028c538c46b13e63cce12765707aa5306234b863`, passed both configured checks. It exercised the same application/package/data and 67 root safeguards as the completed baseline above; only validation infrastructure and the explicit Python patch changed. The probe reported Python 3.12.12, Playwright 1.63.0, Chromium 153.0.8010.12 and `/ms-playwright/chromium-1243/chrome-linux64/chrome`. Required package manifests independently asserted Chromium and headless-shell revision 1243. Full validation passed 47 unit checks, 16 production journeys, all 252 Storybook checks (48 active files, the same 36 excluded experiment files), 13 Python checks and 67 root safeguards. Existing runtime viewport/theme assertions and explicit story overrides remained active.

| Initial matching-workload comparison | Host baseline 44472922984 | Container candidate 44484837937 |
| --- | ---: | ---: |
| Validation job, including container initialization | 554s | 302s |
| Preview deployment | 37s | 39s |
| Summed jobs | 591s | 341s |
| Sum of per-job rounded minutes | 11 | 7 |
| Workflow creation to completion | 613s | 350s |

Candidate setup included image pull/extraction/initialization 48s, Node 7s, Python 12s, pnpm 2s, frozen workspace install 9s and browser probe 1s. Typecheck took 23s, build/unit 7s, production browser phase 43s and Storybook 129s. Exact job/step timestamps and the full log are retained outside the worktree under ignored main `.local/ci/ble247/`. This one observed pair includes runner/network variance and explicitly pinned Python 3.12.12 instead of the runner-provided patch; it is not a guaranteed speedup or an invoice saving.

An additional healthy host control matters: BLE-252 PR165's second attempt at the unchanged `9690d4e` source completed validation in 247s and preview in 38s. It included ten additional exporter safeguards (77 root checks), so it is not the initial 67-check matched workload. Nevertheless, the container's initial 302s validation was slower than this healthy host retry. Attempt 1 of that host run stalled on apt package fetches for about 18m50s before cancellation; that canceled attempt remains reliability evidence, not a successful timing denominator. Neither the stalled run nor the slower earlier host baseline establishes uniform container savings.

The decision is to use the pinned official image for its reviewed browser environment and removal of the confirmed per-run apt mirror failure path, accepting an approximately 912 MiB compressed image pull and explicit Python setup. MCR remains a network dependency; image initialization can fail or vary. The refreshed candidate includes merged exporter PR165 (`9261d64b60facd419929165f30234d769ce95d40`) and must pass the complete current 77-root-check workload before merge. Final exact-head CI evidence and independent review are recorded in BLE-247's linked PR; no additional benchmark dispatch is required. All configured checks and test owners remain required.

When updating Playwright, change the workspace package/lock, official matching image version and verified immutable digest, and startup probe package/browser/revision expectations together. Recheck the [official tagged Dockerfile](https://github.com/microsoft/playwright/blob/v1.63.0/utils/docker/Dockerfile.noble), [browser inventory](https://github.com/microsoft/playwright/blob/v1.63.0/packages/playwright-core/browsers.json), [anonymous registry index](https://mcr.microsoft.com/v2/playwright/manifests/v1.63.0-noble) and platform manifest, then qualify actual executable resolution/launch and the complete runtime viewport/theme/accessibility contract. Do not copy a newer documentation example image independently of the package or weaken assertions to accommodate an environment change.


## Validation lanes (BLE-331)

This supersedes decision 1 (one serial `Web validation` job) and the deferral in decision 3. `web-deploy.yml` now runs:

| Job | Runner | Runs | Contents |
| --- | --- | --- | --- |
| `Select validation lanes` | `ubuntu-24.04` | Always | Trusted-base venue admission before candidate code, offline policy tests, then `scripts/ci/select-lanes.mjs` |
| `Browser checks` | Playwright container (unchanged image and probe) | `browser` | Web typecheck, build + verify HTML + web unit, 17 production journeys, full Storybook matrix (4 projects, axe), packaging test, static artifact |
| `Node checks` | `ubuntu-24.04` | `node` | Collector and events typecheck (new), checkpoint recovery tests, collector build, events retention test, collector Vitest, publication/collection/registry safeguards, selector tests |
| `Tooling checks` | `ubuntu-24.04` + Python 3.12.12 | `tooling` | Skill-eval grading, Evalite harness compatibility |
| `Web validation` | `ubuntu-24.04` | Always | Stable check: fails if selection failed, a selected lane did not succeed, or an unselected lane ran |
| `Vercel deployment` | unchanged | Browser artifact exists | Checkout-free; needs `changes`, `browser` and `node` (success, or skipped because unselected). **Never `tooling`**, so an eval failure no longer blocks a deploy |

**Selection.** `push`, `workflow_dispatch` and any non-PR event run every lane, so main always runs every lane and the date-dependent build stays fresh. On a PR, the selector takes `git diff --no-renames base...head` (both sides of a move) plus `nx show projects --affected`. `scripts/` (`root-scripts`) and `evals/` are Nx projects; their implicit dependencies send collector and events changes to `node` and `tooling`. Path rules cover files outside projects and cross-project reads: the web build reads `scripts/static-programme.mjs` and `prepare-vercel-output`, collector tests read `agent-research/`, and the grading reads `.agents/skills/` and `docs/event-collector/`. `.github/**`, root config, `tests/`, `packages/events/**`, the selector itself, any unclassified path, any unmapped Nx project, an empty diff and any selector error run every lane. Other docs and root Markdown run none. There is no workflow-level `paths` filter, so every check always reports.

**Shadow comparison.** Replaying the selector over all 214 PR runs from 15 to 28 November, using today's graph: 58 all lanes, 98 node + tooling, 35 browser, 12 tooling, 2 node, 2 browser + node, 3 none. These counts cover the 210 heads resolvable locally; of the 4 force-pushed heads checked through the compare API, 2 changed workflows (all lanes) and 2 were collector-only (node + tooling). All 8 historical PR failures fall in a lane the selector selects, or in the always-run policy step. A latent browser failure unrelated to a collector-only PR is now caught on the next browser PR or on main, which always runs every lane.

**Nx inputs.** The collector `test` target declares the `agent-research` fixture directories it reads. CI still runs without the Nx cache; web build and browser targets stay uncached because the build is date-dependent.

Hosted measurements for a full, collector-only, web-only and docs-only change are recorded in the BLE-331 PR.


## Identical-tree reuse on main (BLE-357)

85% of main pushes in the 15–28 November audit had exactly the same Git tree as a PR head that had already passed. On a `push` to main, `scripts/ci/select-lanes.mjs` now looks up `web-deploy.yml` `pull_request` runs through the API (the `changes` job has `actions: read`). It reuses a lane only when all of these hold:

- the run is completed and successful, from this repository, and finished within the last 24 hours;
- its `head_commit.tree_id` equals the pushed commit's tree. An identical tree means identical source, workflow and selector;
- the run's latest attempt has exactly one successful `Web validation` job, and **the reused lane's own job succeeded** in that run. A lane the PR skipped, or one that predates the lanes, is never reused.

Reusable results are `Node checks`, `Tooling checks` and the tree-only browser steps: web typecheck and the Storybook matrix. The browser lane always runs fresh on main, with the date-dependent build, HTML verification, unit checks, production journeys, packaging and the artifact the deploy consumes. Anything else, including a missing match, an API error, a different tree, a dispatch or a stale run, runs every lane. No cache, artifact or PR output is consumed. The deploy job is unchanged.

Collector tests run against fixed synthetic clocks, so they are treated as tree-only within the 24-hour window. Rules are tested in `scripts/ci/select-lanes.test.mjs`. Hosted results are recorded in the BLE-357 PR.

## Collector Vitest workers (BLE-359)

**Rejected: keep Vitest's default worker count in the node lane.** Vitest 5 defaults to `availableParallelism() - 1` workers in run mode, so the 2-vCPU `ubuntu-24.04` runner runs the collector suite with one worker. Two workers looked promising locally but were not faster on the hosted runner and broke tests through CPU contention.

| Environment | Workers | Collector Vitest wall | Result |
| --- | --- | --- | --- |
| Hosted `ubuntu-24.04`, run 46197834223 (before) | 1 (default) | 222 s | 1,798 pass |
| **Hosted `ubuntu-24.04`, run 46200065135** | **2** | **230 s** | **5 timeouts** (5 s default) in astra, cassiopeia, pfefferberg ×2, schokoladen |
| Orb, 4 cores | 1 | 205 s | 1,798 pass |
| Orb, 4 cores | 2 | 106 s | 1,798 pass |
| Orb, 4 cores | 4 | 66 s | 1 timeout (schokoladen) |
| Orb pinned to 2 cores (`taskset -c 0,1`) | 2 | 127 s, 127 s | 1,798 pass |

Lessons:

- A local `taskset` core pin does not reproduce the hosted 2-vCPU runner. The hosted suite gained nothing from a second worker, which suggests that its two vCPUs do not give independent throughput for this workload. Only hosted runs qualify a parallelism change.
- The timed-out tests are V2 registry-migration refusal checks that spawn real collector work. They pass serially, so the failures come from contention and not from the logic. Raising timeouts to make parallel runs pass would weaken them and is out of scope.
- A real saving here needs less work rather than more workers: cheaper fixtures or setup in the slowest files (see the per-file table in the CI audit), or a larger runner, which is a paid change and needs separate authorization.

## Main push selection and replay trigger isolation — BLE-414

This supersedes the all-lanes/fresh Browser default for main pushes under BLE-331 and BLE-357. A normal push uses `before...head`, the existing path rules and the Nx graph. An absent, zero, non-ancestor or unresolvable comparison selects all lanes instead of claiming affected-only coverage. This selection fallback does not bypass trusted admission or scanning: an event without a provable previous revision cannot deploy on that basis. Identical-tree PR reuse still applies to selected checks after a valid comparison. Trusted admission still forces the Node lane when it returns replays.

Ordinary docs that no lane consumes run only `Select validation lanes`: trusted admission, Gitleaks and formatting still run, but there is no release. Skill and venue docs with test consumers retain Tooling. Web-only paths select Browser and deploy; collector-only paths select Node and Tooling, without a web deploy. Unknown paths and workflow edits still select all lanes. Manual and collector/publication dispatches run all lanes, regardless of paths. The existing six-hour production release watch remains watch-only: it never ran the validation lanes or deployed. It now measures age from the oldest outstanding first-parent commit whose paths need Browser rather than treating skipped deployments as stale.

The native `Web checks and deployment` workflow still owns PR validation, previews and exact-head replay evidence. `Main and dispatched web checks` calls those same jobs for pushes and dispatches without triggering `Venue model boundary`. Native policy, the replay reporter's in-progress/completed deliveries, and the exact head/base/attempt proof are unchanged for PRs. There is no new CI service, cache, runner or test omission inside a selected lane.

### Hosted timing samples

Times are from hosted attempt-1 job metadata. Feedback is workflow creation to completion; for a PR the two phases are shown separately to exclude human merge time. Runner seconds sum started jobs; rounded minutes round **each** job up before adding. GitHub timing returned zero billable milliseconds even for active jobs in the docs baseline, so these are estimates of allowance usage, not invoice data. A skipped workflow counts as a run, with no runner minutes. Except for the docs proof recorded below, the after column reuses measured hosted timings for the retained jobs rather than triggering production work purely to benchmark it. These are single samples, not control of runner/network variation.

| Change type | Feedback, before → after | Runner seconds, before → after | Rounded runner minutes, before → after | Workflow runs, before → after |
| --- | ---: | ---: | ---: | ---: |
| Docs-only main push | 475s → ~43s | 835s → ~40s | 18 → ~1 | 7 → 1 |
| Web-only main push (public snapshot files only) | 382s → ~382s | 698s → ~374s | 16 → ~9 | 6 → 1 |
| Collector PR #330, final head + merge push | 444s + 337s → ~444s + 40s | 856s → ~564s | 25 → ~17 | 13 → 7 |
| Sunday collection + its data-PR preview dispatch | 1,064s → ~1,064s | 1,426s → ~1,426s | 30 → ~30 (14 collection + 16 preview) | 2 → 2 in this historical sample |

PR #330's final native check and policy check triggered one run each. Four replay reporter runs 46377074907, 46377160643, 46377917449 and 46377926080 logged the same exact PR head/attempt. They used 46s and four rounded minutes. The merge push's six skipped reporter runs used no minutes and no longer start. The Sunday sample is older than the current downstream trigger setup; non-PR dispatches also avoid that trigger. No collection or publication was dispatched for the timing study.

### Post-merge verification

PR #341 passed native validation, venue policy and the exact-head replay status before merging. Its verification section records the real hosted run and measured timings for the docs-only push that adds this note. That push changes only this file, so it should run trusted admission, Gitleaks and formatting in `Select validation lanes`, without starting a validation lane, deploying or creating a replay reporter run.

## Release-only reuse and publication dispatch — BLE-431

A main push still selects by path. A matching successful native PR attempt can now satisfy the whole Browser lane as well as Node and Tooling, but only for jobs it actually passed. Different trees, unavailable evidence, or selected jobs skipped by the PR still run the applicable checks; trusted admission can independently force Node replays. Docs-only pushes still run selection only.

Production packages and verifies the current publication pair in a separate release lane, even when Browser validation is reused. Nothing is taken from a PR run except check results. The deploy job still checks artifact source and checksums and refuses a superseded main SHA. Ordinary dispatch runs full validation. The collector requests `data-only=true` after publication or rollback, which runs release-only dispatch on main. No new CI service, paid runner, or cache is involved.

## Release carry-forward on main — BLE-680

Before a main push skips Browser and release, selection compares the observed public release with the push base. If that release is on first-parent main history and the intervening changes need Browser, the push adds the outstanding validation lanes and packages a fresh release for its own SHA. The pushed range still controls admission and secret scanning. If the site is unavailable, the live SHA is untrusted, or only non-web changes are outstanding, the normal push selection stands. The stale-SHA upload guard and the watch-only schedule are unchanged.
