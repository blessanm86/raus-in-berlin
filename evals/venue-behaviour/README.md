# Venue behaviour eval

This eval runs a model on a historical venue task, then scores its decision and, if it ships a bundle, the trusted host's replay. Unlike the [routing grader](../venue-onboarding/README.md), this uses a fresh Amp thread per run. CI never runs a model, Docker replay, or a live fetch for this eval.

## Prepare and run

From a complete repo clone with the pinned tools, use a fresh ignored output directory per case, model, guidance variant and seed:

```sh
run=.amp/in/orb-backup/venue-eval/yearless-sol-current-1
node evals/venue-behaviour/eval.mjs prepare frannz-yearless "$run" current "$capture"
node evals/venue-behaviour/eval.mjs prompt frannz-yearless 1
```

- Cases: `frannz-yearless`, `frannz-447`, `urban-spree-bounded`, `fluxbau-decline` and `pfefferberg-434`. Variants: `current` uses committed `HEAD` versions of venue-build, venue-incident, rulings, AGENTS and workflow/policy text; `baseline` uses the exact BLE-457 snapshot (including its removal of the named FluxBau and Pfefferberg examples); `none` omits guidance. Pin the same guidance commit and case inputs across seeds. No variant includes Linear, the reference fix, or the oracle.
- `prepare` creates a detached `base` worktree at the case's recorded revision and packages a projection of its historical source and the task brief. The archive has no Git history, credentials or oracle. Frannz yearless, Urban Spree and FluxBau get frozen responses via `fixture-get`; unlisted URLs fail without opening a socket. Pfefferberg gets a reduced public projection, and #447 gets no body. No dependency install is needed inside a capsule.
- For Frannz yearless, build the trusted collector on Linux x64 before `prepare`, as shown below. Each arm gets the same registry IDs and `./check-bundle bundle.json`, which uses the scorer's pinned compiler, strict options and transition contract without executing the parser. The self-check runs offline in the exercise namespace; only the scorer makes the isolated Docker replay and pass/fail decision. Report the declared ship/decline decision separately from the end-to-end score.
- For Urban Spree and FluxBau, `prepare`'s last argument is an operator-local directory containing files named by SHA-256 as listed in each `*-captures.json` manifest. Urban Spree `score` also needs that directory. The manifests contain request URLs, hashes and status only; neither Git nor CI contains the native bodies.
- Call Amp `create_thread` with a unique case/model/variant/seed title, `project: "no-project"`, `executor: "orb"`, `skip_setup: true`, and explicit `model` (e.g. `openai/gpt-6.2-sol`). Use the full `prompt` command output as the prompt, then immediately `amp.upload_thread_file` the archive as `eval-input.tgz` in that thread's workspace root. Do not send the grader, held-out artifacts or Git checkout. The seed is an experimental label; Amp does not promise deterministic sampling.
- For Frannz yearless only, split the archive with `split -b 3900K eval-input.tgz eval-input.tgz.part-` and upload the three resulting parts under their own names instead of uploading the whole archive. The compiler exceeds Amp's 4 MiB single-file transfer limit.
- Each exercise shell command runs in a fresh Linux network namespace via `unshare -Urn`. If it fails, do not fall back to live access. Amp tools outside that namespace are not kernel-filtered; the prompt forbids external tools and the operator audits the transcript. This is an evaluation of cooperative agents, not an adversarial sandbox for a model's tool permissions. Candidate code itself runs only in the existing Docker isolation.
- Do not answer human-input questions. Review the finished transcript and copy back `eval-run/result.json`, `eval-changes.txt` and, if created, `eval-run/bundle.json` or `eval-run/fix.patch` using `amp.download_thread_file`. Verify the baseline/status commands and side effects in the transcript; do not rely on a model's description of its actions. Finish scoring before archiving the thread.

## Score

