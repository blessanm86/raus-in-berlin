"""Evaluate the shipped Dash0 expressions offline with Prometheus, not a query mock."""

import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

import yaml


ASSETS = Path(__file__).resolve().parent
SERVICE = "raus-event-collector"


def series(metric, values, **labels):
    labels = {
        "otel_metric_name": metric,
        "service_name": SERVICE,
        "deployment_environment_name": "production",
        **labels,
    }
    return {
        "series": "{" + ",".join(f"{k}={json.dumps(v)}" for k, v in labels.items()) + "}",
        "values": values,
    }


def expected(alert, at, *labels):
    return {
        "alertname": alert,
        "eval_time": at,
        "exp_alerts": [{"exp_labels": {"service_name": SERVICE, **item}} for item in labels],
    }


def verify():
    checks = list(yaml.safe_load_all((ASSETS / "checks.yaml").read_text()))
    groups = yaml.safe_load((ASSETS / "heartbeat.yaml").read_text())["spec"]["groups"]
    groups.append({
        "name": "dash0-check-expressions",
        "rules": [{"alert": check["id"], "expr": check["expression"]} for check in checks],
    })
    missing, rejected, failed, dossier, stale, unobserved = (check["id"] for check in checks)
    stages = "collector.stage.outcomes"
    weekly = "collector.weekly.start"
    streak = "collector.provider.run.rejectionStreak"
    publication = "publication.data.generatedAt"
    watch = {"service_name": "raus-publication-watch"}
    panels = yaml.safe_load((ASSETS / "dashboard.yaml").read_text())["spec"]["panels"]
    age_expression = panels["publication-age"]["spec"]["queries"][0]["spec"]["plugin"]["spec"]["query"]
    repair_expression = panels["repair-accounting"]["spec"]["queries"][0]["spec"]["plugin"]["spec"]["query"]
    repair = {"service_name": "raus-hosted-repair", "otel_metric_type": "gauge"}
    known_spend = "collector.repair.accounting.knownSpend"
    tests = [
        {
            "name": "Bootstrap, eight-day boundary with manual roots, and restored Sunday heartbeat",
            "interval": "1h",
            "input_series": [
                series(weekly, "_ 1 _x192 1"),
                series(stages, "1x194", collector_stage="run", collector_outcome="success"),
                series(weekly, "1x194", deployment_environment_name="development"),
                series(weekly, "1x194", service_name="other-collector"),
            ],
            "alert_rule_test": [
                expected(missing, "0h", {}),
                expected(missing, "1h"),
                expected(missing, "8d"),
                expected(missing, "8d1h", {}),
                expected(missing, "8d2h"),
            ],
        },
        {
            "name": "Repeat rejection for one provider, then acceptance clears it",
            "interval": "5m",
            "input_series": [
                series(streak, "0 1 2 0", collector_provider_id="provider:a"),
                series(streak, "1 1 1 1", collector_provider_id="provider:b"),
                series(streak, "2x3", collector_provider_id="provider:c", deployment_environment_name="development"),
            ],
            "alert_rule_test": [
                expected(rejected, "5m"),
                expected(rejected, "10m", {"collector_provider_id": "provider:a"}),
                expected(rejected, "15m"),
            ],
        },
        {
            "name": "One failed root and one dossier failure; provider failures do not match",
            "interval": "5m",
            "input_series": [
                series(stages, "1", collector_stage="provider", collector_outcome="failed"),
                series(stages, "1", collector_stage="run", collector_outcome="partial"),
                series(stages, "_ 1", collector_stage="run", collector_outcome="failed"),
                series("collector.failureDossierWriteFailures", "_ _ 1", collector_stage="report"),
            ],
            "alert_rule_test": [
                expected(failed, "0m"),
                expected(failed, "5m", {}),
                expected(failed, "40m"),
                expected(dossier, "5m"),
                expected(dossier, "10m", {}),
                expected(dossier, "40m"),
            ],
        },
        {
            "name": "Public programme age, rollback bringing stale data back, recovery, and absent watch",
            "interval": "1h",
            "input_series": [
                # At 10d and 11d the page shows generation at 3d; at 11d3h it shows 11d,
                # at 11d6h it rolls back to 3d, and at 11d12h it returns to 11d.
                series(publication, " ".join(
                    {240: "259200", 264: "259200", 267: "950400", 270: "259200", 276: "950400"}.get(hour, "_")
                    for hour in range(277)
                ), **watch),
                series(publication, "259200x300", **watch, deployment_environment_name="development"),
                series(publication, "259200x300"),  # Same name, wrong service.
            ],
            "alert_rule_test": [
                expected(stale, "10d"),
                expected(stale, "11d"),
                expected(stale, "11d6h", watch),
                expected(stale, "11d12h"),
                expected(stale, "12d6h"),
                expected(unobserved, "9d", watch),
                expected(unobserved, "10d"),
                expected(unobserved, "11d6h"),
                expected(unobserved, "12d5h"),
                expected(unobserved, "12d6h", watch),
            ],
            "promql_expr_test": [
                {"expr": f"sum({age_expression})", "eval_time": at,
                 "exp_samples": [] if age is None else [{"labels": "{}", "value": age}]}
                for at, age in [("10d", 168), ("11d6h", 198), ("11d12h", 12), ("12d6h", None)]
            ],
        },
        {
            "name": "Repair panel preserves missing and verified zero, and excludes other services",
            "interval": "1h",
            "input_series": [
                series(known_spend, "_ 0 2", **repair),
                series(known_spend, "50x30", service_name="agent0", otel_metric_type="gauge"),
                series(known_spend, "99x30", **repair, deployment_environment_name="development"),
            ],
            "promql_expr_test": [
                {"expr": f"sum by (accounting_gauge) ({repair_expression})", "eval_time": at,
                 "exp_samples": [] if value is None else [{"labels": '{accounting_gauge="knownSpend"}', "value": value}]}
                for at, value in [("0h", None), ("1h", 0), ("3h", 2), ("28h", None)]
            ],
        },
    ]
    with TemporaryDirectory() as tmp:
        directory = Path(tmp)
        (directory / "rules.yml").write_text(yaml.safe_dump({"groups": groups}))
        (directory / "fixtures.yml").write_text(yaml.safe_dump({
            "rule_files": ["rules.yml"],
            # At the exact boundary, the alert must see the new recorder sample, not the prior hour.
            "group_eval_order": [group["name"] for group in groups],
            "evaluation_interval": "5m",
            "tests": tests,
        }))
        subprocess.run(["promtool", "test", "rules", "fixtures.yml"], cwd=directory, check=True)


if __name__ == "__main__":
    verify()
