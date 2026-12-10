# Selected-model venue worker and installation — BLE-265

For new work, follow the [model policy](model-policy.md): Amp authors collectors and repairs. The operator below documents historical worker receipts and offline tools, not authority for new paid development. The transition supplies row facts and discovery/termination evidence; the host supplies occurrence identity, provenance, hashes, history and typed Berlin times. Historical `state-machine-v1` artifacts do not qualify for installation. Editing a worker artifact invalidates its receipt.

Generated rows may emit source-backed plain-text `description` and `availability` (`available`, `sold_out`, or `unknown`). Omit them when there is no evidence; the host defaults to `null` and `unknown`. For a legacy port, a nonblank `occurrenceKey` overrides `nativeId` and `occurrenceUrl` for identity, verbatim and scoped to the source. A malformed explicit key rejects the row rather than silently changing identity. Match the prior catalog's key so reconciliation retains its observation ID. For unseen keys the host still generates the observation ID.

Rows may also carry literal `sourceLabels`, source-backed `lifecycle`, and typed `notices`. For a reschedule or relocation, use `priorSchedule` and `priorLocationIds` for prior facts proven by the source; keep the current schedule and location on the row. The host attaches observation evidence to the notices and resolves prior civil time. Leave optional fields out when the source does not prove them.

## Boundaries and evidence

Apply the [model policy](model-policy.md) and `WorkerRequestSchema` for route, public seeds/hosts, prices and bounds (maxima: 16 attempts, 128 physical requests, 8 MiB received, 2 MiB per response, five minutes). Use the qualified Mac Docker runtime for paid venue repair and unreviewed compile/replay, never direct execution in an orb. Live dispatch requires pinned compiler/OS preflight, a one-use claim and settled `venue-development` accounting. Keep the exact model/source/billing receipts, prompts and full replay in ignored content-addressed storage. Never reuse claims or change financial serialization.

The generated collector limits are separate from worker discovery. Each provider run can process at most 128 MiB of decoded response bodies across all sources, with 2 MiB per page (4 MiB for Zig Zag only) and no change to the parser state or sandbox. New installs default to 128 wire attempts and a 300 s sum of source durations. An agent-authored install that needs more attempts states the exact proposed sum in `reviewedRequestBudget` for review; model output cannot set it. A legacy retirement uses the exact per-source requests and durations in `scripts/checkpoints/legacy-predecessors/<slug>.json`. The unconditional ceiling is 3,000 attempts per provider.

Generation never executes or promotes the module. Offline simulation uses injected replies, forbids credentials and cannot install into a repository; it proves plumbing, not worker quality, real provenance or live coverage. The syntax check is not a sandbox.

## Operator sequence

Build the collector. Run `node apps/event-collector/dist/maintenance/command.js OPERATION --store ABS_IGNORED_STORE --request ABS_JSON_FILE ...`. These commands never commit, deploy, collect or migrate production state.

1. **Develop:** `venue-develop` takes `--ledger-directory`, `--capture-root`, `--compiler` and `--isolation`. Live mode also needs `--execute-paid --key-file ABS_PRIVATE_FILE` (owned regular file, private permissions, ≤4096 bytes); no ambient key lookup. Offline mode uses `--fake-responses` and `--fake-sources`. Retain the worker report even on failure.
2. **Freeze:** `freezeVenueReplaySuite` in `venue-replay.ts` binds originals to independent full outcomes and request traces. Cover training, disjoint held-out, changed-layout and previous-good for each source. Keep expected answers out of model and candidate container inputs; negative cases expect typed results, not crashes.
3. **Replay:** `venue-replay` takes `{bundleHash,suiteHash}`, `--compiler` and `--isolation`. It compiles the original module and runs the full graph in the pinned OS boundary. Missing runtime, mismatched inputs/results, timeout and resource failures cannot pass. Retain the report and the compiler/runtime bindings.
4. **Review and plan:** `venue-review` binds the worker/replay/registry hashes, predecessor, reviewer and attestation. It reconstructs original route, settlement and replay evidence and checks registry composition. `venue-plan` takes `{promotionHash,catalog}` using the build-generated catalog. It prepares an exact v1 plan for the package, worker report and registration. Re-plan if the accepted catalog changes.
5. **Install in one PR:** on a clean task branch from refreshed main, run `venue-install --checkout ABS_TASK_CHECKOUT` with `{planHash}`. It revalidates the plan against committed metadata and writes the package and venue-local catalog and policy files. Commit those files and `tests/<slug>-generated-replay.test.ts` exercising the installed version with independent results and commit-safe fixtures. Apply the admission and activation gates. A replacement deactivates the prior version without rewriting its package files.

