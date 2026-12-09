# Milestone 3 compatible integration — BLE-248

19 November 2026. Ticket. This change prepares an explicit fifteen-provider candidate. `registry.ts` and production collector defaults remain the accepted ten-provider registry. No private checkpoint, public dataset, website event content, source authority or historical location identity is changed by this integration.

> Retired 28 November 2026 (BLE-329): `milestone-three-probe.yml`, `lido-source-acceptance.yml` and `registry-migration.yml` were removed, along with `acceptance/milestone-three-probe.mjs` and the probe-replay test. The Lido operator `acceptance/lido-acceptance.mjs` remains for authorized reruns (see the Lido README). Registry migration is now a mode of **Reviewed private storage maintenance**. The commands below are historical.

## Evidence and acceptance boundaries

The five source prerequisites are merged: Lido BLE-72 / PR157 (`953d403`), Privatclub BLE-73 / PR156 (`7bbaf46`), Columbia Theater BLE-74 / PR158 (`7cc7baf`), Bi Nuu BLE-75 / PR159 (`b7b77c4`), Gretchen BLE-76 / PR160 (`e1a1775`). Their dated native acceptance manifests are in `agent-research/provider-acceptance/`: `lido-2026-11-18.json`, `privatclub-2026-11-18.json`, `columbia-theater-2026-11-19.json`, `bi-nuu-2026-11-19.json`, `gretchen-2026-11-19.json`. Original bytes, failed attempts, runtime/operator archives, replay/session locators and timestamps remain under shared main `.local/ci/ble72` through `.local/ci/ble76`; replay never refreshes their capture dates.

`milestone-three-integration.test.ts` combines fifteen genuine adapters/controller with explicitly synthetic finite complete envelopes around original selected fields. Literal provider/native IDs, routing, distinct Senta performances, unknown/pending classification, repeated source identities/payloads, old/new provider isolation, canonical/public preservation, stale freshness and strict pre-I/O registry refusal are integration proofs. They are not full native programme or current health proofs. Existing provider parsing/coverage/acceptance owners remain intact. The dispatched probe operator is also exercised offline against a synthetic saved graph, including actual provider-local last-required-response failures and archive tamper refusal.

The title-only allocation heuristic reports one similar-cross-source review in this synthetic graph: Lido SENTA on 6 December 2026 at 16:00, location Lido, occurrence-URL key; Columbia Theater Senta on 12 December 2027 at 16:00, location Columbia Theater, native performance 28356. Independent retained-field review also finds no published continuity/change claim: Lido describes a sold-out family Mitmach-Popkonzert with 15:00 doors/16:00 show and no relocation/change notice; Columbia Theater carries “Ich bin stark - Tour”, 15:00 doors/16:00 show with ordinary status flags and no change info. These are source-backed distinct performances. Both canonical IDs and public records remain separate; no shared-performance claim, identity override, merge or production write is proposed. Allocation-time review count is one and repeat count is zero under the existing identity mechanism. Actual hosted reviews/quarantined rows must be inspected independently; synthetic adjudication does not preapprove a different live pair.

Local fifteen-adapter acceptance includes a synthetic Comedy Café success. Hosted Comedy Café access remains blocked/parked under BLE-221 and is not counted healthy. Nine old providers have dated production health evidence; five additions target fourteen healthy venues. Classification remains rules/unknown/pending with zero paid calls. Source acceptance does not establish classifier quality or authorize paid classification.

## Manual new-five hosted proof

After this compatible PR merges, dispatch `milestone-three-probe.yml` on main:

```sh
gh workflow run milestone-three-probe.yml --ref main
```

The workflow selects only Lido, Privatclub, Columbia Theater, Bi Nuu and Gretchen through the candidate registry. It imports no default services, checkpoint store or public data publication operation. All four service paths are explicitly rooted in a fresh `$RUNNER_TEMP/milestone-three-probe`; no production master is read. The job has no API key or private storage credential injection and rejects relevant credentials if present. Native HTTP uses existing transport/accepted representations and source-specific bounds; invocation ceilings are 512 physical requests/900 seconds, with a 25-minute job limit. Actual request counts are measured, not pinned to a changing programme.

Following native access, sockets/fetch are denied and exact original response bodies/provenance are replayed twice. Fresh-state canonical UUID allocation is compared by source membership/facts; repeat state must preserve exact canonical IDs. Every provider's actual final required response is then failed after its own successful required prefix, with an accepted baseline immediately before each fault. Columbia Theater/Gretchen each use one atomic response: within-source late-prefix is explicitly N/A, root-failure prefix zero. Other providers continue; prior facts/payloads/identities remain, missing count stays zero. Durable commit outcome, detailed report, zero attempts and no identity quarantine are required. Initial identity review reasons/counts and bounded source-backed date/location/key/canonical context are retained in `identity-reviews.json`; any review requires operator inspection before rollout. Conflicting strong evidence fails closed.

