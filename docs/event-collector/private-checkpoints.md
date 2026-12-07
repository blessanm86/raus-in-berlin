# Private collector checkpoints (BLE-188)

Private Vercel Blob is the durable operational state store. The website remains a
static public snapshot: it never reads Blob or receives its credential. This is
file persistence, not a database migration. No paid model services are enabled.
The scheduled collection/publication operator is implemented separately in BLE-189.

## Format and recovery guarantees

`scripts/checkpoints/store.mjs` stores content-addressed gzip JSON archives and
immutable manifests under `collector/v1/`. Each manifest contains the complete
path/hash/size inventory and cumulative archive descriptors. Only new content is
uploaded; repeated captures are reused. A checkpoint normally uses three writes,
not one write per source response. Each prior manifest/archive remains available.
The latest pointer is written last with an origin-read ETag precondition. A stale
writer cannot replace a newer checkpoint. Failed/interrupted uploads leave the
previous pointer intact; incomplete orphan blobs remain counted against quota.
There is no automatic deletion, history reset, rollback or plan upgrade.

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
may reach 256 MiB. Limits remain 64 MiB compressed / 512 MiB decoded per archive,
16 MiB manifest, 100,000 current files and 4 GiB cumulative restored content.
Recovery is bounded and currently buffers required content in memory on the Actions
runner. This exception does not resolve unbounded future history growth or bypass
aggregate quotas; see [master capacity qualification](backup-recovery.md#ble-257--master-only-checkpoint-capacity).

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

## Provisioning and bootstrap

Use a dedicated **private** Blob store in the owner's existing **Hobby** team;
verify the plan and private access before seeding. Put only that store's RW token
in GitHub's `BLOB_READ_WRITE_TOKEN` Actions secret. The token is neither the Vercel
deployment token nor a personal GitHub token. Do not connect this store to the web
project's build environments or put the credential in public environment variables.

After the checkpoint PR merges, build the collector using pinned Node/pnpm:

```sh
pnpm exec nx run @raus-in-berlin/event-collector:build
node scripts/checkpoints/cli.mjs seed /absolute/quiescent-state-root EXACT_MAIN_SHA
node scripts/checkpoints/cli.mjs verify /absolute/new-isolated-directory
```

Supply the store credential securely through the environment; never print it or
paste it into command arguments/logs. `seed` refuses an existing latest pointer.
Verify the restored manifest inventory and master hash against the Mac original.
The initial inventory on 15 November contains 744 files / 96,244,580 original bytes,
master revision 1 and the 11 November full run. The Mac state remains intact as a
dated backup. Historical acceptance directories remain local; they are not claimed
as part of this remote backup. Record actual store/seed evidence outside Git with
only compact hashes and non-secret identifiers in the ticket completion.

Once the cloud handoff is verified, use the scheduled/manual workflow as writer.
Do not run the legacy default local collector against the dated Mac backup and
assume it updates cloud authority. Restore to a fresh directory for investigation;
never restore over an active collector or automatically overwrite a budget ledger.

## Cost, failure and credential policy

The application checks **all** store blobs including orphans and refuses checkpoint
writes that would exceed the [4 GiB private R2 cap](storage-retention.md#state-and-limits).
Archives batch writes. Before the R2 cutover, the Blob cap was temporarily raised
to 2 GiB after the store moved to Pro on 5 Dec 2026. BLE-444 restored the then-current
750 MiB cap after reviewed GC verified 271.3 MiB occupied. Vercel Hobby blocks access
when free quotas are exhausted instead of applying paid overages; quota exhaustion
can still prevent restoration/publication. Keep the existing deployment unchanged,
inspect storage/operation/transfer usage in Vercel, and review capacity or an
explicit retention policy separately. No automatic quota cleanup or upgrade.
Current plan details: https://vercel.com/docs/vercel-blob/usage-and-pricing
SDK ETag and origin-read semantics: https://vercel.com/docs/vercel-blob/using-blob-sdk

Rotate by issuing a replacement RW token for this same store, updating the GitHub
secret, running verify-state, then revoking the old token. The RW token can access
this entire store, so keep it dedicated to collector state. SDK transport errors
are sanitized; detailed raw source data is private Blob content, never a public
website or Actions artifact. A leaked credential requires immediate revocation.

For checkpoint corruption or a stale writer: stop writers, preserve all blobs,
inspect the immutable manifest chain and original reports, and restore a selected
verified generation to an isolated root. Changing operational authority requires
an explicit reviewed recovery with a comparison of master revision/history and
all ledger exposure; never blindly point latest backward or discard later costs.

Offline acceptance: `node --test scripts/checkpoints/store.test.mjs` exercises cold
restore, incremental history, stale CAS, interrupted pointer writes, tampering,
path traversal, invalid schema, symlinks, missing content, quota and existing roots.
