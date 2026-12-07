# Event collector operator runbooks

Use the [pinned workspace toolchain](../getting-started.md) from the repository root. Follow the [development workflow](../development-workflow.md) for delivery and the [standing model policy](model-policy.md#standing-openrouter-autonomy) for collector generation, repair and isolated public-source checks.

- [Milestone 1 release acceptance](milestone-one-release.md): five dated source gates, historical dispositions, combined CLI/budget proofs and explicit deferred approvals.
- [Collect and export](collect.md): actual commands, shared paths, coverage, spending gates, exit codes and optional telemetry.
- [Backup, restore and registry migration](backup-recovery.md): independent evidence backup, manual Git trail, guarded API recovery and runnable offline drill.
- [Investigate and repair](investigation-repair.md): replayable triage, separate paid budgets, Docker/compiler checks and reviewed promotion.

At this runbook revision the production registry includes Heimathafen Neukölln, Schokoladen, Cassiopeia, Pfefferberg Theater and Kesselhaus. `pnpm collector sources` is the authoritative runtime list. All five have dated source acceptance. The milestone release proof distinguishes those captures from later offline verification. An implemented adapter does not count as an accepted default provider. Individual dated evidence is under provider-acceptance. Production classification has a separate quality contract. Pending tags remain visible.

Collection is on demand. No scheduler, alert-triggered execution, automatic repair/promotion, capture expiry, automatic Git backup or deployment is configured by these runbooks. Optional telemetry is observational; local master/reports remain authoritative when exporters fail.
