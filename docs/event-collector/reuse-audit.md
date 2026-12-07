# Collector reuse audit — BLE-244

Audited 18 November 2026 at `07fb38bc911fe83599db52d53979afc0a6ee5447` before Milestone 3. Ticket. This is a source-inspection recommendation, not a runtime migration or a performance measurement. Two independent read-only reviews covered pure normalization and adapter orchestration; the coordinating review covered the actual Nx graph and package contracts. No collection, paid calls, private-state changes or data release occurred.

## Recommendation

Extract a few focused shared functions inside `apps/event-collector` first. Do not introduce `packages/event-collector-tools` yet. Ten adapters offer real reuse opportunities, but they are consumers inside one existing Nx application. They do not establish a second package consumer or independently owned build boundary. Keep venue interpretation and coverage contracts explicit. Prove an extraction on different adapters before spreading it to all ten.

A package remains a reasonable later destination if the helpers form a stable, cohesive API or another application genuinely needs them. The provisional name is fine; naming is less important than avoiding an undifferentiated collection of parser, storage, transport and provider policy APIs.

## Existing shared ownership

Paths below are relative to `apps/event-collector` unless prefixed `packages/`.

All ten adapters already call `src/sources/coverage.ts:crawlSource` and `gateProviders`. `src/sources/transport.ts:SourceTransport` owns requests, deadlines/cancellation, retries, redirects, mutable wire budgets, representation selection and persisted captures. Coverage owns fresh queues, scheduling, graph/body loop detection, required-detail failures, baseline gates and outcomes; `promotableObservations` owns room acceptance. `src/sources/runtime-policy.ts` validates invocation ceilings. `src/events/identity.ts:deriveSourceIdentity` already owns a shared identity mechanism. No adapter imports another venue's implementation.

There is no case here for another scraper framework, universal paginator, raw capture cache or adapter factory. These would duplicate working owners or hide source contracts.

## Ranked candidates and verification contracts

### 1. Bind a source transport to caller cancellation

All ten `src/venues/*/adapter.ts` collectors repeat a `get(url, signal, budget)` wrapper composing the run signal with the crawl signal and forwarding the same mutable budget. Concrete consumers: `collectAstraSource:65`, `collectBadehausSource:89`, `collectCassiopeiaSource:58`, `collectColumbiahalleSource:30`, `collectComedyCafeSource:36`, `collectHeimathafenSource:91`, `collectKesselhausSource:131`, Pfefferberg `collectSource:52`, `collectSchokoladenSource:73`, `collectTempodromSource:64`.

Proposed internal home: `src/sources/bind-transport.ts`; API concept `bindSourceTransport(transport, {signal, representation?})`, with representation explicitly undefined, fixed, or selected per URL. Astra and Columbiahalle request HTML; Comedy selects JSON for API paths and HTML otherwise. Kesselhaus must retain its local required-primary failure bookkeeping around the bound request.

Protect budget object identity, cancellation from either signal (including already aborted), undefined/fixed/function representation, receiver binding and original error identity. Existing failure owners: `tests/source-transport.test.ts` budgets/cancellation/Accept/provenance/redirects and `tests/source-coverage.test.ts` limits/detail failures/cycles. Migrate a plain adapter and a representation-sensitive adapter first; include Kesselhaus only after checking its failure hook.

### 2. Small pure evidence/outcome helpers

