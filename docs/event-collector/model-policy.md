# Venue model routing and admission

**Creation is ordinary code work.** An Amp thread (Sol 6.2) audits the official sources and authors the restricted `row-facts-v2` bundle directly. Use the compiler-owned transition declarations; the host owns identity, provenance, timing and coverage. Creation has no OpenRouter call, claim, reservation or journal. Scheduled collection runs accepted adapters without inference.

**Incident repair is ordinary code work.** Start with `pnpm incident:brief` and the venue-incident skill. Triage the recorded failure, replay against the exact collector, and submit any warranted fix through the ordinary PR route below. Hosted Sonnet repair and reconciliation are retired. Retained budget/provenance rules do not reinstate an automated paid route. Never relabel worker output as agent-authored.

## One-PR admission — BLE-333

Commit the exact implementation and its appended evidence in [`scripts/model-policy/venues/<slug>.json`](../../scripts/model-policy/venues/) together. Each file holds `{ "schemaVersion": 2, "transitions": [...] }`. Keep one multi-venue attestation intact in the alphabetically first covered slug's file. `Venue model policy` reads bounded Git objects at the exact head with trusted base code; it does not check out or run PR code. Accepted history is immutable. An install or legacy change cannot edit its own CI gates. Do not move venue-specific code into shared paths to evade admission.

The generated catalog allows up to 1,024 rows total across all venue shards, including active and retained inactive versions. Shard count and blob-size limits still apply. Keep retained rows in order so successors and rollback reviews can resolve their predecessor hashes.

For a **new generated collector**:

1. Freeze independent training, disjoint held-out, changed-layout and previous-good expectations. Run `pnpm venue:accept <slug>` for strict compile and full saved replay in the qualified sandbox. Retain the bound evidence for review; never execute the transition directly on the host.
2. Review the staged install, active catalog row, admission entry and their bound evidence (`review.json` and `replay-evidence.json`). Copy the paths listed in `install.files` from `install.directory` into the checkout. The build generates the shared catalog and index; do not commit either. A new provider has no predecessor or worker report.
3. Add `tests/<slug>-generated-replay.test.ts`, exercising the installed version against commit-safe fixtures and independently expected results. In secret-free CI the pinned compiler checks the exact installed transition in the qualified sandbox and the named suite must actually pass. The PR reviewer inspects the suite, fixtures and report; a trivial passing assertion is not evidence.

