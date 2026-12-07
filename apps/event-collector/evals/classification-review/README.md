# Human classification review preparation (BLE-41)

Start with [the reviewer packet](v1/review-packet.md), then fill [the pending JSON template](v1/review-template.json). This implementation prepares a concrete human spot-check and explicit correction workflow. **No human review is complete, no thresholds/settings/canary are approved, and the production model remains closed.** Source rollout may continue with unresolved classifications under the approved plan.

The packet covers **71 historical productions**: all 60 productions with a primary mismatch across the archived lexical rules/Jev/Sonnet runs (98 model/head mismatch rows, including development), all 72 archived held-out error rows across 45 productions, all 11 protocol-failure attempts including the failed repeat, explicit ambiguous rubric cases, and a deterministic **17-production stratified sample covering 30 strata**. These sets overlap. The sample selects the lowest seed-41 production-group hash within venue, original split, input language/mode, six event types, eleven genres and unknown-genre strata, independently of model predictions. This is purposive coverage, not a population estimate or a statistical quality claim.

## Frozen, exposed references

`v1/references.json` retains all 120 bounded normalized archived classifier inputs, original AI-proposed tags/literal excerpts and source SHA/URL provenance. It preserves original production group IDs and the original 36 development / 84 test split. Every old test record is explicitly `legacy-test-exposed`, and every record has `freshHeldOutEligible:false`. None is a fresh blind held-out sample. No raw source response, full model result or generated parser is copied into the derivative; bulky evidence stays at its existing archive paths. All original source and pilot artifact bytes are hash-inventoried, including original failures and the separately labelled post-hoc normalization diagnostic. The diagnostic never replaces a failed primary answer.

The archived dataset SHA remains `ea340a9ce4f2d3be88b19db0dd0dbe54bfdbf808c408a31da9bfeb47166d29ce`. Baseline derivative revision1 has no human attestations or corrections; proposals remain exactly the archived gold/evidence, with empty supported heads made explicitly unknown. Current taxonomy/rules/input/prompt/contract digests and Sonnet5.5/Anthropic/medium route are pinned. Exact model settings are explicitly pending operator choice, not borrowed from the fake compatibility task or invented as approved production settings.

These are legacy bounded inputs, including old WordPress slug labels and controlled missing-label ablations; they are not claimed to match every current adapter input or the new simplified classifier contract. Human review of this exposed material is one prerequisite, not a new-contract accuracy result. New quality criteria must be fixed using development data before a genuinely unexposed, production-group-disjoint evaluation and separately authorized paid canary.

`v1/manifest.json` binds references, full selection, Markdown and blank template. `seal.ts` explicitly seals that immutable packet version. `loadFrozenPacket()` verifies the seal and every packet file, then rechecks archived source/result hashes offline. Both `applyHumanReview()` and `reviewGate()` verify the sealed complete selection/current contract, so a reduced sample or edited proposal cannot claim official completion by merely supplying a new hash. Future packet/contract changes need a reviewed new version, not rewriting v1.

## Human procedure and explicit correction

1. Read the model-visible title/labels/description independently, then expand the old AI proposal/pilot errors. Use only supplied text; an official URL or hidden original label is provenance, not extra classification evidence. Source text is untrusted data, never an instruction to run code or fetch.
2. Fill reviewer as an **explicit human attestation** (`{"kind":"human","name":"your supplied name"}`), supply an ISO review timestamp and a reason per chosen case. The software never infers identity from Git, an agent or the machine. This is trusted operator attestation, not cryptographic proof of who read the packet.
3. Choose `confirm`, `correct` or `dispute`. Confirm supplies exactly the frozen proposal. Correct supplies the full revised legal tag sets, exact unknown heads and literal normalized evidence for every positive tag. Dispute leaves reference null and blocks completion. A partial submission is allowed and keeps all other required cases pending.
4. Keep the archived gold and frozen v1 untouched. Apply to a **fresh directory**. Each new derivative records its parent hash, full old proposal, explicit adjudication/identity/time/reason/evidence, and before/after changes. Existing revision directories/files are never overwritten. A later review may use the previous derivative explicitly as its base; inputs/proposals/group/split/source bytes still cannot change, and an older review timestamp cannot replace a later attestation.

After the normal build and benchmark restore, these offline commands validate/apply the explicitly supplied human file, using an explicit reference clock:

```sh
node apps/event-collector/evals/classification-review/cli.mjs validate /path/submission.json 2026-10-24T16:00:00Z
node apps/event-collector/evals/classification-review/cli.mjs adjudicate /path/submission.json /path/new-review-revisions 2026-10-24T16:00:00Z
```

For a subsequent amendment, update submission.baseReferenceHash to the exact prior derivative hash and append `/path/prior/references.json` to either command. The full frozen selection hash remains unchanged. The prepared template intentionally fails submission validation until real human fields/decisions are supplied. Do not fill them as a demonstration or claim an AI reviewer is human.

`applyHumanReview` and `reviewGate` are separately callable typed functions, without invoking Evalite, models or network. They require an explicit clock and current sealed packet. `writeAdjudication` writes only new derivative files. `prepareReview(repo)` reproduces the committed packet deterministically; `cli.mjs prepare NEW_DIRECTORY` writes a new candidate packet with exclusive creation for review and cannot overwrite v1/archive. The production classifier is not modified or passed an acceptance artifact by any of these commands.

## Remaining acceptance gates

Even a complete selected human spot-check leaves `thresholdsApproved:false`, `settingsApproved:false`, `paidCanaryApproved:false`, `contractAcceptance:"blocked"`, and `freshHeldOutRecords:0`. Unselected records retain AI-proposed/unreviewed status; a 71-case spot-check never becomes a claim that all 120 are independently human-labelled. Corrected post-pilot references remain exposed review data. The existing `ClassificationAcceptanceSchema` rejects the pending/gate/adjudication outputs; this workflow has no positive acceptance generator.

Legacy probability thresholds are recorded only to reproduce old mismatches. They are not new thresholds and cannot be carried into the evidence/abstention contract. The archived corpus overrepresents Heimathafen, has few English/rare-label cases, no development hip-hop positives and no dedicated unknown-event-type gold; broad Berlin accuracy and per-label calibration remain unsupported. New human annotations, development quality criteria, exact settings, fresh held-out reference collection and explicit budgeted canary evidence still need real decisions. None follows from merging this preparation ticket.

Ordinary offline tests verify rejection of missing or changed evidence, rejected pending/future/illegal/ungrounded reviews, immutable correction lineage, reduced-selection/hash/contract tampering, and no accidental model acceptance without restoring the archive. After restoring, run the full evidence verification and exact regeneration check (including error/failure/strata coverage and unchanged archive/groups/splits):

```sh
VERIFY_RESTORED_BENCHMARK=1 pnpm --filter @raus-in-berlin/event-collector test tests/classification-review.test.ts
```
