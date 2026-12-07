# Badehaus deterministic provider

BLE-146 implements the [BLE-145 source contract](../../../../../agent-research/provider-audits/badehaus-2026-10-30.md). `badehausRegistry` is an independently usable fragment. BLE-147 adds it to the candidate default registry after [full collector validation](../../../../../agent-research/provider-acceptance/badehaus-2026-10-30.md); that change remains pending PR review and merge.

The source starts with ALL, Concerts, Parties and Highlights. ALL includes uncategorized performances and Quiz, so filtered calendar unions cannot replace it. Every ALL card requires a native detail; detail category links trigger Concert/Party/Quiz/Session taxonomy traversal. Category pagination follows validated next pages, requires matching page labels/previous/total/terminal semantics, and reconciles its union to ALL and the corresponding flat calendar. Unknown categories or new calendar continuation controls require review. Missing/failed/changed details, conflicting native claims, caps or incomplete category closure reject whole-source acceptance and cannot prove absence. Explicit empty Highlights is supported; unexplained empty ALL is rejected.

Native identity is `em-event-N`, scoped to this source, never the repeated DOM view ID6. Titles permit only whitespace and spaced hyphen/en/em-dash presentation equivalence between card and detail. Native identity survives a changed URL; simultaneous conflicting claims for one native ID are rejected. Repeated dates and identical series names remain separate native performances.

All dates are literal German civil dates in Europe/Berlin. Only bounded opening schedule lines label show and doors; calendar/detail heading time is untyped and remains a source label. EventTime raw text retains the actual normalized source timing line, while interpretation records normalization. Explicit `Einlass/Doors`, `Beginn/Start/Quiz starts`, `Uhr` and AM/PM forms are supported; bare unqualified hours are refused. Ambiguous/nonexistent DST times remain unresolved. Artist prose, conditional ticket text, VIP admission cutoffs and later paragraphs do not establish schedule fields. Generic taxonomy start/end ranges are checked against the card date/untyped time, without claiming they establish doors/show/end.

Atlas, Antje Schomaker and Joel Sarakula contain conflicting dated description schedules in the retained graph. Their card/detail anchor date remains explicit, both disputed show and doors remain unestablished, and an `other` notice contains the literal competing block. A `published-schedule-conflict-retained` diagnostic makes this visible without inventing a reschedule/status/replacement identity. A later loss of previously accepted known timing still hits baseline review. Cancellation comes from an actual visible `ABGESAGT` wrapper, including when tickets remain linked; absent flags/tickets do not prove scheduled/available. Yosho's current dated performance retains literal tour-reschedule prose as `other` history without an old occurrence ID/date.

Bounded occurrence-specific opening claims such as `Das Konzert wird … verlegt`, `Verlegt ins …` or a labelled unknown `Venue:` reject unsupported location/status changes. Explicit historical subjects (`Das Konzert 2015 …`) and artist venue biographies are not those current-event forms. This is a finite reviewed grammar, not general prose understanding; a new form needs a source fixture/review. The official Badehaus programme supplies the default venue; no room subdivisions were established. No model or browser is used.

SourceTransport and Crawlee own bounded transport/provenance/scheduling. The adapter owns semantic closure, evidence, Berlin normalization, date filtering and known-field regression checks. Date filtering follows full discovery. Bounded baseline comparisons use the same filtered inventory, avoiding false aggregate comparisons against outside-range events while preserving known-field/ticket/count regression gates.

## Evidence and offline checks

- `tests/fixtures/badehaus/manifest.json`: 17 source-derived current DOM projections. Each binds its exact saved original and projection hash; they are development regressions, not independent quality holdouts.
- `tests/badehaus-adapter.test.ts`: positive fields plus controlled malformed/pagination/failure/identity/baseline/DST boundaries. Two existing historical fixture files contribute five actual old card-only rows; no old detail graph or full historical collection is claimed. Their former benchmark “real-heldout” filename does not make this reuse an independent heldout evaluation.
- `acceptance/badehaus-adapter-replay.mjs`: two fresh real SourceTransport/Crawlee/adapter collections against the entire retained staged source graph, with fetch/socket denial. Checks84 source observations/94 HTTP replays per run, all native identities, semantic facts/payload stability and tricky fields. It has no live mode and changes no production state. This is adapter validation; real collector/classification/snapshot/failure-preservation/default enablement belongs to BLE-147.

After build:

```sh
node apps/event-collector/acceptance/badehaus-adapter-replay.mjs \
  /absolute/primary/.local/event-collector/audit/badehaus-2026-10-30 \
  /absolute/new/ignored/proof-directory
```

Captured95 requests include an audit-only empty RSS inspection; the adapter traverses94. Captures are explicitly staged on30October2026, not an atomic snapshot. No new live GET, model call, paid eval, backend export, migration or deployment is part of BLE-146.


## BLE-184 — ticket attribute boundary whitespace (v2)

The retained 11 November ALL calendar has a ticket href beginning with U+00A0
before https://oakheart.ticket.io/7t63cg. Its optional URL failed parsing, stopping
ALL discovery and causing later category comparisons to see an incomplete ALL
inventory. Trim surrounding Unicode whitespace before the existing URL and
schemeless-www checks. Preserve the literal path (including the published final
period), internal text and existing protocol/credentials/query guards. This is
attribute-boundary normalization, not a ticket fetch or programme-union relaxation.


The current programme also has one positively linked Interactive taxonomy, used by
the DIY soundsystem workshop and two Cafe com Samba events. It uses the same
reviewed sequential native taxonomy pagination/ALL-union checks; add only this
observed slug, preserve its literal label, and keep unknown taxonomy routes closed.
The Jugo Ürgens card's VERLEGT class is resolved only by the exact selected opening
notice `!! Verlegt ins BiNuu !!`. Its date/native ID remain unchanged, BiNuu is an
offsite location with no invented address/venue provider, and the literal relocation
notice is retained. Unknown destinations, negated notices, or postponed flags still
withhold completion; no ticket host is fetched to corroborate the move.

## BLE-254 — canonical percent-escape comparison

Compare already validated canonical and selected detail URLs with only valid percent-escape hex digits uppercased (RFC3986 §6.2.2.1). Preserve the original URLs/native identities; do not decode escapes or fold the path's case. Original Sahra PARTY ٣٢ native5074 has a Unicode canonical and lowercase escaped calendar URL for the same path. The11negative/positive checks in `badehaus-canonical.test.ts` retain the safety boundary. This is compatible with the existing v2contract, with no registry change.

The19November current graph remains incomplete because Rodeo5000's required response is unavailable;82repaired observations are partial candidates, not source acceptance. See [repair and missing-only plan](../../../../../docs/event-collector/badehaus-canonical-repair.md). No source request or production retry is authorized by this documentation.
