# Generated parser isolation — BLE-42

This preparation uses a Linux container boundary in Docker Desktop on macOS. It does not use a Node VM, the ordinary test network guard, or deprecated macOS sandbox profiles as a security boundary. Generated code is copied as data and imported only by the container's Node process. Collection, Evalite and model dispatch have no integration here; BLE-43 must require successful verification before dispatch. There is no default runtime, image, automatic image pull or candidate execution CLI.

**Actual macOS verification passed on 24 October 2026.** Docker Desktop initially needed startup; once the `bmathew`-owned engine became available, Docker 20.10.21 ran the official Node 24.22.0 Linux arm64 image. The approved immutable image is `docker.io/library/node@sha256:91acba91b842bec0bf7ea6f5e09c644c7ccad72c4996ed9616d861d1c7cd60d4`, observed image ID `sha256:4044021015216da1879d48c5639190ea4a1dafefa91c9bc82cb29faeb762a0f3`. Runtime upgrades require a reviewed pin change and new probes. The global socket belongs to a different user and was not used or changed. Native sandbox probes were insufficient; no private/deprecated profile is used.

Seven real container probes passed: filesystem/network/environment/cgroup boundary, external-buffer OOM (137), CPU exhaustion (137), wall deadline, stdout cap, file cap (EFBIG), and PID exhaustion (EAGAIN). Every container was removed. After verification, eight host-authored synthetic parser cases exercised JS, erasable TypeScript, boundary denials, throw/CPU/wall/output failures and invalid schema; all behaved as expected. Only explicit synthetic code ran, never historical model output. Full named outcomes, exact inputs' hashes and limits are preserved in primary ignored `.local/event-collector/isolation/ble-42-preparation/actual-container-probes.json`. Initial unavailable evidence is historical and retained separately.

For repeat verification, install the pinned official image explicitly on an available user-owned Docker engine. Supply JSON with `schemaVersion:1`, `dockerBinary:"/usr/local/bin/docker"`, the absolute user-owned `socketPath`, the exact approved `image` above, `nodeVersion:"24.22.0"`, and `architecture:"arm64"`. Docker Desktop also supports `dockerBinary:"/Applications/Docker.app/Contents/Resources/bin/docker"` for installations without system CLI symlinks. Build and run `node dist/maintenance/isolation-cli.js --config /absolute/runtime.json`; zero means all probes passed, two means closed. This command runs several bounded synthetic containers and never pulls images. Preserve reports in ignored shared `.local/event-collector/isolation/` before disposing of a worktree.

**Docker Desktop requalification on 26 November 2026.** The same
immutable pin passed all seven probes using the app-bundled CLI, the
user-owned socket and Docker Engine 29.9.3 on Linux arm64. The opt-in
legacy replay accepted the matching synthetic outcome and rejected the
deliberately wrong expected result. Both controls used the same verified
module graph. This evidence covers synthetic isolation and replay.

The verifier checks socket ownership, daemon/image identity, actual pre-start container configuration, synthetic host-sentinel exclusion, readonly fixture mutation denial, outbound network denial, a writable bounded tmpfs, cgroup limits, external-buffer OOM, CPU exhaustion, wall timeout, stdout cap, file cap and PID exhaustion. These synthetic programs contain no host credential paths or historic model code. Unit tests of argument construction are explicitly **not** OS proof. Runtime compatibility was established on the engine above and is checked again for each verifier instance; unavailable or unexpected behavior closes the gate.

Each job has a fresh copied fixture directory, no Docker socket mount, no ambient Docker credentials/context, nonroot UID, dropped capabilities, no-new-privileges, readonly root, no external network interfaces, 256 MiB total container memory with no additional swap, one CPU, 32 PIDs, two CPU seconds, five wall seconds, a 1 MiB tmpfs, 64 KiB file/stdout cap and 16 KiB stderr cap. The 64 MiB V8 heap flag is extra defense, not a hard total memory boundary. Network mode `none` retains isolated loopback; outbound denial is tested. Candidate results must match the fixture identity envelope and caller schema. No expected answers or arbitrary host paths are accepted.

