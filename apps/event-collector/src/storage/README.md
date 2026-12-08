# Durable master storage

`withMasterWriter(path, async writer => ...)` holds the single writer lock across
`load()`, collection and `replace(loaded, proposal)`. Every mutating command must
use the same absolute master path and lock protocol. `load()` fails on invalid
existing JSON; an absent master returns null and the first proposal has revision
1. A successful replacement advances the master revision exactly once. Keep the
returned snapshot for any subsequent update. Escaped sessions cannot commit.

The version 1 master composes the shared catalog, provider registry and validated
run summaries. `summarizeRun` validates the full shared report before removing
source observations and retaining observation counts, coverage, diagnostics and
outcomes. Candidate observations (including quarantined candidates) remain in
separate detailed reports; supplemental report files are not a commit point. Registry and catalog
venue/location definitions must agree. Domain foreign keys, aliases, revisions,
taxonomy and provider routing use the frozen shared validators. Storage adds
registered observation sources, unique run IDs, and source/run references for
confirmation, canonical provenance, notice evidence and revision evidence.

Canonical JSON sorts object keys recursively, preserves all array order and ends
with a newline. New master files omit indentation. Existing indented masters remain
readable, and report and review fingerprints keep their existing encoding.
Invalid UTF-8 is rejected without replacement decoding; a leading BOM is
preserved for JSON rejection. The loaded SHA-256 hashes exact disk bytes, independently of the
logical master revision. Whitespace-only external edits therefore conflict too.
Callers construct deterministic domain array order; storage never changes evidence
or sequence ordering. This module does not reconcile observations.

Replacement validates the proposal, checks loaded bytes and revision, writes an
exclusive same-directory staging file, flushes and rereads/validates it, flushes an
immutable content-addressed exact-byte prior backup, then checks lock ownership
and loaded bytes again immediately before atomic rename. The parent directory is
flushed before and after replacement. Backups have the name
`<master>.backup-<prior-byte-sha256>.json` and are retained indefinitely. A conflicting
existing backup fails closed. No backup is needed for initial creation.

The rename is the commit point. Before it the old master remains authoritative;
after it the new master is authoritative even when the command reports a later
flush/release failure. Re-read state before retrying an uncertain result. Tests
exercise the local Mac filesystem using real files, concurrent Node processes and
SIGKILL before staging, with a flushed staging file immediately before rename,
and after replacement. Filesystem/device power-loss guarantees still depend on
the operating system and storage hardware. Remote filesystems are not supported.

A lock directory contains `owner.json` with host, PID, token and acquisition time.
Neither an old timestamp nor a missing/malformed owner authorizes automatic lock
removal. A killed writer intentionally leaves its lock and possibly a staging
file. Inspect the owner, establish that its process on that host cannot still
write, and use a separately authorized explicit recovery procedure. Do not delete
or replace a live lock. Token checks prevent a session releasing another owner's
lock. This is a cooperative single-writer protocol; arbitrary external writes are
detected before rename, but external editors must also respect the lock to avoid
the unavoidable final check/rename race.

See [RECOVERY.md](RECOVERY.md) for implemented operator recovery/restoration,
report reconstruction and read-only dry-run guarantees. This module performs no network/model calls and no automatic
Git operations. It does not silently restore, expire or delete historical data.
