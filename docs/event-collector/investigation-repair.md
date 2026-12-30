# Investigate, generate and review a parser repair

For a GitHub provider incident, start with `pnpm incident:brief <issue>` (for example, `pnpm incident:brief 434` for Pfefferberg Theater). It shows the first source diagnostic, request evidence, previous accepted counts and the collector trace before you open Dash0.

Use an authenticated `gh` session. A historical dossier may contain only a sampled request; do not treat that sample as the exact failure or paste retained body text into an issue.

Collection never repairs itself. Start from the run ID, provider/source IDs, sanitized error code, detailed report and exact capture hashes. Preserve original evidence, previous accepted adapter and ledger. Reproduce from saved bytes offline before requesting more source traffic. A missing full report can block field-presence baselines; a reconstructed summary must not pretend to restore raw candidates.

Classify the cause before spending: transient network, access block, source outage, discovery coverage, classification, storage and unknown causes route away from parser generation. Only an investigated parser-layout/source-schema diagnosis can prepare that path. Neither telemetry prose nor an alert is authorization to run generated code or spend money.

## Replay routing without starting work

Run `pnpm incident:brief --routing 52699227531 1` to replay the December 30 routing decisions. For another run, supply its GitHub Actions run ID and exact attempt. This command reads the main collector's sanitized incident artifact through authenticated GitHub access; it does not take local reports, issue bodies, or labels as evidence of a defect. It stops if the original artifact is absent, expired or unbound.

`routeAtRun` reports the decision on the historical evidence. `current` separately shows the mapped issue state and any later accepted collector run the command could verify; `unverified` does not mean open. For December 30, [BLE-646/647](https://linear.app/blesscorp/issue/BLE-646) hold the two providers with the same empty calendar, [BLE-544](https://linear.app/blesscorp/issue/BLE-544#comment-b34009eb-32cf-499a-accb-30eb20c11ed6) holds SO36 for the missing menu bytes, and [BLE-648](https://linear.app/blesscorp/issue/BLE-648) and [BLE-649](https://linear.app/blesscorp/issue/BLE-649) qualify historically through exact replay and previous-good controls. A parser label alone never qualifies. Unreviewed runs can report the existing classification but cannot qualify for isolated investigation, and later attempts always hold. The command returns `repairAuthorized: false` even for an isolated investigation; repeated reads make no claim, dispatch or write.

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
