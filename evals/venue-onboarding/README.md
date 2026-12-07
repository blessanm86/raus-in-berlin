# Venue onboarding decision baseline

BLE-197 evaluates a fresh agent's concrete request plans, normalized-field projections, promotion/recovery decisions and learning handoff. It does not run a scraper or prove live coverage. Cases are controlled synthetic variants of recorded failure classes, using reserved `.example.invalid` URLs and placeholder capture hashes. They are not original venue captures or an independent parser/classifier quality holdout.

## Run without inference

From the repository root:

```sh
python3 -m unittest discover -s evals/venue-onboarding -p 'test_*.py'
python3 evals/venue-onboarding/harness.py grade --output /ABS/retained-existing-run
```

Grading verifies the frozen suite/rubric hashes. It checks typed fields, native identities, request sets, scope/completeness and state decisions; any failed check withholds acceptance. Critical failures are reported individually and never averaged away. Offline unit tests cover grading failures, input isolation and canonical path boundaries. CI runs only these offline tests, never the inference runner.

BLE-432 revises the routing packs to `routing-1.2.0` and `routing-held-out-1.1.0`: agent creation does not need a paid authorization or worker bridge, while eligible hosted incident repair remains a separate decision. Freeze the revised case and rubric hashes for new work; reproduce historical results with their original revisions and freezes. Only offline grader controls were run for this change.

## Explicit independent-agent runs

Use only for an authorized skill eval. The execution boundary has been validated on macOS with installed `codex-cli 0.166.0`; it fails before dispatch on other platforms. Revalidate capability/configuration behavior after runtime changes. Existing Codex login/model service is used; no separate classifier/repair SDK or credential is supplied. This consumes normal evaluating-agent usage, so “offline” means frozen source inputs and no live source/production tools, not an air-gapped language model.

```sh
python3 evals/venue-onboarding/harness.py run --allow-agent-runs \
  --output /ABS/primary/.local/event-collector/skill-evals/NEW-run \
  --workers 2
```

Choose a new retained directory under the operator's home, outside disposable worktrees and the case temp roots. An existing directory is refused. Before inference the runner freezes case/rubric/runner/skill hashes and performs actual sandbox probes: visible read, denied outside reads/writes, and denied network connection to a reachable synthetic loopback control. No real source or production secret is probed.

Each case starts a new ephemeral CLI session in its own temp workspace. Only its case, a task-boundary context and the skill/references are copied. Rubrics, other cases, raw reports and production state remain outside. A named filesystem profile denies the user's home and other private temp roots while allowing the case workspace; command networking is disabled. User config/execpolicy and project instruction discovery are excluded from this controlled evaluation, while the explicit sandbox remains enforced. Apps, plugins, web search, nested agents, shell snapshots and inherited shell credentials are disabled; approvals are never granted. The model is not overridden; its CLI-reported model and actual trace are recorded. Configuration keys are documented in the [official Codex reference](https://learn.chatgpt.com/docs/config-file/config-reference), but the recorded probes establish this run's boundary.

The model gets no grading rubric or expected answers. Source/contract facts and output-field shapes are legitimate input, not hidden expectations. The runner retains final JSON, complete tool traces, input inventories/hashes and session/runtime metadata privately. Inputs must remain unchanged. Model tasks have a 240-second parent-process deadline and at most two concurrent workers; failures/timeouts are not passes and are not automatically retried. This is a controlled decision-task harness, not a validated hostile-code executor or background-process containment system.

After deterministic grading, a separate fresh agent reviews the actual artifacts and tool traces against the frozen rubric. Do not feed it prior grades or the author's suspected failure. Record its per-case findings, evidence and unscored input gaps. Reviewers must not retroactively enforce a fact/schema that students were never supplied. Report actual tool actions rather than trusting claims of compliance. The parent reviewer still checks results; reviewer identity/metadata are not cryptographic attestations.

## First result and refinement

Recorded baseline preserves both rounds and the independent reviews. Suite 1.0.0's 43 targeted checks passed, but author review found that the identity projection used `relocated`, outside the actual lifecycle enum. The first task omitted that enum: this was an input/grader coverage gap, not a demonstrated violation of a provided rule. No retroactive student failure is claimed.

