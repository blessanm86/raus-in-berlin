# Simplified Sonnet fallback contract

BLE-37 implements offline-tested rules/cache/Sonnet fallback. It does **not** establish
human quality approval, run a paid canary, select a production tariff or authorize
inference. No positive production acceptance artifact is shipped. Existing exploratory
probability benchmarks do not approve this different simplified output contract.

`createSonnetClassificationService` returns a classifier that accepts event text/labels,
explicit language, caller correlation `workId`, optional existing classification,
optional cancellation and dry-run. It returns a classification **proposal**, status,
remaining heads, normalized diagnostics and all completed attempt receipts. It never
mutates/drops the event or writes the event master. Source labels and known rule tags
remain intact on every model/budget/accounting failure. Collection must persist accepted
proposals through its usual validated master transaction and preserve failed events.

## Versioned schema, prompt and source data

`SimplifiedClassificationSchema` requires schemaVersion 1, arrays of approved event-type
and genre IDs with nonempty literal evidence excerpts, and explicit `abstainedHeads`.
Objects are strict: probabilities/confidence distributions and unknown extra fields
are rejected. Duplicate tags/excerpts/heads, tags plus abstention for the same head,
and `other` combined with a specific type are invalid across the full union of
supported rule tags and model tags. A conflict requires abstention for that head,
never silently deleting a supported rule tag; cached mixed unions are rejected too. For each requested head, the
per-request validator requires supported tags or explicit abstention. Unrequested heads
must be empty and cannot override completed rule heads. Known partial rule tags remain
when the model addresses an unresolved head.

The pinned system prompt is under `prompts/sonnet-tags-v1.ts`. User input is a separate
serialized JSON data envelope with normalized title/description, reviewed explicit label
fields, requested heads, supported rule tags and approved taxonomy. Instructions in
venue/source text are marked untrusted data, not system instructions. Unknown fields
and venue-wide labels are excluded from model input and grounding. No URLs, venue genre,
artist reputation, hidden benchmark labels, network lookup or tool execution are used.
This framing reduces instruction confusion; a fake-transport test is not proof that a
real model perfectly resists prompt injection.

Literal model excerpts must occur within **one** eligible normalized title, description
or reviewed source-label value. They cannot be manufactured across field boundaries,
borrowed from synthetic JSON headings/IDs, or invented. Tag legality and grounding are
local checks before SDK settlement, so invalid output is billed and receives at most
one malformed retry under the existing durable budget policy. Literal evidence does
not prove that a genre interpretation is semantically correct; human/canary evaluation
remains essential. There is no probability threshold.

The contract digest binds prompt text/version, JSON Schema, rules/input digest and
head/grounding policy versions. The full digest is included in the prompt version used
by the classification fingerprint/cache and durable attempt identity. A prompt/schema/
rules change cannot silently reuse approval or cache under an unchanged short label.

## Default-closed production acceptance

Settings must select exactly `anthropic/claude-sonnet-5.5`, Anthropic-only routing,
medium reasoning and explicitly configured token/byte/time limits. There is no downgrade,
alternate-provider fallback, guessed model or default real pricing. The existing official
SDK serializes required parameters, provider allow-list/no fallback and strict JSON Schema.

Before any unresolved production model work, the caller must supply a strict versioned
`ClassificationAcceptanceSchema` record with the current full contract/prompt digest,
exact model/provider/reasoning, semantic-settings hash, and explicit human-review and
paid-canary evidence references/reviewer/timestamps. Future review timestamps or mismatched
versions/settings are rejected. These are trusted operator review declarations; the
library does not fetch their references or pretend its type check performed the review.
No actual human review or paid canary was performed in this implementation. Test acceptance
records are explicitly labelled synthetic offline fixtures and never shipped as defaults.

The production classifier deliberately cannot run its **own first paid canary** before
acceptance: a separately authorized evaluation/canary runner must use the explicit SDK,
its own approved purpose/run budget and this output/prompt contract, record reviewed
results, then supply acceptance to the production service. It must not forge approval,
reuse benchmark allowance, silently spend classification funds or bypass this gate to
collect production events. A future acceptance workflow owns that controlled canary.

Rules-only classifications/cache remain usable without credentials, budget gate or model
approval. A model-backed cache hit also needs matching contract acceptance, preventing old
unapproved fixtures from becoming production-accepted output. Accepted model caches need
no fresh API key or API/ledger activity. No key, no shared budget gate, wrong route or
unapproved contract returns known rules with pending model state and diagnostics.

## Shared accounting, retries and failure preservation

Pass the same durable **classification** invocation gate from
`createDurableAttemptGate` to every provider/service. Its $5 cap and reviewed pricing/token
bounds remain mandatory; supplying a parser-purpose gate denies classification before
wire. This service neither constructs a permissive gate nor invents a tariff. See
[model accounting](../../models/BUDGET.md) for known/unknown charge semantics and recovery.

Only unresolved heads reach the SDK. Each retry is separately reserved and billed;
malformed output permits one retry, transient errors two, and all attempts share a cap
of three with bounded Retry-After/backoff/logical duration. Budget/storage denial retains
any earlier receipts even if the retry helper throws before another dispatch. An unresolved
settlement stops retries and validated promotion, leaving the durable hold. Successful
output with unknown cost may be validated while its full reservation remains held; it
also returns `charge-unknown` diagnostics so controllers do not equate useful tags with
completed financial reconciliation. Response model/provider must match the accepted route.

Dry-run computes rules/cache proposals and planned unresolved heads, with zero model or
ledger work even when credentials/acceptance exist. It does not write an event/cache master.
A valid cached abstention avoids repeated inference while remaining explicitly listed in
`classification.unresolvedHeads`; `modelNeeded: []` does not mean all classification is
resolved. Reporting must inspect remaining heads **and** accounting diagnostics.

## Repeated productions and same-run work

Classification fingerprints concern relevant semantic input, not canonical occurrence,
provider, URL, date or freshness. Pass matching validated records across occurrences and
providers, including repeated performance dates of one production. `classify` accepts
such a candidate and returns a cache hit with original classification timestamps.

Ledger work IDs are canonical `classification:<full-inputHash>` within the invocation.
The caller's `workId` is correlation only, not a fresh financial namespace. Changing it
cannot restart already billed/failed/exhausted semantic work. The collection core must
pool validated records by fingerprint across master occurrences/providers, keep validated
proposals from this run, and join concurrent identical-input work; it should not make a
second caller await a redundant paid request or mistake a duplicate admission refusal for
a missing classification. Failed/pending records are not valid cache entries. No global
in-memory coordinator or new writable cache is introduced by this ticket. Intentional
repeated paid eval/canary trials use separately authorized SDK/gate records, not renamed
production event correlation IDs.
