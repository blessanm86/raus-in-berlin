---
name: venue-build
description: Builds and accepts event collectors for official venue programmes. Use for venue onboarding, source discovery and coverage, field extraction, or generated collector replacements; use venue-incident for a failed collection.
---

# Build a venue collector

Audit the official programme, build the smallest collector that covers it, and demonstrate acceptance before installing it. Apply the [venue rulings](rulings.md) when the source does not offer an ideal date, detail, or archive contract.

## Audit

- Start with the ticket, current registry, and official programme. Freeze the Berlin scope date and find the all-programme route, required partitions, and any separate listings for rooms or exhibitions. Include every event type; avoid past backfill and arbitrary future cutoffs. Check whether “load more” reveals cards already in the HTML or advertises another native response. Read all selected server-rendered cards, not just the initially visible batch.
- Before broad capture, record in Linear the source of each required fact, stable occurrence keys, request limits, stop/empty evidence, and what would make coverage incomplete. Preserve explicit room and change notices. Inspect native representations and original responses, including disagreement between a listing and an API. HTTP success and isolated future listings do not establish a usable programme by themselves.
- Fetch only official detail pages needed to resolve missing or ambiguous required facts; verify the join to the selected occurrence. Preserve identity across ordering, repeated views, and revisions. Distinguish a production, a performance, and a continuous exhibition; one ticket link can cover multiple slots. Keep show, doors, and end distinct.
- Keep original responses and request/response metadata with SHA-256, capture time, and code version in retained local evidence. Commit only safe replay fixtures and compact sanitized evidence. Browser or curl discovery does not prove that the native collector sees the same response.

## Build

Run `pnpm venue:new <slug>` for a new generated provider. Complete the draft bundle, pure parser, acceptance plan, and independent replay expectations. Use `provider:<slug>` for a new provider and `source:<slug>-programme` for its single combined programme; preserve registered IDs on replacements. Keep occurrence identity, classification, reconciliation, and public filtering in their owning host layers. Use the compiler-owned transition declarations; do not run unreviewed candidate code directly on the host.

Author the collector and its tests yourself; do not make paid model calls or invoke hosted Sonnet repair. Admission is enforced by `scripts/model-policy/check.mjs` and CI; follow the [install contract](../../../docs/event-collector/model-policy.md#one-pr-admission--ble-333) or [replacement contract](../../../docs/event-collector/model-policy.md#agent-authored-generated-replacements--ble-428) when preparing the package.

## Accept and ship

- Run `pnpm venue:accept <slug>` and inspect the first failure. Use independent expected facts and controls for bounds, wrong dates, repeat stability, semantic changes, and a genuine required-response failure after a successful prefix (root failure for an atomic source). Check that the failure cannot promote a partial inventory or erase prior facts. Use `--live` only for authorized native parity in the script's isolated development state; a normal collect or an improvised dry-run can use shared paths. An offline task uses only its supplied captures and output contract.
- Install the reviewed immutable bundle and replay evidence with an active venue catalog row and its admission entry in the same PR. Let the build generate the shared catalog/index. Do not merge an inactive new install or defaults incompatible with normal collection. If a non-additive registry change needs a writer window, ship only compatible preparation until the [approved state operation](../../../docs/event-collector/storage-retention.md#v2-registry-changes) is verified.
- Follow the [PR workflow](../../../docs/development-workflow.md) and use `pnpm venue:ship <reviewed PR number>` after review and authorization. Report what native acceptance, exact-head replay, and main CI actually showed. Record automatic recollect, later full-run publication, or owner-only evidence as separate follow-ups; merge does not authorize a production dispatch, write, or release.