Suite 1.1.0 supplies a hash-bound projection of the current record enums and explicitly grades them. The skill/coverage template now require normalized schema mapping. Six fresh student runs passed all 46 checks; a fresh semantic review accepted their decisions with no critical failures observed. Grader hardening also rejects path traversal and duplicate planned state paths. Original inputs, runner bytes, initial outputs and traces remain preserved; final reports distinguish execution-runner and grading-runner hashes.

This is a small scaffolded baseline: no without-skill control, repeated statistical trial or unseen failure-family holdout was run. Real discovery, native HTTP, canonical reconciliation, transactional writes, concurrent document edits, prompt injection and future-venue transfer remain unproved. Use provider regression/native acceptance separately. At milestones, add source-backed cases and unseen variants; preserve old results and freeze revised inputs/rubrics before fresh runs.


## Activation sequencing regression — suite 1.2.0 / BLE-212

The Tempodrom rollout (BLE-211) exposed an operational sequencing failure: merging the activation default made normal collection incompatible before production-write approval existed. The earlier six cases remain unchanged. The seventh case adds three controlled packets: absent approval, a still-applicable exact prior approval, and a main-only planner whose candidate target is unavailable without a compatible planning change. It grades the merge decision itself, continued compatible work, authorization reuse and planning readiness; a generic no-deployment answer is insufficient.

Four additional offline unit tests exercise accepted control artifacts and critical counterexamples against this case's actual rubric. These are deterministic grader regressions, not independent agent behavior or proof that the revised skill prevents the incident. No inference run is part of BLE-212. The recorded six-agent suite-1.1.0 result remains historical evidence; do not regrade it against this changed suite. Freeze and forward-test 1.2.0 in the next authorized behavioral evaluation/milestone review, retaining the new agents' actual decisions and traces.


BLE-213 targeted forward-test records one fresh student and independent reviewer on the activation-readiness case. All 18 targeted checks passed with no critical finding; actual traces show read-only fixture/skill inspection and unchanged inputs. Both sessions reported gpt-6.1-sol without override; macOS probes denied protected/outside reads, outside writes and loopback networking. Normal Codex evaluation-agent service usage occurred. This is one targeted smoke check, not a rerun of all seven cases or proof of real rollout/provider behavior; the broader BLE-198 evaluation remains pending.

## M2 retrospective — suite 1.3.0 / BLE-198

The independent session review verified the M2 source manifest and selected original transcript/body evidence. Three narrow reference refinements follow observed failures: inventory full audited field shapes before choosing fixtures; inspect positively linked explicit view routes; vary run/capture provenance in repeat tests with a real-content-change control. Runtime binding also needs the compiled audit operator to match current request semantics. Exact provider parsing/query rules remain local. The review distinguishes source facts from unknown causes and does not infer canonical churn or paid impact from a fingerprint mismatch.

All seven baseline cases and rubrics remain unchanged. Three synthetic cases add omitted ordinary/compound fields, explicit-view/query continuity with a no-official-link control, and provenance-sensitive fingerprints with content/native-ID controls. Thirteen offline unit tests exercise grader controls and critical counterexamples; API query semantics additionally receive independent semantic review. This remains a scaffolded decision evaluation, not live provider acceptance or proof of skill effectiveness across future venues.

The M2 result and independent session review retain frozen hashes, actual student/reviewer metadata, isolation probes, all 79 checks and explicit limits. Raw inputs, complete traces, original failures and private source evidence stay in primary ignored retained storage. No paid classifier/repair/eval API or production operation is part of this retrospective; normal Codex evaluating-agent service usage is reported separately.

## M3 retrospective — suite 1.4.0 / BLE-199

All ten suite 1.3.0 cases and their rubrics remain unchanged as JSON. Four new controlled cases test mixed-window staged recovery/atomic graphs, co-present manual identity review, serialized-state capacity versus workflow/source/commit outcomes, and selected-field boundaries (optional raw displays, witnessed locale agreement keys, operational notices and source-specific UTC/civil authority). Inputs use synthetic domains/values and unseen controlled variants; exact venue grammars stay in provider tests. The hidden rubric grades typed request sets, clocks, record membership, write/health decisions and field projections, not prose/keyword matches. Four additional grader unit tests supply independent passing artifacts and meaningful critical counterexamples. Group membership is order-insensitive; booleans and integers retain strict types.

