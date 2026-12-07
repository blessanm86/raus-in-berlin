# Repository rules

- Follow the [development workflow](docs/development-workflow.md), including its standing authority and CI failure triage.
- Before adding a test, name the observable contract, a credible mistake it should catch, and an independently justified expected result. Prefer small, fast, reliable offline tests whose failures identify the broken behavior. Use integration or end-to-end checks for interactions isolated tests cannot establish. Keep real browser focus, layout, viewport/theme and axe checks; keep published-data and provenance checks at their integration boundary.
- Assert contracts that survive behavior-preserving refactors. Do not reproduce implementation logic in assertions or mocks. Treat development scaffolding as temporary unless it catches a distinct regression worth maintaining. Never delete or weaken a failing test just to make the suite pass.
- Before moving coverage, prove representative faults fail and controls pass, preserve evidence, and record the change in the [test-value audit](docs/ci/test-value.md). For CI or runner changes also see [performance](docs/ci/performance.md) and [viewport contract](docs/ci/viewport-contract.md); measure equivalent hosted runs, and get separate authorization for paid CI.
- Use [venue-build](.agents/skills/venue-build/SKILL.md) for discovery and collector acceptance, [venue-incident](.agents/skills/venue-incident/SKILL.md) for failures, and [Linear archive cleanup](.agents/skills/linear-archive-cleanup/SKILL.md) for quota work.
- Protect secrets and follow [storage retention](docs/event-collector/storage-retention.md). Never weaken admission or replay to pass a PR. Merge does not authorize production writes, migration, deletion, or manual collection or deployment. Paid OpenRouter work requires ticket scope and [policy](docs/event-collector/model-policy.md#standing-openrouter-autonomy) authority.

## How to finish

- Own the ticket through exact-head review, green CI, authorized merge, verified `main` and Linear Done. Report the PR, merge SHA, checks and owner steps to the coordinator. Keep future-run and owner-only evidence as explicit follow-ups; do not wait or reconstruct history for them.
- Ship tested, fail-safe behavior on by default; reserve default-off flags for paid or risky behavior and stay inert without required secrets. If admission forbids inert installation, ship compatible preparation instead.
