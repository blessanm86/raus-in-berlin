---
name: venue-build
description: Builds and accepts event collectors for official venue programmes. Use for venue onboarding, source discovery and coverage, field extraction, legacy-to-generated migrations, or generated collector replacements; use venue-incident for a failed collection.
---

# Build a venue collector

Audit the official programme, build the smallest collector that covers it, and demonstrate acceptance before installing it. Apply the [venue rulings](rulings.md) when the source does not offer an ideal date, detail, or archive contract.

## Audit

- Start with the ticket, current registry, and official programme. Freeze the Berlin scope date and find the all-programme route, required partitions, and any separate listings for rooms or exhibitions. Include every event type; avoid past backfill and arbitrary future cutoffs. Check whether “load more” reveals cards already in the HTML or advertises another native response. Read all selected server-rendered cards, not just the initially visible batch.
- Before broad capture, record in Linear the source of the title, date and venue or room, stable occurrence keys, request limits, stop/empty evidence, and what would make coverage incomplete. Apply the [venue and event URL fallbacks](rulings.md#field-tiers-and-decline). Prefer official structured data (JSON-LD, embedded data, a calendar feed, or an API) when it covers the audited programme and required facts. Compare it with the visible listings and use those listings to fill gaps. HTTP success and isolated future listings do not establish a usable programme by themselves.
- Pass literal badge and notice text, including unfamiliar wording, to the shared row policy whenever the title, date and venue or room are proven. Never use a closed list of optional labels or require identical badge text across listing and detail pages. Prove the destination of an explicit move before assigning a room; send unresolved moves and malformed occurrences through the bounded dropped-row path. Identify and log standalone undated announcements separately only when the remaining programme proves inventory.
- Fetch only official detail pages needed to resolve missing or ambiguous required facts; verify the join to the selected occurrence. Preserve identity across ordering, repeated views, and revisions. Distinguish a production, a performance, and a continuous exhibition; one ticket link can cover multiple slots. Keep show, doors, and end distinct.
- Keep original responses and request/response metadata with SHA-256, capture time, and code version in retained local evidence. Commit only safe replay fixtures and compact sanitized evidence. Browser or curl discovery does not prove that the native collector sees the same response.

## Build

Run `pnpm venue:new <slug>` for a new generated provider. Complete the draft bundle, pure parser, acceptance plan, and independent replay expectations. Use `provider:<slug>` for a new provider and `source:<slug>-programme` for its single combined programme; preserve registered IDs on replacements. Keep occurrence identity, classification, reconciliation, and public filtering in their owning host layers. Use the compiler-owned transition declarations; do not run unreviewed candidate code directly on the host.

Set a default event type for the venue ID in the [shared venue table](../../../apps/event-collector/src/snapshot/venue-default-event-types.ts) when one category describes its programme. Omit mixed programmes. The public snapshot uses the default only when the event has no category of its own; keep defaults out of generated bundles.

Author the collector and its tests yourself; do not make paid model calls or invoke hosted Sonnet repair. Admission is enforced by `scripts/model-policy/check.mjs` and CI; follow the [install contract](../../../docs/event-collector/model-policy.md#one-pr-admission--ble-333) or [replacement contract](../../../docs/event-collector/model-policy.md#agent-authored-generated-replacements--ble-428) when preparing the package.

For an incumbent in `src/venues/`, read [Legacy cutover](legacy-cutover.md) before starting the generated install. The generated-to-generated successor route does not cover legacy retirement.

## Accept and ship

- Run `pnpm venue:accept <slug>`; inspect the first failure. Check independent bounds and date cases, repeat stability, semantic changes and the required-response fault (root for atomic sources). It must preserve prior facts without promoting partial results. Use `--live` only for authorized isolated native parity; cite the count and capture hashes from its pass line. Offline tasks use supplied captures only.
- For a new venue, review the bound evidence and copy the pass line's `install.files` from `install.directory` to their repo-relative paths. Include the replay test and safe fixtures in that PR; the build generates shared metadata. For an already-generated venue, use the reviewed successor path. Ship only compatible defaults until any required [registry state operation](../../../docs/event-collector/storage-retention.md#v2-registry-changes) is verified.
- Follow the [PR workflow](../../../docs/development-workflow.md) and use `pnpm venue:ship <reviewed PR number>` after review and authorization. Report what native acceptance, exact-head replay, and main CI actually showed. Record automatic recollect, later full-run publication, or owner-only evidence as separate follow-ups; merge does not authorize a production dispatch, write, or release.
