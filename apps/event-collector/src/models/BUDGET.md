# Durable model spending controls

BLE-35 implements per-invocation production accounting. Nothing here reads a
credential, calls an inference/lookup API, changes historical benchmark accounting,
or grants permission for paid work. All tests use synthetic rates and fake SDK HTTP.
There is **no production tariff/token-bound configuration or invented market price**.

## Shared run, separate purposes

Create one `createDurableAttemptGate({ ledgerDirectory, runId, purpose, pricing })`
for a collection invocation and share its stable run ID/state directory across
all providers/processes/adapters. The canonical filename hashes `[runId, purpose]`;
provider IDs are not separate budgets. `classification` always has a cap of exactly
5,000,000,000 nanoUSD ($5). Reopening an existing run cannot change its cap, purpose,
pricing or IDs. Restart/retry must reuse the same invocation ID; minting a new run
is a new invocation, never a way to continue a spent one invisibly.

Parser generation and parser repair have distinct purpose keys and require explicit
`parserCapNanoUsd` values. They never inherit classification's $5 cap or benchmark
funds. In-scope venue generation and repair use the [standing OpenRouter policy](../../../../docs/event-collector/model-policy.md#standing-openrouter-autonomy).
The configured production state directory is trusted configuration: use the same ignored
`.local/event-collector/model-budgets` directory in every process, not per-provider
folders. The library rejects paths containing `agent-research` or `benchmark` and
does not import or reset their historical spend/cumulative cap.

Amounts are decimal strings of integer nanoUSD and arithmetic is BigInt. Reported
USD costs are converted from their decimal/exponent number representation and
rounded upward to nanoUSD, never rounded down or accumulated with float arithmetic.
Exposure is known billed cost for settled attempts plus full conservative reserves
for reserved/unknown attempts. Only confirmed `not-dispatched` releases a hold as
zero; received response metadata cannot be marked unattempted. Known zero is distinct
from unknown cost. Invalid model/JSON/domain output can still carry a known bill.

## Reviewed worst-case bounds, not averages

A strict pricing policy must match the exact model and every permitted provider,
be reviewed and unexpired, and include:

- Reviewed input/output nanoUSD-per-token ceilings and any fixed per-request fee.
- A model/tokenizer-specific reviewed upper bound of input tokens per serialized
  wire byte, plus protocol/system overhead and maximum supported input tokens.
- Output-token ceiling and explicit attestation that it includes billed reasoning.
- Explicit attestation that **all** possible charges are covered (cache writes,
  provider fees, etc.), reviewer identity, review/expiry timestamps and supporting
  pricing/token-bound evidence.

These are trusted reviewed configuration with evidence, not an arbitrary event
caller's token estimate. Missing, expired, ambiguous, unsupported-model/provider,
zero/unbounded or capacity-exceeding policies deny dispatch. There is no generic
claim that one token always equals one byte. Production cannot run until an actual
route/tokenizer upper bound and full tariff have been reviewed and provided. The
synthetic fixed $1 test policy is clearly test-only and is never a default.

The adapter uses the **pinned SDK's own serializer** to compute exact UTF-8 body
bytes, including JSON Schema, messages and routing/reasoning configuration, before
asking for a reservation. An actual SDK/fake-HTTP test compares this count with the
sent bytes and inspects the durable reservation before wire dispatch. The bound is:

`inputTokens = serializedRequestBytes × reviewedTokensPerByte + protocolOverhead`

`reserve = inputTokens × inputRate + outputCeiling × outputRate + fixedFee`

Provider allow-list, required parameters, no automatic fallbacks and output ceiling
are retained by the SDK adapter. The authorization receipt carries pricing expiry,
which is checked again immediately before physical dispatch. Every physical retry
requires a fresh reservation. A changing tariff, incorrect token-bound review or
upstream cap violation cannot be retroactively prevented: if reported cost exceeds
the reserve or reported input/output token usage violates the reviewed bound, the
actual evidence is recorded and the run is durably blocked before another call.
This is an explicit limitation of any external-provider budget guarantee, not a
reason to discard the bill or label an overrun free.

## Write-ahead, failures and recovery

The gate uses the existing owner-token single-writer lock over its canonical ledger.
It validates existing state and every identity/amount, advances its revision, writes
and flushes same-directory staging, rereads/validates, retains an exact prior copy,
checks owner/current hash, then atomically renames and flushes the directory. The
reservation callback returns only **after** that commit. Storage/lock/validation
failure denies dispatch. Old lock age does not authorize automatic lock breaking;
the explicit dead-local-owner recovery APIs apply to this ledger path too.

An interruption before rename leaves the previous ledger authoritative and never
returns authorization. A crash after reservation leaves the full reservation held,
even if the process may have died before wire dispatch. Unknown responses/timeouts/
429/cancellation after dispatch keep that full exposure; no crash or missing cost
silently frees it. Ledger snapshots and reservation history are retained indefinitely.
The SDK receives a required gate; no permissive production fallback is provided.

The adapter's gate deadline may expire while durable reservation I/O is still
finishing. A late reservation never dispatches from that timed-out call; use
`readBudgetLedger(gate.ledgerPath)` and the stable attempt ID to find its persistent
receipt/hold. Duplicate attempt IDs are rejected, never returned as authorization
for a second call. Pending/crashed work IDs cannot silently restart with another ID.
Settlement errors/timeouts keep the original reservation held, expose
`settlementRecorded: false`, and stop retry orchestration. Late settlement completion
may reduce a hold to known billed cost but does not rewrite the conservative returned
receipt. Identical settlement retries are idempotent; conflicting receipts require
explicit investigation. Unknown holds do not have an automatic release/expiry API;
a later explicitly authorized provider lookup/manual accounting reconciliation must
verify the exact attempt before resolving any hold.

Keep budget state/backups independent of event-master rollback. **Never restore an
old budget ledger or create a fresh run ID to erase live reservations or spending.**
Back up ignored budget state independently with captures/ledger archives while
writers are stopped; ordinary Git history does not contain these local files. Old
ledger copies are forensic evidence, not permission to discard later bills. There
is no cleanup, automated Git operation or remote backup configured here.

## Bounded retries

`attemptWithRetries(adapter, request, options)` groups calls by `workId` with new
attempt IDs. It permits at most two transient retries, one malformed-output retry,
and three total attempts. The same limits and immutable prompt/settings/schema
identity are also checked durably by the gate, so recreating a helper cannot reset
a logical operation. Successful, cancelled, response-limit, pending/crashed or
unsettled work is not blindly retried. A later independent event revision needs an
explicit new logical work ID, not a reset of an old attempt.

Transient delay honors Retry-After seconds/HTTP date or exponential backoff, with
configurable maximum delay (30s default) and total logical duration (5min default).
A server delay beyond the permitted bound stops instead of retrying earlier than
requested. Cancellation/time exhaustion stops work. Injected clock/sleep make these
checks offline/deterministic; application clocks must remain trustworthy. Model
malformed-output retries can be immediate. Budget exhaustion/storage failure throws
before a new dispatch; callers must preserve prior receipts and report the unresolved
classification instead of dropping the event. Classification prompt/taxonomy behavior
and CLI orchestration remain their own tickets.