`milestone-three-private-proof` uploads even on failure. It contains complete native byte/provenance state, native outcome, candidate master/report/snapshot, compiled runtime archive and hashes, operator bytes, replay/failure state, bounded operation status and a sorted byte/hash index. Console output contains a small sanitized summary or generic error, never raw HTML/tokens. Artifact inventory rejects symlinks/escaped paths and bounds directories (2,000/depth20), files (20,000), per-file bytes (64MiB) and total bytes (2GiB). Retained replay first verifies the whole artifact index and exact runtime binding. A new directory is required, and no automatic retry occurs.

Download the private artifact into a NEW ignored shared-main retention directory before its 90-day GitHub expiry; retain independently and indefinitely. Require a successful workflow and verify `artifact-index.json` plus operator/runtime hashes; an operation-status file alone is not proof, including when final inventory validation itself fails. A downloaded original can be replayed without HTTP from the same compiled runtime:

```sh
node apps/event-collector/acceptance/milestone-three-probe.mjs replay /ABS/new-replay /ABS/retained-original
```

The new-five-only snapshot remains a private candidate artifact; it must never be passed into publication/propose/deploy. This probe does not refresh the old nine, retry Comedy Café, read/write production checkpoints, classify with models, activate defaults or publish data.

## Exact compatible migration plan

`registry-migration.yml` adds only the explicit `ble248` choice. Existing BLE194/211/215 contracts and behavior remain. `scripts/checkpoints/migrations/ble248.json` pins the read-only cloud verification from the reviewed BLE-248 workflow:

| Authority | Pin |
| --- | --- |
| Checkpoint sequence / master revision | 11 / 11 |
| Checkpoint ID | `05c9d77a-7d50-4468-b3bc-c812cb03766c` |
| Manifest SHA256 | `ea0a10b099d21aeaffe395992f27219df830e29c6f985da87b61bdba7ee424a1` |
| Old master SHA256 | `0f8e8a36c893116784890ddde2f7a86d3c9acbdfdc28a04c6bfd1e7bbd324e59` |
| Old ten-provider registry | `b68059c860f24e33e0be7e3c11f9d1c98a20fa408bb7db613d27fcd9deafedf6` |
| Five accepted additions | `87b25fc816c8702a01e59fee3d0caa2f6671354803fd203be06d586de0598231` |
| Candidate fifteen-provider registry | `7b2ce33f278fefd42b8522f930dfa02579f1dbe0935a315138dfd60112f2cf2c` |

BLE-250 updates only the candidate Lido source adapter and provider coverage versions to `lido-rails-listing-v2`; old checkpoint/master/registry authority stays unchanged. The previous v1 target `20474587898f2d12e2647a4bafde96fb6cc4d83b3519df630989321699c35884` and addition `234014fa91011aca4c7cf482f92e868998a18a2565501074091dead3bf2643bf` are superseded. The prior actual read-only plan from run44465941962 (planned master prefix `23665f`) belongs to that v1 target and MUST NOT be applied to v2. After this repair merges, run a fresh read-only plan and review its exact new proposed master hash; no v2 planned master hash is claimed here. The dated PR161 evidence JSON remains immutable evidence of the earlier compatible version.

The exact additive delta has 27 rows: five venues, twelve locations, five sources and five providers, in the reviewed fragment order. Every old collection is an exact prefix; existing offsite identities stay unchanged, including separately named physical destinations. No implicit aliasing/physical-location consolidation occurs. The new narrow kind requires ticket BLE-248, exact accepted fragments/addition hash, exact old base, target hash/order and reviewed delta. Rebinding pins cannot admit arbitrary changes.

After merge, the read-only plan restores the actual old checkpoint into isolated runner state and returns the actual proposed master hash:

```sh
gh workflow run registry-migration.yml --ref main -f contract=ble248 -f mode=plan
```

Review `migration-summary`: eventChanges0, historyPreservedtrue, sourceRequests0/modelCalls0, exact old authority, target hash and planned next revision12. The planned master hash is deliberately not fabricated from a local/protected primary master. Any authority drift stops and requires a newly reviewed contract/plan. Planning performs no cloud write.

