# Collect, inspect and export

Run commands from the repository root after `pnpm install --offline --frozen-lockfile` and the required build/typecheck/tests. If dependencies are not cached, use the ordinary reviewed dependency setup; do not disable package supply-chain protections. Ordinary tests use fixtures and never run real collection.

## Inspect without fetching

```sh
pnpm collector -- --help
pnpm collector sources
pnpm collector validate
```

`validate` reads the configured master and fails if it is missing/invalid; it creates no master. Help, sources, validate and snapshot do not create telemetry exporters. The official Stricli entry accepts `npm run collector -- ...` and `npm run collect -- ...` too. Root wrappers build through Nx, then invoke the uncached command and preserve its actual exit code.

## Intentional collection

These commands fetch official source data. `--dry-run` is not an offline option; use it only for an intended source check.

```sh
pnpm collect --venue heimathafen-neukoelln --dry-run
pnpm collect --venue schokoladen --venue cassiopeia
pnpm collect --venue pfefferberg-theater --from 2026-11-01 --to 2026-11-30
pnpm collect
```

Omitting venue flags selects every enabled configured provider. Omitting dates selects **today onward**, inclusive of today's Berlin calendar date frozen at run start, across all event types and all published future dates, with no arbitrary forward horizon. Official listings/feed/API are the first source; provider contracts fetch details only for required missing or ambiguous facts. Historical backfill is not an onboarding gate. Existing providers may still traverse legacy archives/details while producing correctly scoped output; upcoming discovery optimization must be demonstrated per provider. Repeated venue flags accept IDs with or without `venue:`. Dates are inclusive Berlin calendar dates; an explicit single bound is open-ended in the other direction. Use `--all-published` for deliberate historical replay/backfill without bounds; combining it with `--from`/`--to` fails before service creation or source I/O. Invalid/unknown IDs, calendar dates and reversed bounds fail before source I/O. Source failure, blocked providers and coverage limits never prove absence or authorize dropping previous facts.

The runtime defaults to 1,000 physical HTTP requests and 300,000 ms shared source time. An explicitly reviewed source operation can set:

```sh
pnpm collect --venue pfefferberg-theater --source-max-requests 350 --source-run-timeout-ms 600000 --dry-run
```

Request ceilings accept positive decimal integers 1–50,000; source runtime accepts 1–7,200,000 ms. Redirects/retries across providers share the invocation transport ceiling. Per-source request/time/host limits still apply independently; a larger invocation ceiling cannot bypass them. Source runtime is not an end-to-end storage/classification/CLI timeout. Hitting any cap produces partial coverage, never an invented terminal page. CLI/report `sourceRuntime` records configured policy; native capture provenance records constructed transport settings. Trusted injected runtimes must enforce the policy themselves.

Dry-run reads master without writer/recovery locks and may write ignored capture evidence, but makes no model, master, detailed report, durable run, classification-cache or budget-ledger writes. Its pending/model-needed counts can still yield exit 2. Ordinary collection holds the owner-token writer lock across validated load, fetch, proposal, classification, master commit and supplementary report.

## Shared paths and existing state

`defaultServices` derives the main checkout from the absolute Git common directory, even when invoked in an Orca worktree:

| State | Default path under the main checkout |
| --- | --- |
| Authoritative structured master | `data/master.json` |
| Full detailed reports | `data/runs/<sha256(run-id)>.json` |
| Raw response CAS and provenance | `.local/event-collector/captures/` |
| Durable model reservations/receipts | `.local/event-collector/budget-ledgers/` |

Deleting a merged worktree must not delete this shared evidence. Callable `collect(request, services)` supports explicit trusted paths; the CLI has no arbitrary state-path flag. Provider acceptance runners use separate primary ignored paths and never write production master. Keep master/report/capture/ledger directories separate; overlaps and symlink aliases fail before fetch. The callable collector does not expire local state itself. Hosted production uses the [bounded V2 retention policy](storage-retention.md); keep curated offline regression evidence and independent financial authority distinct, and use the [backup runbook](backup-recovery.md).

Local collection and hosted state verification require an exact registry match. Only hosted collection can [adopt a purely additive admitted graph](storage-retention.md#v2-registry-changes) before source I/O. Other drift fails closed pending reviewed migration; never delete state to bypass it.

## Classification and process results

Rules and fully versioned valid cache run first. Sonnet fallback requires explicitly supplied credentials, reviewed tariffs/token bounds, durable gate and exact human/canary contract approval. The shipped CLI service factory supplies none of those paid approvals and reads no `.env`/secret files. Do not assume an environment API key enables collection inference. A trusted application may inject those services only for authorized collection; classification has one shared $5 cap per invocation across all providers/retries/unknown holds. Parser generation/repair/evals have separate budgets. Never reset a ledger or create a new run ID to disguise continuing a spent invocation.

Pending classification preserves the event and supported rule tags. Valid model abstention may require no new API work while remaining unresolved. Unknown charge retains exposure; failed settlement/overrun stops dispatch and requires accounting reconciliation. Source acceptance is not human model-quality approval.

| Exit | Actual implemented meaning |
| --- | --- |
| `0` | Requested sources accepted, with no unresolved identity/classification/accounting work. |
| `2` | Partial/blocked/failed source, no enabled provider, identity review, pending or unknown classification (including abstention), or unresolved accounting. Accepted unrelated data may have committed. |
| `1` | Invalid input/configuration or storage/report error. Inspect `committed` and `commitOutcome`; this does not imply rollback. |

CLI JSON identifies run, configured runtime, report, counts and sanitized diagnostics. Full detailed reports retain candidate outcomes/evidence and unique attempt receipts. A report failure after master replacement returns exit 1 with confirmed commit when possible. A post-rename I/O error may leave commit outcome unknown: read/validate/hash master before retrying, rather than assuming unchanged state. Compact durable run summaries can reconstruct only limited supplementary reports, not lost raw candidates.

## Upcoming public snapshot

```sh
pnpm collector snapshot --output /absolute/separate/events.public.json
pnpm snapshot --master=/absolute/master.json --output=/absolute/events.public.json --now=2026-10-28T12:00:00Z
```

The first command uses configured shared master and invocation time. The standalone command accepts explicit master/output and reproducible ISO time; optional repeated `--location=location:id` narrows locations. It validates before atomic output replacement and rejects master/output same-file, hardlink or symlink aliases. No fetch/model/ledger/master mutation, Git operation or deployment occurs.

Master preserves previously collected history; advancing the default date window does not authorize dropping past records. Snapshot is an upcoming Berlin-date/time projection for enabled rooms: offsite-only and unknown-room performances are excluded, undated eligible notices are separate, and upcoming cancelled/missing/stale records retain status/warnings. Explicit end times keep overnight events until end; without end, resolved performances expire at show time. Date-only/ambiguous times remain through their Berlin day without invented midnight. Pending model tags are not published as validated tags. Public source text must be rendered as text. Runtime frontend filtering after snapshot creation remains future work; snapshot export does not deploy a website.

## Optional telemetry

Default telemetry is off. See [OTLP/Dash0 settings and exact trace-ID operator check](../../apps/event-collector/src/observability/DASH0.md) for the named allowlist and bounded shutdown. Never paste tokens into commands committed to Git, tickets or logs. Explicitly configured `pnpm collector telemetry-check` sends synthetic telemetry; do not use it as an offline smoke test. Transport acknowledgement is not proof of backend visibility. Confirm the returned exact trace ID in the chosen backend dataset and correlate it with run/report/capture references. No backend account, dashboard or actual delivery check was performed for this runbook ticket; the existing dashboard specification remains unprovisioned.
