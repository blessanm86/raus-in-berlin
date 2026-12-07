# Retention, dry-run, report reconstruction and restore

The local recovery and staging APIs described here require a reviewed operator
action. They do not commit/push Git, fetch venues, invoke models or expire data.
Production indefinite retention was superseded by the owner on 19 November 2026.
Use [bounded storage retention](../../../../docs/event-collector/storage-retention.md)
for explicit event expiry, revision baselines, recovery windows and fenced GC.
Age/freshness alone never authorize ad hoc deletion outside that policy.
Only staging files owned by a completed/failed operation and explicitly verified
dead writer locks are removed by these local APIs; hosted capture/history expiry
is managed separately by the reviewed V2 retention workflow.

## Read-only validation and dry-run

`readMaster(path)` validates the full master and returns its exact byte hash without
creating directories or locks. `planMasterUpdate(path, proposal)` validates an
entire proposed master, requires the next revision and returns additions, updates,
removed IDs, alias merges, missing/stale counts, unresolved classifications, and
rejected provider dispositions from newly appended runs. Historical failures stay
in history and are not presented as a new failure. This reports proposed data;
it does not decide provider acceptance or perform reconciliation.

Planning has no write services: master, runs, classification cache, budget ledger,
captures, lock directory and even absent parent directories stay untouched.
It performs no model/network calls. Reads can run while a writer holds the lock;
its hash/revision are an optimistic snapshot that must be rechecked by the eventual
writer. Future collection/CLI integration must route dry-run through this read-only
path and omit persistent cache/ledger/evidence writers. This API cannot enforce
what unrelated callers do outside it.

## Reconstructing a missing supplementary report

`reconstructRunReport(master, runId)` returns a versioned artifact with
`kind: reconstructed-summary` and `completeDetailedReport: false`. It retains the
durable provider/source outcomes, counts, accepted partitions, coverage and evidence
references. Raw candidate observations (including quarantined candidates), capture
bytes, model responses and any uncommitted diagnostics cannot be recovered from a
summary. This artifact is deliberately not represented as a full CollectionReport.

`writeReconstructedReport(masterPath, runId, reportDirectory)` uses the normal writer
lock, rechecks the master snapshot and writes a flushed staged/renamed supplementary
artifact. Names contain a hash of the run ID and master revision, so run IDs never
become arbitrary paths and later reconstructions retain earlier versions. Identical
retries are idempotent; conflicting existing artifacts fail closed. Original detailed
reports are never overwritten. A crash can leave a staging file; retry reconstruction
from the authoritative master after explicit stale-lock recovery.

## Explicit master restoration

1. Stop all mutating commands. Copy the whole structured data directory and the
   ignored local recovery/capture directories to a separate backup destination.
   Preserve permissions and verify copied byte hashes. Keep the original evidence.
2. Select a prior master backup and validate it with `readMaster(backupPath)`.
   Record SHA-256 of its original bytes and of current master bytes, including
   malformed/non-UTF8 bytes. A nonexistent current master has hash `null`.
3. Choose a nonempty reason and a `nextRevision` greater than all known master
   revisions. The API enforces advancement beyond the valid current and selected
   backup revisions. With corrupted current data, the operator must inspect other
   backups/manifests/reports to establish the highest previously known revision;
   it cannot be inferred safely from malformed data.
4. Call `restoreMaster(masterPath, backupPath, { expectedCurrentHash,
   expectedBackupHash, nextRevision, reason })`. This acquires the same lock used
   by ordinary writes and refuses concurrent writers or any changed hash. Invalid
   backups, invalid encoding and schema/reference failures never replace master.
5. The operation stages and validates the new master, retains exact displaced
   bytes as `master.json.backup-<hash>.json`, writes a versioned restore intent,
   flushes, checks ownership/current bytes again and atomically renames. Read and
   validate the resulting master, compare its hash with the intent's committedHash,
   and reconstruct supplementary reports as needed. Do not assume an error after
   rename means rollback; the master determines what committed.

Restore is an explicit authoritative rollback, not observation reconciliation.
The selected backup's domain/history/run state becomes authoritative under the
new revision. Newer displaced history is preserved verbatim in the prior archive,
including malformed bytes when recovering corruption; it is not silently merged
into the older graph. Intent metadata links prior and resulting hashes, reason,
revision and archive. It records intent before rename, not proof that rename ran.
A crash before rename leaves the previous master authoritative, plus possible
staging/archive/intent files. A crash after rename leaves the new master authoritative.
No prior archive or intent is automatically pruned. Missing-current restore has no
displaced archive. Retain selected backups independently too.

## Inspecting and explicitly recovering a stale writer lock

`inspectMasterLock(masterPath)` requires real directory/file paths and a complete
owner record (UUID token, PID, hostname and acquisition timestamp). A matching local
hostname and `process.kill(pid, 0)` returning ESRCH establishes a dead owner. A live
PID (including PID reuse), remote host, malformed/missing owner, symlink or permission
failure cannot establish safety; recovery fails closed. Timestamp age never proves
a process dead. Live and remote locks must be resolved on their owning host.

After inspecting the owner, call `recoverMasterLock(masterPath, expectedToken)`.
It serializes recoverers with `master.json.lock.recovery`, confirms the same token
and dead local PID again, renames the stale lock to a unique retired directory and
removes that retired lock. Normal writers refuse an active recovery marker. This
does not touch master, captures, reports, ledger or caches.

A process killed during recovery can leave a recovery mutex or retired lock.
These directories are ignored by Git and are never broken by age or automatically
on startup. Inspect their recorded host/PID and directory contents; establish that
no writer or recovery process can still operate, preserve a diagnostic copy, and
perform a separate deliberate filesystem repair under exclusive operator control.
A missing/malformed marker owner requires this same manual investigation; ordinary
writer/recovery APIs fail closed. Do not remove a marker just because it is old.
Cooperative writers must use the same absolute master path; arbitrary external
editors must respect the lock to avoid the final check/rename race.

## Independent backup and restore

Git backs up structured master and run reports only after the operator reviews,
manually commits and pushes the intended changes to a verified remote. A local
commit alone is not a remote backup. These APIs never perform those actions.
Use a separate destination/device for ignored `.local/event-collector` captures,
caches/ledger when applicable, and ignored `data` recovery archives/manifests.
Copy while commands are stopped (or from a consistent filesystem snapshot), verify
a hash manifest at the destination, and record the purpose and applicable retention
policy of each copy. Production recovery follows the reviewed bounded V2 policy;
financial ledgers and curated offline evidence are separate. These local APIs do
not schedule remote backup or local cleanup. Hosted V2 checkpoints and fenced GC
are managed separately by the production workflow. Capture hashes in evidence can
verify restored bytes; Git does not contain those bytes.

For a drill, restore structured data into a separate directory, validate the master,
restore ignored evidence by its original content hash/path, check referenced hashes,
and reconstruct a run report. Keep budget-ledger history intact; never treat rollback
of event data as permission to reset spending. Restoring to the working authoritative
master uses the guarded explicit restore above. Document any missing local evidence
instead of inventing it or silently making network/model calls.
