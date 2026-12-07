# Backup, guarded restore and registry migration

The owner superseded indefinite production event retention on 19 November 2026. Follow [bounded storage and retention](storage-retention.md) for upcoming state, event expiry, explicit revision baselines, bounded checkpoints and fenced object cleanup. Financial ledgers and curated offline regression/release evidence remain independent. A merged worktree never authorizes an ad hoc purge; apply the reviewed retention policy and concrete production plan. Generated staging owned by a completed operation and explicitly verified dead locks have narrower cleanup rules; see [storage recovery details](../../apps/event-collector/src/storage/RECOVERY.md).

Current hosted operations use the [V2 storage runbook](storage-retention.md), including selective verification and bounded evidence export. The dated v1 rollout/export/identity procedures below are historical evidence, not current production dispatch instructions; use a compatible reviewed V2 operation for new state changes. Local recovery APIs remain distinct from hosted checkpoint retention.

## Independent backup and manual Git trail

Stop mutating collection/maintenance/snapshot commands or use a genuinely consistent filesystem snapshot. Do not copy an active writer as though its master, report and ledger were one transaction. Record current master revision/byte hash, relevant run IDs, code/adapter versions and any incomplete commit/report state.

A backup needs **both** structured data and ignored evidence. With a new destination on an independently retained device/store, the following illustrates a stopped-state copy (replace the absolute destination):

```sh
(
  set -e
  collector_main=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")
  collector_backup=/ABS/independent-device/new-collector-backup
  mkdir -m 700 "$collector_backup"
  mkdir "$collector_backup/.local"
  cp -pR "$collector_main/data" "$collector_backup/data"
  cp -pR "$collector_main/.local/event-collector" "$collector_backup/.local/event-collector"
)
```

An existing destination makes `mkdir` fail; do not merge over a previous backup. Missing required directories require investigation, not silent omission. Verify every copied regular file's byte length and SHA-256 against a source manifest, including `.local` response hashes/provenance, budget ledgers, maintenance CAS, model/candidate evidence and ignored `data/*.backup-*`/restore intents. Record and investigate symlinks rather than following arbitrary paths. Confirm capture/CAS objects against their content-addressed filenames and keep the manifest with the backup. Read a copied master with `readMaster` and validate copied ledgers with `readBudgetLedger`; file copying alone does not validate domain/accounting schemas. The runnable drill below demonstrates these checks on isolated data; it does not create or validate a production backup.

Git is a separate, manual review trail. Review structured `data/master.json` and selected `data/runs/` changes, inspect for unintended/private payloads, then use a ticket-linked Orca data worktree based on refreshed main. Because collection writes shared primary paths, explicitly copy only the reviewed stopped-state structured files into that task worktree before staging. Run `git diff --check`, review `git diff --cached`, commit with the ticket ID, push its task branch and create a PR; merge only after review/checks. Do not switch/reset the dirty primary checkout, commit directly to main, add all ignored files or use force-add as a capture backup. Record the resulting PR/commit in Linear/Orca and confirm the remote contains it. A local commit alone is not a remote backup.

Git never contains ignored capture bytes, ledgers, CAS or recovery archives unless deliberately committed, which this workflow does not recommend. A structured commit with capture hashes cannot recreate those bytes. This manual/local procedure does not configure remote capture backups or cleanup. Hosted capture recovery and expiry are handled separately by V2 checkpointing and its bounded retention policy.

## Read and restore with actual library APIs

There is no restore/recovery CLI command. Build first and use reviewed Node code importing `apps/event-collector/dist/storage/recovery.js`. Never replace authoritative master with `cp`, `git checkout`, `git reset` or a JSON editor to bypass the lock/revision checks. `git show <verified-commit>:data/master.json` can materialize a **separate** candidate backup file for validation; it is not an authoritative restore.

