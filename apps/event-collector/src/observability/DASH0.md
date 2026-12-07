# OTLP export and Dash0 investigation

BLE-39 adds optional official OTLP/HTTP JSON export and CLI lifecycle. The default is **off**. No Dash0 account, dataset, token, dashboard or remote delivery was provisioned or discovered during implementation. An explicitly configured transport probe is available; backend visibility still requires the operator check below. Collection remains usable without a backend.

## Configuration

Use the existing account's **Settings → Endpoints → OTLP via HTTP** base URL, not its API/gRPC endpoint. Use an existing ingestion-capable token for the chosen dataset and its **dataset identifier**, not display name. See Dash0's [endpoint reference](https://www.dash0.com/docs/dash0/miscellaneous/glossary/endpoints), [auth token guidance](https://www.dash0.com/docs/dash0/miscellaneous/glossary/auth-tokens), and [dataset configuration](https://www.dash0.com/docs/dash0/monitoring/kubernetes/dash0-operator/configuration). This repository does not read Dash0 CLI profiles, `.env` files or account credentials. Supply secrets through your already configured process environment/secret manager; never paste them into tickets, commands committed to Git or telemetry diagnostics.

| Named variable | Meaning |
| --- | --- |
| `WGB_TELEMETRY_ENABLED` | Exact `true` to opt in; absent/`false` is off. Other values disable with a sanitized diagnostic. |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Explicit base URL. HTTPS for remote backends; HTTP only for loopback collectors. No userinfo, query or fragment. `/v1/traces`, `/v1/logs`, `/v1/metrics` are appended. No destination is guessed. |
| `OTEL_EXPORTER_OTLP_HEADERS` | Comma-separated `Authorization=Bearer%20<token>,Dash0-Dataset=<dataset-id>`. Values may be percent encoded; only authorization and dash0-dataset names are accepted, case insensitive. Encoded names, duplicates, control characters and unsupported headers are rejected. |
| `OTEL_EXPORTER_OTLP_TIMEOUT` | Optional per-export request timeout in milliseconds, default 300; integer 10–2000. |
| `WGB_TELEMETRY_SHUTDOWN_TIMEOUT_MS` | Optional total session shutdown budget, default 2000; integer up to 10000 and at least `4 * requestTimeout + 100`. |

For example, with endpoint/headers already injected securely:

```sh
export WGB_TELEMETRY_ENABLED=true
npm run collector -- telemetry-check
# After the explicit backend check, normal authorized collection uses the same settings:
npm run collector -- collect --dry-run
```

The check command sends only a synthetic `run:telemetry-check-*` trace, constant correlated log and harmless accepted-count metric. It reads no master, fetches no source, performs no model call and writes no local master/run/cache/ledger. Help, sources, validate and snapshot never construct exporters, even when export is configured. Ordinary collect uses exporters only after request validation/service creation. There is no automatic telemetry probe at startup.

All signals use exact official `@opentelemetry/exporter-{trace,logs,metrics}-otlp-http@0.300.0`, compatible with pinned SDK 3.0.0/API 1.10.0. See [official exporter usage](https://opentelemetry.io/docs/languages/js/exporters/) and [published package metadata](https://registry.npmjs.org/@opentelemetry/exporter-trace-otlp-http/0.300.0). The fixed protocol is HTTP/JSON, with compression disabled, one in-flight export per signal and explicit non-keepalive owned agents. Arbitrary OTLP protocol/proxy/TLS environment extensions are not a configuration interface here; this Node HTTP transport does not consume gRPC `INSECURE` or proxy variables.

The pinned exporter eagerly merges generic **and signal-specific** ambient OTLP headers, even when explicit headers are supplied. It also eagerly reads certificate/key files named in environment variables. Before construction the session validates the actual SDK process environment, including programmatic callers: generic/per-signal headers must be supported and equal to explicit configuration; endpoints/timeouts/compression must be absent or identical supported values. `OTEL_EXPORTER_OTLP[_TRACES|_LOGS|_METRICS]_{CERTIFICATE,CLIENT_CERTIFICATE,CLIENT_KEY}` is rejected before any exporter file access. No environment mutation or private exporter patch is used. Conflicts disable telemetry with `telemetry-configuration-invalid`, preserving local collection. The exporter captures those values synchronously, so later environment mutation cannot add headers to an existing session.

## Delivery evidence

`collector telemetry-check` returns a run ID, root trace/span IDs, `transportAccepted` and `backendVisibility:"not-verified"`. Exit 0 means the genuine exporters reported success for all three signals; exit 2 means disabled/unconfirmed/interrupted check. A success callback is transport acknowledgment, **not proof of stored/queryable backend data**: backend processing/partial ingestion/sampling may still discard it.

After a configured check, select the exact dataset and recent time window in Dash0. Open the returned trace ID, confirm `service.name=raus-event-collector` and the exact `collector.run.id`, then find its correlated `collector.outcome` log and `collector.accepted` metric. Record timestamp, dataset identifier, trace URL/ID and observed signals in the acceptance handoff, never the token. This synthetic check does not certify scheduled collection. Historical telemetry produced before policy version 2 used `raus-in-berlin-event-collector`.

For scheduled acceptance, follow the [scheduled run checklist](../../../../docs/event-collector/scheduled-collection.md#optional-dash0-telemetry). An offline loopback test, successful workflow, or transport acknowledgment is not a substitute for an actual Dash0 lookup.

If the check fails, first inspect the fixed local diagnostics and verify endpoint/dataset/token permissions privately. A configured wrong dataset or authentication failure does not roll back a master update. Raw HTTP error bodies/headers are never printed. Do not enable console/debug exporters or HTTP auto-instrumentation to diagnose this: the default BLE-38 allowlist deliberately excludes source/model text, URLs, headers, local paths and stack traces.

## Read-only MCP for incident investigation

In Dash0, copy the **MCP** URL from **Settings → Endpoints** (not the OTLP ingestion URL). Use a separate [auth token](https://www.dash0.com/docs/dash0/miscellaneous/glossary/auth-tokens) with **Reading** (`*:read`) permission scoped to the incident dataset, not the ingestion token. Set `DASH0_MCP_URL` to the copied `https://api.<region>.<cloud>.dash0.com/mcp` URL. Configure either client:

```sh
# Amp: supply a private file populated by your secret manager.
amp mcp remote add dash0 "$DASH0_MCP_URL" --personal --auth bearer \
  --bearer-token-file /path/to/private/dash0-read-token

# Codex: inject DASH0_READ_TOKEN into the Codex process environment via your secret manager.
codex mcp add dash0 --url "$DASH0_MCP_URL" --bearer-token-env-var DASH0_READ_TOKEN
```

Never put token values in prompts, Git, or command arguments. Start a fresh client session and ask it to list visible datasets. For an incident, constrain the query to the dataset, incident time window, and `service.name=raus-event-collector`. Look up the collection run or trace ID from the issue; look up model calls by `collector.incident.id` (GitHub issue number) or `collector.attempt.id`. Use span timing, status, token counts and `collector.model.cost.usd` to investigate retries or missing usage, then check the local durable ledger for authoritative spend. Missing usage is not zero, and missing spans do not prove no calls ran. Use direct telemetry queries, not Dash0's credit-consuming `runTask` delegation.

The maintenance `generate` and `venue-develop` commands and the bounded-repair operator's `dispatch` use the explicit `--telemetry-config FILE` opt-in. Add `--incident-id NUMBER` after it when a trusted incident number is known. Programmatic callers can provide the same session's `signals` and optional `incidentId`; without signals no spans are exported. No model prompt, reply, source URL, or error text is sent to Dash0.

## Lifecycle and local data

The CLI creates the owned session before collect, attaches its optional signals, and shuts it down in `finally` on success/error/cancellation. SIGINT/SIGTERM request graceful source/model cancellation through the existing injected abort signal; subscriptions remain during flush and are removed afterward. A first interruption returns partial 2 when collection otherwise completes, preserving storage failure 1. No forced process termination discards a held writer transaction. An uncatchable kill can lose buffered telemetry.

Export/configuration/flush/shutdown/subscription failures produce fixed diagnostics on stderr without changing the authoritative collection 0/1/2 result, accepted master or full report. Trace IDs are present in the full report/CLI summary when configured. Exporter construction failures clean up constructed resources before falling back to disabled telemetry. Unexpected telemetry shutdown failures are bounded by an outer CLI deadline too.

The pinned native retry transport checks retry backoff against its original deadline, but passes remaining timeout measured **before** that backoff to the next physical request. Native I/O can therefore outlast its export callback, bounded by under twice the configured request timeout under normal wall-clock progression. Session shutdown reserves `2 * requestTimeout + 50 ms` for only the remaining measured drain since the latest actual export, within the validated total budget, then destroys every owned agent. It never sleeps a fixed interval when no exports occurred. SDK queues/intervals and observer timers are shut down separately. Offline 429/503/never-reply regressions verify zero pending request/timer handles after this path and no later retry. The default total shutdown budget is two seconds; no backend failure can keep the local CLI indefinitely alive.

## Reusable dashboard / operator view

The repository-managed collector health dashboard and checks are under [ops/dash0](../../../../ops/dash0/README.md).
The older panel specification below remains available for manual investigation.

[dashboard-panels.json](./dash0-panels.json) is a concrete reusable **panel specification**, not a claimed native import or provisioned dashboard. Dash0 supports [Perses/Grafana import](https://www.dash0.com/docs/dash0/dashboards/import-dashboards), but this ticket has not validated a native dashboard schema against an account; do not upload this custom specification as a native dashboard. Create a dashboard titled **Raus in Berlin collector investigation**, select the configured dataset and last 24 hours, then create the metric panels with its PromQL and save the trace/log Explorer views with the exact listed filters/columns.

The PromQL follows Dash0's [documented OTel naming](https://www.dash0.com/docs/dash0/telemetry/metrics/understand-otel-metric-names): use `otel_metric_name` for original names, `otel_metric_type="sum"` for counters, and underscore attribute labels such as `collector_provider_id`. For example:

```promql
sum by (collector_provider_id, collector_outcome) (
  {otel_metric_name="collector.stage.outcomes", otel_metric_type="sum",
   service_name="raus-event-collector", collector_stage="provider"}
)
```

Use raw exported observation totals initially. Short-lived collection may export only once; `rate()`/`increase()` needs multiple points and can be blank even when telemetry exists, as described in [Dash0 query troubleshooting](https://www.dash0.com/docs/dash0/telemetry/metrics/common-metric-query-issues). Do not turn absence of a point into healthy coverage. Each CLI process restarts counters. Never label missing/stale/pending counters as current gauges or sum their history into a current event count.

For hosted checkpoint transfer, use `collector.blobBytes`, `collector.cacheBytes` and `collector.cacheHits` filtered to `collector_stage="checkpoint-transfer"`. The action records one observation per attempt; `collector.blobBytes` counts checkpoint GET bodies, not HEAD metadata, separate publication reads, uploads or unknown failed-read reservations.

On R2, the same stage reports `collector.r2ReadBytes`, `collector.r2WrittenBytes`, and `collector.r2{Get,Head,Put,List,Delete}Operations`. R2 bytes include publication I/O inside collection. A budget stop records the allowlisted `r2-put-budget-exceeded`, `r2-list-budget-exceeded`, or `r2-delete-budget-exceeded` reason.

| View | Configuration / interpretation |
| --- | --- |
| Latest run / outcome | Trace Explorer: service name + `collector.stage=run`, sort start time descending. Show run ID, outcome, duration and trace ID. The newest root span is the completion view. |
| Provider coverage | Provider outcome metric plus validation logs with `collector.failure.code` set. Initial provider success can be rejected later by reconciliation; confirm full report/master run before declaring promotion. |
| Current upcoming missing/stale | A Markdown panel links to the local snapshot/report procedure below. No current-state gauge exists; do not manufacture current counts from observation totals. |
| Pending classifications/model usage | Separate panels for pending/unknown/cache-hit observations, attempt/token counts, known USD and unknown-charge holds. Keep units separate and use the durable ledger as financial authority. |
| Failure/evidence drilldown | Log Explorer: service + `collector.stage=validation`, show failure code, run/provider/source IDs, capture SHA and trace ID. Filter a run ID, open its trace, then use local evidence. No raw payload is expected remotely. |

For current upcoming counts, regenerate the existing pure public snapshot at the desired clock from the authoritative master (the command writes only its explicit snapshot), then count `events` by `freshness.state`. This uses existing Berlin/date/time/location filtering, rather than historical records or cumulative metrics. `notices` are a separate collection and must not be silently counted as dated upcoming shows. Retain the snapshot `generatedAt`, scope and matching master run/report when reporting counts. Full current classification unknowns can be read from each event's `classification.unresolvedHeads`; zero new API work does not imply complete classifications.

Investigate a failure by matching trace `collector.run.id` to `data/runs/<sha256(run-id)>.json` and its `telemetry` root IDs. Read the authoritative run/provider acceptance, scope, count/field-loss and final reconciliation diagnostics. Follow `collector.source.id`, adapter version and capture SHA into retained local captures; do not paste captured HTML into telemetry. A report failure after commit leaves master authoritative; BLE-29 can reconstruct only compact supplementary summaries, not lost raw candidates. Inspect durable model receipts/unknown holds before any retry. Backend alerts/automatic repair remain outside this ticket.