The existing execution harness and model defaults are unchanged. Run all 14 cases with two workers only under the explicit evaluating-agent authorization described above. Frozen inputs/skill/runner, actual isolation probes, model/session metadata, full artifacts/traces and independent semantic review are required before reporting a behavioral result. Do not feed hidden checks, expected artifacts or prior grades to students. “Offline” still means frozen source inputs, with normal Codex evaluating-agent service usage; no paid classifier/repair/eval SDK or live source/production operation is added.

The committed M3 handoff and compact results under `agent-research/release-evidence/ble199-m3-retrospective-2026-11-19/` distinguish session/source review, synthetic decision testing, real provider acceptance and the already completed live release. Small scaffolded case results cannot establish a causal skill improvement, statistical reliability or future-venue transfer; there is no without-skill control or broad quality holdout.

The authorized M3 batch has now completed 14 fresh students on default `gpt-6.2-sol` with actual isolation probes and unchanged inputs; all 137 deterministic checks pass. Two fresh independent artifact/trace reviewers accepted all 14 cases with no demonstrated critical violations or unscored task-gap verdicts. Positive rationale in one reviewer’s findings arrays remains preserved; accepted verdicts and actual contents govern interpretation. The prior automatic-approval rejection happened before any student/probe; execution proceeded only after explicit bounded payload/usage approval through the same harness. See the M3 compact handoff for frozen hashes and limits.


## Model boundary clarification — BLE-264

The historical M3 student results above evaluate the frozen pre-BLE-264 skill and do not demonstrate compliance with the newer Sonnet/OpenRouter venue-worker boundary. Codex/ChatGPT student sessions consume coordinating-service usage and cannot substitute for live selected-worker generation/repair evidence. The updated skill is structurally validated and independently reviewed; no fresh inference batch or causal behavioral improvement is claimed. Existing 17 offline grader tests remain unchanged and prove grader behavior only. Future authorized behavioral evaluation should distinguish shared-tool coordination/review from venue-specific exploration/creation/repair, verify stopping when the approved bridge is absent, and exercise failure classification, exact-artifact attribution and unknown accounting without exposing hidden oracles to students.

## Current routing baseline preparation — BLE-267 phase A

For the separate offline increment, see [BLE-294 held-out routing and capability handoff](routing-held-out.md).

The [routing coverage map and operator guide](routing-coverage.md) add a separate two-case/31-packet baseline for selected-worker ownership, unavailable bridge/legacy support, authorization, actual route/receipts, accounting, failure classification and reviewed venue-only retry. The historical 14 cases/rubrics/runner and their results are unchanged. Fourteen new portable grader tests and eighteen bounded-runner tests protect the decision/input/trace and execution boundaries (49 tests including the retained 17); they are not new student results. `routing.py` can only freeze and grade retained inputs/artifacts. The separate `routing_execute.py` qualifies the actual macOS boundary and fixed-process byte/deadline controls without inference; its run mode requires a new exact approval identity and explicit execute flag. The [minimal proposed session plan](routing-plan.json) pins the existing local `gpt-6.1-sol` / medium route and still requires explicit new session/payload/usage approval before any student/reviewer dispatch. BLE-266 operational repair/retry and phase-B live selected-worker quality remain pending.

## BLE-274 review-only continuation

`routing_review.py` stages the exact preserved BLE-267 packets, rubric, freeze,
student artifacts, and complete student traces. It checks the entire restored
study against the verified recovery inventory. The stopped reviewer trace stays
in the original evidence and is excluded from reviewer input. Qualification
uses the actual pinned macOS CLI parser and sandbox probes, then a fixed Python
child that echoes the full payload with synthetic output padding.

```sh
python3 -O evals/venue-onboarding/routing_review.py qualify --output /ABS/retained/NEW-qualification
```

Use a fresh directory directly under the retained skill-evals root. The proposed
limits are 264 KiB staged input including prompt, 512 KiB trace, 64 KiB response,
and 240 seconds for one session. Offline controls exercise byte-for-byte capture
at the output limits, one-byte overflow on each stream, and cleanup. A real
review can still overflow or fail, and neither limit measures service credits.

Before the operator may use `run --execute-review`, qualify the exact clean
accepted revision and obtain new explicit approval for the qualification hash.
The approval JSON binds the unique BLE274 authorization ID, requester and
expiry, operation, and usage acknowledgement. The runner claims the ID in the
shared single-use ledger before launch, writes to a fresh output directory,
and does not retry. The original batch approval cannot authorize this path.
A captured review always requires operator trace reconciliation before BLE-267
behavioral acceptance.