1. Stop all mutators, retain a complete independent copy, inspect lock ownership and select a separate valid backup. `readMaster(backupPath)` validates encoding/domain/reference invariants and gives its exact original byte hash. Hash current bytes independently, including malformed/non-UTF8 bytes; nonexistent current state uses `null`.
2. Record a nonempty reason, expected current/backup hashes and a next revision greater than **all known** master revisions. For corrupt current bytes the API cannot discover historical maximum revision; inspect independently retained manifests, prior masters and reports. A current read failure never means “start at revision 1”.
3. Call `restoreMaster(masterPath, backupPath, {expectedCurrentHash, expectedBackupHash, nextRevision, reason})`. It uses the same writer lock, validates backup, compares exact hashes, stages/flushes/validates, preserves displaced bytes and writes an intent before atomic rename. A stale hash, missing reason, nonadvancing revision or live writer fails closed.
4. Reread master and compare its exact hash/revision with the intent's `committedHash`/`nextRevision`. An intent is not independent commit proof, and a post-rename error is not proof of rollback. Retain displaced archives, selected backups and intents through the applicable reviewed recovery window; legacy procedures must not override the newer production retention policy. Restore makes selected older domain/history authoritative under a new revision; newer displaced history remains in the archive, not silently merged.

Example reviewed API call from the repository root, after the operator has established the four values from evidence:

```js
import {readMaster, restoreMaster} from './apps/event-collector/dist/storage/recovery.js';
const result = await restoreMaster(masterPath, backupPath, {
  expectedCurrentHash, expectedBackupHash, nextRevision, reason,
});
const checked = await readMaster(masterPath);
if (checked.hash !== result.hash) throw new Error('Restore verification changed');
```

`readMaster` and `planMasterUpdate(path, nextProposal)` are read-only and create no directories/locks. Planning requires exactly the next revision and does not decide provider acceptance. `writeReconstructedReport(masterPath, runId, reportDirectory)` uses the writer lock and emits `kind: reconstructed-summary`, `completeDetailedReport:false`. Durable outcomes/counts/evidence survive; raw candidate observations/model responses do not. Restore the original verified detailed report from independent backup when needed. A reconstructed summary is not sufficient for collect's full prior field-presence baseline: `source-baseline-unavailable` must remain closed until original reports are restored or an explicit rebaseline design is reviewed.

Budget ledgers are independent financial authority. Never roll them back, reset holds or label unknown charges free because event master was restored. Verify their latest independently retained history and reconcile uncertain dispatch/settlement before further paid work. Parser/classification purpose/run scopes and historical benchmark accounting remain separate.

## Writer locks and recovery remnants

`inspectMasterLock(masterPath)` reports a complete owner token/PID/host record. `recoverMasterLock(masterPath, expectedToken)` is explicit and permitted only when the same local owner PID is demonstrably dead (ESRCH). Live/reused PIDs, remote owners, missing/malformed records, permission errors and symlinks fail closed. Lock age is never death evidence. Recovery serializes through `.lock.recovery`, rechecks token/death, retires the old lock and removes only that verified lock.

If a recovery process itself dies, a recovery mutex/retired directory may remain. Preserve it and inspect host/PID/contents under exclusive operator control; malformed/missing owners require a deliberate filesystem investigation. Do not add automatic startup deletion or remove it just because it is old. Cooperative writers must use the same absolute master path.

## Runnable offline restoration drill

From the built checkout, choose a **new** absolute directory whose parent exists. The script rejects an existing directory and never reads default production paths:

```sh
node apps/event-collector/acceptance/recovery-drill.mjs /ABS/new-isolated-drill
pnpm --dir apps/event-collector exec vitest run tests/operator-recovery-drill.test.ts
```

The explicit synthetic fixture uses `example.invalid`; no source/model/backend call or Docker operation occurs. The drill initializes through the real writer API, creates a valid detailed report, content-addressed capture/CAS object and an undispatched synthetic-rate ledger reservation. It copies structured/ignored state independently and compares all file hashes, validates copied master/CAS/capture evidence, exercises stale current/backup hashes, empty reason, revision and live-lock refusals, kills its own child writer and recovers only the verified dead token. It then corrupts only isolated master bytes, restores the backup at revision 3, verifies archive/intent/authoritative hash, reconstructs a limited report and proves original report and ledger bytes/exposure remain unchanged. The synthetic reservation is never dispatched and its rates are not production prices. Read-only planning is checked for no file changes.