- **Invalidate completeness:** four exact named copies: Badehaus `partial:86`, Tempodrom `partial:61`, Cassiopeia `forcePartial:46`, Pfefferberg `forcePartial:48` in adapter files. Preserve failed status, clear scope completeness/evidence and partition completeness; retain observations and diagnostics. Proposed `markIncomplete(outcome): void` under `src/sources`. Columbiahalle/Comedy/Astra have similar inline code, but Heimathafen/Schokoladen/Kesselhaus status behavior differs: do not silently harmonize it.
- **Exact evidence union:** `src/sources/coverage.ts:116`, Badehaus adapter `:112`, Tempodrom `:86`, Astra `:70`, Heimathafen `:77`. Proposed `mergeExactEvidence(...groups)`: preserve JSON-string equality, first-seen key order (and last object reference for identical keys, matching the existing Map), and distinct locators. Semantic URL/hash deduplication is a different behavior.
- **Provenance-free facts projection:** identical `semanticFacts` in Badehaus normalize `:72`, Cassiopeia `:38`, Pfefferberg `:23`, Tempodrom `:32`; inline relatives in Astra/Heimathafen/Kesselhaus/Schokoladen. Proposed `factsWithoutNoticeEvidence(facts)` under `src/events`. Preserve object serialization shape/order and return fresh values. Do not change complete hash preimages: providers use different `tickets`, `ticketUrls` and `ticket` keys. `tests/heimathafen-payload-stability.test.ts` owns unchanged hashes/revisions under capture-only changes and changed hashes for actual notice content.

Small synthetic checks should distinguish failed/partial/success outcomes with nonempty partitions, exact duplicate evidence versus different locators, and changed content versus changed capture provenance. Retain provider fixture/repeat owners. A generic SHA-256 wrapper alone offers too little benefit to justify a package.

### 3. DOM mechanics with explicit venue policies

`src/venues/{columbiahalle,tempodrom,comedy-cafe-berlin}/html.ts:5–20` share decoding, node/attribute/class access and traversal mechanics. Badehaus/Cassiopeia are near matches. Start with exact primitives and fatal UTF-8 decoding; a later factory could accept explicit visibility and block-separator policies. Keep provider-local wrappers.

Visibility is not universal: Badehaus/Cassiopeia/Columbiahalle/Tempodrom/Comedy recognize `w-condition-invisible` and `d-none`; Pfefferberg recognizes `hide`/`d-none`, retains responsive copies and spaces `strong`; Astra has different class and case-sensitive ARIA behavior; Heimathafen's `plain` ignores scripts but does not reject hidden ancestors. Preserve raw traversal for selected JSON-LD separately from visible text. Entity decoding is also different: Comedy parses markup, while Tempodrom escapes angle brackets before decoding entities.

Retained failure owners: Cassiopeia hidden ancestor/template fixtures, Astra hidden-status/title grammar fixtures, Pfefferberg responsive-copy fixtures. Add discriminating small inputs for adjacent table cells, `strong`, `<br>`, mixed-case ARIA, hidden ancestors, selected JSON-LD and malformed UTF-8. A new shared default must not silently rewrite the meaning of accepted fixtures.

### 4. Berlin civil-time resolution, owned by the domain package

Comedy, Columbiahalle and Tempodrom `time.ts:3` and Badehaus normalize `:7` repeat a civil-time resolver, with provider interpretation strings. Other related implementations exist in Cassiopeia/Heimathafen/Pfefferberg/Astra/Schokoladen.

`packages/events/src/time.ts:possibleInstants` already implements the temporal primitive privately, including historical offsets with seconds. Prefer composing/exposing that domain owner through a deliberately scoped API such as `resolveBerlinCivilTime({localDate, localTime, rawText, interpretation})`; preserve collector error mapping in wrappers. Do not add an unrelated resolver to a new tools package. The existing provider algorithms try +01/+02 offsets: replacing them with the broader domain algorithm is not automatically a behavior-neutral move.

Verification: `packages/events/tests/schemas.test.ts` date-only, gap, overlap and historical-offset cases plus Tempodrom, Astra and Heimathafen schedule regressions. Freeze midnight versus unknown clock, invalid dates/times, raw text and interpretation. Preserve Astra's explicit unresolved `0021` anomaly before resolution. Keep source schedule interpretation local: Tempodrom tables/one-hour-before rule, Astra's known-wrong UTC suffix, Heimathafen ACF syntax and Columbiahalle bilingual agreement do not belong in the resolver.

## Defer or reject broader abstractions

