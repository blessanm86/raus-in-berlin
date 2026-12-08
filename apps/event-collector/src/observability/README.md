# Correlated collection signals

BLE-38 supplies manual OpenTelemetry traces, logs and metrics through an optional `CollectServices.telemetry`. Local master, full reports, captures and the budget ledger remain authoritative. Optional [OTLP/Dash0 configuration and CLI lifecycle](./DASH0.md) are implemented in BLE-39. The default CLI remains telemetry-off and source/model approval requirements are unchanged. No account or remote delivery is configured automatically.

## SDK and initialization boundary

Exact direct dependencies are official `@opentelemetry/api@1.10.0` plus `@opentelemetry/{sdk-trace,sdk-logs,sdk-metrics,context-async-hooks,resources}@3.0.0`. Published SDK peer metadata requires API `>=1.10.0 <1.11.0` and Node `>=22.15.0`, matching pinned Node 24.22.0. The 3.x trace package replaces the older `sdk-trace-base` family; do not mix release families or substitute a fake tracing implementation. See [official instrumentation](https://opentelemetry.io/docs/languages/js/instrumentation/), [SDK compatibility guidance](https://github.com/open-telemetry/opentelemetry-js#package-version-compatibility), and [published trace package metadata](https://registry.npmjs.org/@opentelemetry/sdk-trace/3.0.0). Logs are consumed through the genuine pinned API/SDK, independently of their prior experimental package names.

Initialize an owned instance before invoking instrumented application code:

```ts
const telemetry = createCollectorTelemetry({
  enabled: true,
  providerIds: registry.providers.map(provider => provider.id),
  spanExporter, logExporter, metricExporter, // explicitly supplied trusted SDK exporters
});
try {
  const result = await collect(request, { ...services, telemetry });
  // render result.telemetry together with runId/reportPath; never render evidence payloads
} finally {
  const delivery = await telemetry.shutdown();
  // render only delivery.diagnostics fixed codes if !delivery.ok
}
```

The factory owns separate tracer/logger/meter providers and an enabled `AsyncLocalStorageContextManager`. It registers **no global provider/context**, HTTP instrumentation, propagator or automatic resource detector. This keeps other applications/tests isolated and excludes automatic URL/header/resource enrichment. The explicit context travels across provider awaits, callbacks, model attempts and durable ledger operations. Exporter configuration and short-lived CLI finalization must be initialized before collection through the BLE-39 CLI lifecycle; no mandatory local Collector is introduced here. `enabled:false` (the default) creates no providers/export timers and calls no exporters, even if exporters were accidentally supplied.

## Stages and outcomes

Every valid collection run gets `collector.run`; nested stages are `provider`, `discovery`, `fetch`, `extraction`, `validation`, `reconciliation`, `classification`, `ledger`, `master`, `report`. The controller wraps actual provider work and transport `get`, while provider runtime exposes typed `stage`, synchronous `stageSync`, and `signal` for precise adapter parsing/coverage decisions. Heimathafen's real inventory parse/normalization and source/provider validation blocks use that seam. It does not claim extraction occurred when an adapter failed before parsing. Both durable ledger authorization (`reserve`) and settlement (`settle`) are children of classification. Stage spans end in `finally`, including exceptions; run spans also end on handled storage failure/cancellation.

Structured provider rejection is partial even if no exception was thrown. Known coverage failures such as count drops, critical field loss, pagination loops, unexplained emptiness, missing rooms and unresolved current location emit explicit allowlisted failure-code events. A provider rejected later by reconciliation emits `provider-reconciliation-rejected`; initial fetch/provider success is not evidence of final promotion. Run outcome and final report remain the completion authority. Unknown/unlisted source diagnostic strings are never copied: a coarse coverage/source failure still appears, with full detail retained locally.

Span duration and duration histograms use actual monotonic elapsed time, independent of frozen run `referenceTime` or injected observation timestamps. The source runtime still uses its own elapsed request/crawl deadlines. Telemetry context wrappers cannot change application execution: throwing, skipping, double-invoking or late-invoking wrappers fall back to the captured application result and execute application work exactly once. Original application failures are preserved. Observer failures never retry fetches, ledger writes, master replacement or report publication.

## Default data allowlist

Exported attributes are deliberately assembled field by field; source objects, SDK request/response objects and caught errors are never spread into telemetry.

| Location | Allowed data |
| --- | --- |
| Traces/logs | Run ID, configured provider ID, source ID, bounded adapter version, stage, enum outcome/error category, enum ledger operation, explicitly enumerated failure code, at most 16 distinct valid SHA-256 capture references per event |
| OpenRouter client spans only | Fixed `gen_ai.operation.name=chat` and `gen_ai.provider.name=openrouter`, bounded request/response model IDs, `gen_ai.usage.input_tokens` and `gen_ai.usage.output_tokens`, response-reported `collector.model.cost.usd`, optional `collector.incident.id` and `collector.attempt.id`, and status without a message. Missing or invalid fields are omitted. |
| Logs | Constant body `collector.outcome`, severity and genuine active trace/span context; no free-text messages |
| Metrics | Configured provider (at most 256 accepted IDs; unknown stage-signal providers become `unconfigured`), stage, enum outcome and coarse error category; current-run health gauges use only configured provider ID and, on `info`, the disposition and bounded-format termination/version labels from the validated report. Reader cardinality limit 256 per instrument. |
| Resource/scope | All signals: `service.name=raus-event-collector`, `service.version=1`, `telemetry.policy.version=2`, `deployment.environment.name` (`production` for production CI, `development` otherwise); scope `event-collector` version `1`. Production CI spans/logs only: `vcs.ref.head.revision`, `cicd.pipeline.run.id`, `cicd.pipeline.run.attempt`. No SDK default or detected attributes. |
| Local report/CLI result | Root trace/span IDs together with existing run ID; detailed source evidence remains in the local full report |

No raw HTML, descriptions, event titles, literal classification evidence, prompts, model output, generated code, HTTP headers, API keys, response error bodies, exception messages/stacks, local file paths, full URLs or query strings are exported. URLs are omitted entirely by default, including path components that might themselves contain sensitive values. Capture body/provenance paths are omitted; operators correlate the SHA against retained local capture records. Run/source IDs and capture hashes never become metric labels. Event IDs are not metric labels or default span attributes. Model generation IDs/route response objects remain in the local attempt receipt rather than automatic telemetry enrichment. The allowlist is an application policy; a supplied exporter must also be trusted not to add external data.

Production CI is collection on `refs/heads/main` with `GITHUB_ACTIONS=true` and event `schedule` or `workflow_dispatch` (including bot retries, approved-baseline runs and manual collection). The three CI attributes read only `GITHUB_SHA` (40 lowercase hexadecimal characters), `GITHUB_RUN_ID` and `GITHUB_RUN_ATTEMPT` (nonempty digits). Each malformed or missing value is omitted independently. No dispatch inputs, event payload, `OTEL_RESOURCE_ATTRIBUTES`, checkout fallback, host/process data, repository or branch names, commit messages or author emails are exported. Provider spans carry the configured adapter version(s), sorted and comma-separated when there are multiple.

Counters include stage outcomes, discovered/final accepted/final rejected observations, missing/stale observations, pending/unknown classifications, cache hits, model attempts, input/output tokens, reported known USD cost, unresolved-charge holds and coverage anomalies. Missing/stale/pending counters count observations seen across runs; they are **not current-state gauges**. Consult the run report for current totals. Durations are histograms in milliseconds. Financial metrics are informational: only the durable ledger enforces spend. An attempt receipt contributes financial/token metrics once, even when multiple occurrences reuse that receipt.

`collector.provider.run.rejectionStreak` is a current-run gauge exported after checkpointing with only the provider ID. It is 0 when accepted, 1 for a non-accepted disposition without a prior consecutive rejection, and 2 when both the current and latest distinct checkpointed attempts for that provider were non-accepted. A scoped run that did not attempt the provider is not counted. Retained history is not exported.

`collector.weekly.start` is a gauge of 1 without point attributes. Only attempt 1 of the trusted main Sunday job records it on entry to full collection; it does not report the outcome.

## Bounded delivery and investigation

SDK batch queues are bounded (512 records, batches of 32); metric series are bounded by the reader. Callback waits are bounded by `exportTimeoutMs` (default 250 ms), additionally limited to one quarter of the shutdown budget. `telemetry-<signal>-export-failed` means an exporter threw or reported a non-deadline failure. `telemetry-<signal>-export-unconfirmed` means at least one batch reached a collector or OTLP request deadline without a confirmed outcome. A late acknowledgment clears only its own batch before final shutdown diagnostics are returned. Flush can report an unconfirmed outcome before shutdown resolves it. Diagnostics contain fixed codes, never exporter errors or headers.

`shutdownTimeoutMs` defaults to 1000 ms; shutdown spends at most half on flush and half on provider/exporter shutdown, cancels outstanding wrapper timers and refuses new exports once stopping. The official OTLP session reserves part of its total budget for native retry drain and owned-agent cleanup. Other supplied exporters must use bounded network timeouts or abort; a JavaScript promise deadline cannot preempt synchronous CPU blocking or unmanaged external handles. Telemetry failures do not change local collection or discard an accepted commit. A hard process kill may lose buffered signals.

`shutdown()` is explicit and idempotent. No exporter lifecycle is awaited on the collection hot path; callers must invoke shutdown in `finally`, including handled signal/error paths, and render its delivery diagnostics locally. Do not replace the collector's 0/1/2 outcome with backend availability. Backend setup must verify delivery separately; passing in-memory tests proves instrumentation, not Dash0 delivery.

To investigate a trace, copy `collector.run.id` and the trace ID, find the matching local `data/runs/<sha256(run-id)>.json`, and compare its `telemetry` IDs and authoritative master run summary. Follow `collector.source.id`, adapter version and `collector.capture.sha256` into retained source evidence. For a coverage failure inspect local partition termination/count/field-presence diagnostics, not merely HTTP status. For model failures inspect local attempt receipts and the durable ledger's known/unknown holds. Recover missing supplementary summaries using the documented BLE-29 limitations; they cannot reconstruct raw candidates or missing capture bytes.

Offline tests use the actual pinned in-memory SDK exporters, fake HTTP and dummy model credentials with synthetic approval/pricing fixtures. They verify async parentage, root report correlation, semantic-cost deduplication, strict redaction/cardinality, source coverage regressions, application execution invariants and hanging exporters. No production human/canary approval, paid call or backend delivery has been performed.
