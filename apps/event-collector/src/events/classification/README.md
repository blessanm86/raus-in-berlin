# Explicit-label rules and validated-record cache

BLE-36 supplies pure classification planning helpers. There are no model calls,
filesystem/cache writes, budget operations or implicit clocks. `planClassification`
returns a proposed `occurrence.classification` using the existing strict shared
schema, so the authoritative master remains the single durable commit point.
Callers pass an explicit timestamp and persist only through ordinary validated
master transactions; dry-run can inspect the same proposal without durable changes.
No separate permissive cache file/schema or shared-contract extension is introduced.

## Rules v1

`applyExplicitLabelRules` preserves all original source labels verbatim for review.
It only maps reviewed explicit field names and literal label values from
`rules-v1.ts`. It never searches titles, descriptions, performer reputation,
instruments, biographies, venue type or venue-wide genre metadata for rules.
Unknown field names and unknown label tokens stay visible and conservative.

The vocabulary follows the approved taxonomy and the frozen operational rubric in
`agent-research/benchmark/classification/dataset-notes.md`. Source-curated historical
annotations are reference conventions, **not independent human quality approval**.
Examples: indie-rock keeps indie+rock; post-punk maps only punk; punkrock keeps
punk+rock; metalcore keeps metal+punk; synth-pop keeps electronic+pop. Singer-songwriter,
acoustic, instruments, generic music/party/live, and decades do not establish genre.
Event `other` is an exclusive fallback when no more specific explicit type maps.

Reviewed whole values are checked first, preserving compounds such as R&B/Soul,
Indie/Alternative and Jazz/Blues. Otherwise explicit label lists split only at comma,
semicolon, slash, plus, or ampersand surrounded by whitespace. Hyphens and R&B are
never generic delimiters. Fragments map by exact normalized value, not substrings.
For example, `Rock / Singer-songwriter` keeps supported rock plus a visible unmapped
fragment. It does not label all of the event's music rock or pretend classification
is complete. Evidence strings are literal whitespace/NFC-normalized fragments of
the source label, while the original label bytes remain in source facts/result audit.

Event-type and music-genre heads are independent. A head stays unresolved when it
has no supported tag **or** any scoped explicit token remains unmapped. Generic
category fields can concern either head; a recognized type token does not create a
genre, and an unrecognized generic token conservatively leaves both heads unresolved.
Unknown/venue metadata fields never map tags or supply model grounding.
The catalog and nested arrays are frozen and hashed; vocabulary edits require a
rules-version bump, and the content digest independently invalidates old records.

## Relevant input and exact semantic fingerprint

`prepareClassificationInput` takes only title, description, literal source labels
and explicit language context. It canonicalizes Unicode NFC and whitespace, sorts
and deduplicates equivalent labels for hashing, and retains original labels separately.
Label case/content is retained; reviewed field-name matching is case-insensitive.
There is no inferred language from the venue or event performance language: unknown
is explicit `null`. Title/description are model context and cache inputs, never
rule-keyword inference.

The existing ClassificationSchema `inputHash` stores the **full classification
fingerprint**, not merely a collection timestamp/payload hash. It binds input version,
normalized text/labels/language, approved taxonomy version/content, rules version/
catalog digest, prompt version and exact semantic model settings: model, ordered
allowed-provider routing, reasoning effort, temperature and output-token ceiling.
A changed description, literal label, version or semantic route invalidates a hit.
Provider order remains meaningful. Timestamps, freshness, status/date/location/URLs,
IDs, and transport timeouts/prompt-response byte ceilings do not change an already
validated semantic classification and are excluded. Collection/adapter identity
logic remains separate; do not use this content fingerprint as an occurrence ID.

## Strict hit validation and unknown decisions

`validatedClassificationHit(input, context, candidate)` validates the shared strict
schema plus full fingerprint, taxonomy/rules/language, timestamp consistency and
recomputed rule tags/evidence. Pending/invalid records and malformed/extra fields
are misses. Fully resolved rules-only records can hit; partial pending rules cannot
be mistaken for a completed model decision after a budget/network failure.

A model-backed hit must match prompt/model/allowed provider and address every head
that rules left unresolved, with supported tags or explicit abstention. It cannot
replace fully resolved rule heads. Tag IDs use the shared taxonomy; every model
excerpt must occur literally in the normalized title, description or a reviewed
explicit source-label value. Synthetic field headings, ignored venue metadata,
biographies hidden outside the supplied input, and invented evidence do not ground
a tag. Literal grounding and strict shape are necessary checks, **not a proof of
semantic correctness or human approval**; BLE-37 and classification evaluation still
own the model contract/quality gates.

A validated model abstention can remain in `classification.unresolvedHeads` while
`modelNeeded` is empty on a cache hit. That means an unknown decision was already
validated and need not trigger another paid request; it does **not** mean all event
classification is resolved. Collection/report code must inspect
`classification.unresolvedHeads` to report remaining unknowns/partial outcomes.
Cache hits retain their original updated/validated timestamps to avoid semantic
revision churn. Returned values are parsed copies and callers' input objects are
never mutated. Unchanged valid cache hits do no API or budget work.

The implemented default-closed Sonnet fallback, exact contract acceptance and shared
accounting/repeated-input behavior are documented in [SONNET.md](SONNET.md). Cache
validation also rejects `other` combined with a specific event type across rule and
model tags, preserving supported rules rather than silently deleting evidence.