- **URL normalization:** only mechanics with explicit protocol/host/query/credential/fragment policies could be shared. Cassiopeia accepts HTTP and identity queries; Pfefferberg requires `eventdate_id`; Badehaus handles NBSP attributes and bare `www`. Preserve transport acquisition policy and persisted identity preimages. No generic query stripping.
- **Baseline regression policy:** Badehaus/Tempodrom blocks are nearly identical, but their ticket/description/location checks differ from `src/sources/critical-fields.ts` (ticket-only loss intentionally excluded). Pfefferberg matches native performances and omits some fields; Astra additionally protects identity strength/clocks; Cassiopeia compares normalized URL/date claims. Defer until explicit policy parameters are useful; do not align policies incidentally.
- **Diagnostics:** a small allowlisted code/evidence constructor may help; a catch-all parser wrapper must preserve original throws, bounded messages, locators, capture hashes and Kesselhaus bookkeeping. Do not export raw thrown text or capture excerpts.
- **Discovery/details/identity:** keep WordPress inventory totals, JSON/HTML closure, language unions, responsive duplicates, taxonomy closure, slot expansion, source-native IDs and required-detail triggers in their venue contracts. Shared graph checks already exist. Similar CMS or presentation is insufficient evidence of equivalent semantics.

## Nx/package decision and migration cost

Generated the actual Nx graph using the pinned local toolchain, with daemon/cloud disabled. It contains three projects and two static edges: `event-collector → events` and `web → events`. Web does not depend on collector internals. Nx fell back from sandbox-denied plugin sockets to in-process analysis and successfully wrote the graph; this was dependency inspection, not a timing benchmark.

An internal module preserves today's graph, TypeScript reference graph and build/test ownership. A new package would require workspace dependency/lockfile and package exports, its own TS build/test projects, root/collector references, Nx targets and offline test discovery. `vitest.config.mts` discovers `tests/**/*.test.ts` relative to each package, rejects empty selections and applies the shared offline setup; copying files without configuring this would lose coverage. Both package and consumer need build ordering via `^build`; declaration exports must work after clean builds.

Avoid a dependency cycle: helpers importing collector-owned `SourceTransport`/`SourceResult`/`SourceError` cannot move to a lower package while collector imports them. `SourceOutcome` is already owned by `events`, so a future tools package may safely depend on that domain package. Either keep collector-owned helpers with their owner, use intentionally narrow structural interfaces, or move the coherent source runtime as a separate scoped architecture change. The last option is substantially larger than deduplicating adapters. Keep Node crypto/DOM/I/O tooling out of the browser-facing `events` package; the domain temporal primitive is a separate exception because that package already owns time semantics.

Current Nx `default`/`^default` inputs include broad project contents and shared globals. Extracting files does not demonstrate faster CI or cheaper equivalent testing. No timing/compute claim is made; any later coverage/task ownership change must follow `docs/ci/test-value.md` and prove retained failure owners and qualified hosted measurements when claiming savings.

## Reviewable implementation sequence

1. BLE-245: transport binding plus exact incomplete-outcome helper; local runtime owners, staged migration and negative checks above. No coverage-policy changes.
2. BLE-246: exact DOM primitives plus provenance projection; preserve explicit provider policies and persisted hashes. Keep complete fixture replay before broad migration.
3. Separate, dependent decision: domain civil-time API with parity matrix, provider error mapping and explicit historical behavior review. Do not bundle it with a mechanical extraction.
4. Reassess a package after those APIs and actual consumers exist. New venues should use verified helpers where the contract fits, and document where it does not. No requirement to wrap every venue in a common factory.

Relevant existing lessons cover clock ambiguity, rich-text boundaries, ticket-linked identity, source closure and safe diagnostics. This audit establishes code-level candidates; it does not validate any new venue or prove live-source compatibility. Record venue-specific counterexamples in the venue README and refine the onboarding skill only when implementation evidence changes its guidance.

## Validation of this report

Read current source/tests/contracts, existing package/Nx/TypeScript/Vitest configuration and shared venue lessons; compared independent pure-helper and orchestration reviews; generated the Nx graph; reviewed the documentation diff. No executable code or test ownership changed, so no new tests or full runtime suite are warranted for this report. Implementation acceptance remains assigned to the failure owners above, not claimed as already run.
