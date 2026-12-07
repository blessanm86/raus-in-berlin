# Offline Evalite compatibility spike (BLE-40)

This checks framework/SDK compatibility with deterministic fake HTTP, not classification quality, paid provider availability, prompt acceptance, or parser isolation. It changes no human-reviewed gold, dataset adjudication or quality thresholds. BLE-41 owns that acceptance workflow. There is no paid eval, generation or repair entry point here; no generated parser code is imported/executed.

## Exact versions and genuine integration

Pinned on 24 October 2026: **Evalite 1.0.0-beta.16**, **OpenRouter SDK 1.4.25**, ordinary **Vitest 5.0.5**, Node **24.22.0**, pnpm **12.14.0**. Official npm metadata reports Evalite stable `0.19.0` and beta `1.0.0-beta.16`; the exact beta is intentional for the current v1 manual-trace/custom-scorer/config/export APIs. It is a compatibility pin, not a production-gating approval. Evalite internally installs its own Vitest 4 runner/utils; the genuine installed CLI was exercised successfully against the repository's pinned Vitest 5.0.5. Ordinary tests are not downgraded. `evals/tsconfig.json` separately typechecks all eval TypeScript against installed declarations; production compilation remains unchanged. Optional `ai` and native `better-sqlite3` peers are not installed, and no build-script policy is relaxed.

