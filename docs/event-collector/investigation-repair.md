# Investigate, generate and review a parser repair

For a GitHub provider incident, start with `pnpm incident:brief <issue>` (for example, `pnpm incident:brief 434` for Pfefferberg Theater). It shows the first source diagnostic, request evidence, previous accepted counts and the collector trace before you open Dash0.

Use an authenticated `gh` session. A historical dossier may contain only a sampled request; do not treat that sample as the exact failure or paste retained body text into an issue.

Collection never repairs itself. Start from the run ID, provider/source IDs, sanitized error code, detailed report and exact capture hashes. Preserve original evidence, previous accepted adapter and ledger. Reproduce from saved bytes offline before requesting more source traffic. A missing full report can block field-presence baselines; a reconstructed summary must not pretend to restore raw candidates.

Classify the cause before spending: transient network, access block, source outage, discovery coverage, classification, storage and unknown causes route away from parser generation. Only an investigated parser-layout/source-schema diagnosis can prepare that path. Neither telemetry prose nor an alert is authorization to run generated code or spend money.

## Replay routing without starting work

Run `pnpm incident:brief --routing <run-id> <attempt>` to report the decision supported by an exact main collector attempt's authenticated GitHub Actions artifact. It never uses a local report or an issue label as evidence of a defect. When the original artifact is absent or expired, any linked bot reports stay on `hold-unverified-origin`; an unbound or malformed artifact fails the check.

`routeAtRun` reports historical routing. A shared capture reference holds both rejections; when a capture is missing from the summary, request native evidence instead of inferring a shared response. A parser or layout lead with one successful referenced response can suggest isolated investigation. A capture reference does not establish that the bytes are retained, and a multi-request failure needs its exact graph. Later attempts always hold.

`current` separately reports a linked incident's state. The check follows a later bot acceptance on a closed incident only when the exact collector attempt's artifact confirms acceptance for that provider and venue. A closed issue alone does not prove recovery. Unavailable, ambiguous or truncated issue evidence stays unverified. The command always returns `repairAuthorized: false`; repeated reads make no claim, dispatch or write.

## Read the unattended recovery report

