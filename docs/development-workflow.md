# Ticket to merged PR

Read this checklist and [Standing authority](#standing-authority) for every implementation. A change that qualifies under [Direct-to-main changes](#direct-to-main-changes) skips this checklist. Open later sections only for their stated situations.

1. **Scope.** Read the Linear ticket, parent decisions and dependencies. Start independent work now; base dependent changes on merged prerequisites. Give implementation outside a coordination ticket its own ticket and PR.
2. **Isolate.** `git fetch origin main`, then `git worktree add -b <ticket-branch> <path> origin/main`. Verify path, branch and base. Preserve unrelated changes and retained evidence. Mark In Progress and record the worktree, branch and base; preserve project, labels and milestone.
3. **Validate and submit.** Use mise and `.agents/setup` for a fresh orb; see [environment setup](getting-started.md) if needed. Run relevant offline checks; isolate deliberate live runs. Keep secrets, raw captures and caches out of Git. Commit with the Linear ID, push the task branch, and use the [PR template](../.github/pull_request_template.md). Put the ID in the title and link the PR from Linear. Blesscorp has no In Review state: keep the issue In Progress until it is ready for Done. Post issue comments with the Linear module's `save_comment`.
4. **Review and finish.** Review the complete exact-head diff and configured checks. Verify [model policy and exact-head replay](event-collector/model-policy.md#exact-head-replay-status) even for non-venue PRs; missing, pending, mismatched or failed checks prohibit merge. Rebase and rerun required checks only if changes from the merge base to `origin/main` touch a PR path (including either side of a rename) or GitHub reports a merge conflict. Otherwise merge the verified green head with `--match-head-commit` once GitHub confirms a clean merge. Fix failures on the same branch. Verify `main` after merging; if individually green PRs break it together, fix forward or revert. Follow [How to finish](../AGENTS.md#how-to-finish); update parent progress where applicable. Remove only verified-merged clean worktrees after preserving ignored evidence.

If a safety check falsely rejects in-scope work, prove the false positive and a real rejection, land a minimal prerequisite, then rebase. Keep the feature unmerged and the check intact.

## CI failure triage

Read the first failing step. Reproduce and fix test, typecheck or deterministic gate failures. For a plausible isolated runner or infrastructure failure, rerun the failed jobs once on the same SHA without changing any gate. Record both attempts; if it recurs, reproduce and diagnose it. Until the current required checks pass, do not merge.

## Registry writer windows

For non-additive registry changes, get a successful, reviewed read-only plan before merging defaults that depend on new stored authority. If the main-only planner requires those defaults first, merge only in an approved paused writer window with a ready, admission-compatible revert. No plan hash means no apply: revert incompatible defaults before resuming writers. If apply stops, verify stored authority first. Record the sanitized `failedCheck`, not exception text or an inferred cause. Follow the [registry runbook](event-collector/storage-retention.md#v2-registry-changes).

## Direct-to-main changes

Commit straight to `main`, with no worktree, PR or Linear ticket, when every changed path is either:

- documentation: a Markdown file under `docs/` or `.agents/skills/`, or a root `*.md` file; or
- web app code under `apps/web/`.

A push to `main` always runs formatting, Gitleaks and trusted venue admission, then [selects validation lanes from the pushed range](ci/performance.md#main-push-selection-and-replay-trigger-isolation--ble-414). Documentation that feeds no lane does not deploy. Production deploys only with a passing Browser lane and a passing Node lane if selected. There is no Vercel preview first, so check visual changes locally before pushing.

- Start from a fresh `origin/main` and push a fast-forward; never force-push `main`. Put the Linear ID in the commit message when a ticket exists.
- Watch the resulting `Main and dispatched web checks` run. If `main` is red, fix forward or revert immediately.
- Use a PR for everything else, including `.github/`, `scripts/`, `packages/`, root config and collector code. Also use one for changes to the rules that grant agent authority, spending or retention: `AGENTS.md`, this file, `docs/event-collector/model-policy.md` and `docs/event-collector/storage-retention.md`. Docs or web changes that belong to a PR change ship in that PR.

## Standing authority

- [Direct-to-main changes](#direct-to-main-changes) authorize direct pushes to `main`.
- Ticket scope authorizes task-branch pushes, PRs, configured checks, automatic Vercel previews, review and validated merges. Lack of server enforcement does not waive gates. Follow applicable merge holds.
- App- or bot-authored PRs must link a Linear ticket (create one if missing), pass the same checks and receive coordinator review. Apps/bots cannot self-merge or change production configuration under this authority.
- Use [venue-build](../.agents/skills/venue-build/SKILL.md) or [venue-incident](../.agents/skills/venue-incident/SKILL.md) and the [OpenRouter policy](event-collector/model-policy.md#standing-openrouter-autonomy). The $5 production classification cap applies only when explicitly enabled; it is not a development budget. Private storage access, production operations, manual deployments, paid CI and unrelated paid evaluations require separate scope. Use [storage retention](event-collector/storage-retention.md) for authorized state work; review migration and garbage collection separately and pause collection only when the approved rollout requires it.

## Formatting and secret scanning

Consult these details for formatting changes or scanner findings. Secret handling in [How to finish](../AGENTS.md#how-to-finish) always applies.

- Run `pnpm format:check` or `pnpm format`. Keep generated output, pins, fixtures and retained evidence excluded. Legacy formatting needs replay qualification; editing the excluded ARM64 compiler manifest or tsconfigs needs separate toolchain qualification. Account for automatic recollects before merging venue-code formatting.
- `Web validation` checks formatting and scans commits introduced by a PR or `main` push with pinned Gitleaks. This is a Git patch scan, not a retroactive audit of all history or decompression of binary captures. The scanner does not use PR-proposed exceptions, inline allow comments, or repository fingerprint ignores. If a false positive is independently verified, review a narrowly scoped `.gitleaks.toml` change first; it takes effect when it is in the scan base. Investigate failures privately with full redaction. Never post findings, bypass the check, or treat removing a credential from the last commit as revocation.

## Proposed `main` ruleset checklist

This checklist does not change GitHub settings. Enabling a ruleset or changing repository visibility requires separate owner approval. Until then, follow the merge gate above.

- [ ] Require a PR; disallow direct pushes and app bypasses. This conflicts with [Direct-to-main changes](#direct-to-main-changes), so decide between them first. Rulesets on this private repository also need GitHub Pro.
- [ ] Require `Web validation`.
- [ ] Require `Vercel deployment`.
- [ ] Require `Venue model boundary` (the `Venue model policy` job).
- [ ] Require `Venue replay / exact head`. Reviewers still verify the current PR, base and workflow attempt; a green commit status alone does not establish those matches.

## Glossary

- **Collector:** Code that reads a venue's official sources and records event facts.
- **Coordinator / worker:** The agent integrating and reviewing changes / the selected Sonnet model exploring sources or writing venue code.
- **Coverage contract:** The required sources, facts, and evidence that discovery is complete.
- **Native request:** The collector's actual request, with its headers, redirects and limits, not a substitute browser or curl request.
- **Replay:** Run the collector against saved inputs and compare results to independent expectations. Held-out inputs are not supplied to the author; previous-good inputs check that a fix preserves accepted behavior.
- **Admission:** The check that the exact code change has matching evidence and the required replay result.
- **Registry:** The collector's configured venue and source definitions. A registry migration updates existing state to match reviewed definitions.
- **Checkpoint:** Recoverable committed collection state, not the public listings.

## Guidance changelog

Historical context only; follow the current rule linked in each entry.

- **9 Nov 2026 — BLE-179:** Replaced archival completeness and mandatory detail crawling with upcoming coverage (see the [venue rulings](../.agents/skills/venue-build/rulings.md)).
- **19 Nov 2026 — BLE-261:** Replaced lifetime production retention with [bounded retention](event-collector/storage-retention.md); curated regressions and financial evidence remain separate.
- **29 Nov 2026 — BLE-332 / BLE-333:** Replaced the absolute author restriction and authorization/install split with [tested coordinator exceptions and same-PR admission](event-collector/model-policy.md).
