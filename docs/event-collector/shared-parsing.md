# Shared parsing mechanics

BLE-246 extracts a small internal seam from the accepted venue implementations. It does not add an Nx package or change a source contract.

`apps/event-collector/src/parsing/html.ts` provides attribute/tag/class access, strict original-byte UTF-8 parsing and `createHtmlReaders`. Callers explicitly supply visibility, block-separator and cardinality-rejection policies. The migrated Columbiahalle, Tempodrom and Comedy Café wrappers keep those policies locally and retain their existing exports. URLs, identity rules, time interpretation and raw selected JSON-LD traversal remain provider-owned.

Do not treat these three matching wrappers as a universal visibility policy. Pfefferberg recognizes different CMS hidden classes, retains responsive copies and spaces `strong`; Astra and other providers have further distinctions. New consumers must prove their original-field contract instead of adopting defaults by resemblance. `tests/parsing-html.test.ts` protects byte decoding, text boundaries, class/ancestor/ARIA handling, rejection identity and selected raw-versus-visible traversal; retained venue fixtures own the complete parsing/coverage behavior.

`apps/event-collector/src/events/facts-projection.ts` provides `factsWithoutNoticeEvidence`: a shallow projection omitting only notice evidence, with fresh top-level object, notices array and notice objects. Other nested fact values retain their references. Badehaus, Cassiopeia, Pfefferberg and Tempodrom re-export it through their previous `semanticFacts` names. Hash envelopes, ticket key names/sorting and serialization order stay exactly with the existing provider functions. This helper is not a canonical serializer or a way to remove observation evidence.

`tests/facts-projection.test.ts` specifies a literal serialized projection independently of the helper and distinguishes capture-only changes from actual notice/title/replacement/location changes. Existing provider repeat and Heimathafen payload-stability suites remain in place; no test owner, coverage gate or identity policy is moved or weakened. See the [reuse audit](reuse-audit.md) for deferred candidates and package-boundary tradeoffs.