Save larger replay inputs as a `ReplayGraphManifestSchema` object: use the same response metadata, omit all inline `body` fields, and store the original UTF-8 body bytes separately under each response's `captureHash`. That manifest's digest is the case's `inputHash`. Freeze and staging check body hashes and sizes without holding all bodies in memory; the graph runner reads one requested page at a time. Saved graphs allow 3,000 responses and 128 MiB of raw bodies with the same per-page limit as collection. The older inline format still works for small inputs. Keep committed fixtures to the smallest subset that proves parity.

Installed-provider replay uses the same response and body ceilings. It still requires direct, single-attempt responses and exact report and sidecar matches. Preflight checks each raw body and retains only its hash and sidecar; replay reads each body again as the installed adapter requests it.

### Hosted Monarch operator — BLE-409

The historical Monarch generation workflow no longer accepts paid creation dispatches. Preserve the BLE-409 journal and exact generation/replay artifacts for audit. Recovery and replay remain evidence operations, not permission to spend or change production state.

The typed transition protocol counts compile failures after the exact settled attempt 7 receipt on the same v2 journal. The aggregate spend, other stop rules and exact diagnostic feedback carry forward. The pinned compiler stages the same JSDoc type declarations shown to the worker for row-facts candidates; historical state-machine replay keeps its original compile contract.

A preflight stop is non-terminal only when it records zero source requests, zero model calls, $0 known cost and no holds. It does not consume a paid attempt or replace the last diagnostics. Hosted Docker capability failure gets one retry after ten seconds in the same job; if that also fails, report the probe names and exit codes rather than redispatching.

`reconcile=true` settles only the pinned attempt-two receipts, without the model key. Inspect the fixed stage code in the log and job summary. Retry a transient read/write failure with a new reconcile-only dispatch. Under the architect's BLE-409 decision, if v1 remains unreadable, invalid or in an unresolved CAS conflict, use `reconcile=true` and `supersede=true` with generation stopped. The operator still prefers exact reconciliation if possible; otherwise it conditionally creates and verifies v2, naming v1 and the four settled worker receipts, with $0.555584 settled and no pending charges. v1 is retained as-is, and v2 takes precedence for future operations. Do not use supersession to bypass a write failure or evidence mismatch.

Download `monarch-generation` from the trusted successful run. A `compiled` result is not a replay pass. Freeze four independent cases (training, disjoint held-out, changed-layout and previous-good) before candidate execution; use a Git blob for an array of suite case rows with inline `input` instead of `inputHash`. Dispatch the same workflow on the same `main` revision with `generation_run` and `fixture_blob` to execute those inert inputs inside the hosted isolate with no model or storage credential. Keep held-out inputs out of generation, and only stage commit-safe source evidence in Git. Preserve the `monarch-replay` report and immutable evidence blobs for exact review and installation; don't copy rejected or unreviewed parser bytes into the collector.

Monarch is qualified only for scheduled collection from the frozen Berlin calendar date onward. `monarch-programme-v3` requalifies the same parser and keeps the v2 registry and source version. It derives the lower bound from the run clock rather than explicit dates. Do not use it for a manual `--from`/`--to` window or `--all-published` backfill; those scopes require separate qualification. Verify native acceptance in the next natural Sunday collection.

## Generated runtime diagnosis

Read when diagnosing installed adapter, integrity or isolation failures.

The TypeScript build does not transform `parser.mjs`. The fixed wrapper checks bundle and runtime fingerprints; collection loads exact parser bytes in a fresh credential-isolated container per source graph. The host and worker escape Unicode line and paragraph separators in JSON frames without changing response bytes after decoding. Inactive entries are not loaded by ordinary collection. Scheduled startup keeps active catalog identities in the trusted registry even when an adapter cannot run. A verified core mismatch, unsupported host or unavailable pinned image quarantines only the affected generated providers without loading their wrappers or fetching their sources. An integrity error or failure in the isolation lifecycle is still a hard stop before checkpoint or publication writes. Registry matching remains exact.

