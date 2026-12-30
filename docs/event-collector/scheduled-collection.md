# Scheduled collection and publication (BLE-171 / BLE-189)

The production Vercel schedule `weekly-collection` targets a private function on
Wednesday at 08:00 Europe/Berlin (07:00 UTC in winter, 06:00 UTC in summer). Allow for
Vercel's scheduling jitter. The function has no public URL. It dispatches GitHub
Actions `collector.yml` on `main` in `collect-and-publish` mode. The GitHub fallback
runs on Wednesday at 09:00 Berlin (08:00 UTC in winter, 07:00 UTC in summer) to
give Vercel an hour to dispatch first.

Before dispatching, Vercel checks for a pending or started full collection in the
Berlin week beginning Wednesday at 00:00. Both automated paths check again inside
the collector's serial workflow group before starting collection. A failed full
collection that already started still counts; a skipped duplicate, a scoped
run, a retry sweep, verification or rollback does not. Only attempt one of a
weekly workflow can start collection; rerunning it cannot recollect. A full
manual publication run counts for deduplication, but remains an operator override
and is not itself blocked. Runs created before the new workflow titles were
introduced cannot be classified by the deduplication guard. If the GitHub lookup
fails, automated collection fails closed rather than starting a possible duplicate.

## Weekly status history (BLE-498)

The status history includes only first attempts of the scheduled full collection
on `main` that pass the weekly gate: Vercel or the GitHub fallback. Manual
runs (including full publications), duplicate skips, retry sweeps, scoped retries,
targeted recollects, reruns, verification and rollback do not add rows.

The collector writes `public-status/v1/weekly-status.json` in private R2 under
the existing concurrency lock. The object keeps the latest 52 runs, newest first,
and is bounded to 1 MiB. Each row has the Actions run ID/link, trigger, timestamps,
outcome and a fixed stop code where applicable. Venue rows show the worst health
reported at the venue, the sum of observations from fully accepted providers in
that run (zero for rejected results), and the most recent known full acceptance.
These are collection observation counts, not deduplicated events in the published
programme. A run that stops before any venue result has an empty venue list.
Exception text, source URLs, diagnostics and capture references are never copied.
Checkpoint venue health and Dash0 telemetry keep their existing policies.

The one existing `web-main.yml` data-only dispatch now runs after a weekly history
write, even if the programme guard stopped publication or collection failed. A
successful publication and history write still dispatch the workflow only once.
An R2 write failure can leave that week missing; a successful programme publication
still dispatches its normal rebuild. CI stages history alongside the validated
pointer-selected R2 programme, without passing R2 or Dash0 credentials to the
build. Missing, unreadable or invalid history is unavailable to pages and does not
block programme deployment. The public status page is separate work.

The one-time BLE-498 backfill runs only after the green 9 December R2 schedule
and merge. Dispatch `collector.yml` on `main` in `backfill-weekly-status` mode
with all other inputs at their defaults. It verifies first-attempt Actions jobs,
matches retained health and checkpoint summaries by report ID, and uses validated
immutable publications named in the matching Actions logs. It leaves unproven
weeks missing, retains verified runs from the old Sunday schedule, marks
reconstructed rows `backfilled`, and uses `null` for unknown
counts or acceptance timestamps. It writes only the history object under the
collector lock, and does not dispatch a collection or web rebuild. Record the
row count and earliest verified run's Berlin date on BLE-498. On the first scheduled run after
merge, confirm one new row and one data-only rebuild.

To pause Vercel only, open the `raus-in-berlin` project in Vercel, choose
**Observability → Schedules**, filter to **Production**, and open **weekly-collection**.
In the menu next to **Run Schedule**, choose **Disable**. The GitHub
fallback remains enabled. Re-enable in the same menu. Do not use **Run Now** for
verification: it can trigger real collection. Manual operations require separate
authorization and the workflow's main-only guard.

Collection, durable state, reviewed public data and deployment are separate steps:

1. Restore the hash-verified private checkpoint into a fresh isolated runner root.
2. Collect all enabled venues, all event types from today's Berlin date onward,
   without a forward cutoff. Requests are capped at 12,000 and source execution
   at 15 minutes; the job has a 30-minute outer timeout. No model API credentials,
   paid classification or repair factories are supplied. Classification pending
   is expected and does not discard accepted source data.