Actual apply/production activation and public release remain separate gates. Prepare/review a separate activation PR and concrete rollout operation after hosted proof and real plan inspection, obtaining any missing exact production authorization then. `apply-reviewed` refuses before store access unless active production registry and target equal the candidate; it also requires exact current authority and exact planned master hash. Only registry/venues/locations/revision may change. Existing writer/CAS safeguards preserve all observations, canonical identities, classifications, runs, reports/captures/ledgers and exact prior master bytes; offline in-memory-store tests prove old backup and new cold restore. An apply outcome is not a rollback permission: preserve displaced/new evidence and use the reviewed guarded recovery APIs with advancing revision, as documented in [backup recovery](backup-recovery.md). Never delete/reseed a master or reset financial ledgers.

## Remaining handoff

Hosted new-five native access and real cloud read-only plan are pending until this compatible merge. Production activation/apply, subsequent production collection/public data review, release verification and any paid quality work retain their separate gates. Milestone 3 is not released by a passing synthetic fixture or probe. BLE-199 owns the independent session/skill retrospective after integration evidence is available; no Milestone 4 or BLE-247 work is included. Shared source learning already records all five final acceptances. Integration-specific findings are sent to the coordinating agent for a fresh anchored shared-document contribution; existing source/native/evidence guidance applies and no venue grammar or shared skill change is needed here.

## BLE-250 hosted language repair staging

Hosted new-five run44465941677 retained37 successful requests/310 accepted source occurrences across Privatclub112, Columbia Theater94, Bi Nuu31 and Gretchen73. Lido's only root response (SHA `b6e09aaf6d763a046663d9a73d7b5c5dca6fccf663aa2481e0bb4523113f5918`, captured05:33:41.577Z on19November) used German selected fields and failed the English-only clock-role grammar at `Einlass`. All original197 artifact files stay privately retained and hash-verified; the cause/timing of the language difference is unknown. This is not evidence of an IP/access block or complete current Lido discovery.

After the source repair/workflow merges and its review/checks pass, the coordinating agent may dispatch the scoped main-only `lido-source-acceptance.yml`. It reuses the existing Lido isolated operator and fetches only Lido's genuine required graph: currently expected11 requests, source ceiling64 physical requests/180s, invocation ceiling128/240s. It does not fetch the healthy four. Refetching Lido root once provides one coherent fresh source graph without a new staged transport abstraction solely to save one GET; the rejected original root stays retained/dated. No unneeded detail is introduced when a teaser already has full listing facts.

Before HTTP the workflow archives the exact operator and every compiled collector/events JS file with hashes. All four state paths use fresh runner-temp directories; the protected path is explicitly absent and is not a production master. No Blob/model credentials are provided, no production state is restored/accessed, and no default services or public publication operation runs. A bounded artifact index and private90-day upload retain success/failure evidence; download and preserve originals independently before expiry. The existing full-five probe assertions remain unchanged.

Root coordinates a separate qualified offline combined-five replay using the original healthy-four responses plus fresh accepted Lido bytes, recording each original capture window and separate operator/runtime bindings. Reusing four captures does not refresh their timestamps or establish fresh source access at the Lido completion time. Native repaired-Lido proof, mixed original-graph repeat/failure/independence proof and a new v2 actual read-only plan remain pending at this repair PR; activation/apply/public release stay gated. No migration has been applied.

## Staged activation follow-up — BLE-249

Compatible PR #161 merged before activation preparation. The [separate BLE-249 activation handoff](milestone-three-activation.md) records the actual successful read-only plan and failed first hosted probe, preserves the outstanding Lido repair/proof gate, and stages production-default wiring in an unmerged PR. The compatibility/no-production-write claims above describe BLE-248's preparation; they do not claim activation or release occurred.

## Final v2 preparation evidence — activation still gated

BLE-250 PR #163 is merged. V2 read-only plan44470303173 returned actual planned master `3c967bb6b604473499373b2802da0513d8a1cda05154063b2e52192996cc5ebe` for candidate `7b2ce33f278fefd42b8522f930dfa02579f1dbe0935a315138dfd60112f2cf2c`, revision12/history preserved/eventChanges0. Lido-only hosted44470307012 accepted its fresh English eleven-response graph; a full native German graph remains unproved. Independently reviewed combined proof3 reuses the original 37 healthy-four responses plus the eleven Lido responses without refreshing their separate clocks: 400 source/canonical records, 394 public events, 339 pending / 61 rules-validated records with null model fields, 12 durable reports and five qualified failure/independence controls. Three actual title-only pairs have distinct published slots; South Arcade has positive same-performance relocation evidence, two private rows and only one public row, queued separately as BLE-251 without a merge. See the [final activation handoff](milestone-three-activation.md) and compact v2 manifest for exact hashes, fault qualification and remaining final-check/production-authorization gates. This completes preparation evidence, not production activation/apply/public release.