`drill.json` and its hash-bound artifact list are retained in the chosen directory. Ordinary tests use a disposable temporary directory; the dated release evidence records an explicit primary shared ignored drill. This demonstrates the procedure, not a production restore, paid accounting reconciliation or permission to delete backup history.

## Explicit reviewed registry migration

Local collection and hosted verification require exact registry match. Hosted collection can [adopt only purely additive admitted graphs](storage-retention.md#v2-registry-changes); this section covers other drift, which stops before fetching.

For a migration ticket, independently back up complete stopped state; record exact old/new registry hashes and code versions. Review every ID, room/source/provider/version and served-location relationship. Build a proposed next master preserving existing source/canonical IDs, aliases, identity/lifecycle state, classifications, revisions, durable run summaries and report/capture/ledger history. An additive provider must not fabricate accepted observations/coverage or rewrite historical run registries. Review nonadditive/rename changes separately rather than guessing alias relationships.

Validate the full proposal with `MasterSchema` and `planMasterUpdate`, prove expected data/history invariants in an isolated clone and replay fixtures/coverage gates. When the migration PR and operator action are reviewed, use `withMasterWriter(path, async writer => { const current = await writer.load(); /* verify reviewed old hash/revision */ await writer.replace(current, reviewedProposal); })` with the reviewed exact proposal and next revision. Recheck its new registry against the running config and retained original reports before intentional collect. Retain exact old bytes and migration review/evidence. This is a documented guarded API workflow, not a prebuilt migration artifact or an action performed by BLE-63; incompatible schemas require their own implementation ticket.

The 28 October drill record includes the actual recovery outcome and a separate manual local-bare-Git simulation. The latter commits only selected synthetic structured files on a task/backup branch, pushes and clones locally, and validates restored bytes/schema with ignored raw evidence excluded. It is not a hosted or independent-device backup claim; production data changes still require the normal ticket/Orca/PR workflow.

### BLE-194: pinned private-checkpoint registry migration

> Retired 28 November 2026 (BLE-329): `registry-migration.yml` is gone. Run V2 registry changes as the `registry-plan` and `registry-apply` modes of **Reviewed private storage maintenance** (see [storage retention](storage-retention.md#v2-registry-changes)). The V1 contract steps in this and the following BLE-211/BLE-215 sections are historical records.

`Reviewed private registry migration` is a manual, main-only Actions workflow using the existing store-only credential and the same `collector-private-state` concurrency group as collection. Its committed contract is `scripts/checkpoints/migrations/ble194.json`: checkpoint sequence 2, master revision 2, exact manifest/master/old-registry/new-registry hashes and an inspectable metadata delta. It updates the four repaired source contracts and adds three offsite locations with null venue/address. It cannot add/remove provider or source IDs, modify existing venue/location definitions, rewrite historical run registries or change event data.

1. Dispatch `registry-migration.yml` on merged main with `contract=ble194`, `mode=plan`. Review the sanitized `migration-summary` artifact, exact registry delta, zero event changes, next revision and `plannedMasterSha256`. Planning restores into a new isolated runner directory and writes no cloud objects.
2. Dispatch the same merged code with `mode=apply-reviewed` and `reviewed_master_sha` equal to that exact planned hash. It rechecks the original checkpoint and full schema, proves no event delta with `planMasterUpdate`, uses the locked writer to advance once, retains the exact old master backup and CAS-publishes a new immutable checkpoint. A cold cloud restore verifies the new master and old backup before success.
3. Run collector `verify-state`, then the intentional all-venue collection/publication. Verify the guarded Blob publication and resulting deployment; migration alone does not refresh or deploy event data.

A changed pointer/hash/revision/registry, unexpected event delta or wrong plan hash stops the operation. Do not retry an apply blindly: it may have committed before a later verification error. Inspect authority with `verify-state`. The one-use committed contract deliberately refuses subsequent checkpoints; any later registry change requires another reviewed contract/PR. No raw master, report, capture or token is uploaded as an Actions artifact. The Mac's dated backup is never read or overwritten by this workflow. Offline migration tests exercise the actual writer/checkpoint APIs with a synthetic history-bearing fixture; their checkpoint IDs and events are not production evidence.


### BLE-211: accepted Tempodrom addition

Select `contract=ble211` for the separately pinned sequence-4/revision-4 to revision-5 migration in `scripts/checkpoints/migrations/ble211.json`. This one-use contract adds only the accepted `tempodromRegistry` fragment: venue, two owned rooms, source and provider. It checks the fragment hash and exact appended rows/order in all four registry collections. Every existing registry row and all event, identity, lifecycle, ledger and historical run/report fields stay unchanged. Astra's independently owned offsite Tempodrom location is preserved. The older BLE-194 path retains its original restrictions.

Coordinate activation with migration in a quiet collection window: verify the latest seven-provider checkpoint read-only, review/merge the activation PR after its checks, then dispatch the main-only plan, inspect its exact target/delta and planned master hash, and apply only that reviewed hash. Both workflows serialize in `collector-private-state`; normal collection remains fail-closed until migration completes. A moved checkpoint or any mismatch requires a new review, never a relaxed guard. Before merging, check for active collector jobs and proximity to the [weekly collection and retry schedule](scheduled-collection.md).

After cold-restore proof, run strict `verify-state`, perform the model-free all-eight collection, and verify the resulting guarded Blob publication, deployed static artifact and coverage counts. The dated Mac master remains a backup, not the migration input. Raw private checkpoint data and credentials stay out of artifacts; sanitized workflow summaries retain the exact proof hashes.

### M2 compatible candidate planning (BLE-215)

`ble215` is a separate one-use contract for the accepted Columbiahalle and Comedy Café fragments. It pins the verified sequence-6/master-revision-6 checkpoint and exactly nine appended registry rows (two venues, three locations, two sources, two providers). Existing registry metadata/order and all event/history data remain unchanged. The explicit candidate module does not activate production defaults.

From the existing main-only **Reviewed private registry migration** workflow, select `contract=ble215`, `mode=plan`. This restores/verifies the pinned old state in the isolated runner and computes the exact proposed master hash without cloud writes. Preserve the sanitized plan artifact and review its source commit, authority/target pins, zero event/history changes and backup/cold-restore procedure. If authority changed, prepare a newly reviewed contract; do not rebind an old plan casually.

The CLI and migration entry point refuse a premature `apply-reviewed` before store I/O while production defaults differ from the candidate. This technical guard is not owner authorization. BLE-217 must first have the concrete reviewed plan, applicable explicit owner approval and passing integration/activation PR checks, then coordinate activation merge/apply in the serialized `collector-private-state` window. Apply only the exact reviewed planned master SHA. The existing writer preserves exact old bytes; verify the new cloud authority, old-byte backup, cold restore and normal strict restore before collection.

Do not merge incompatible defaults merely to obtain the main-only plan, weaken registry matching, delete/reseed state, reuse Tempodrom's `ble211` admission, or publish website data as part of planning. Model-free ten-provider collection and the separately reviewed public candidate follow the approved operational gates. Offline memory-store apply tests simulate activation/backup behavior; they do not establish production-write approval or a completed cloud migration.

### Read-only source failure diagnostics (BLE-219)

The existing collector `verify-state` restores and validates the current private checkpoint without source requests or cloud writes. Its sanitized summary also reads the latest hash-bound detailed report and projects rejected providers, source status/closure/request counts and bounded diagnostic codes/capture hashes. It excludes raw reports, observations, messages, URLs, excerpts and response bodies; truncation is explicit. Inspect the earliest source diagnostic before choosing a missing-only retry or separate provider repair. Verification does not refresh source health or publish a snapshot.

BLE-220 adds read-only critical-loss comparisons against the latest accepted same-scope source report, verified against its durable run summary. It discloses hashed occurrence keys, dates, scope membership, loss categories and bounded capture hashes; no raw facts, URLs, observations or response content. A loss outside the requested scope is diagnostic evidence, not automatic permission to relax the guard.

BLE-220 critical-loss investigation reads the latest accepted same-provider/same-source/same-scope report, verifies its durable summary binding, and reports only hashed occurrence identity, dates/scope membership, lost-field categories and bounded capture hashes. It reuses the unchanged collector guard predicate. Missing baseline remains a verification failure; the projection does not repair source data or authorize weakening acceptance.

### BLE-248: compatible Milestone 3 planning

The explicit `ble248` choice pins checkpoint/master sequence11 and the exact additive five-provider candidate while production defaults remain ten. See the [Milestone 3 handoff](milestone-three-integration.md) for hashes, 27-row delta, isolated new-five hosted proof, read-only plan dispatch, exact backup/cold-restore tests and separate activation/apply/release gates. No production migration has been performed by the compatible preparation PR.

### BLE-252: exact-pin read-only failure evidence

> Retired 28 November 2026 (BLE-329): the one-use exporter workflow, its scripts and its runbook were deleted; they remain in Git history. Current private evidence exports use the `evidence-export` mode of **Reviewed private storage maintenance**.

The retained failure exporter restored the reviewed checkpoint into fresh isolated runner state using the existing strict primitives, exports selected original report/capture bytes and baseline master context, and exposes only authenticated GET capability. It never writes private objects/latest, retries sources/models or proposes public data. The one-use run13 contract, bounded private artifact and dispatch/evidence handling are documented separately; provider repair starts from those saved bytes.


## BLE-257 — master-only checkpoint capacity

The controlled Milestone3 retry projection over exact master13 (130,498,592bytes) produces140,295,785bytes after Lido and141,525,494bytes after Badehaus. Both exceed the old128MiB ordinary-file limit; these are injected saved-outcome capacity projections, not native production health or executed retries.

Checkpoint files retain128MiB by default. Only `data/master.json` and exact `data/master.json.backup-<sha256>.json` files may reach256MiB. Backup filename hashes must match declared and actual bytes. Manifest rows retain strict path/size/hash validation and cannot assign conflicting sizes to one hash. Inventory/master preflight checks stat/type/symlink bounds before reading; restore derives larger decoded-object eligibility only from validated current master/backup manifest rows, checks encoded length and declared decoded size before allocation, and still verifies canonical base64 and SHA256. Unknown historical hashes and every report/capture/other path stay128MiB, including nonmaster aliases of large master content.

The format, `stableJson`, history, registry and all other quotas remain unchanged: compressed archive64MiB, decoded archive512MiB, restore4GiB, private store750MiB (2GiB since 5 Dec 2026), metadata16MiB and existing file counts. A256MiB master allowance does not guarantee that any combination fits the aggregate archive/store limits; those gates still stop before publication. Retained evidence export allows256MiB only for the two exact master context output paths and their authenticated source-state reads, with512MiB total/other export quotas preserved.

Qualification uses cheap sparse/encoded-length negatives in the existing checkpoint/exporter owners and an opt-in ignored incremental fake store: seed actual130MB master13, checkpoint projected140MB master14, then projected141MB master15, with strict cold restore and exact prior backups. The fixture contains complete master payload histories and the two projected reports, not every historical production CAS/sidecar/archive; it is not a cloud-store cost/headroom or full production-recovery claim. CPU/peakRSS are measured on local macOS with a2GiB Node heap; native buffers make RSS exceed that heap. Exact results, runtime/source hashes and limitations are in `agent-research/release-evidence/ble257-master-capacity-2026-11-19.json`. No source/model/cloud call, history cut, migration or production write is performed by this code change. Root retains the separate authorization/serialization gate for the conditional venue-only retries.

### BLE-260: fixed Cassiopeia co-present identity plan

> Retired 28 November 2026 (BLE-329): the one-use Heimathafen, Schokoladen and Cassiopeia identity workflows, operators and contracts were deleted after their applied runs; they remain in Git history.

The fixed Cassiopeia procedure was separate from Schokoladen's missing-to-current clock change. Both MAXIMILIAN86 source observations are current and positively confirmed in the same accepted run13. Exact whole original documents/cards support one manual co-reference retaining the published canonical, with no generic opaque-ticket matching. Prepare the GET-only main-only plan against current checkpoint16; apply only after separate approval of its exact proposed master hash. Both current observations/source health/history and target semantics remain unchanged, with one archived canonical/all revisions and the exact alias/source-link union. The merged256MiB master-only capacity guard applies; no new raw-master export, collection, paid call or publication is part of preparation.