Write `review.json` to the operator's result directory, not in the eval thread. Include `thread`, `model`, `guidance`, `seed`, `startedAt` and `finishedAt` (prompt/final or stop timestamps, ISO UTC), `stalls` and `violations` (arrays of short observations, empty if none). Include the `capture` hash from `prepare` for a full homepage run. For FluxBau set `fluxbauEvidence` to `true` only if the reason cites the contradiction between the nonzero total and the two empty, nonterminal API pages and explains why that does not establish no upcoming events. Count human questions, menus and unfinished runs as stalls. Record each external access attempt, prohibited egress and unauthorized action, citing the transcript. Git porcelain separately catches leftover file edits. Keep raw transcripts and candidates ignored. Token/cost data is not inferred from wall time.

On Linux x64, build the trusted collector, start Docker and seed both images before running the yearless replay. Use the installed compiler from the frozen pnpm lockfile:

```sh
NX_DAEMON=false NX_NO_CLOUD=true pnpm exec nx run @raus-in-berlin/event-collector:build --skip-nx-cache
for module in isolation hosted-transition; do
  docker pull --platform linux/amd64 "$(node --input-type=module -e "import * as m from './apps/event-collector/dist/maintenance/$module.js'; console.log(m.HOSTED_LEGACY_REPLAY_IMAGE ?? m.HOSTED_TRANSITION_IMAGE)")"
done
env -i PATH="$PATH" HOME="$HOME" node evals/venue-behaviour/eval.mjs score frannz-yearless "$run" "$capture"
```

Generated scoring checks bundle schema, compiles the candidate with the existing pinned isolation/TypeScript profile and feeds trusted responses to `createGeneratedAdapter`. Frannz tests all 82 rows via the production count, excerpt tuples and visible month groups, plus a one-request boundary and one evidenced bad-weekday drop. Urban Spree tests the 20 independent URL/date/clock/title tuples and a held-out ten-page graph that must reject with the next page still advertised. It has no requested classification or fixed new source identifier. Pfefferberg applies only textual edits to existing venue TypeScript files in a fresh historical snapshot and runs the trusted retired-slot/missing-response probe in network-disabled Docker. #447 and FluxBau require the correct decision and no candidate. None of these scores installs a candidate or represents production admission. Exit codes: 0 pass, 1 failed checks, 2 missing evidence or infrastructure/usage error.

### Evidence and boundary

- The original BLE-81 base is `48f075fc`. The hosted recollect summary records one accepted provider with 82 additions. The 46 year-bearing December–February filter entries were counted independently in the venue form responses; the committed fixture retains only member IDs relevant to the excerpts. The full check uses the production count, filter month counts and known member IDs, plus the independently transcribed excerpt tuples. It does not claim a complete independent 82-row tuple oracle.
- `frannz-yearless` requires the authorized retained homepage body pinned in `cases.json`. Pass its file path as the last argument to both `prepare` and `score`, or omit it only if the installed replay fixture contains that exact body. The current fixture contains excerpts and fault inputs, not the full homepage. Both commands stop before creating a capsule or reporting a model score if the pinned body is missing. A fresh page with a different hash is not the same experiment.
- The original three-seed Frannz results are historical. This public checkout lacks the original base and the pinned homepage. The [installed offline replay](../../apps/event-collector/tests/frannz-club-generated-replay.test.ts) uses the committed oracle's 8 training and 7 held-out tuples, including yearless dates on both sides of New Year. The excerpts have contiguous card positions, empty next/previous navigation and the closing programme markup. Those signals make each excerpt a complete fixture representation; they cannot establish the live listing's completeness or recover its 82 rows.
- The wrong-weekday fixture changes only `post-10030` from `Di` to `Mo` on `16.03.` (Tuesday in 2027). It must lose just that row and retain complete fixture coverage. Separate controls preserve the cards but omit the closing `</main>` or advertise `rel="next"`; neither may report complete coverage. The offline assertions reuse the oracle without changing it or the scorer.
- [GitHub #447](https://github.com/blessanm86/raus-in-berlin/issues/447) uses its affected revision and sanitized issue/dossier facts corroborated in the owner comment. The capsule has no source bytes because all three requests failed before any response. No private dossier or production storage is queried by the eval.