## Trust and qualification limits

The Acorn syntax checker limits the supported module surface; it is **not a proof of purity or a security sandbox**. Candidate execution before review uses the real pinned OS boundary. After exact review/installation, accepted modules are trusted production code. Obfuscated JavaScript, malicious trusted configuration edits or a privileged maintainer can exceed a static syntax rule; independent review and normal repository security remain necessary. The gate does not authenticate an external person's identity.

`acceptance/venue-worker-bridge.mjs` is opt-in: give it a fresh ignored store, `--runtime ABS_CONFIG` and `--compiler ABS_COMPILER_LIB`. It uses synthetic SDK/source replies and the pinned Docker runtime to qualify graph replay and an active installation in a simulation checkout. Ordinary Vitest needs no Docker. Neither is evidence of live venue acceptance.

## Legacy replacement replay qualification

Legacy replay supports the lockfile-pinned ESM root imports of `htmlparser2` 8.0.2 and `domutils` 3.2.2 and the standalone `entities/lib/decode.js` entry. The full HTML profile uses six packages. The compiler gets only the pinned declarations and package metadata, and the runtime gets only the pinned JavaScript and package metadata. Baseline and candidate must use the same static source imports and resolve the exact pinned TypeScript inventory. Htmlparser2's separate WritableStream entry is excluded.

The full HTML profile stages 229,547 runtime bytes or 57,687 compiler bytes without a direct decoder import under its own 256 KiB allowance for hash-verified package files. Candidate code, the standalone decoder mode, and the sandbox's execution budgets retain their existing limits. No dependency installation runs inside replay.

After building the collector, run `node apps/event-collector/acceptance/legacy-replay.mjs <runtime-json> <compiler-lib-dir> <entities-4.5.0-package-dir> <pnpm-virtual-store-dir>`. The fourth argument stages the full HTML profile and the exact committed shared HTML parser with a synthetic adapter and HTML fixture. Omitting it runs the original standalone decoder qualification. The host validates the expected provider result and checks wrong output, a type error, an unused declaration, changed package bytes and an unapproved import.

A local TypeScript 7.0.2 NodeNext inventory for the existing Gretchen entry found 565 installed dependency files (4,189,271 bytes across 37 installed package identities), excluding the compiler libraries. It includes Crawlee, Zod and Node declarations. That read-only inventory measures resolved compiler inputs. Full adapter execution also needs the shared event schemas, crawl scheduler, transport and Node APIs. The HTML qualification covers only the unchanged shared parser and its package closure. Candidate replay and the worker receipt binding remain open in BLE-272.

### Unchanged collector baseline

Build the event collector using the locked workspace toolchain, then run `node apps/event-collector/acceptance/legacy-baseline.mjs <runtime-json>`. The opt-in check rebuilds a host-reviewed bundle with esbuild 0.28.2 from the locked workspace install. It verifies the exact output hash and 751-file input inventory, compares repository module bytes with the accepted baseline commit, and allows only Node built-ins as external imports. The full official Node 24.22.0 arm64 image is pinned separately for this baseline because Crawlee uses `ps` for its resource monitor. The baseline factory exposes only its own digest replay. It uses the existing verified Docker mount, network, memory, process, output and cleanup controls.

The unchanged Gretchen adapter runs through the original Crawlee scheduler, SourceTransport, HTML parser and event schemas. The only substituted network operation is the trusted fetch returning the saved response. The positive case checks exact native IDs, one request with the HTML representation, byte-exact capture, and accepted coverage. Removing the expected footer gives a typed quarantine with zero accepted partitions. The host retains the expectations, and altered or oversized bundles are rejected before startup.

The fixture is the committed 17-row selected-node projection in a controlled envelope. This is an offline baseline of the full call path, with an independently specified result projection. It provides no claim about complete native source coverage or readiness for a model-authored or production replacement.