3. Save committed master/reports/captures as an incremental private checkpoint.
   Partial successes persist. All-source failure persists its proven committed
   report but fails the run and leaves publication untouched. Unknown/non-committed
   storage outcomes, corrupt state, incompatible registry and quota exhaustion
   stop before any public candidate.
4. Export a validated public snapshot and preserve last-known-good published facts
   for failed sources. This includes Astra records absent from the initial primary
   master. Retained records keep IDs, facts and confirmation times; stale/source
   degradation is explicit and attempt time comes from that venue's coverage.
   An accepted healthy source's absence does not revive old records. Events that
   have ended are filtered; historical private data remains retained.
5. Publish the guarded snapshot and provenance to R2, then dispatch the trusted
   production web workflow on `main`. A failed input check or build keeps the
   prior Vercel deployment live.

## Post-merge recollect and verification

Qualifying venue changes trigger [automatic targeted recollect](../../.github/workflows/collector-recollect.yml) (BLE-431). It collects and reconciles without publishing. A targeted recollect skips the checkpoint write only when the current checkpoint proves a same-day repeat of the accepted scope, facts and source evidence, with no retention or other durable state change. The existing run remains authoritative; only the attempted run appears in the workflow summary. Missing proof takes the normal write path. Full collections, baseline approvals and [authenticated transient retries](#publishing-an-accepted-transient-retry-ble-379) keep their existing write behavior. Use the next scheduled full run for guarded publication.

Every production collection reads private R2; storage or transfer failures can block a run. Use automatic runs, not manual dispatches to check changes. [In-operation reuse](storage-retention.md#operation-local-manifest-reuse--ble-262) reduces duplicate immutable downloads; Actions no longer caches them between runs. If collection stops, read `Stop reason:` in the collect log first.

## R2 publication and rollback (BLE-351, BLE-430)

Private R2 is the only production publication store. GitHub Actions fetches the
published files and builds them into the static site. R2 credentials never reach
Vercel or the visitor's browser.

An undeferred full collection checkpoints first, then publishes only if its
candidate validates, has at least 70% as many events as the current publication
(notices do not count), and at least half of enabled providers at enabled venues
were accepted in that run. A failed guard opens or updates `publication-guard-failed`
without changing the publication. Ad hoc venue-only runs and baseline approvals
only checkpoint; the authenticated automatic retry described below may publish.

The current R2 pair is the guard baseline. On the first successful run, the
committed snapshot and provenance are seeded as the previous pair for rollback.
New immutable pairs live under `public-programme/v1/<content-key>/`; only
`public-programme/v1/latest.json` is mutable. The collector dispatches `web-main.yml`
on `main` after the pointer update. The production web workflow stages and verifies
one pointer-selected pair and reuses that exact pair for build and HTML verification.
A missing pointer (including before the first successful publication), read error,
or invalid pair stops the new build and leaves the existing Vercel deployment live.
PR previews and deterministic browser checks still use the committed snapshot.

To roll back public data, run **Collect and publish public events** on `main` with
`mode=rollback-publication` and `expected_publication_key` set to the current key
from the most recent collector `publicationKey` summary or rollback log. This
validates the previous pair, swaps the two keys under the collector concurrency
lock and pointer ETag, then dispatches the normal trusted production web workflow.
A stale or repeated key is refused. If only dispatch failed, re-run the failed
dispatch job rather than swapping again. Verify the resulting production workflow
and the homepage's `data-generated-at`. For immediate recovery, Vercel can
restore the previous deployment; that does not change the R2 pointer. Neither
rollback changes the private master.

R2 publication does not delete superseded immutable pairs; monitor
storage and review a prefix-specific retention policy before cleanup.

Operational authority is the private cloud latest checkpoint. The Mac's November
11 primary master remains an intact dated backup, not a second active writer.
See [private checkpoint operations](private-checkpoints.md) for hashes,
limits, authentication, rotation and reviewed recovery. No raw master/report/body
or credential is a GitHub artifact or website asset. Only the sanitized incident
handoff is uploaded for seven days. Recovery receipts are in the authenticated
private store; see [the storage operator handoff](storage-retention.md#migration-and-operator-handoff).

## Installed generated transition isolation (BLE-368)

Generated adapters run one fresh Linux container per source graph. On GitHub's
`ubuntu-24.04` x64 runner the collector uses the [pinned Node image](../../apps/event-collector/src/maintenance/hosted-transition-pins.json) by
digest. The runner preloads it before the credential-bearing step only when the
catalog has an active generated installation. The collector never pulls on
demand or falls back to importing a generated parser on the host.

Only the fixed worker and hash-bound parsing closure are mounted read-only.
The graph sends the exact parser and bounded transition inputs over stdin and
accepts bounded JSON replies only. It keeps review metadata, URL/request policy,
fetches, captures, reconciliation, storage and publication on the host. The
container gets no host credentials or checkout, no network, no Docker socket,
and a read-only root. It runs unprivileged with Docker's seccomp profile and
resource limits. Node denies network, subprocesses, writes and other ambient
capabilities and drops its stage-read permission before loading the parser.
Node permissions are defense in depth, not a substitute for the container.

Limits include 256 MiB memory without swap, 32 tasks, one CPU, eight cumulative
CPU seconds, five seconds per protocol exchange, the source's existing wall
deadline, and 16 MiB input / 8 MiB reply payload caps. Failure to stage, start,
exchange, complete or clean up the sandbox stops the collection before a master,
checkpoint, or publication write (`generated-transition-isolation-failed`). A
successful sandbox exchange reporting an ordinary source/parser rejection still
uses the normal provider coverage rules. An installed registry must still match
the reviewed checkpoint exactly; this path never migrates it.

For a contained isolation rejection, the trusted runner summary can include one `sourceTiming` record for the interrupted source. `elapsedMs` separates staging and container creation (`setup`), startup through the ready reply (`ready`), host graph work (`host`), native request wait including retries (`transport`), frame round trips (`guestRoundTrip`), the normal shutdown handshake and exit wait (`close`), and forced cleanup (`cleanup`). Round-trip time includes IPC and reply handling; it does not measure guest CPU. The host records `interruptedStage` and `transportAttempts` at failure, then counts any remaining graph unwind and removal in `cleanup`. The attempt count covers native dispatches, including redirects, even when no source result survives. The timings contain no URLs, bodies, or error text and stay out of checkpoint reports, the incident artifact, and public provenance.

The credential-free **Qualify generated transition isolation on hosted Linux**
step in **Node checks** runs `node --test scripts/collection/hosted-transition.test.mjs`
after a pinned image pull. It uses only synthetic source data, sentinel values
and an in-memory checkpoint store. It checks effective capability denial,
resource settings, fixture parity and freshness, failure, cleanup, and no
durable mutation. The local Docker candidate compile/replay contract is separate
and is not evidence for this hosted boundary. No generated installation was
activated by BLE-368.

## Scheduled incident queue (BLE-327)

On scheduled `main` runs, the collector records explicit provider outcomes after
checkpointing. The 21-day `collection-incidents-<attempt>` artifact contains
only sanitized provider outcomes: IDs, acceptance, reason codes, observation and
request counts, adapter identity, graph proof flag and optional opaque hashes.
The first attempt can also record collection scope and an opaque publication
fingerprint for the [14-day recovery report](investigation-repair.md#read-the-unattended-recovery-report).
It contains no publication summary, private failure dossier, raw request path or trace link.

The final job uses only the workflow token with `issues: write`. It opens one
`incident` / `venue:<id>` issue per failing provider, comments on repeat failures,
and closes it only on an explicit later acceptance. Missing reports or absent
providers do not close issues. Collection or deployment-dispatch failures can
still be reported using the job result and run link.

A failed-run incident clears on full collection success plus a successful
deployment dispatch or a proven intentional skip. Missing or cancelled results
are not recovery. Trusted `collect-and-publish` dispatches also sync incidents.
A venue-only dispatch updates just the one proven provider result, except for
the automatic retry deployment-dispatch failure below. When no deploy was
successfully dispatched, the incident job also checks whether the live site's
`generatedAt` is older than five days. After a successful dispatch, the scheduled
production watch compares the public homepage to the R2 pointer instead.

### Exact baseline approval (BLE-362, BLE-372)

After reviewing the pending drift, dispatch `collect-and-publish` on `main` with
the explicit venue, the latest `baseline_fingerprint` from its incident, and a
non-secret `baseline_note` explaining the approval. The venue must map to exactly
one enabled provider, with no second configured provider. A provider can have
multiple sources: all required sources and partitions must pass the whole-provider
acceptance checks (including any proven drift-only recovery). One aggregate hash
binds the eligible changes across sources; there is no per-source approval or
override for missing coverage, non-drift errors, or unresolved identities.

If the approval is refused (`baseline-approval-not-applied`), no checkpoint or
publication changes. A freshly proven different fingerprint is posted as a comment
on the existing scoped provider incident, without the submitted hash, note, repeat
key, or raw evidence. Review the changed evidence before approving again. With no
proven replacement or no matching open bot-owned incident, nothing is posted. A
refusal is neither a recovery nor an independent observation for repeat triage or
automatic retry.

Dispatch permission is the current trust boundary: users and apps with Actions
write access can dispatch; the note does not prove owner approval. A future
GitHub Environment with required owner review could add a separate approval gate.
No environment protection or workflow permission changes are made here.

### Deterministic triage and delayed retry (BLE-341)

Issues get one triage label. Pending baseline review, proven storage/publication
faults and access failures (HTTP 401/403) take precedence over transient errors.
Network errors, transport timeouts, HTTP 5xx, HTTP 429 and a 429 whose `Retry-After`
exceeds the source timeout can qualify for the same delayed single retry. Rate
limiting can clear after a cooldown; an authentication or access denial does not
qualify. A known parser/coverage code requires either affirmative graph
coverage for all configured sources or that exact code on the same sanitized
current adapter version (or provider definition hash) in a second distinct run.
A dossier reference or rerunning the same Actions run does not count. Use the
manual `InvestigationSchema` fallback for `unknown`, not to reclassify known
incidents. The scheduled workflow never invokes repair or model workers.

Retry-only sweeps inspect open transient incidents every two hours on Wednesday
from 14:30 through 22:30 Europe/Berlin (6h30 to 14h30 after the collection slot),
and at 06:30 and 18:30 on all other days. Age is measured from the actual
scheduled failure observation, so a delayed collection is retried by the first
sweep at least 6 hours after it failed. The sweep claims it durably
before a single venue-only dispatch and records the returned run link. At or
after 12 hours the first sweep that sees a
still-current, unclaimed origin writes one `retry-window-missed` comment to its
open incident instead of dispatching. The sweep handles at most 32 dispatches
or missed-window notices per invocation. Only one automatic retry is allowed per
open incident, even if the dispatch acknowledgement is lost. A retry cannot arm
another retry. Inspect the Actions record if delivery is unconfirmed; do not
assume execution or resend automatically.
No missed-window notice is guaranteed if all eligible sweeps are dropped or
the last sweep runs before the origin expires.

### Missing weekly collection (BLE-392)

The same trusted Wednesday sweep can check for the Wednesday 08:00 Berlin collection
from six hours after the slot (the first nominal sweep is at 14:30 Wednesday).
It reads only GitHub Actions metadata for `collector.yml` runs on `main` created
since Berlin Wednesday midnight. The Vercel dispatch, GitHub fallback and a full
manual publication run count if the first attempt's `collect` job shows a start.
A started collection that later fails is a run failure, not a missing run.
Retry-only sweeps, skipped duplicates and other manual dispatches do not count.

The four prior scheduled starts were 9h17m–11h37m late, so clean absence logs
`scheduled-collection-waiting` until 14 hours after the slot (Wednesday 22:00 Berlin).
At or after that cutoff, only clean absence opens or updates the existing
bot-owned `run-failed` incident with `scheduled-collection-missing` once per
Berlin slot, without replacing its existing triage. Queued or otherwise waiting
runs still log `scheduled-collection-waiting` even after the cutoff. Ambiguous
or incomplete evidence and API failures still produce
`scheduled-collection-evidence-ambiguous` and
`scheduled-collection-evidence-unavailable`, respectively, without writing an
incident. The metadata read is bounded; there is no extra cron, permission,
dispatch, artifact read or private state access for this check.

A proven late start stops new missing notices but does not resolve a collection
or deployment-dispatch failure. An incident containing a missing notice stays open
until a regular first-attempt scheduled full collection succeeds and the deploy
dispatch succeeds or is affirmatively not required. A manual success, rerun,
scoped retry, or missing/cancelled result does not close that issue. Detection
is best effort: if all Wednesday sweeps are dropped or none can obtain conclusive
evidence, the check cannot report a miss.

### Publishing an accepted transient retry (BLE-379)

An authenticated first-attempt bot retry can publish only after its exact
scoped provider is accepted and its checkpoint is durable. It exports the full
programme and checks the same publication guards. For the provider threshold, it uses
each provider's most recent checkpointed result. The retry does not recollect
unrelated providers, but its full export can include their unpublished checkpoint
changes. Provider recovery closes that incident
even if deployment dispatch fails; a proven failed retry dispatch opens or
updates `run-failed` without clearing it on any scoped outcome. Rejected,
uncommitted or unauthorized retries never publish.

### Offline preview for a scoped repair (BLE-661)

Do not repurpose transient retry to publish a repair. `previewScopedRecovery` in
`scripts/collection/recovery-preflight.mjs` takes a disposable store reader, a local
scratch parent, and independent pins: `publicationKey` (the public pair's content
key), `checkpointSha256` (the current manifest's decoded hash), `sourceCommit`
(the manifest's writer commit), `runId`, and `providerId`. It verifies the public
pair and checkpoint objects, checks the accepted target-only report against the
latest run, and composes the full snapshot at that run's finish time.

The preview stops on unrelated coverage or record changes, venue/location/scope
changes, existing identity changes, removals (including expiry at the pinned time),
or ambiguous ownership of changed records. It rechecks both pointers before returning
an in-memory preview. It never writes store objects or weekly history and deletes
its local restore files. A preview is not a fresh or atomic release check, proof of
exact-head replay, durable deduplication, authorization, or deployable provenance.
No live workflow calls it.

## Run now and recovery

For separately authorized recovery only, select **Collect and publish public events** → **Run workflow** → main:

- `collect-and-publish`, blank venue: collect all enabled venues (normal schedule).
- `collect-and-publish`, exact venue ID: retry just that venue, such as
  `venue:astra-kulturhaus`. Unknown/disabled venue IDs fail before source requests.
  Other providers keep their original attempt/confirmation times.
- `verify-state`, blank venue: fully restore/hash/schema-check state and print a
  sanitized inventory/revision summary, without collection or publication.

Set `defer_publication` on a manual collection to checkpoint without changing
the public pointer. To publish later, a new eligible collection must pass the
guards. If the pointer already advanced but dispatch failed, re-run the failed
dispatch job; do not recollect or roll back just to dispatch again.

The serial workflow group plus conditional latest-pointer write prevents overlapping
cloud writers. The collector queues multiple pending runs so a sweep can dispatch
retries for more than one venue. Queuing is bounded; never treat a dispatch as proof
of execution. Check its actual run result.

## Credentials and free-plan operation

The collection operator reads `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`,
`R2_SECRET_ACCESS_KEY` and `R2_BUCKET` from `/ci/storage` in
[Infisical CI Prod](../getting-started.md#infisical-for-github-actions) using GitHub OIDC.
The storage step receives the masked `PRIVATE_STORAGE_R2` JSON object and selects
`PRIVATE_STORAGE_BACKEND=r2`. Staging and release watch use a read-only store adapter.
The separate deployment-dispatch job has `actions: write` but receives no storage
or Vercel credential.
`VERCEL_DEPLOY_TOKEN` is fetched only in the separate static deployment job.
No personal GitHub token is copied to CI. Default permissions remain read-only.

### Vercel schedule credential (owner setup)

1. In GitHub **Settings → Developer settings → Personal access tokens → Fine-grained tokens**, create `raus-in-berlin-vercel-weekly-collection` with an expiry. Set resource owner `blessanm86`, **Only select repositories → raus-in-berlin**, and repository permission **Actions: Read and write** (default Metadata read only; no other permissions).
2. In Infisical **Raus In Berlin — CI Prod → prod**, create `/vercel/weekly-collection` and save the token there as `GITHUB_COLLECTION_DISPATCH_TOKEN`. This runtime-only folder is separate from the GitHub CI reader's `/ci/vercel` deployment token.
3. In Vercel **raus-in-berlin → Settings → Environment Variables**, add the same key as a **Sensitive**, **Production-only** value from Infisical. The project deploys prebuilt output through Actions; do not add the PAT to GitHub Actions, deploy arguments, or Preview/Development. If using an existing Infisical Vercel sync, scope it to this dedicated folder and Production only, and disable secret deletion. Repeat the projection when rotating the Infisical value.
4. Let the next normal production deployment pick up the variable, or use a separately authorized production redeploy before the next Wednesday. In **Observability → Schedules**, filter to **Production** and confirm `weekly-collection`, `0 8 * * 3`, `Europe/Berlin`, and the private function target. Do not fire it to test. Follow up on the first natural execution in Vercel history and the corresponding GitHub workflow. With the variable absent the function logs the missing key and makes no GitHub request.

The [private store guard](private-checkpoints.md#cost-failure-and-credential-policy) caps coexistence without deleting history. Checkpoints batch source responses; quota, credential or network failures leave the deployed site intact.

## Freshness, provenance and rollback

The page's age warning allows a seven-day collection interval and one day for a
delayed run. Server rendering and browser clock updates use the same eight-day
threshold. Source
coverage warnings stay independent of age. Expanded venue coverage includes actual
last collected/latest attempt times; they never imply all venues succeeded.
The public `generatedAt` is the last actual collection finish, while `localDate`
records projection day. A scoped retry records its actual finish without
advancing unrelated venue timestamps. Web build caching remains disabled.

Provenance binds exact source commit, private checkpoint manifest hash, master
revision/hash, full report hash, prior publication hash and candidate JSON hash.
No private reports or bodies are published. Use the [R2 pointer rollback](#r2-publication-and-rollback-ble-351-ble-430)
for the previous programme or the Vercel dashboard for an emergency code
deployment rollback. Neither is a private-master rollback. A cloud recovery requires separate reviewed
revision/ledger comparison; never delete later checkpoints or reset spend exposure.

Once a private checkpoint contains `data/venue-health.json`, roll forward with
collector code that explicitly supports that path and its history shape. If a
collector change must be undone, revert the broken behavior on top of a compatible
reader. Do not revert the reader, dispatch a workflow pinned to an older reader,
or build and run an older local operator checkout against that checkpoint.
Restore deliberately fails closed on unsupported paths or invalid state; do not
strip the health file, bypass the allowlist or reset the checkpoint to make an
older reader work. See [the health retention contract](storage-retention.md#venue-health-history--ble-342).

## Future self-healing seam (deferred)

Actions can extend the triage chain for parser/layout incidents: frozen captured replay suite → separately
approved bounded LLM candidate → isolated train/heldout/regression verification →
repair PR/review/required checks → explicit registry migration when adapter identity
changes → bounded single-venue retry → guarded R2 publication when eligible. See
[investigation/repair](investigation-repair.md). Source text remains untrusted.

This workflow does none of that repair automatically. Local venue development uses the
[standing OpenRouter policy](model-policy.md#standing-openrouter-autonomy), with its
own cap, accepted models/tariffs and verified sandbox/compiler isolation. Its local Docker verifier has not been accepted on a
hosted Actions runner. Pending classifications, degraded source reports and a retry
button are not permission to incur model spend, promote generated code or migrate
registry state. There is no endless repair/retry loop.

## Retained identity review (BLE-195)

Dispatch `collector.yml` on main with `mode=identity-review` and an empty venue.
This opt-in, read-only operation restores the same strictly validated private
checkpoint into a fresh runner directory. It does not call collectors, models,
checkpoint save or R2 publication. The R2 credentials stay
confined to the existing operator step. No private master, detailed report,
response body, title, URL or source key is uploaded.

The bounded plan in `scripts/collection/identity-review.mjs` pins the original
BLE-195 run, master and detailed-report hashes, plus the two later candidate
pairs. The review requires exactly one preceding master with the matching run
history and historical registry; it never weakens current-checkpoint registry
validation. Missing, corrupt or ambiguous evidence fails closed. Historical
identity/reconciliation module hashes are compared with the replay checkout.
Other supporting code uses the current build, so replay remains explicitly
qualified rather than asserted to be an execution of an entire historical build.

The local identity-review receipt contains historical and reconstructed review
counts, bounded observation IDs, date/time/location facts, identity/evidence
hashes and current pair health. Truncation is explicit. Generated replay IDs are
not historical IDs; retained matches use source ID and exact occurrence key.
Hash equality is a comparison aid, not independent performance identity proof.
Do not merge events based on matching titles, URLs or times alone.

Identity warnings are per-reconciliation results, not a durable review queue in
the master. A later run reporting zero cannot close an older warning. Review
outcomes and any missing evidence belong in the ticket and shared venue lessons.
Any authoritative override needs a separately reviewed concrete plan and the
applicable private-state write authorization; this mode cannot apply one.

## Optional Dash0 telemetry

The `collect` job can export the collector's allowlisted traces, logs and metrics
([policy](../../apps/event-collector/src/observability/README.md),
[OTLP/Dash0 configuration](../../apps/event-collector/src/observability/DASH0.md))
through the same owned session lifecycle as `pnpm collector collect`. Both ingest
values enable telemetry; neither disables it. A partial setup fails the job, but
export failures only add fixed `telemetry-*` codes to stderr.

| Setting                   | CI Prod folder        | Value                                                                                         |
| ------------------------- | --------------------- | --------------------------------------------------------------------------------------------- |
| `DASH0_OTLP_ENDPOINT`     | `/ci/dash0/telemetry` | Dash0 **Settings → Endpoints → OTLP via HTTP** base URL (HTTPS, no path)                      |
| `DASH0_OTLP_INGEST_TOKEN` | `/ci/dash0/telemetry` | ingest-only for traces, logs and metrics in the selected dataset, without the `Bearer` prefix |
| `DASH0_DATASET`           | `/ci/dash0`           | required dataset identifier when telemetry is enabled                                         |

The workflow fixes the per-export timeout at 1500 ms and the shutdown budget at
8000 ms. The session flushes after checkpoint and dossier handling, before public
export. The runner does not subscribe to SIGINT/SIGTERM, so a cancelled Actions run
keeps its existing hard-stop behaviour and may lose buffered telemetry. Workflow-level
traces are not enabled: exporting commit messages or author emails requires separate
privacy review. The separate scheduled production watch may export public programme age
to Dash0 using the same Infisical telemetry settings; see [monitoring as code](../../ops/dash0/README.md).

The Dash0 heartbeat reads the unlabelled `collector.weekly.start` gauge from the regular
Wednesday `collect` job on `main`, attempt 1 only, after restore and before collection. It is
neither a success marker nor evidence that a missing sample means the job never started.
Keep using the GitHub missing-run check for Actions evidence. The heartbeat may report no
signal until the first natural run after rollout; manual and scoped runs do not count.

**Scheduled acceptance:** Verify the ingest-only token scope without sharing credentials.
Before enabling, update or duplicate any
Dash0-side assets (dashboards, saved views, or checks) that filter on the old
`service.name=raus-in-berlin-event-collector` so they also cover `raus-event-collector`.
Retain the old filter separately where historical data is needed. After the next
normal scheduled run, read its trace ID from the Actions job summary (not public
provenance). In the configured Dash0 dataset and run time window:

1. Open that exact trace for `service.name=raus-event-collector`. Check the root run ID,
   child provider IDs and adapter versions, and the service map entry.
2. Check corresponding logs and the actual resource key sets against the
   [allowlist](../../apps/event-collector/src/observability/README.md#default-data-allowlist).
   The three GitHub correlation attributes belong only on spans and logs, not metrics.
3. Find current samples for `collector.provider.run.{records,duration,info,presence.*}`.
   Absence of a presence sample means no observations, not a zero ratio. A dossier
   write failure emits the fixed code and increments `collector.failureDossierWriteFailures`
   once for the failed batch. Its absence alone does not establish healthy collection;
   compare the provider outcomes. Verify a failure only when naturally observed; do
   not induce a production write failure.
4. Compare the `collector.weekly.start` sample time with the Wednesday `collect` job's first
   attempt and its trace. Record the result in BLE-408.

Record the run/attempt link, timestamp, exact trace ID, dataset and observed signals.
A successful Actions run, missing diagnostics or a disabled exporter does not prove
Dash0 visibility.
