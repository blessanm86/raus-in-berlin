# Shared event contracts (version 1)

`@raus-in-berlin/events` exports strict Zod 4.6.7 runtime schemas and inferred TypeScript types through its ESM entry point. Parse untrusted JSON before using it; schemas do not coerce or silently strip fields. Standalone venue, location, source occurrence, canonical occurrence, classification, revision and catalog records require `schemaVersion: 1`. Unsupported/missing versions are rejected; this package does not perform migrations.

```ts
import { CanonicalOccurrenceSchema, type CanonicalOccurrence } from '@raus-in-berlin/events';

const event: CanonicalOccurrence = CanonicalOccurrenceSchema.parse(input);
```

## Records and identities

- `primitives.ts`: branded stable IDs, timestamps, HTTP(S) URLs, content hashes and version. IDs use explicit namespaces (`venue:`, `location:`, `provider:`, `source:`, `event:`, `observation:`, `run:`, `revision:`). Allocate once and persist: changing a title/date/location never computes a replacement canonical ID. ID generation, matching and reconciliation are not implemented here.
- `records.ts`: venues and actual event locations/rooms, source identities/observations, canonical occurrences, literal evidence, independent lifecycle/availability/freshness, classification and semantic revisions. A source key is scoped by source ID; a native **performance** ID and a production ID are separate fields. URL keys retain query parameters. Fallback keys remain explicitly weaker and must not justify automatic rescheduling or cross-source merges.
- `catalog.ts`: a validation bundle checks canonical foreign keys within these domain records, alias uniqueness, source-key collisions, room-parent cycles, observation ownership and contiguous revision history. It is not a master-file format or a storage layer. References use current canonical IDs; aliases are reserved for identity resolution. Offsite locations can have `venueId: null`; one occurrence can reference several rooms. An unlinked source observation can remain as evidence pending reconciliation.

Canonical facts require provenance for resolved fields; missing/unknown data is explicit, not inferred from an empty string. Source observations retain original label field names and literal values (including unmapped labels). Notices retain raw text, prior schedules/locations, replacement links and evidence. A notice may have no reliable current show date; an ordinary performance requires one. No schema filters an event by event type or public location scope.

Revisions store changed fields with validated before/after values, run IDs and evidence. They can record classification, aliases and source links as well as event facts; freshness attempts are separate. Initial creation is revision 1; a catalog at revision N needs exactly revisions 2 through N for that occurrence. Schema validation does not execute reconciliation, verify captured bytes, or prove that revisions faithfully describe a real historical source.

## Dates and uncertainty

An `EventSchedule` has separate `show`, `doors` and `end` values, each nullable. An `EventTime` contains its own Berlin local date and nullable time, so doors/end can fall on another date across midnight or year boundaries. Use minute/second local times, real ISO calendar dates and `Europe/Berlin`:

| Resolution | Contract |
| --- | --- |
| `date_only` | Known date, null time/instant/offset; never midnight |
| `unresolved` | Known date/time but interpretation still requires review; null instant/offset |
| `ambiguous` | Berlin DST overlap; null instant/offset |
| `nonexistent` | Berlin DST gap; null instant/offset |
| `resolved` | Instant and explicit offset agree with the Berlin wall clock; source-specific interpretation explains the resolution |

Ambiguous times can be resolved when an explicit source offset/instant disambiguates them; schemas do not choose a side of the overlap. Historical Berlin offsets with seconds are supported. Raw source text and interpretation remain alongside the value. Unknown/yearless dates remain in an undated notice's `rawDateText` rather than acquiring an invented year. These schemas validate representations; provider-specific year inference and normalization belong in later adapters. No live clock or host default timezone is consulted.

Lifecycle (`scheduled`, `cancelled`, `postponed`, `rescheduled`, `unknown`), availability (`available`, `sold_out`, `unknown`) and freshness (`current`, `missing`, `stale`, `unknown`) are independent. Missing data never becomes cancellation. A current freshness claim requires a confirmation timestamp.

## Approved taxonomy and classification

`taxonomy.ts` preserves exactly the approved `agent-research/config/event-taxonomy.json`: six event types and eleven music genres, including labels and version 1. A fixture test compares the full approved contract to prevent drift. Multiple IDs are allowed; duplicate or invented IDs (including `workshop` or an `unknown` genre ID) are rejected. Unknown/unresolved genres use empty tags plus explicit unresolved heads; original labels remain available. `other` is an approved event type, not an automatic substitute for every unmapped label.

Classification stores rule tags separately from optional model tags with literal excerpts, independent unresolved heads, explicit model abstention, input hash, taxonomy/rules/prompt/model/provider versions and validation timestamps. It does not store generated probabilities. Validation state is separate from completeness: a validated shape can still have unresolved heads. Model evidence grounding against normalized input, semantic tag quality, caching, inference and spending enforcement remain later classification work.

## Boundary with later tickets

BLE-27 defines provider/source configuration, requested/established coverage, run/source outcomes and quarantine interfaces using these domain contracts. Public snapshot envelopes/filtering, durable master composition, persistence/migrations, identity resolution/overrides and collection behavior remain their own tickets. Source/run foreign keys must be validated when those registries are composed; the domain catalog cannot validate registries it does not yet contain.

Offline validation from the repository root:

```sh
mise exec -- pnpm install --frozen-lockfile --offline
mise exec -- pnpm run typecheck
mise exec -- pnpm run build
mise exec -- pnpm test
```

Synthetic fixtures exercise date-only/undated records, DST gaps/overlaps, year rollover, repeated productions/performance IDs, joint rooms, literal source labels, classification abstention, schema versions, provenance, aliases, references and revisions. They make no venue or model requests and do not rewrite archived research.

## Provider and coverage contracts (BLE-27)

`providers.ts` exports versioned source/provider definitions and `ProviderRegistrySchema`. One provider owns exactly one venue; it can require several sources. A source can serve several venues without merging their provider IDs. Registry validation rejects duplicate identities, missing source/venue/room references, cross-venue provider rooms and undeclared hosts/delegation. `coverage.ts` exports open-ended or date-bounded scopes, explicit discovery/termination/empty evidence, source outcomes, provider acceptance/quarantine and a collection-report validation envelope. Generic typed `ProviderAdapter<Services>` and `SourceAdapter<Services>` describe internal adapters with injected host services, without introducing a plugin loader.

No date bounds means `{ kind: 'all-published' }`; bounded scopes have nullable `from`/`to` with at least one real, ordered bound. Published extrema are descriptive and never completeness proof. Complete partitions require affirmative source-end/empty termination evidence; request/time caps, loops and required-detail failures cannot establish completeness. Empty results additionally require explicit empty-programme evidence. Source success requires explicit full-requested-scope evidence, not merely successful pages.

`ProviderResultSchema` retains candidate observations on quarantine, but quarantined/blocked results cannot accept partitions. Whole-provider acceptance requires successful complete outcomes for every required source, every partition accepted, and every declared provider room covered. Partial acceptance requires a provider explicitly configured for independent partitions and names only existing complete source partitions. `CollectionReportSchema` validates the result against the frozen registry, source versions, run IDs, requested scopes and room routing. These schemas validate declared evidence and consistency; BLE-33 still implements traversal/regression/acceptance gates and proves claims against captures. Collection reports are not durable master files. Source/run registry composition with stored event history remains a persistence concern; no source fetching or master mutation occurs here.