### Full saved-response replay

Use the same pinned Docker image to replay an original response with an independent expected outcome projected from its retained report.

```sh
node apps/event-collector/acceptance/legacy-baseline.mjs RUNTIME_JSON --saved-response CASE_JSON RESPONSE_FILE
```

Keep the case and captured body in ignored evidence. The case records the original body SHA-256, run timestamp, collection scope and expected result, including its single HTML request and exact diagnostics. The host compares outcome digests and supplies only the input to Docker. The full legacy profile verifies a 256 KiB per-file boundary by writing exactly the limit and rejecting one additional byte. Its writable tmpfs still has a 1 MiB limit. General parser isolation retains its 64 KiB per-file limit.

BLE-292 reproduced the November 24 Gretchen quarantine and zero accepted observations using the complete 207,665-byte response. This establishes the failing baseline for a later worker attempt. A repaired candidate still needs independent held-out and previous-good evidence.

### Synthetic replacement through the full collector

Pass `--synthetic-replacement <compiler-lib-dir>` after the runtime JSON path to the same opt-in command. The harness generates its single fixture artifact locally, binds it to the accepted Git tree and exact original provider blob, and stages it only in a temporary source snapshot. The fixture freezes the exported adapter object, which produces different executable bytes with the same saved-fixture outcomes. The installed collector source and accepted registry remain untouched.

The host checks exact replacement bytes, unchanged static runtime imports, the full resolved TypeScript inventory, and unchanged runtime dependency files and external imports. Docker executes the derived bundle against the same host-owned acceptance and quarantine expectations. Additional and dynamic imports, an invalid type, a wrong expected result, and staging with the baseline bundle's pin are rejection controls.

The host discovers the accepted baseline's type inputs with TypeScript's list-files-only mode. The opt-in command pins the resolved declaration and package metadata bytes and reconstructs dependency links inside a read-only, network-disabled Docker mount. It stages about 4.5 MB of compiler inputs, with an 8 MiB limit covering source, declarations and manifests. The pinned Linux arm64 TypeScript 7.0.2 compiler checks the baseline and synthetic replacement in Docker before replay. It compares the same 655 resolved files for both snapshots and emits hashes and diagnostic codes. A type error, an altered expected closure and a path escape all fail. Candidate source is never typechecked on the host.

