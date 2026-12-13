# Private collector checkpoints (BLE-188)

Private Cloudflare R2 Standard in the EU holds the collector's durable state.
The live website serves a static snapshot and never accesses the bucket or its
credentials. Scheduled collection and publication run in GitHub Actions.

## Format and recovery guarantees

Production uses V2 manifests under `collector/v2/` with content-addressed
compressed objects and capture packs. Only new content is uploaded. The latest
pointer is written last with a fresh R2 ETag precondition. A stale writer cannot
replace a newer checkpoint. Failed uploads leave the previous pointer intact;
orphan objects count toward quota until eligible for reviewed or routine GC.
See [storage retention](storage-retention.md#state-and-limits) for current limits
and protected recovery roots. Older V1 archives remain readable for recovery.

Supported state includes `data/master.json`, its hash-named backups, full hashed
run reports, source capture CAS and run provenance, and JSON budget ledgers.
The scanner rejects unexpected files, symlinks, live/recovery locks and changed or
removed immutable evidence. It intentionally excludes unrelated local venue
acceptance archives, credentials and caches. Before adding another durable state
format, extend this allowlist and its tests in a reviewed change; an unexpected
file stops collection checkpointing rather than silently losing evidence.

Restoration verifies archive/manifest/file hashes, path allowlists, sizes and the
current master schema/production registry before writing into a newly created
isolated directory. Existing directories are refused. An incompatible registry
requires the existing reviewed migration process, never an automatic overwrite.
Limits: ordinary files remain 128 MiB; only `data/master.json` and exact
`data/master.json.backup-<sha256>.json` files with matching declared/actual hashes
may reach 320 MiB. V2 verification restores a bounded selection; operations that
need more state use the separate caps in [storage retention](storage-retention.md#state-and-limits).

### Same-version read compatibility (BLE-382)

Read-only restore and inspection can read same-version masters with additive,
optional top-level JSON fields. Restore materializes the authenticated master
bytes, not a serialization of the reader's known-fields projection. Checkpoint
pointer/manifest readers already accept additive top-level fields within their
existing size and authentication rules (including the v2 manifest encoding).
Unsupported versions and invalid known or nested master fields still fail.

Unknown fields must not change interpretation, retention, dependencies or
reachability. Writers that would rebuild a master or checkpoint envelope refuse
unknown fields instead of round-tripping them through JSON parsing. A compatible
reader may therefore restore a copy that it cannot safely update; use a writer
that understands the metadata. GC planning also refuses unknown metadata on its
checkpoint authorities rather than guessing at reachability.

Already-shipped strict readers are unchanged. Once a newer writer emits a field
they reject, roll forward to a compatible reader; do not assume an older pinned
revision (whether dispatched or checked out locally) can read it. Add required
state or make breaking changes only with a version/rollout plan. A new physical
path is a separate allowlist change, not JSON metadata: for example,
`data/venue-health.json` needs a reader that explicitly allows that file. Follow
the [scheduled rollback guidance](scheduled-collection.md#freshness-provenance-and-rollback)
for workflows pinned to old code and local operator checkouts.

`master-unknown-metadata` in a scheduled incident means newer state was refused; roll forward to a compatible collector, not back to an older writer.

Offline coverage uses real checkpoint restore and registry validation on a
synthetic same-version master, with exact bytes and rejected version, nested
field, dependency and unapproved-path controls. Existing CAS and GC checks stay
in their existing suites.

### Compressed V2 manifests (BLE-564)

The December 12 manifest used 16,572,817 of 16,777,216 bytes; its 36,562 file
rows accounted for 16,360,297 bytes. The four retained manifests ranged from
16,555,746 to 16,674,331 bytes, so a small net increase can exhaust the writer
cap even if some runs shrink the manifest. Cold verification of the master and
latest report used 33,118,638 of 33,554,432 GET bytes. Raising the manifest cap
alone would leave verification and two-root recovery exposed to that growth.

The new code reads both `.json` and `.json.gz` V2 manifests. In either encoding,
the manifest SHA-256 pins the same canonical JSON. A compressed descriptor also
pins the exact stored SHA-256 and byte count. Reads authenticate the stored bytes
before decoding, cap decoded JSON at 64 MiB, then verify the JSON hash and schema.
The 16 MiB stored-body cap, 100,000 validated file-row cap, per-operation GET
budgets, recovery window, and deletion criteria stay unchanged. An operation can
still stop if its selected payloads and manifests exceed its GET budget.

This PR is preparation only. Plain authority still writes plain JSON; no hosted
caller opts in to the first compressed write. Before separately authorizing that
write, verify that scheduled collection, manual verification, GC, and pinned
recovery all use a reader-capable revision, and that no old pinned attempt can
run against new authority. Confirm the current selected read sizes and available
budget for the first write and cold reads. New writes based on compressed
authority stay compressed. Once a compressed current or retained root exists,
roll back application changes only to a build that keeps both readers; turning
off an opt-in or reverting to older code will not convert stored authority.

## Configuration and verification

Hosted workflows set `PRIVATE_STORAGE_BACKEND=r2` and load the dedicated bucket
credentials from [Infisical CI Prod](../getting-started.md#infisical-for-github-actions).
An unset or unsupported backend stops before opening storage. Never print the
credentials or supply them to the Vercel deployment environment.

Use the `verify-state` mode of **Reviewed private storage maintenance** for
authorized read-only verification. The cloud checkpoint is authoritative; the
dated Mac backup is not a second writer. Restore into a fresh directory and
never overwrite active collector state or budget ledgers.

## Cost, failure and credential policy

The application checks **all** store objects including orphans and refuses checkpoint
writes that would exceed the [4 GiB private R2 cap](storage-retention.md#state-and-limits).
The cap does not bound account-wide usage. A storage failure can prevent
restoration or publication. Keep the existing deployment live, inspect R2 usage
and review capacity or retention separately.

Rotate by issuing replacement access keys scoped to the bucket, updating CI Prod,
verifying authorized read-only access, then revoking the old keys. SDK transport
errors are sanitized; detailed raw source data stays private. A leaked credential
requires immediate revocation.

For checkpoint corruption or a stale writer: stop writers, preserve all objects,
inspect the immutable manifest chain and original reports, and restore a selected
verified generation to an isolated root. Changing operational authority requires
an explicit reviewed recovery with a comparison of master revision/history and
all ledger exposure; never blindly point latest backward or discard later costs.

Offline acceptance: `node --test scripts/checkpoints/store.test.mjs` exercises cold
restore, incremental history, stale CAS, interrupted pointer writes, tampering,
path traversal, invalid schema, symlinks, missing content, quota and existing roots.