Open the **14-day collector recovery** job in the latest scheduled [Main and dispatched web checks](https://github.com/blessanm86/raus-in-berlin/actions/workflows/web-main.yml) run. Its summary links the weekly runs, queue and observed recoveries. Download `collector-recovery` for the same result as JSON, or run `pnpm incident:brief --recovery` from an authenticated checkout. The schedule only reads GitHub metadata and sanitized reports. It does not dispatch collection, write an issue, call a model or read private storage. The existing transient retry sweeps remain the only automatic retry path.

The queue projects one current row per provider and venue from retained first-attempt reports. The network lane describes the existing retry route, not a new retry claim. A parser candidate is an investigation lead with a current, unambiguous incident and a capture reference; the report has not read the private graph or verified a candidate parser. Missing evidence, access blocks, shared sources, stale observations and duplicate issues park the row. Open incidents without in-window observations are also parked. Independent candidate verification remains **not observed** until there is a trusted result to report. The queue is rebuilt on each run, so rerunning it cannot duplicate work.

History reports acceptance only after an earlier verified rejection for the same provider and venue. It identifies an accepted bot network retry, an automatic baseline replacement, or regular weekly acceptance when the reported adapter identity still matches. Identity changes and other acceptances stay unattributed. A scoped acceptance keeps its original run and can link to a later publishing weekly run if the same provider, venue and reported adapter remained accepted without an evidence gap. `snapshot-staged` means the collector wrote the public snapshot; `observed-live` requires the existing exact homepage release check to confirm a web build from the matching staged snapshot and provenance. This records an observation in time, not a guarantee that a later deployment or rollback kept it live.

Sanitized Actions evidence is kept for 21 days; private capture and dossier retention is unchanged. Older reports do not gain scope or release evidence retroactively. A missing or failed first attempt, an expired report or a truncated list cannot establish recovery. Read the gaps alongside the weekly counts, particularly during the first two weeks after rollout. A bounded-list failure can stop the report rather than silently sample the queue.

## One inactive weekly capture pilot

BLE-664 prepares capture only. A separate owner decision can set `COLLECTOR_FAILED_REPLAY_SLOT=2027-01-06` in the existing Infisical `/ci/flags` path after the reviewed change reaches `main`. The flag is absent by default. The pilot can capture on attempt one of the existing weekly gate winner on `main`, between 08:00 inclusive and 12:00 exclusive Europe/Berlin on 6 January 2027, with retention already active. The 08:00 Vercel dispatch and the native 09:00 GitHub fallback use the same gate. The pilot never dispatches a run or adds a second collection.

For a dispatch, the pilot pins the scheduler's GitHub principal (`blessanm86`, actor ID `937065`) and requires the exact full weekly inputs. The marker does not authenticate Vercel. **An identically shaped dispatch by the owner can qualify** if it wins the weekly gate in the window. Normal manual runs, other actors, scoped runs, retries, and reruns cannot capture. Do not dispatch for this rehearsal.

The pilot can retain a bounded graph for an active generated provider with one source, one direct HTTP 200 response, an isolated parser/layout lead, and an explicit prior outcome or null. It adds no source request, credential, model call, repair job, or publication step. The collector logs only counts of sealed and retained graphs and whether it fell back. These counts do not certify an open incident or authorize repair. The binding includes the trusted workflow run ID and source commit. Derive the manifest pin from authenticated private storage and join to the authenticated first-attempt artifact, never to a pin supplied by an issue. The pilot does not log the manifest descriptor or include it in incident artifacts or publication provenance.

Remove the flag to stop future capture, or leave it unset if declining the pilot. Expiry also stops capture without cleanup or intervention. If optional uploads fail before the checkpoint pointer update, collection uses its ordinary plan once; any unreachable uploads age out under normal GC. An uncertain pointer response still stops collection without retry or publication. Disabling capture does not rewind the checkpoint, delete evidence, or change the scheduled collection. The next ordinary save can drop replay-only files from current authority while retaining the preceding recovery root under the same policy.

## Explicit investigation

The built maintenance CLI has `investigate` and `generate`; `--help` is safe and does not execute either:

```sh
pnpm maintenance -- --help
pnpm maintenance -- investigate --store /ABS/.local/event-collector/maintenance/CASE/objects --request /ABS/investigation.json
```

The strict `InvestigationSchema` request contains `schemaVersion:1`, `kind:investigation`, explicit investigation ID/source ID/originating run ID, one or more source evidence hashes, enumerated cause, diagnosis, investigator and ISO investigation time. Save and verify captured bytes in the shared immutable CAS (`createMaintenanceStore`, `store.put`) before referencing hashes. Keep the primary ignored store outside disposable worktrees. The CLI emits a report/hash or sanitized rejection; no model runs during investigation. See [actual schemas and workflow](../../apps/event-collector/src/maintenance/README.md) for strict fields and operator examples.

## Frozen evidence and isolation gate

Freeze a reviewed suite with `FixtureSuiteSchema`/`freezeFixtureSuite`: training, held-out, changed-layout and previous-good partitions. Production groups and identical bodies cannot cross training/held-out boundaries. Expected complete domain output must cover IDs, repeated performances, dates/show/doors/location, status/change notes, discovery/termination and preserved labels. Host-side held-out/previous-good answers are excluded from model input. Cap/time/output/runtime-unavailable is not a clean expected parser rejection.

Only explicit artifacts may be extracted: strict JSON `{schemaVersion:1, language, code}` without prose/fences/extra keys. Retain rejected/null artifacts, raw bounded responses, SDK metadata, prompts/settings, source/suite hashes, compiler/runtime pins, billed receipts and unknown holds indefinitely. Never import generated code in the trusted host process.

The verified runtime is a real user-owned Docker engine with the exact reviewed immutable Node image and pinned Linux TypeScript compiler. No automatic image/package pull, ambient Docker context, socket permission change or fake isolation fallback is provided. Supply the reviewed runtime JSON/socket path and compiler directory explicitly. The verifier checks socket ownership, daemon/image identity, nonroot/read-only/no-network limits and real resource/deadline/output probes. A fixed strict compiler and complete frozen replay run inside the same constrained boundary; compiler configuration/plugins/dependencies from a candidate are not accepted. Unavailable isolation, unconfirmed exact-container cleanup, wrong compiler/image bytes or failing probes close the gate before paid SDK dispatch.

[Recorded isolation/compiler evidence](../../apps/event-collector/src/maintenance/README.md) is explicitly dated 24 October; this runbook does not claim a new Docker verification. Reverify for the intended operation with the actual pinned config. Do not copy example pins into an unreviewed runtime upgrade.

## Verify a generated parser repair offline

`readIncidentHandoff` in `scripts/checkpoints/incident-handoff.mjs` joins the fresh `readIncidentRouting` result to independently pinned workflow run, source commit, collector run and checkpoint manifest. It requires an open issue whose complete bot observation history identifies that first attempt as latest, for one source and one direct HTTP 200 response. Historical routing remains visible when this proof is unavailable. The private checkpoint binds the report, capture and the accepted exact-scope outcome selected by collection, or explicitly records that collection had no prior. The prior is a separate hash-bound payload bounded by the existing graph and checkpoint limits. A prior that does not fit cannot produce a handoff, but it does not consume the budget for other capture graphs. Older bindings without recorded prior context cannot produce a handoff either.

Keep both outputs private. Inspect the response before giving only `authorInput` to an author; the URL projection omits query values, but the body is the original source text. Keep `verifier` separate. Put its body in the verifier's CAS under the capture hash, use its input as the incident graph manifest, and use its reported failure for baseline comparison. Select the trusted installed bundle and freeze separate expectations and controls yourself. A handoff is neither a repair decision nor a substitute for independent expected recovered facts. No workflow calls the verifier from this pilot.

For a single-source generated venue, the verifier calls `verifyVenueRepair` in `apps/event-collector/acceptance/venue-repair-verification.ts`. In the local maintenance store, bind a `freezeVenueReplaySuite` suite to the trusted installed bundle. Put the author-visible incident in the training split, with independently expected recovered facts and request trace. Keep the expected baseline quarantine, all replay expectations, held-out source bodies and previous-good controls on the verifier side. Supply only the proposed transition code from the author, plus the verifier's pinned compiler directory.

The verifier must first match the recorded failed outcome and its first diagnostic on the frozen incident graph. For a cold handoff, pass `coldEvidenceHash` from `verifier` along with the untouched `expectedFailure`. This pin binds the source report entry and the graph together. The incumbent replay keeps the graph reference time and uses the recorded finish time for the service clock. It still compares every field. Ordinary installed replays and candidate replays keep their existing frozen clock. A wrong diagnosis, request mismatch, or unavailable Docker/compiler blocks verification. The candidate then has to match the entire isolated graph suite and pass installed-adapter replay. The result binds the incident, candidate and replay by hash for review. It does not install, merge, recollect or publish anything.

### Stage an agent-authored successor without publishing private evidence

For a returning, single-source venue, call [`stageAgentSuccessor`](../../scripts/collection/stage-agent-successor.mjs) from the trusted offline verifier script after building the collector. Pass the same private `store`, the fresh `readIncidentHandoff` result's `verifier` as `cold`, the complete `verifyVenueRepair` result as `proof`, `compilerDirectory`, the exact `candidateParser` and its independently approved `approvedParserHash`. Regenerate older proofs that lack `candidateSuiteHash` or `coldEvidenceHash`. The cold graph must explicitly record its accepted prior or `previous: null`, as when two weekly runs have different date scopes. Both values stay bound to the frozen graph; staging rejects a missing, removed, or substituted prior. When a prior exists, the isolated suite binds it translated to the parser's source version; it is not the original installed suite with only its bundle hash changed.

The operator supplies `repository`, the exact trusted `baseCommit`, the active `predecessorPromotionHash`, and an unused successor `version`. Separately supply `publicFixture: { path, bytes, sha256 }` using independently reviewed, publishable cases with no stored prior. Use a changed JSON fixture already declared by the venue and loaded by its installed `replayCases` test. Review the fixture bytes themselves, including response bodies, before pinning the digest. Do not adapt the private graph, prior, or expected outcomes into a public fixture. Supply a fresh `outputDirectory` outside the base checkout.

Staging reproduces the cold failure and verifies the candidate again, checks the exact prior and receipt against that replay, replays the new version in Docker, and runs the separately approved public cases against the new installed adapter. It runs trusted admission on the proposed blobs before emitting only the new package, per-venue catalog and admission metadata, and the exact public fixture bytes. Private reports and receipt contents remain in the maintenance store; only the evidence hash enters Git metadata. Review the output, run trusted-base admission and required installed replay on the eventual exact Git head, and follow the normal registry rollout rules separately. A staging hash records evidence, not reviewer approval or production eligibility.

### Stage a settled Sonnet parser repair

Use `stageModelSuccessor` with the same independent proof and fixture inputs plus `modelReceiptHash`. This hash must come from the trusted dispatcher and pin a private CAS receipt with `origin: model-output`, `productionEligible: true`, `charge: known`, `approvalHash`, `ledgerHash`, `responseHash` and `reservationId`. The dispatcher must pin its final authoritative ledger snapshot and the raw OpenRouter response for that reservation. The reservation uses `generated-repair:<incidentKey>:<attempt>` and prompt version `generated-repair-v1`; the simulation uses a distinct prompt version and cannot provide this receipt. The admission format does not authorize dispatch. This change adds no live dispatcher or production activation path.

Staging reconstructs the approved request, settled reservation, actual Sonnet 5.6/Anthropic generation and exact parser bytes before rerunning the independent verifier. It stages a `model-output` / `settled-parser-repair` transition with a hash-only `worker-receipt.json` plus route and charge labels. The trusted base checks the public bindings and selects the installed replay without reading the private CAS. It cannot authenticate the provider or discover newer ledger state from a public hash, so keep the private evidence for review and never accept a receipt hash supplied by the author. Historical Sonnet 5.5 receipts keep their existing path.

### Prepare a local review branch from a settled repair

Keep the return value of `stageModelSuccessor` (`result.staged` from `repairIncident`) through a trusted channel, separate from the stage directory. Its `reviewHandoff` pins the names and exact bytes of the public files. Do not generate a replacement pin from a received directory. Fetch `origin/main` from the trusted remote and use a fresh, clean checkout at that commit, without ignored or untracked files. Run the handoff code from a trusted checkout, never from the staged files or the candidate branch:

```sh
node scripts/collection/prepare-repair-review.mjs STAGE_DIR TRUSTED_STAGE_RESULT_JSON REVIEW_CHECKOUT
```

The command checks the pinned package, catalog, policy, fixture and worker receipt, then runs trusted admission against the exact review commit. It creates only a local `repair-review/…` branch with that one commit. The review checkout stays on the base. An identical retry returns the existing commit; a stale base, altered or additional file, or conflicting branch stops the handoff. If main moved, stage again on the new accepted base. A successful result gives the branch, commit and selected replay test. Inspect that branch and require the [normal exact-head review and replay](model-policy.md#exact-head-replay-status) before any merge. The command does not run candidate code, read the private CAS, push, open a PR, or publish anything.

## Bounded inference and accounting

For development generation or repair, prepare a deliberate bounded request under the [standing OpenRouter policy](model-policy.md#standing-openrouter-autonomy). Record purpose and cap, reviewed tariffs and token bounds, exact model route and settings, request expiry, suite and investigation hashes, and elapsed time and retry limits. Track production classification, the historical benchmark and current parser work in distinct ledgers.

Offline simulation uses explicit fake responses and synthetic prices, never a real key. Its existing entry is:

```sh
pnpm maintenance -- generate --store STORE --request REQUEST --ledger-directory LEDGERS --isolation RUNTIME_JSON --compiler COMPILER_LIB --fake-responses RESPONSES_JSON
```

Even simulation requires real verified Docker/compiler gates; ordinary tests do not launch it automatically. Actual paid execution additionally requires the strict live-paid request and both `--execute-paid --key-file /ABS/private-key`. The key file must be a regular current-user-owned private file; no command-line key value, `.env`, profile or ambient credential discovery is supported.

Each SDK attempt reserves durably before wire dispatch, including retries. Unknown cost, lost response, uncertain reservation/settlement and evidence failures retain accounting holds and stop unsafe retries; never treat them as free or reset the ledger. Wrong actual model/provider is retained and rejected. Operation deadline and cancellation stop parser/compile clients and remove the exact owned container with a separate bounded cleanup margin. Reports distinguish ready-for-review, rejected/unavailable, accounting-hold and cancelled. CLI exit 0 is ready/triaged, 2 blocked/rejected/unavailable, 3 accounting hold, 130 cancellation; none authorizes promotion.

## Reviewed promotion and Git

A successful replay yields `ready-for-review`, not installation. Use `reviewPromotion` with the exact candidate/replay/approved suite, immutable runtime/compiler pins, preserved previous adapter and explicit reviewer kind/identity/time/reason/evidence/attestation. Human or agent review is permitted by the standing development workflow; reviewer identity is supplied explicitly, not inferred. Synthetic simulation remains `productionEligible:false`. A provenance manifest is not a cryptographic identity service or a self-modifying runtime.

Install a reviewed eligible adapter through the [development workflow](../development-workflow.md), preserving old versions, provenance and fixtures. Run offline checks and source acceptance against isolated state before separately scoped production activation. A failed candidate leaves the old adapter/data in use. Neither generation nor promotion commits, pushes, deploys or edits registry automatically.

## Optional observation, deferred alerts

Use local run/report/source/capture references first. Optional OTLP carries an allowlist of IDs/versions/stages/outcomes/error codes and capture hashes, not HTML, prompts, outputs, headers, credentials, local paths or stacks. Metrics omit high-cardinality run/capture IDs. Export failure/hang must not prevent local commit/report; shutdown is bounded. See [Dash0 operator guidance](../../apps/event-collector/src/observability/DASH0.md) for explicit named configuration, transport probe and exact trace-ID backend lookup. No remote delivery/dashboard provisioning is claimed here.

Future alert-driven investigation or repair is deferred. There is no background trigger, auto-spend, auto-retry-until-success, automatic promotion or deployment. Any later alert execution needs explicit scope, deduplication, bounded retries/deadlines, purpose budgets and review gates; an on-demand quiet period alone is not a source outage.
