# Bounded official OpenRouter SDK adapter

BLE-34 pins `@openrouter/sdk` **1.4.25**, verified against public npm metadata on
18 October 2026, and uses its actual Chat SDK with an injectable `HTTPClient`
fetcher. Tests exercise the pinned package, not a replacement SDK interface.
Runtime requires the repository's pinned Node 24.22.0, pnpm 12.14.0 and Zod 4.6.7.
The SDK ships compiled ESM. Its optional postinstall checks online model-type
freshness; `allowBuilds["@openrouter/sdk"]: false` disables that check explicitly
while leaving other dependency script protections intact. No SDK API/model call
is made during install or ordinary tests.

Official references used to inspect the API:
[SDK repository](https://github.com/OpenRouterTeam/typescript-sdk),
[retry implementation](https://github.com/OpenRouterTeam/typescript-sdk/blob/main/src/lib/retries.ts),
[chat implementation](https://github.com/OpenRouterTeam/typescript-sdk/blob/main/src/funcs/chatSend.ts),
[usage accounting](https://openrouter.ai/docs/cookbook/administration/usage-accounting),
[structured output](https://openrouter.ai/docs/guides/features/structured-outputs).
The installed package's ESM declarations/implementation and offline tests are the
compatibility evidence for this exact version; moving main-branch docs are not a
substitute for rerunning that spike after an update.

`createOpenRouterAdapter` accepts an explicit API key, required reservation gate,
concurrency bound, optional injected fetcher and optional result observer. It does
not read `.env`, discover credentials, log SDK errors or automatically request
anything. Tests use only `dummy-offline-key` and fake HTTP Responses; the global
network accident guard remains active. Production calling/paid eval authorization
is separate from constructing this adapter.

## One attempt and its settings

`attempt` accepts an explicit attempt ID, operation (`classification`,
`parser-generation` or `parser-repair`), prompt version/system/input, complete
settings and output contract. It freezes a snapshot of exact model/provider list,
reasoning effort, temperature, output-token ceiling, prompt/response byte bounds
and timeout. Hashes identify prompt, JSON schema and settings. Caller mutation
after authorization does not alter the dispatch. Endpoint/server URL is explicitly
OpenRouter's production API; SDK environment base URL overrides cannot redirect it.

Provider `only` and `order` are supplied with `allow_fallbacks: false` and
`require_parameters: true`. Requested reasoning effort is explicit. The SDK maps
`maxCompletionTokens` to `max_completion_tokens`. JSON output uses the Zod-derived
JSON Schema with strict mode and then local Zod parsing/refinements. Text mode
returns a locally validated parser artifact without executing it. Offline fixtures use the approved Sonnet 5.5/medium request settings without
issuing a live request. The classification taxonomy/prompt/grounding contract remains BLE-37, and parser isolation remains
separate. Fake-route compatibility does not establish actual provider availability,
quality, schema enforcement or the paid Sonnet canary result. No model default is
silently selected here.

The SDK's global and per-call retry policies both use `strategy: none`. A transport
guard permits only one physical dispatch. Concurrency is bounded with fail-fast
admission instead of an unbounded queue. Timeouts/cancellation abort requests and
race a noncooperative transport, retaining an unresolved charge. An elapsed request
can still be billed upstream; a late response is not allowed to mutate the returned
receipt. Prompt and response limits bound bytes; output tokens are separately
bounded. Finish reasons other than `stop`, nontext content, malformed JSON and
local validation failures produce normalized failure results. Observer waits are bounded separately (250ms by default), and reservation/settlement
waits use a configurable gate deadline (1000ms by default). These deadlines release
the adapter slot without claiming that pending durable I/O was cancelled or completed.
A timed-out authorization never dispatches, even if its reservation later finishes;
its attempt ID must be reconciled against durable ledger state. A timed-out settlement
returns `settlementRecorded: false` with the full reservation receipt; later settlement
completion does not change that conservative returned status. Callback deadlines
do not release durable holds or authorize spending. The durable ledger retains unresolved holds for explicit reconciliation.

## Ledger boundary and billed failures

`AttemptGate.authorize(identity)` must durably reserve before returning a nonempty
reservation ID. Use `createDurableAttemptGate` for the implemented integer-USD
production ledger and `attemptWithRetries` for bounded logical operations; see
[BUDGET.md](BUDGET.md) for reviewed pricing requirements, shared caps and recovery.
There is no default permissive gate.
Denied authorization never dispatches. Every higher-level retry needs a new,
independently reserved attempt. The later caller must apply shared run/concurrency
limits and total retry caps rather than constructing unlimited adapters.

`settle(result)` receives an attempt receipt even when JSON/domain/SDK response
validation fails. Attempt metadata is snapshotted and deeply frozen before settlement; the settled
and observer receipts are independent copies. Before the SDK parses its envelope, the bounded transport records
raw usage, reported cost, generation ID, response model/provider, routing metadata,
HTTP status and Retry-After. This retains billing metadata even when the SDK rejects
an otherwise billed response envelope. `charge: known` requires a finite nonnegative
reported cost, including explicit zero. Missing cost, lost responses, 429, transport
failures, cancellation/timeout after dispatch, and oversized/incomplete envelopes
remain `unknown`; they must not free a reservation. `not-dispatched` applies only
when no physical transport dispatch happened.

Settlement errors keep the entire result/metadata and set `settlementRecorded:
false`; they are never presented as settled/free. The durable gate/callers must preserve the
existing durable reservation, report a storage/accounting failure and reconcile
before granting more spending. Successfully generated output does not prove ledger
settlement succeeded. A generation ID may support later explicitly authorized
lookup, but this adapter does not issue hidden follow-up requests. Historical
benchmark accounting and its cap are untouched.

Observer callbacks receive an independent receipt snapshot after settlement for
later Evalite/manual tracing. They cannot mutate accounting data; exceptions set
`observerFailed` without changing the model/ledger outcome. No Evalite production
dependency is introduced. Raw SDK error messages can contain request headers, so
only normalized error codes and selected response metadata leave this boundary.
Prompts/artifacts remain intentional returned data, not automatic logs.
