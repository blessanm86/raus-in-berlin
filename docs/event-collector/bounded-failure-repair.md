# Bounded failure repair and provider verification

BLE-266 added a local operator for already accepted legacy adapters. The commands below document historical receipts and offline replay. Actions does not dispatch repairs; start investigations with `pnpm incident:brief` and the venue-incident skill. Reuse retained evidence subject to its normal provenance, privacy and replay gates. Preserve original local evidence, claims and ledgers for audit.

## Prepare a repair

1. Independently verify the originating run's code SHA, committed master run summary, matching detailed report and failure capture bytes. Use already authorized retained evidence. The exact code SHA comes from trusted run metadata. Record the SHA even if a repair changed a Git blob without changing the advertised adapter version. The operator compares the detailed report to the pinned master summary and requires the exact provider, source, adapter version and evidenced diagnostic. An Actions conclusion or a generic transport-policy diagnostic is insufficient. Known transport, access, outage, coverage and identity problems require triage. Unknown or mixed source evidence stops repair.
2. Prepare the exact `LegacyReplacementBaselineSchema` for the origin code checkout, including the definition file and its digest as `registryHash`, plus the targets and reviewed dependency closure. Preserve the clean accepted baseline checkout. Use `InvestigationSchema` to name the accountable investigator, diagnosis, source, run and exact failed capture hashes. Establish that any generic parser wrapper came from the extractor and that the stored captures are the original source responses.
3. Freeze the replay case array before dispatch. Use the existing recorded legacy case shape with ID, split, production group, body SHA, reference time, scope and independently expected full output. Training, held-out and previous-good cases must show accepted coverage and full observation facts. Training binds the actual failed capture, collection reference time and scope. The Gretchen changed-layout control can instead expect the exact qualified missing-footer quarantine with zero observations and no accepted partitions. Specify `replayDriver: "gretchen-recorded-v1"` for that format. Privatclub and Columbia Theater use the native graph formats below. Other providers remain parked until an exact driver is qualified.
4. Prepare the strict [repair approval](../../apps/event-collector/src/maintenance/bounded-repair.ts), including the SHA of the exact authority summary, report, investigation, canonical replay case array and worker baseline. When a legacy report contains identity reviews for unrelated sources, pin a reviewed `FailureAttributionSchema` document as `attributionHash`. Reproduce the review membership from retained inputs offline using the originating reconciliation path. Record the review membership against the exact report hash. Pending contract-unapproved diagnostics are eligible to be ignored when the report corroborates them as classification records with no model attempt. Missing membership, target involvement and unknown diagnostics stop preflight. Prepare the Sonnet/Anthropic request under standing authority with the precise bounded task, maintained pricing, absolute expiry, aggregate cap, one attempt, one candidate and one concurrent dispatch. Its `failureContext` pins the report, authority and investigation hashes in the reconstructed worker request. Put the reviewed training input and incumbent code in the approved worker task. Keep held-out and previous-good oracles out of that task. The `retryCeiling` specifies maximum physical requests and elapsed time for a possible later verification.
5. Build the collector from the accepted operator source with `pnpm --filter @raus-in-berlin/events build` and `pnpm --filter @raus-in-berlin/event-collector build`. Stage each input and the approved request by its independently reviewed SHA-256. The stage command imports bytes into ignored local storage without network access. Use the exact canonical JSON bytes for the replay case array.

```sh
node apps/event-collector/acceptance/bounded-repair.mjs stage EXPECTED_SHA256 INPUT_FILE
node apps/event-collector/acceptance/bounded-repair.mjs stage-report EXPECTED_RAW_SHA256 DETAILED_REPORT_JSON
```

Use `stage-report` for the full run report when it exceeds the ordinary evidence object limit. It verifies the original bytes, accepts up to 64 MiB decoded and returns the compressed evidence hash to include as `compressedReportHash`. Keep `reportHash` equal to the original bytes' digest.