Primary references checked: [official pinned npm metadata](https://registry.npmjs.org/evalite/1.0.0-beta.16), [v1 CLI](https://v1.evalite.dev/api/cli), [manual reportTrace](https://v1.evalite.dev/api/report-trace), [configuration](https://v1.evalite.dev/api/define-config), and the installed package's declarations/implementation. Moving documentation is not the acceptance artifact. In particular the pinned `reportTrace` implementation throws outside an Evalite task context; do not rely on the docs' no-op claim. Our framework adapter calls it inside the real SDK result observer during the task.

`lib/task.ts` exposes reusable async tasks and scorers independent of Evalite. `spike.eval.ts` is the thin genuine `evalite()` registration with custom scorer metadata and injected `reportTrace`. The actual shared `createOpenRouterAdapter` serializes/validates through the installed SDK. Every HTTP response is supplied by an explicit fake fetcher and every attempt uses the same actual durable reservation/settlement gate for that invocation. No API key/environment discovery is performed by the task: only the literal `dummy-offline-key` exists in the fake adapter. No AI SDK automatic wrapper is used or claimed compatible. Safe manual traces retain attempt/work/prompt/settings hashes, generation IDs, normalized failure, charge/cost and token usage. SDK full metadata, including reasoning usage, is retained in the authoritative **simulated** ledger even when output validation fails.

## Run and exit evidence

After building, from the repository root:

```sh
pnpm eval:offline
node apps/event-collector/evals/run-offline.mjs threshold-fail
node apps/event-collector/evals/run-offline.mjs task-fail
node apps/event-collector/evals/run-offline.mjs scorer-fail
```

The first uses the explicitly uncached Nx `eval-offline` target (depends on build). It launches the genuine installed Evalite CLI, with threshold 100 used only for synthetic compatibility assertions. The remaining three are deliberate failure probes, expected to exit **1**. `pass` exits **0**. Evalite itself returned 0/1/1/1, not a simulated runner's exit. The harness records `engine.exitCode` independently of its conservative final exit, imposes a 30-second process-group deadline, and writes an owned manifest after failure too. It does not use watch/serve/export commands that could trigger extra work. Cache is explicitly false and storage is in-memory. Evalite's run CLI briefly opens a local UI listener as part of its genuine implementation; no browser, cloud exporter, source or remote model request is made.

The wrapper supplies a fresh directory and a minimal explicit child environment, omitting inherited credentials, endpoint overrides and preload hooks. Evalite automatically loads dotenv; `DOTENV_CONFIG_PATH` is redirected to a newly created empty local file so repository/user `.env` is not discovered. The Node parent and workers preload an outbound socket/fetch accident guard. A separate Evalite setup runs inside its real Vitest worker, then the dataset loader **proves** fetch rejection and socket rejection with the known guard message, saving `offline-guard.json`. Function identity is checked **before** probes so a missing/replaced guard never performs a real connection attempt. A separate test confirms this fail-closed behavior. This is an accident guard, not a sandbox for untrusted generated code.

Important observed beta behavior: on a thrown task/scorer, Evalite may print `Threshold 100% (passed)` based on the other successful scores while correctly exiting 1. Failed cases can have no framework output/trace. Our owned task receipt and trace are saved before the intentional throw; scorer audit is saved before its intentional throw. Every planned case stays in the owned denominator, including failed/missing task/scorer outcomes with score zero. Do not use the UI's surviving-score average as a failure-inclusive acceptance metric.

## Reproducible owned export

Each invocation writes under ignored `.local/event-collector/evalite/offline/run-*` (or a fresh child under an explicitly supplied output root):

- `manifest.json`: strict version-1 project-owned provenance, every planned outcome/attempt and exact simulated accounting state;
- `evalite.json`: genuine beta framework JSON export, supplementary/volatile format;
- `outcomes/*.task.json`, `*.scorer.json`, `offline-guard.json`: retained safe intermediate evidence;
- `simulated-ledger/`: real durable gate's reservation/settlement history for **fake charges only**;
- `empty.env`: intentionally empty dotenv target.

The manifest records fixture SHA-256/bytes, compatibility split/case IDs/seed, implementation/config/lockfile hashes, taxonomy/rules/input/prompt/task/scorer/model/settings versions, SDK/Evalite/Vitest/Node/pnpm versions, task/outcome/scorer/attempt/reservation/generation IDs, usage, normalized errors, manual traces and unknown holds. Strict validation checks all planned cases remain in the denominator, settings hashes, ledger/receipt references, charge/settlement coherence and computed exposure. Framework export hash/bytes link the secondary artifact without depending on Evalite UI/database identity for authority. Missing framework/intermediate output cannot turn a failed run into success.

The four-case fixture is explicitly synthetic `compatibility`, neither development gold nor held-out evaluation: valid output, invalid JSON, invalid schema tag, and invalid JSON with unknown cost. The seed is recorded provenance; these fixed cases use no random sampling. Three simulated known $0.01 charges and one simulated unknown $0.10 reservation yield **$0.13 simulated exposure**; unknown cost remains null/held, never estimated by Evalite or silently zeroed. The pricing policy is labelled OFFLINE SIMULATION and is **not** a market price or authorization for real Sonnet calls. The independent ledger is the accounting authority.

Inputs/settings/code hashes and semantic outcomes are reproducible. Run/reservation UUIDs and measured monotonic trace times intentionally vary between invocations; exports are not promised byte-identical. Reports/ledgers/UI caches remain ignored, never bulky Git fixtures. Ordinary Vitest tests run all four genuine CLI modes with fake HTTP and verify the worker guard, manual trace/scorer metadata, failed receipts/denominators and strict manifest tamper rejection. No paid/live acceptance result is implied.

Final BLE-40 review artifacts are preserved in the **primary checkout** ignored `.local/event-collector/evalite/ble-40-compatibility/`, with `evidence-index.json` identifying the four mode manifests and their SHA-256 values. The Nx pass output was copied there with exclusive creation and every copied file hash verified; the three deliberate-failure modes wrote directly into fresh shared directories. Framework export hashes/byte counts, worker guard proof and implementation hashes were checked for all four manifests. Worktree cleanup must not remove this shared evidence.

## Whole-venue bridge qualification

BLE-265's explicit `acceptance/venue-worker-bridge.mjs` uses synthetic SDK/source replies with the actual pinned OS runtime. It is framework qualification, not a model effectiveness eval. BLE-267's new routing/quality/accounting baseline remains separate; old skill/student scores do not apply to the new bridge. No paid evaluation is authorized by this documentation or by an offline passing test.
