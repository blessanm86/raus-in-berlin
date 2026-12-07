# Dash0 monitoring as code

The dashboard and checks use production policy-v2 telemetry (`service.name=raus-event-collector`)
in the same dataset as the [collector's OTLP export](../../docs/event-collector/scheduled-collection.md#optional-dash0-telemetry).
The weekly collection is Sunday 08:00 Europe/Berlin. The heartbeat uses `collector.weekly.start`,
recorded when attempt 1 of the regular main collector enters full collection. Manual runs,
scoped retries, sweeps and reruns cannot clear it. A missing sample is not proof the job never
started; compare the Actions run and its OTLP delivery. Expect absence at bootstrap until the
first natural Sunday sample; do not backfill it. Dash0's [check-rule lookback limit](https://www.dash0.com/docs/dash0/monitoring/alerting/check-rule-limits)
is shorter than eight days, so an hourly recording rule checks the full window and stores a
1/0 for the alert to read. The rejection check reads the latest checkpoint-derived gauge for
each provider, not the count of exported points. A newer acceptance clears it.

The public check runs an HTTPS GET from Frankfurt every 15 minutes, requires status 200 and
a non-empty `data-generated-at` attribute, and does not validate that timestamp's age.
The existing six-hour GitHub production watch exports its validated timestamp (Unix seconds)
as `publication.data.generatedAt` from `raus-publication-watch`. The dashboard plots hours
since generation, and Dash0 checks for age over eight days or, separately, no valid observation
in 18 hours. A missing, invalid or future marker emits no number; expect a gap until the first
valid natural watch sample and verify it and both check bindings after rollout.
The synthetic still tests public reachability; GitHub still owns release history, private Blob
parity and rollback grace, issue recovery, and confirmation of uploaded SHA and bytes.
All six check rules and the synthetic check bind directly to the dedicated email channel.

## Collector issue drilldown and row quality

Provider, dropped-row and optional-field-drop observations in GitHub can link to the same
`collector.run` trace in the managed `raus-in-berlin` dataset. The link is optional: an older
summary may lack it, and a valid trace ID is not a guarantee of delivery or retention. Use the
Actions run and retained evidence when Dash0 has no trace. The dashboard's run timeline also
opens the root span. GitHub stays the only repair queue; neither a gauge nor a Dash0 state
opens or closes a repair issue.

- `collector.provider.run.droppedRows` counts rejected event rows seen in a committed
  checkpoint attempt, including an observed zero. A nonaccepted provider with no observed rows
  has no point. Only GitHub has the venue's individual row locators and capture hashes and the
  proof of an accepted zero-drop recovery.
- `collector.provider.run.presenceDelta.<field>` is current minus previous **accepted** presence
  for the same provider. The dashboard converts the signed ratio to percentage points. An
  intervening rejection or unrelated venue run is not a baseline; a missing field observation
  or baseline yields no point. Comparable unchanged fields produce a true zero. The GitHub
  warning is still strictly for drops of more than 50 percentage points.

These are investigation gauges, not completeness or publication attestations. The two panels
display the latest observation in each six-hour lookback; widen the range for sparse runs, and
use the trace and GitHub evidence to identify the actual attempt. Metrics have only configured
provider IDs as point attributes; no trace/run ID, row locator, capture or raw source data.

## Hosted repair accounting

The trusted reconcile job optionally sends `collector.repair.accounting.*` gauges from
`raus-hosted-repair` to the same dataset. They cover the UTC month at the journal observation:
`knownSpend` is the sum of verified charges in USD, `unresolvedHolds` counts unsettled or
in-progress reservations, `heldAmount` is their reserved USD, and `monthlyLimit` is the
enforced USD ceiling. A verified zero charge is a sample; no verified charge means no spend
sample. Legacy completed allocations keep their fixed budget debit but are neither known
charges nor pending holds. No current-month rows means no sample, even with ingest configured.

The panel shows the latest points within 26 hours, not a live balance. Near UTC rollover it
can show a previous-month observation until that point ages out. These metrics are not
Agent0 credits, account-wide spend, or authorization to spend; the journal remains the
authority. No alert or backfill is configured. After the first naturally authorized repair
and reconcile, compare the read-only panel to that reconciliation's accounting and confirm
that unavailable values are absent, not zero. Do not trigger a repair to populate the panel.

## Offline checks

With Dash0 CLI 1.25.0 (pinned in the workflow), Prometheus 3.x `promtool` and Python with PyYAML:

```sh
bash ops/dash0/apply.sh --dry-run
python3 ops/dash0/test-promql.py
```

Dry-run substitutes a sample recipient and channel UUID; it does not contact Dash0. The
Prometheus fixtures evaluate the expressions from the actual manifests, including firing and
clear controls with the documented OTLP metric names. Neither check establishes that the
production dataset has telemetry or that Dash0 delivered a notification.

## Owner activation and first apply

1. In Infisical **Raus In Berlin — CI Prod**, environment `prod`, set `/ci/dash0` →
   `DASH0_DATASET` to `raus-in-berlin`. The asset apply refuses an unset or different dataset.
2. In `/ci/dash0/assets`, set `DASH0_MANAGEMENT_API_URL` to the organization's Dash0 **API**
   base URL (not `DASH0_OTLP_ENDPOINT`), `DASH0_NOTIFICATION_EMAIL` to the notification
   recipient, and `DASH0_MANAGEMENT_API_TOKEN` to the token with asset and organization-level
   notification-channel read/write access. Do not reuse the ingest token.
3. On the next main push changing this directory (or by dispatching **Dash0 assets** on
   `main`), confirm the workflow applies ten assets. If an apply fails or only partially
   completes, fix the reported problem and dispatch on `main` again to use current trusted code.
   If the job never started, check GitHub Billing & plans before changing credentials. Check the
   dashboard, rule status, synthetic result and channel bindings in Dash0. Use Dash0's email
   test when available; do not force a real collector or dossier failure. Reapply and confirm
   identifiers stay stable and no UI-created assets were changed.

The workflow fails before applying assets if OIDC or a required value is unavailable. Only
the apply step gets the management token as the CLI's `DASH0_AUTH_TOKEN`. It applies the
channel by a reserved origin and resolves its API-assigned UUID before binding checks. Other
assets have fixed IDs or origins. No deletion/sync option is used: removing a file does not
remove its remote asset, and editing UI-managed assets is not part of this workflow.