New packages require active same-PR admission. Hosted collection [adopts a purely additive venue after merge](storage-retention.md#v2-registry-changes), without manual migration. Follow [venue-build acceptance](../../.agents/skills/venue-build/SKILL.md#accept-and-ship). To disable an installation, set `active: false` in its venue catalog without changing package bytes or provenance; non-additive registry changes still need reviewed migration. Reactivation requires a new reviewed install. Admission does not authorize manual writes or publication.

### Agent-authored generated replacements — BLE-428

For a successor, use `freezeVenueReplaySuite`, `replayVenueBundle` and `installationFiles` in the manual install process, then require exact-head compile/replay. Use `origin: agent` with `slug`, `version`, `bundleHash`, `promotionHash` and `replayEvidenceHash` bound to the exact reviewed bundle, replay and rollout. Keep the provider ID and slug, name the predecessor with `packages[0].replacesPromotionHash`, and retain its immutable package and disabled catalog row. Append the new row without reordering catalog history or changing its `order` field. Declare `replayFixture` on the transition as a changed collector-relative file under `tests/fixtures/<slug>/` and exercise it in the installed replay. The PR may change only the new package, its venue catalog and policy files, and that venue's replay test and fixtures. It cannot change the compiler, runtime, CI gates or other venues. No worker receipt is needed for agent-authored code; repair-worker output still uses `origin: model-output` and its settled receipt.

### Shared helpers and registry drift

Changes to collector parsing helpers, event civil time or the staged HTML package pin select every installed generated replay, including disabled installs, except the never-qualified inactive `monarch-programme-v1` seed. Keep replay expectations unchanged. Receipts bind the staged helper bytes. Immutable wrappers verify the original runtime core, and live adapters report the helper-derived effective source version. Older receipts remain readable but do not qualify new installs. Source version keys health and field baselines; count floors follow source identity. Effective registry drift still needs the reviewed registry migration. Native replay must use the exact version from the recorded run.

### Hosted generated toolchain — BLE-398

Keep exact Node pins in `package.json`, `mise.toml` and the [hosted tuple](../../apps/event-collector/src/maintenance/hosted-transition-pins.json) aligned; even a patch bump needs both tuple pins and a new immutable isolate image. Keep the trusted replay workflow unchanged. A toolchain change requires an immutable, reviewed replacement for every previously active package (same provider and slug, fresh replay evidence, `replacesPromotionHash`, prior row disabled and retained). A tuple change also needs a new runtime core verified against the actual installed wrapper and image in CI.

For a forward Node 26 upgrade to 26.15.1 or later, use one `node-requalification` entry with the same member and comparison proofs as the engine group below. Only the exact Node pins, official image digest, Vercel build pin and immutable replacements may change. Keep every parser, fixture, registry identity and CI gate unchanged. Replay the accepted and proposed trees under their respective pinned runtimes before approval. Never use this path for other toolchain changes.

Upgrade auxiliary admission, reporting and publication jobs separately. Changing only their existing literal Node pins to a patched release does not change the installed collector runtime. Collection and installed replay must both use the package pin.

To prepare the batch, start a fresh Linux x64 worktree at accepted `main` with Docker and no production credentials. Update only `package.json`, `mise.toml`, `vercel.json` (both build commands) and the hosted tuple above. Verify the official Linux AMD64 image digest. Activate the target Node and pinned pnpm, install frozen dependencies and run `bash scripts/model-policy/requalify-node.sh` from the root.

The command builds both trees, downloads and checksum-checks the old Node if needed, runs installed replays against recorded inputs, and checks the effective registries under their own Node versions. Only matching results produce a group proof. Review the diff and run trusted-base admission on the commit. If interrupted, retain the failed worktree for diagnosis and retry from a clean one. CI independently compiles and replays each successor. Never deploy from this command.

### Generated engine drift — BLE-337

Engine, row projection, coverage-gate and critical-field source edits follow the same installed replay and replacement rule even if compiled pins are unchanged. An otherwise valid stale engine/core receipt quarantines only that provider without loading its wrapper; last accepted facts remain. Integrity errors abort before checkpoint or publication writes, and uncontained isolation failure is fatal.

For agent requalification with unchanged toolchain and shared helpers:

1. Check trusted-base admission first. If it misclassifies the change, [land the minimal prerequisite separately](../development-workflow.md#ticket-to-merged-pr) before rebasing the feature. A declaration edit may repin only `TRANSITION_CONTRACT_SHA256`; real compiler changes follow the toolchain path.
2. Give every previously active install an immutable successor with fresh replay evidence. Preserve parser, source contract and registry (`registryVersion`); disable and retain the predecessor, naming its promotion hash in `replacesPromotionHash`. Keep installed replay tests, fixtures and expectations unchanged.
3. Run incumbent and successor installed replays on identical recorded inputs. Compare complete canonical outputs byte-for-byte, record the matching hash, and require exact-head replay. #446 records the comparator evidence.

Use one `origin: agent`, `kind: engine-requalification` entry for a whole-engine requalification. Put it in the alphabetically first member's policy shard. Include every active install exactly once, with the usual successor proofs and two additional digests per package:

- `replayInputsHash`: SHA-256 of the canonical `[path, Git blob ID]` pairs for the incumbent replay test followed by its `tests/fixtures/<slug>/` paths in lexical order. Inlined fixtures are covered by the test's blob ID.
- `outputHash`: the digest from `replayMemberHash` in [`engine-comparison.mjs`](../../scripts/model-policy/engine-comparison.mjs), over the complete canonical graph and provider outputs. `comparisonHash` is the SHA-256 of the canonical packages array sorted by slug, including all member proofs.

Trusted admission checks membership, unchanged per-venue replay inputs, and immutable parser, source and registry contracts. It allows only the engine/runtime, its focused bridge test, and the immutable successors and their metadata. The existing secret-free required replay step independently records both revisions with the accepted-base capture config. It refuses missing or different outcomes, mismatched recorded digests, or an effective registry change. History allows 512 entries per shard and 1,024 across all shards within 768 KiB total. The ordinary one-package agent entry stays unchanged. Do not use an engine group for a toolchain change, new venue, or parser replacement.

### Exact-head replay status

Before merging any PR into `main`, require `Venue model policy`, **`Venue replay / exact head`** and all other applicable checks. Verify the status is successful on the current head, names the PR and validated base, and links to the latest successful native `Web checks and deployment` run and attempt. If main advanced since validation, use the [changed-path and clean-merge rule](../development-workflow.md#ticket-to-merged-pr); the validated base must still be an ancestor of main. When replay is required, the status must say `Required venue replay passed`. The trusted reporter checks exact workflow and job metadata, not candidate artifacts. Review what the tests actually exercise; green does not prove independence or source acceptance.

The reporter runs on completion, including rerun completions. An older success cannot cover a newer in-progress attempt. When the exact head and base use the same workflow and the reporter runs from that base, it can read the trusted admission result from that attempt's replay-mode step. Runs without that proof still need an independent comparison. Both required checks stay present on unrelated PRs: admission filters the exact trees, and the reporter publishes `No venue replay required`. A GitHub trigger path filter cannot establish the same exact-base comparison.

#### Recover missing or stale checks

Wait for the latest native PR run and its reporter. If the run passed with the current base but the replay status is still missing, use `gh workflow run collector-model-policy.yml --ref main -f pr_number=PR_NUMBER -f head_sha=FULL_HEAD_SHA`. Recovery requires the native run's explicit association with the PR, current head and `main` base, unchanged workflow and passing trusted admission step. It cannot run web CI, collection or publication, or create a missing native `Venue model policy` check. For a missing native check, trigger a fresh supported PR event. If the paths overlap or GitHub reports a conflict, rebase and rerun the checks; otherwise a matching successful status on the validated base remains usable. Keep the PR unmerged while any required proof is absent or invalid.

## Legacy replacement admission — BLE-288

- **Agent-authored behavior change:** append `origin: agent`, one `providerDirectories` entry, exact `replacements` (`path` and SHA-256 `sourceHash` for each existing regular venue TypeScript file), `replayTest` (`tests/<provider>-adapter.test.ts` or `tests/<provider>-acceptance.test.ts`) and `replayFixture` (a changed file in that provider's `tests/fixtures/` subdirectory). Paths to tests and fixtures are collector-relative. The named offline suite must exercise the changed provider and prove the fixture fails without the fix. The focused replay and full collector suite must pass on the same exact head. No worker receipt or failed worker attempts are required.
- **Worker output:** retain the original worker receipt, reviewed artifact, compiler closure and isolated native replay. Append `origin: model-output`, provider directory, exact replacements, `baselineHash`, `artifactHash`, `replayEvidenceHash`, `reviewHash` and settled `attemptReceiptHash`. Only replay of the authenticated, exact worker output can be proposed. No receipt-free fallback for worker output.
- **Behavior-preserving maintenance:** `origin: coordinator`, `change: behavior-preserving`, `providerDirectories`, `replayEvidenceHash` and `reviewHash`. Rerun existing tests and replays unchanged. Do not change affected or shared test, fixture or expectation bytes in the same PR.

For an agent legacy fix, run `pnpm policy:entry <venue-dir>` after editing the venue and its replay fixture (for example, `pnpm policy:entry pfefferberg-theater`). It computes SHA-256 hashes from the working tree, including unstaged edits, and uses changes since the merge base with `origin/main`. It prefers a changed named replay test and takes the first matching changed fixture in path order. It updates only that venue's pending agent entry and fails without a changed fixture. Review the selected test and fixture before committing: the test must exercise the fixture, and the command does not run it.

A behavior-changing `definition.ts` replacement still requires the reviewed `registryChange` (`beforeRegistrySha256`, `afterRegistrySha256`, `deltaSha256`) and separate [registry rollout](storage-retention.md#v2-registry-changes). Use the qualified sandbox for unreviewed generated or worker artifacts. Agent-authored legacy tests run offline in ordinary CI.

### Legacy collector retirement

On the first generated install for a legacy provider, append one normal generated installation entry with `retiresLegacy: "<slug>"` and `legacyParityHash` (the SHA-256 of the exact fixture bytes). Use the same slug and the provider ID recorded in the trusted legacy definition. Delete the entire `src/venues/<slug>/` directory and remove only its definition and adapter imports and entries from the milestone registry and adapter lists. The rest of the PR is limited to the new package, its catalog and policy metadata, its installed replay, the one parity fixture and the [registry predecessor record](storage-retention.md#v2-registry-changes) for that slug and promotion hash. Prepare changes to other callers separately. Existing generated registrations, predecessors, admission history, runtime and CI gates stay unchanged.

Add `tests/fixtures/<slug>/legacy-parity.json` as a nonempty array of cases. Each case includes `input` with saved `responses` and an `expectedLegacyOutputSha256` captured from the incumbent on those exact inputs. Record the incumbent commit, input scope and reference time, and the canonical output projection in the PR evidence. Include occurrence keys and normalized facts in the comparison. The same PR's `tests/<slug>-generated-replay.test.ts` must run the installed generated adapter against those inputs and compare its canonical output to the legacy hashes. The reviewer verifies how the legacy expectations were captured and that the replay exercises them. Trusted admission reads Git objects; it verifies the fixture and selects the installed replay without executing candidate code. Merge only after **Required venue replay passed** on the exact head and the separate registry rollout requirements are met.

## Standing OpenRouter autonomy

Only supported, evidenced parser/layout incidents qualify for paid venue repair. Keep production classification, paid evaluations, private storage, manual deployments and publication under their separate authorizations. Before any paid repair, pin the scope, pricing, bounded evidence, model route and deadline. Keep secrets, private captures and independent expected results out of prompts. Pass only reviewed, bounded failing evidence and safe compiler or training diagnostics; stop rather than disclose blind controls. Candidate code runs only in the qualified sandbox.

### Bounded repair spend and paid iteration — BLE-396

The repair journal caps repair at **$5 aggregate per incident** by default and **$40 per UTC month** across incidents, with the repair key limit as a backstop. Reserve the maximum before every wire call. A confirmed preflight stop without a call consumes no attempt. A complete HTTP rejection without a generation ID or content settles at $0 but counts as a dispatched attempt. Unresolved charges debit their reservation; subsequent attempts may proceed within the remaining caps. Reconcile generation IDs automatically for up to 24 hours; unresolved holds remain debited. Reconciliation cannot authorize a dispatch or qualify a candidate for installation.

Retry the same approved retained evidence without a new natural collection, up to **five attempts per incident**. Supply the prior safe diagnostics and stop after three identical consecutive failures. Preserve the journal across restarts and approvals. Stop on an overrun, unsafe input or failed isolation or provenance check. A retry never relaxes compile, full independent replay, route or receipt checks. Historical paid creation and one-use repair operators are not dispatch authority under this policy.

Report Amp use separately from OpenRouter calls and spend; say unmeasured when unavailable. Offline checks are not evidence of live repair quality.

## Offline validation

```sh
node --test scripts/model-policy/{check,admission}.test.mjs
node scripts/model-policy/check.mjs --revision EXACT_HEAD_SHA --base EXACT_ACCEPTED_BASE_SHA
```