Real repairs require independently reviewed held-out results and the [legacy replacement admission evidence](model-policy.md#legacy-replacement-admission--ble-288).

### Worker receipt binding

The synthetic replacement qualification also sends a prepared legacy-repair request through the real OpenRouter SDK with an injected offline response. The SDK reserves and settles the attempt in a local test ledger. The harness stages the exact returned UTF-8 artifact bytes and binds its compiler and replay evidence to those bytes.

The verifier compares separately retained approval, raw response, settled ledger and replay records. It reconstructs the authorized prompt and schema hashes and checks the selected Sonnet/Anthropic route, generation ID, billing metadata, exact response bytes and Git file hashes. It rejects changed output, a different model or provider, an unsettled attempt, relabeled origin, a changed prompt and a mismatched replay file.

The fixture is synthetic and always ineligible for production. This verifier assumes a trusted operator curates the local evidence store. Use a recorded bounded request for live repair dispatch under standing authority. Independently review held-out repair evidence and admit the exact artifact through the installation policy.

### Single-attempt operator dispatch

Build the event collector. Run the reviewed operator against an exact local Git baseline, passing the operator-prepared approval JSON, its canonical SHA-256 and the baseline JSON. Use the [Infisical setup](../getting-started.md#infisical-for-local-venue-repair) to supply the key for the operator process.

```sh
mise exec -- node apps/event-collector/acceptance/legacy-worker-infisical.mjs BASELINE_CHECKOUT APPROVAL_JSON APPROVAL_SHA256 BASELINE_JSON
```

For a new approval, set `promptVersion` to `legacy-repair-v2`. The worker receives the exact verified `baselineHash` and copies it into the artifact. Existing approvals without a prompt version retain their original request bytes for receipt verification. A response with a different fingerprint remains rejected, with its original response and accounting retained.

The operator checks approved route, validity window, exact Git baseline and durable reservation before sending. The SDK performs one request. The exact response, settled ledger and eligible-for-replay attempt receipt stay in ignored shared maintenance storage. Duplicate approval use and uncertain billing stop the operation. A recorded attempt remains ineligible for production until isolated replay, independent review and trusted-base installation authorization. This command has no venue HTTP access, repair retry or installation step.

For an Anthropic Sonnet 5.5 repair, review the endpoint capability list before approving the wire settings. The direct Anthropic endpoint advertises `max_tokens` and structured output. Set `outputTokenParameter` to `max_tokens` and omit `temperature` when the endpoint does not advertise it. The reviewed output cap, Anthropic-only route, strict schema, no-fallback requirement and exact serialized request accounting still apply. A rejected request preserves its original response and accounting. Reconcile any unknown charge before starting a new bounded attempt.

### Replay an exact recorded attempt

```sh
node apps/event-collector/acceptance/legacy-baseline.mjs RUNTIME_JSON --recorded-replacement COMPILER_DIR EVIDENCE_DIRECTORY SUITE_SHA256
```

Use the dispatcher's ignored maintenance evidence directory. Store the original full UTF-8 response bodies and a canonical JSON manifest validated by `RecordedLegacyReplaySchema`. The manifest pins the exact baseline, approved request and attempt receipt. Each case supplies its ID, split, production group, response hash, original timestamp, collection scope and independently expected result, including normalized observation identities and facts. Use disjoint training and held-out cases alongside a changed-layout control and a previously accepted response. The CLI consumes only the manifest's hash and the pinned response blobs. Expected results stay on the host.

The runner verifies the exact worker output and settled ledger, compiles and replays in pinned Docker, verifies dependency closure and records ordered case digests. A failed or missing case leaves no accepted replay receipt. Keep the successful receipt for same-PR admission. This harness is pinned to Gretchen's reviewed legacy dependency graph.

### Qualify the retained Privatclub graph offline

Build the event collector with the locked toolchain, then supply the regular isolation runtime JSON, pinned TypeScript 7.0.2 Linux arm64 compiler library and local retained evidence directory.

```sh
node apps/event-collector/acceptance/legacy-saved-graph.mjs RUNTIME_JSON COMPILER_DIR PRIVATCLUB_EVIDENCE_DIRECTORY
```

BLE-300 qualifies the November 19 capture graph under the archived collection commit `acae4793b0139be2c0f135b332dc230985f47382`. It pins the two original sidecars and their body hashes, and compares the isolated result to the independently retained source outcome and all 112 accepted observations in `previous-good.json`. That local oracle was authenticated from the retained November 19 hosted probe. Capture bodies and expectations stay out of Git. The original bytes, timestamp, scope and response metadata are staged as inputs. Expected results stay on the host.

The archived workspace supplies the adapter, shared source modules and rebuilt events declarations. The operator pins the runtime bundle, resolved inputs, compiler dependencies and full compiler source manifest, then uses the existing Docker compiler and graph digest. The graph profile uses the existing full Node image with a 1 MiB output file cap and 2 MiB output tmpfs for the 932,773-byte and 133,177-byte responses. The existing Gretchen profile retains its original limits and pins. A synthetic behavior-preserving replacement must pass the existing preflight and import guards, retain compiler resolution and runtime inputs, and match the retained outcome. Wrong request order, missing and unused responses, wrong representation, changed body bytes, a wrong oracle, target and blob drift, an added import, a type error and compiler closure drift exercise the rejection paths.

BLE-302 recovered the exact November 24 sidecar for the retained failure body. The November 27 audit authenticated its one-response graph and complete original provider result. BLE-303 replayed that failure and the two original November 19 responses. The original failure matched the complete quarantined result with `unknown-selected-status` and zero observations. The original previous-good graph matched full accepted coverage and all 112 observations. The replay regenerated each sidecar byte for byte. Capture time and the collector clock are independently recorded; the November 19 sidecars were captured after the frozen collector timestamp.

The originals qualify the failure and previous-good controls. The full repair path still needs the real complete candidate training graph, an independently frozen disjoint held-out graph and an original changed-layout case. The offline injected attempt and synthetic replay cases only exercise the shared plumbing.