The client is killed on deadline/output overflow, then the exact UUID container is forcibly removed. Unconfirmed cleanup disables future execution and is never returned as success. Daemon failure can prevent confirmation; this is a reported limitation, not proof of termination. Raw stderr is not published. Fixture/artifact hashes identify input; the caller must independently validate parser meaning and preserve provenance. No generated code is imported in the trusted process and no generated result is promoted here.

Official references: [Docker run options](https://docs.docker.com/reference/cli/docker/container/run/), [resource constraints](https://docs.docker.com/engine/containers/resource_constraints/), [none network](https://docs.docker.com/engine/network/drivers/none/). Docker Desktop itself remains a trusted host component; this harness does not claim protection against container-runtime/kernel vulnerabilities.

## Candidate validation and promotion — BLE-43

`candidates.ts` is a separately callable workflow, independent of Evalite and inference. Use an explicit shared primary `.local/event-collector/maintenance/<case>/` store, outside disposable worktrees. It atomically publishes immutable SHA256 evidence objects without clobbering existing bytes; reads verify hashes. Keep rejected raw responses, extracted code, source fixtures, prompts/settings, all attempt receipts, replay results and prior adapter versions indefinitely. There is no automatic source edit, registry update, Git operation, paid call, collection auto-repair or deployment.

1. Save bounded captured source bodies with `store.put`; freeze the complete reviewed `FixtureSuiteSchema` using `freezeFixtureSuite`. Retain the approved hash outside model input. Required partitions are training, held-out, changed-layout and previous-good; training/held-out production groups and identical bodies cannot overlap. Fixtures must cover discovery/pagination/rooms/status/change notes/time. Expected complete JSON values are compared exactly, so dropped critical fields cannot pass; intentionally unsupported layouts can require clean parser failure. A time/output/resource cap or unavailable runtime never counts as the expected clean rejection. Fixtures and their tags are reviewed evidence, not automatic proof that a real provider's all-published programme was captured; source acceptance remains separate.
2. Save `InvestigationSchema` linking originating source/run/evidence, cause, diagnosis and explicit investigator. Only parser-layout/source-schema diagnoses can prepare generation. Transient errors, blocks/outages, discovery coverage, classification/storage and unknown causes route away from generation. `prepareGeneration` exposes only training bodies and actual training failures, required schema/adapter contract and a strict model-response schema. Held-out/previous-good/layout expectations remain host-side. It returns the exact system/input strings and hashes compatible with the genuine SDK. The trusted reviewer must ensure contract text/training failures are actual training evidence; the API does not infer semantic secrecy from arbitrary prose.
3. `retainCandidate` retains raw output even when no parser artifact can be extracted. Model responses must be strict JSON `{schemaVersion:1,language,code}`; `extractModelArtifact` rejects prose/fences/extra fields. Model artifacts must match those exact bytes/language, so editing code cannot retain false original-model attribution. SDK1.4.25, prompt/settings versions/hashes, source/suite hashes, extraction/workflow versions, generation IDs, provider/model, token usage and known charges/unknown holds are preserved. Model origin requires validated durable parser-purpose ledger snapshots with exact attempt/reservation and settlement metadata. This retains billing evidence; the existing durable spending gate remains financial authority. Synthetic evidence is labelled and cannot claim production review approval.
4. `replayCandidate` creates the real verifier internally; there is no injectable fake execution engine. It binds the candidate to the approved full suite and exact JSON-schema representation of the supplied strict Zod output contract. Unavailable isolation persists an unavailable report without candidate execution. After real verification, the fixed strict compiler checks code inside the same constrained container, then each fixture is replayed separately with only body/opaque ID mounted: no held-out answers or arbitrary host paths are staged. JSON/schema validity and exact expected facts gate every case. Strictly rejected or regressing candidates remain retained; prior production code remains in use.
5. `reviewPromotion` requires the exact passed replay, every frozen case, actual immutable compiler/runtime pins and explicit supplied reviewer identity/kind (human or agent), reason/time/evidence and exact-candidate attestation. It validates prior `AdapterVersionSchema` source/version/artifact references and preserves prior bytes. It writes a new versioned provenance manifest only. Synthetic promotion simulations are always `productionEligible:false`. A model candidate with explicit human or agent review attestation and previously reviewed production adapter may become eligible, but installing it still requires the normal reviewed versioned adapter/PR workflow; the runtime cannot change itself. Identity is never inferred from Git or the agent.

The manifest is local provenance, not a cryptographic reviewer identity service. A trusted operator can write local files, so review of the frozen suite and exact resulting hashes remains essential. A new adapter-version record must retain the promotion reference if used as the next prior version; nothing silently overwrites its predecessor.

### Actual strict compilation

The official `@typescript/typescript-linux-arm64@7.0.2` npm package is already an optional exact pin in `pnpm-lock.yaml`. Registry metadata and downloaded tarball matched its existing SHA512 integrity `Qh4eU4/y3yDjnfjjyPYihMj5/ODIlmt+Bzu17OI+fiSRDW57QmU5SiN63exPRNJPKUzcc1INa1NXdrJ+MqHjUQ==`. [Official npm metadata](https://registry.npmjs.org/@typescript/typescript-linux-arm64/7.0.2) links Microsoft's [TypeScript repository](https://github.com/microsoft/TypeScript). `compiler-pin.ts` pins the binary plus 108 declaration files by exact SHA256/byte count. Download/extract the reviewed package explicitly to ignored shared storage and supply its `package/lib` directory; no package/image download occurs during replay. Never execute its Linux binary on the host.

`isolation.compile` revalidates every compiler byte and stages only those known files readonly alongside the candidate, a host-owned contract assertion and fixed compiler configuration. Inside the verified container it runs the fixed native compiler with strict/noImplicitAny (via strict; JavaScript needs suitable JSDoc), noUncheckedIndexedAccess, exactOptionalPropertyTypes, noEmit, noResolve, types[], ES2023, NodeNext, checkJs, no skipped lib checks. Candidate configs/plugins/dependencies are never accepted. Candidate imports requiring unavailable modules fail; this initial pure-parser contract provides ES2023 globals, not arbitrary packages or Node typings (DOM declarations do not add runtime DOM APIs). A fixed export assertion verifies the parse input signature. Output shape is checked separately during replay. Go runtime memory/parallelism is bounded in addition to the existing Docker limits; Node strip-types is never compilation evidence. Compiler output is bounded and represented by hashes rather than raw diagnostics in public reports.

On 24 October 2026 the actual compiler accepted valid TypeScript and rejected both incompatible return type and implicit-any code inside the verified Docker boundary. Shared evidence: `.local/event-collector/maintenance/ble-43-evidence/strict-compilation.json`. The explicit synthetic end-to-end driver is `acceptance/candidate-replay.mjs`; provide runtime config, compiler lib directory, shared ignored store and a new report path. Ordinary tests never discover/run it. It tests complete frozen replay, changed layout, previous-good cancellation regression, invalid strict types, prior preservation and simulation-only promotion. All source data is explicitly synthetic, with no paid call or production acceptance claimed.

The explicit investigation/generation operator workflow is described in the BLE-131 section below. Paid invocation and reviewed promotion remain separate actions.

## Explicit investigation/generation — BLE-131

`orchestrate.ts` completes the on-demand path; it never runs from collect. `investigateFailure` saves a typed cause/diagnosis and originating run/source/capture evidence. Generation requests additionally require explicit provider ID and bounded error code, so free-text diagnosis is not the only failure link. Network/transient/access/outage/discovery/classification/storage/unknown causes route away from parser generation before credential or isolation work. An agent or human must investigate and supply the diagnosis; the program does not interpret arbitrary telemetry prose as an instruction to spend money.

The callable `orchestrateGeneration` requires `GenerationRequestSchema`, caller-supplied credentials, separate parser-generation/parser-repair purpose, cap, reviewed pricing/settings, authorization identity/time/expiry, an immutable approved suite and compiler/runtime configuration. There is no default paid budget, credential/environment discovery, classification-cap reuse or fallback provider. The selected route is Sonnet5.5/Anthropic-only; actual response model/provider must also match exactly before replay. Wrong/missing route metadata is retained and rejected without retry. Offline simulation requires a supplied fake SDK fetcher; live-paid mode refuses custom fetchers. A request ID cannot be silently replayed against an already attempted ledger.

Real isolation and a known strict-compilation probe must pass **before SDK dispatch**. The advancing operation deadline covers managed preparation/preflight, SDK retries and replay; Docker commands receive cancellation, and exact-container removal still runs with its independent four-second cleanup bound. This cleanup margin can outlast the requested deadline. Active parser/compile clients are killed and daemon-owned containers are forcibly removed; cancellation does not merely reject a promise. Reservation dispatch expiry is the minimum of reviewed pricing expiry and request authorization expiry, including when authorization expires during the awaited reservation write.

Each model attempt uses the genuine SDK and durable gate, with independent reservations, no SDK retries, at most three total attempts, at most one malformed-output retry, bounded transient Retry-After delays and no retry after unknown charge, settlement/evidence failure, wrong route or cancellation. A failed pre-dispatch reservation with uncertain durability becomes an accounting hold. Complete bounded raw HTTP responses are captured by the optional SDK evidence callback before SDK parsing, including billed malformed envelopes/error responses; truncated streams remain explicit failures. No headers, credentials, raw exceptions or payloads enter telemetry. Raw responses, SDK results, ledger snapshots and every rejected/null-artifact candidate are retained in ignored CAS. If response capture fails transiently, the attempt snapshot retains the already bounded raw body as fallback. Persistent storage failure returns a fixed-code report with `reportHash:null`, never permission to retry. Unknown costs remain conservative ledger holds; they are not treated as zero. Interrupted/unrecorded settlements require accounting reconciliation before another request.

A valid generated parser then passes the separate actual isolated compiler/frozen replay gates. The result is `ready-for-review`, never promotion. The operator must separately call the reviewed promotion workflow; explicit agent review is allowed. No registry/source file, previous adapter, Git branch or public data is modified by generation. Prior accepted adapters continue operating when a candidate fails.

### Operator entry

Run `pnpm maintenance -- --help` (root wrapper builds, then runs the command uncached). `pnpm --filter @raus-in-berlin/event-collector maintenance --help` runs the already-built entry; its Nx target also has `cache:false`. Existing collector commands are unchanged.

- Investigate: `pnpm maintenance -- investigate --store /ABS/.local/event-collector/maintenance/CASE/objects --request /ABS/investigation.json`.
- Simulate: `pnpm maintenance -- generate --store STORE --request REQUEST --ledger-directory LEDGERS --isolation RUNTIME_JSON --compiler COMPILER_LIB --fake-responses RESPONSES_JSON`.
- Paid generation/repair uses the same explicit configuration plus **both** `--execute-paid --key-file /ABS/private-key` and a request with `mode:live-paid`, `authorization:user-requested-paid-operation`. For in-scope development, the operator records their requester identity and chooses the budget under the [standing OpenRouter policy](../../../../docs/event-collector/model-policy.md#standing-openrouter-autonomy). The key file must be a regular current-user-owned private file (no group/other permissions, max4096 bytes). No key is accepted as a command-line value or loaded from environment/profile/.env.

Generation request fields are strict: schemaVersion1, canonical runId, explicitRequesttrue, requestedBy/requestedAt/validUntil (authorization at most24h), mode/authorization, parser purpose, providerId/originatingErrorCode, suiteHash/investigationHash, promptVersion/trainingFailures, exact model settings, capNanoUsd/pricing, maxAttempts1–3, maxElapsedMs≤300000 and maxDelayMs≤30000. Model settings additionally cap prompt/response/output sizes. Use the callable API/schema to validate request files before an invocation; no permissive defaults are inferred. CLI derives the strict output validator from the frozen JSON schema; schema required-name ordering is normalized as a set, while literal/enum/example/default and domain-array order remains exact. Unknown/unsupported schema changes fail closed.

Simulation mode takes an explicit JSON array of one to three `{status,body,retryAfter?}` fake HTTP replies. It never contacts the model service and uses a dummy key. Simulated costs/pricing are labelled test values, not market quotes. CLI output contains only report hash/run/status/fixed code and `automaticPromotion:false`; full evidence stays local. Exit0 means ready-for-review or triage handoff; blocked/rejected/unavailable2, accounting hold3, cancellation130. `--telemetry-config` is an optional explicit OTLP settings file; absent it no exporter is created. Repair/generation stages correlate the maintenance run/provider/source to the originating run and capture hashes, with bounded payload-free attributes/counts and existing exporter shutdown limits. Ambient credentials/endpoints are never discovered by this entry.

Actual integration uses `acceptance/parser-orchestration.mjs` with the existing pinned Docker/compiler and fake upstream HTTP. It tests billed-invalid→valid retry/replay, cap exhaustion, unknown charges, evidence callback failure with retained fallback, post-reservation corrupt-ledger settlement failure, wrong actual route and zero-dispatch deadline. `acceptance/parser-cancellation.mjs` separately observes an actual running fixture parser, aborts it, then verifies its exact UUID no longer exists on the user-owned Docker engine and the orchestration reports cancellation. Both are explicit synthetic commands outside ordinary tests. Reports and all CAS/ledger evidence are retained under primary `.local/event-collector/maintenance/ble-131-evidence/`; corrupt-ledger artifacts there are intentionally labelled simulation evidence, never production financial state.

Paid invocation and reviewed promotion remain explicit. No actual model call or production promotion is needed or performed for implementation acceptance.

## Whole-venue worker and exact installation — BLE-265

The older parser workflow above does not certify discovery or bootstrap a venue. Use the [venue worker runbook](../../../../docs/event-collector/venue-worker.md) to develop, replay, review, plan and install a bundle. `venue-install` writes the exact active package and admission evidence for one PR. Generation never runs from ordinary collection or reads an ambient model credential. Synthetic qualification is not production eligibility or rollout approval.

## Legacy replacement preflight

`planLegacyReplacement` is an offline, read-only preflight for reviewed
replacement candidates. It takes a trusted baseline, serialized artifact bytes
and an independently pinned SHA-256 for those bytes. The baseline binds one
provider, source IDs and registry hash to an accepted Git commit and tree,
an explicit provider-owned target list, and pinned dependency blobs. The
preflight verifies mode and blob identity from committed Git objects, checks
target ownership, and returns the exact replacement strings and their byte
hashes. It rejects new paths, duplicate and unchanged replacements, symlink
targets, artifact drift, dependency drift, invalid Unicode and oversized files.

The caller must independently establish ownership, registry identity and the
complete dependency inventory. The preflight checks those supplied bindings
against Git. It does not resolve imports, compile or run candidate code, establish
model provenance, or confer production eligibility. The synthetic Git controls
exercise both accepted and rejected plans. Legacy replay, actual worker receipts,
and trusted-base admission are still required (see the venue worker runbook).

## Legacy static import graph and synthetic replay

`prepareLegacyReplay` starts from an explicit provider-owned entry point and
the BLE-277 preflight. It walks static relative `.js` imports and re-exports
against regular TypeScript blobs in the accepted Git commit. The reachable
runtime files must exactly match the target and dependency pins. Replacements
must preserve their runtime import edges. Type stripping is syntax-only on the
pinned Node toolchain. It does not execute or typecheck candidate files.
This slice supports erasable TypeScript and static relative modules. Type-only
dependencies are pinned separately and staged only for compilation. The exact
Linux arm64 compiler checks the accepted and replacement TypeScript graphs with
strict options. Both resolved source inventories must match the trusted pins,
and replay stops before loading a candidate if compilation or closure fails.
Bare package imports and full production adapter parity remain separate work.

The synthetic runner uses a frozen ordered list of HTTPS fixture URLs under
`.invalid`. It records the requested sequence along with the collector output.
Only the verified runtime modules and fixture responses enter the existing
read-only container mount. The expected outcome and digest stay on the host.
`replayLegacyGraph` fails closed until the existing pinned runtime is verified.
No model receipt, production eligibility, or installation authority is
established by this synthetic path.

For the opt-in synthetic qualification, build the collector and pass the
existing pinned Docker runtime config and compiler lib directory. The command
checks the verified graph, a wrong expected result, a strict type error and an
unreferenced type-only pin. It exits on unavailable isolation and
does not pull an image.

```sh
node apps/event-collector/acceptance/legacy-replay.mjs /ABS/runtime-config.json /ABS/pinned-compiler/package/lib
```

## Offline whole-venue Docker qualification (BLE-548)

The runner uses an explicit allowlist for unchanged adapters in a separate fixture-only interactive profile. There is no collection wiring, host fallback, or Kesselhaus archive path. The runner stages a fixed entrypoint and one pinned-build adapter bundle. It reuses the parser sandbox's Docker create policy and pre-start daemon inspection, and owns the interactive attach and removal outside the generated runtime's pinned file set. The full legacy replay image permits Crawlee's `ps` child process. This has Docker isolation and does not claim the generated worker's Node permission boundary.

The guest requests a URL and representation one at a time. The host's injected `SourceTransport` owns physical requests, allowed hosts at every hop, time limits and captures. The bridge sends only bounded bytes, selected pagination headers and opaque hashes, never capture paths. Independent frame, byte, request and compute limits apply. Cancellation aborts an outstanding transport request; a bad frame, nonzero exit or unconfirmed removal discards the result.

The host checks that prior data matches the source, adapter version and scope. It validates the returned outcome, binds coverage and observation evidence to receipts, and applies the legacy provider gate itself, including the typed row-drop limit on reported diagnostics. For a claimed source success with a validated prior, the host independently compares reported observations against that prior. A blocking count drop or required field regression invalidates the result. The host neither rewrites the guest's diagnostics nor changes honest incomplete outcomes, which cannot promote. It cannot verify that the guest reported every extraction or dropped row. A receipt authenticates the captured response, not the truth of a guest extraction.

On Linux amd64 with a user-owned Docker socket, prepare the repository's pinned toolchain and the exact image, then run from the repository root:

```sh
docker pull --platform linux/amd64 docker.io/library/node@sha256:0d41de3612a3aab1befe508106436a86bb0231232050406ff9e850f1bf489ad0
pnpm --filter @raus-in-berlin/event-collector build
node apps/event-collector/acceptance/legacy-provider-docker.mjs
```

The harness compares serialized provider results and physical request traces with the unchanged adapters on the host, using fixture-only fetch in both cases. It checks complete and failed programmes, prior identities, guest count-drop quarantine and the host row-drop gate at and above 20%, and runs protocol, cancellation and Docker controls. It alters two otherwise receipt-bound guest responses to claim success despite a count drop or required location loss, then checks the host rejects both. An exact 70% count retention and optional clock loss remain accepted. The 74-row Gretchen sizing case matches the archived audit's row count and 206,916-byte programme size using a reconstructed envelope and inert padding. This measures bounded fixture transport and compute only. Full native routine graphs, production timing and capacity, and the Kesselhaus archive remain unqualified.

BLE-553 replays the committed Schokoladen feed and HTML projections used by BLE-549. The incumbent leaves `Accept` negotiation to transport for both response types; the retained Docker harness checks the resulting header and ordered requests. It also checks exact-feed deduplication, stable prior identity, agreed exclusions, feed-only discrepancy, a synthetic two-page split, and first/last response failures.

A separate [qualification experiment](https://github.com/blessanm86/raus-in-berlin/pull/129) suppressed one matched row without changing either input body and measured quarantine in both direct and Docker runs. The retained guard for this exact fault is the [BLE-549 collection regression](../../tests/schokoladen-acceptance.test.ts), which checks that prior facts survive with no performance marked missing. The Docker harness does not mutate adapter source or independently reconstruct the source inventory.

BLE-554 wraps Heimathafen's saved posts and taxonomy projections in a synthetic two-page WordPress graph for `events_cat`, `events_tag` and `events`. It checks the ordered requests, stable prior identities and the retained receipts from all six pages. Missing or contradictory total headers and a final-page 503 quarantine the result without accepting a partition. Context-only posts and unused terms fill the first pages; the graph qualifies header and pagination behavior and does not measure the full native inventory or its production scale.

BLE-556 replays saved Bi Nuu, Columbia Theater and Lido projections with the same complete, prior and required-response failure checks. Bi Nuu joins bilingual inventories to one detail per performance and quarantines a language disagreement. Columbia Theater drops an unresolved move to Lido while accepting the unchanged programme. Lido keeps three supported moves at their destination venues. Required 503s accept no partitions. These are fixture results, with no production capacity measurement.

BLE-557 qualifies Comedy Café Berlin offline. The broker derives its exact first JSON URL from the registered API root and the fixed run reference time: midnight on the previous Berlin calendar day, with `per_page=25` and `strict_dates=true`. It rejects a different first request before transport and requires the dated entry to have been visited for success. The static entry check stays intact for all other venues. The saved graph, prior repeat and synthetic two-page API graph preserve eight upcoming performances; first-request 403 controls, including Berlin/UTC and DST boundaries, quarantine with no observations or accepted partitions. These results establish offline fixture behavior only. They neither resolve live access incident #2 nor measure production capacity.

BLE-559 qualifies Astra only for the scheduled scope: from the fixed reference time's Berlin calendar day onward, with no end date. The broker rejects other scopes before transport. It adds Astra's same-key row ID, key strength and notice-kind checks to the generic host baseline policy. The saved subset accepts nine performances with three listings and one required detail, and retains the listing candidates without promoting a partition after a required-detail 503. The harness checks honest guest quarantine and independent broker rejection on prior identity and notice changes. The subset does not size production or qualify archive use.

BLE-560 qualifies Badehaus offline. The harness checks that all four listing roots, event details and category continuations draw from a single 160-attempt source budget with one deadline. Replay of three saved details in a controlled listing and category graph checks prior identity and the second concert page. A missing highlights root or a final category 503 leaves no accepted partitions. These fixtures do not establish full native body size or hosted timing margin after the earlier run stopped at 106 physical requests, and do not resolve issue #82.

Other single-source venues still need their own saved graph and failure controls. The Kesselhaus archive contract allows 12,000 requests and two hours. Any archive run that needs over 128 GETs would hit this profile's bridge ceiling; archive sizing and qualification remain separate. Multi-source providers need a separate result and routing contract. This change widens no limits.

## Offline replay of installed providers

Build the collector, then run `node apps/event-collector/acceptance/provider-replay.mjs EVIDENCE_DIR graph GRAPH_SHA256 PROVIDER_ID` or replace `graph GRAPH_SHA256 PROVIDER_ID` with `suite SUITE_SHA256`. Use only an authorized local `.local/event-collector/maintenance/<case>/` evidence store. The replay never retrieves evidence or contacts a source; it supplies ordered saved responses to the native transport for the installed adapter. It does not execute candidate code or grant repair, retry, or installation eligibility.

- A graph object contains `reportHash` and `responses: [{sidecarHash, bodyHash}, …]` in request order, not capture-directory order. Use the original detailed report, native provenance sidecars and exact response bytes. A graph may also pin `compressedReportHash` from the bounded repair `stage-report` command; keep `reportHash` set to the original bytes' digest. If the run supplied prior source context to the adapter, include `previousContextReportHash` for that earlier accepted report. No expected provider result is entered by hand: replay compares the report's provider result, omitting only provider/source start and finish timestamps.
- A suite object contains `schemaVersion: 1`, `providerId`, `previousGood`, `heldOut`, `changedLayout` (three graph hashes), `dossierHash` (the failure dossier), and `authorityHash` (the authorized local copy of the retained master `runs` array, not summaries regenerated from the supplied reports). The three detailed reports must match their durable summaries. The summaries contain observation counts, not facts: the detailed report digests still need independent review as part of authorizing the suite. Previous-good must be the latest acceptance before the failed run for the same provider/source definitions and scope kind; a missing graph is not permission to fall back. Held-out needs its own independently retained accepted report from a distinct run that ended before previous-good began; never construct its oracle from training. The original quarantine is the changed-layout control; its verified failing dossier captures provide training. Their body hashes must not appear in held-out, even under a different URL or run. Otherwise unchanged bodies can recur across independently retained runs. The tool trusts the reviewed local authority digest and never searches production history.
- Currently only direct, single-attempt recorded responses are supported (up to 1,000 responses, 5,000,000 bytes per body and 8 MiB total body bytes per graph, with the recorded runtime ceilings). If validated response evidence explicitly records an HTTP 301, 302, 303, 307 or 308, installed replay refuses with `replay-redirect-unsupported` before executing any adapter. Terminal sidecars alone do not identify intermediate redirects, retries or no-response edges. A changed terminal URL or aggregate report count is not an ordered hop; missing or inconsistent evidence still gets the existing refusal. Keep the isolated original repair paths for those cases until they can be migrated and independently qualified.

Offline coverage: the installed-provider tests replay all 15 currently enabled legacy adapters using committed fixture inputs, and a synthetic generated adapter using independent expected observations. They exercise an unchanged detail across two accepted runs and refuse a held-out training hash despite distinct run and URL bindings. They also check all four role bindings and refusal for stale previous-good selection, report/authority mismatch, missing evidence, reused runs, reordered requests and representation/semantic drift. Existing native-prefix, candidate isolation and retry tests remain their own acceptance owners.

### Redirect evidence audit (BLE-393, 29 November 2026)

Reviewed the latest repository-retained acceptance evidence with usable request data for **15/15 active legacy providers**. These are dated summaries of original accepted source runs, not the original detailed reports and ordered wire responses. No retained summary showed a 3xx status or a differing requested/final URL where both were recorded.

| Providers | Latest usable accepted evidence | Wire accounting |
| --- | --- | --- |
| Bi Nuu, Columbia Theater, Gretchen, Lido, Privatclub | BLE-249, 19 Nov; two original hosted capture windows, counted once | 48 responses / 48 wire attempts |
| Astra, Badehaus, Kesselhaus, Pfefferberg | BLE-183, BLE-184, BLE-185, BLE-191, 15 Nov | 9 + 98 + 81 + 209 responses, same wire-attempt totals |
| Columbiahalle, Comedy Café Berlin, Tempodrom | BLE-153, BLE-156, BLE-150, 16 Nov | 2 + 8 + 153 responses, same wire-attempt totals; Comedy Café was local, not hosted |
| Cassiopeia | 27 Oct acceptance, club and concerts | 49 terminal HTTP 200 responses / 49 wire attempts (source request counts 48 + 1) |
| Heimathafen Neukölln, Schokoladen | 24 Oct acceptance, 25 Oct acceptance | 12 + 8 terminal HTTP 200 responses; intermediate-hop counts unknown |

For **13/15 providers**, 657 accepted responses account for all 657 reported native wire attempts. Native transport counts each followed redirect and retry separately, so those samples contain no extra redirect requests. The other **2/15** have terminal status only: the summary's request count counts returned responses, not wire attempts. Later repair, offline rerun, activation and health summaries without original accepted hop accounting do not add observations. Missing detailed reports or newer runs are unknown, not zero; the dated, selected samples and offline fixtures do not establish current production redirect frequency. No authorized ordered redirect chain with status and `Location` was found, so installed replay stays direct-only rather than inferring hops from final URLs. No private production evidence was queried and no requests were sent to venues for this audit.