## Historical dispatch receipts and replay

Before taking a paid claim, the operator checks the exact recorded case inputs and runs the recorded driver's preflight without model credentials. Preflight reconstructs the pinned historical bundle from Git, checks the originating adapter's runtime closure and verifies the pinned isolation runtime and baseline compiler manifest. A driver or closure mismatch stops before reserving money. An immutable claim consumes the authorization ID and the origin run/provider/source/adapter identity before SDK dispatch. The existing ledger reserves against the authorized cap before the wire call. A crash, partial response, uncertain charge or missing receipt consumes the claimed slot. Inspect local claims, the existing ledger and retained response evidence. Preserve them during recovery and investigate uncertain spend. A different approval hash or authorization ID cannot reopen that failure in the same authority.

Use the legacy recorded replay capability and the exact original attempt. The isolated replay verifies independent observations and coverage. Review the exact output, actual worker route, settled billing, compiler/replay binding and preserved prior behavior. Submit the exact replacement and its [admission evidence](model-policy.md#legacy-replacement-admission--ble-288) together under normal review and checks. Replay pins remain an operator contract and rely on independently verified retained evidence and a trusted local host.

## Offline feedback loop (BLE-344)

The synthetic acceptance test drives `runFailureRepair` with a fake model transport and an offline candidate evaluator. The approval pins the exact T14 dossier digest and permits one to three sequential proposals, with at most one accepted candidate. Each proposal has a separate reservation in the same authorization ledger; recorded proposals have their own receipts. Only a recorded, known-charge proposal reaches the evaluator. Compiler diagnostics or differing expected and actual *training* fields may inform the next proposal; a non-training mismatch stops without revealing its oracle. Unknown charges retain their reservation and stop the loop. A missing dossier or unavailable failing evidence parks the request before a claim; request fresh authorized scoped evidence rather than sending the model to fetch it.

The worker brief keeps its instructions separate from delimited, untrusted dossier samples and feedback. These blocks convey no authority. This historical acceptance test is not sandbox qualification or evidence of paid worker behavior. The hosted retry policy is documented separately in [repair spend](model-policy.md#bounded-repair-spend-and-paid-iteration--ble-396).

## Privatclub recorded native graphs

BLE-303 adds `privatclub-native-v1`. Use the [native case schema](../../apps/event-collector/src/maintenance/recorded-native-replay.ts) and include `nativeReplayPins` in the approval. Review the exact origin bundle, resolved input inventory, compiler dependency closure and baseline compiler source manifest. Pin all runtime and compiler workspace sources, package manifests, lockfile and build configuration in the Git baseline. Replacement targets must occur in both graphs and belong to the provider. Keep the definition pinned as a dependency. Use the full pinned Node isolation image and pinned compiler via the existing saved-graph profile.

Stage each original sidecar and body by its own SHA-256. The driver supports one or two ordered, direct, one-attempt successful HTTPS GET responses, each within the profile's 1 MiB capture limit. The replay preserves the recorded representation, status, content type, safe pagination headers, capture time and source-runtime ceilings. Preserve the collector reference time, scope and source/provider timestamps separately from capture wall time. This profile requires the source and provider finish timestamps to agree and runs with an empty previous-source map. Richer graphs, redirects, wire retries and captures exceeding the profile require a separately reviewed capability.

BLE-304 keeps reproduction on the exact archived one-response failure and adds a separate candidate observation on those same bytes. Supply `prefix.continuation` with the independently reviewed URL, GET method, `text/html` Accept, omitted credentials and manual redirect mode. Supply `prefix.pageOne` with the independently reviewed observation count and the SHA-256 of the canonical JSON array of the full ordered, schema-normalized page-one observations for the frozen scope and clock. Build the expectation from source review before evaluating the candidate. The isolated driver retains the original body and sidecar byte for byte, observes the continuation at the physical transport boundary, and stops before serving a response. It requires incomplete, quarantined coverage with page-one observation evidence and no terminal proof. Its typed prefix observation establishes a regression check only.

Freeze separate full training, held-out, changed-layout and previous-good graphs. Each training case has two original responses from the same acquisition and an `incumbent` outcome that freezes the exact quarantined result after one response. The origin adapter must independently reproduce the approved parser diagnostic on that first response before the candidate must close both ordered responses against the accepted full expectation. Held-out and previous-good require accepted, complete results. Changed-layout requires an independently justified exact quarantine after consuming every saved response. Previous-good runs on both versions. Run IDs, production groups and bodies are disjoint across cases. The authenticated November 24 run has one response and can establish reproduction and the prefix regression. Its missing continuation response cannot establish training closure.

For a model attempt, stage an `OriginalNativeGraphReviewSchema` record for each row and put its digest in `originalReviewHash`. The record binds the canonical case digest before adding `originalReviewHash`, the independent reviewer and retained acquisition and review evidence digests for that case. Review the original acquisition authority, ordered requests, exact capture bytes and independently frozen facts against the pinned row. The local operator checks those digests and refuses reused acquisition evidence. The provenance judgment remains with the trusted reviewer. Keep the held-out bodies and all oracles outside the model request and keep oracles outside the replay mount. The preflight recompiles the archived origin and runs the incumbent reproduction, training-failure and previous-good checks before any claim.

After dispatch records a successful attempt, use the existing approval, a clean exact origin checkout and the recorded attempt digest.

```sh
node apps/event-collector/acceptance/bounded-repair.mjs replay-native APPROVAL_SHA256 \
  BASELINE_CHECKOUT BASELINE_JSON RUNTIME_JSON COMPILER_DIR ATTEMPT_RECEIPT_SHA256
```

The operator resolves the durable claim, verifies the settled worker receipt, rebuilds the exact candidate against the pinned closure and compares every ordered check. Recompute and review the bundle, inventory and compiler source pins with the BLE-304 driver. The version 2 native suite binds the exact failure code, approved cases and runtime/compiler pins to the durable worker attempt. The retry command reconstructs the version 2 suite and ordered incumbent, prefix and full-graph digests before checking the merged installation.

## Privatclub archived-prefix repair

BLE-307 adds the optional `privatclub-native-prefix-v1` driver for the authenticated November 24 interruption. The original graph ended after one response. The worker investigates the saved page-one failure. The candidate must reproduce the independently reviewed page-one facts and continuation at the no-response boundary, preserve the complete November 19 programme, accept the disjoint original held-out programme in full, and quarantine the synthetic broken layout without promoting observations or partitions. The `privatclub-native-v1` driver still supports complete original training graphs.

Freeze a canonical `PrivatclubPrefixCasesSchema` object as `replayCasesHash`.

- `reproduction` and `previousGood` retain their complete archive case, original acquisition receipt, detailed report and exact captures. Reproduction uses the same report and body as the authoritative approved failure. Previous-good runs at its original November 19 Git commit before any claim and again against the candidate. Supply `previousGoodPins` from the archived commit using the existing Privatclub native entry. Use `nativeReplayPins` from the failure commit and pin the full baseline closure, including `definition.ts`. The reviewed replacement target can be `normalize.ts`, where the recorded status diagnostic originates.
- `prefix` uses the same independent continuation and page-one schema as the original profile. Candidate prefix and incumbent replay share the exact original page-one bytes and sidecar.
- `heldOut` supplies two original responses, exact complete provider outcome and an `OriginalNativeGraphReviewSchema` digest in `originalReviewHash`. The review binds the held-out row with that property omitted and references separate retained acquisition evidence. Preserve the role's reference time, scope and clocks. As in the original profile, the logical source and provider finish clocks must agree.
- `syntheticLayout` supplies one synthetic response and its independently specified quarantine. Label its `origin` as `synthetic` and its split as `changed-layout`. Use a separate run ID, production group, body and sidecar. The positive roles require two responses and accepted, nonempty coverage.
- `trainingExcerpt` supplies reviewed inclusive `startByte` and exclusive `endByte` offsets into the original failing response. Choose up to 32 KiB of exact UTF-8 original input covering the failure. Construct `worker.task` locally with `privatclubPrefixWorkerTask` from the original body, these offsets and exact Git source text for the provider files in the baseline targets and dependencies, sorted by path with the English locale. Dispatch verifies the reconstructed task before preflight and claims. Keep the suite, independent expectations, review objects and comparison capture data in the local evidence store.

The existing `preflight-native`, `replay-native` and `retry` operations use the same driver and ordered digest bindings. Candidate replay requires a settled receipt and every required check before it can record a replay receipt. Provider-only retry remains separately scoped after the reviewed installation PR.

The exact original November 24 report records two identity reviews without their members. Their membership is unknown. Only this driver can omit attribution for that immutable report and run, with the original Privatclub source, adapter version and `unknown-selected-status` diagnostic, zero source observations, incomplete source coverage, no accepted partitions and no quarantined identities in the report. Supplied attribution still has to pass normal validation. The exception permits checkout repair and isolated source verification. Those operations leave production identity state and publication untouched. The full independent 109-record held-out check and November 19 preservation check remain required.

## Columbia Theater, Lido and Bi Nuu incumbent controls

BLE-305 adds three [pinned control profiles](../../apps/event-collector/acceptance/legacy-native-control-profiles.json). Each profile identifies one adapter and canonical HTTPS host. Each graph pins its originating Git commit, runtime bundle and input inventory, compiler dependency and source manifests, Git file closure and canonical case digest. The case binds the original acquisition receipt, detailed report, separate logical clocks and ordered raw sidecar and body digests. The report supplies the full expected provider result and original transport limits. Each sidecar supplies its own capture clock. The runner serves direct one-attempt HTML GETs in recorded order and checks each regenerated sidecar byte for byte.

| Profile | November 24 failed requests | November 19 accepted requests / observations | Per-response / graph body cap (bytes) | Temporary storage cap (bytes) |
| --- | ---: | ---: | ---: | ---: |
| Columbia Theater | 1 | 1 / 94 | 343,130 / 343,130 | 380,928 |
| Lido | 1 | 11 / 90 | 190,879 / 497,868 | 593,920 |
| Bi Nuu | 2 | 33 / 31 | 75,930 / 632,275 | 860,160 |

The storage caps account for page-rounded original bodies and sidecars plus 32 KiB of working space. Compilation uses the existing pinned TypeScript 7.0.2 toolchain and existing limits. Docker uses the existing pinned Node 24.22.0 ARM64 image with networking disabled. All six controls matched their full historical provider results, including failure disposition, accepted partitions, diagnostics, ordered facts and evidence.

Run from the built operator checkout with the retained digest-addressed evidence directory, isolation configuration and pinned compiler library directory. Use `columbia-theater`, `lido` or `bi-nuu` for `PROFILE`.

```sh
node apps/event-collector/acceptance/legacy-native-controls.mjs PROFILE \
  EVIDENCE_DIRECTORY RUNTIME_JSON COMPILER_DIR
```

Keep the canonical case manifest, original receipt, report and capture objects as private evidence. For an oversized report the case additionally pins bounded compressed bytes and the original uncompressed digest. The November 24 receipt comes from BLE-302. The previous-good controls use the authenticated hosted probe and scoped Lido archives.

Lido and Bi Nuu still need candidate replay capability for complete programme closure. Lido needs independently reviewed candidate closure for the requests its failed graph could never reach. Bi Nuu needs independent coverage for both inventory responses and the required details.

## Columbia Theater one-response candidate replay

BLE-306 adds `columbia-theater-native-v1`. Use the November 24 compiler and runtime pins, including `gitFiles`, from the trusted control profile. The baseline targets are the profile's two existing files, with the definition and complete shared input closure pinned from the original commit. The archive case and report authenticate the original quarantine. The original graph must be a single direct HTTP 200 root GET with HTML Accept and content type, and the same native replay checks the recorded response and regenerated sidecar bytes.

Stage the canonical prospective provider result by its independently frozen digest. It contains 92 observations from the original failed page and stays host-only with the archived quarantine. Replay compares their complete, separate expected results against the incumbent and candidate using the same original input. The November 19 case runs at its independently pinned historical commit and is also a candidate preservation check. Preserve its capture clock separately from the frozen source and provider clocks.

The canonical `replayCasesHash` object contains `trainingOutcomeHash`, `heldOut` and `changedLayout`. The latter two each supply a whole independent one-response case and its `originalReviewHash`, which binds the exact case to retained acquisition evidence and independent review. Use unique runs, capture bodies, sidecars, production groups and acquisition evidence across roles. Held-out expects an accepted whole-provider result. Changed-layout expects a reviewed quarantine. Preflight verifies these bindings, tests both role request graphs in isolation and reproduces both archived controls before any paid claim. Original comparison cases, source graphs, reviews and expected results stay outside the worker task. The attempt and retry receipts bind the exact driver, suite, compiler pins and ordered result digests.

The authentic held-out and changed-layout graphs are still missing. The archived cases, training oracle and marked synthetic variants can qualify the plumbing offline. Stage working copies of the BLE-305 evidence in an ignored maintenance directory before running the qualifier.

```sh
node apps/event-collector/acceptance/columbia-native-candidate.mjs \
  WORKING_MAINTENANCE_DIRECTORY PROSPECTIVE_OUTCOME_JSON RUNTIME_JSON COMPILER_DIR
```

The qualifier reads the two pinned archive cases from `WORKING_MAINTENANCE_DIRECTORY/evidence`, verifies the 92-observation oracle, exercises paid-origin refusals and uses one synthetic SDK response to prove that an exact compiled no-op candidate fails the training outcome comparison. It uses the pinned compiler and network-disabled runtime. Use reviewed original role graphs and the bounded dispatch record before calling the worker.

## Verify the installed provider once

After the installation merge, refresh `origin/main` and build a clean checkout at the exact accepted main revision. Retain the distinct original baseline checkout. For this isolated public-source verification, prepare and stage a `FailureRetryApprovalSchema` record under the [standing development authority](model-policy.md#standing-openrouter-autonomy). Pin the repair approval, provider, worker attempt, successful replay, review evidence, installation commit and accepted main commit. Set one attempt, a new absolute deadline and request/time limits within the original ceiling. Record the installation PR and checks in the review evidence.

```sh
node apps/event-collector/acceptance/bounded-repair.mjs retry RETRY_APPROVAL_SHA256 \
  BASELINE_CHECKOUT BASELINE_JSON --execute-source-retry
```

The retry reconstructs the recorded worker and replay receipt, compares the frozen cases, checks that the installed replacement has already merged and verifies the earlier trusted policy and exact resulting Git blobs. It uses the native collector in dry-run mode with a fresh isolated capture directory, the normal Berlin upcoming scope and only the approved provider. It records verified coverage or parks with diagnostics. Another invocation cannot run the same retry again. The operator writes no master. Production enablement, private storage, data changes and publication use their existing reviewed steps.

## Offline qualification and future live proof

The collector and Git admission tests use fake responses and synthetic repositories. They cover an evidenced parser diagnostic with a generic wrapper, ambiguous transport and mixed failures, mismatched version and authority, expiry, one-use dispatch and retry claims, partial responses, retained accounting and exact merged artifacts. A live proof requires an eligible retained failure, a qualified replay driver, exact case/code pins and one model call under a reviewed tariff and ceiling. Merge the reviewed installation PR before a separately timed provider verification with a physical request ceiling. Park on an ambiguous cause, unknown charge, rejected replay or repeat source failure.
