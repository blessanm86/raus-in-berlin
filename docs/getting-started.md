# Development setup

This repository uses **mise** for its Node and pnpm versions, **pnpm workspaces** for local packages and dependencies, and **Nx** to orchestrate project commands.

## Install the pinned toolchain

Amp orbs and local Macs (with Orca or plain Git) are both supported for development. Pick either path; both use the same tool versions and build, typecheck, and test commands.

### Local Mac (Orca or plain Git)

Install mise using an [official installation method](https://mise.jdx.dev/getting-started.html). Mise itself is a prerequisite; do not install Nx or TypeScript globally. Review `mise.toml`, then from the repository or your ticket worktree run:

```sh
mise trust
mise install
mise exec -- node --version
mise exec -- pnpm --version
mise exec -- pnpm install --frozen-lockfile
```

### Amp orbs

Amp runs `.agents/setup` on fresh project orbs unless it restores an exact setup snapshot. The hook installs pinned mise and workspace dependencies, configures the orb's Docker engine to use `overlay2`, and pre-pulls the pinned Linux amd64 collector replay and sandbox images. `.agents/resume` starts Docker and restores mise activation for new Bash login shells. Neither hook authenticates or loads secrets.

In an existing orb or a new ticket worktree, review `mise.toml` and run `./.agents/setup` from that checkout. Use a fresh login shell for plain `node` and `pnpm` commands, or use `mise exec --` in a shell that already has mise on PATH.

For a local venue admission check, run `node scripts/model-policy/check.mjs HEAD`. It compares the committed tree to the local `origin/main` tracking ref; fetch `main` first if that ref may be stale. Use `--revision <ref> --base <ref>` to select both inputs explicitly.

### Shared tooling and browser tests

Expected versions: Node **26.13.1** (LTS) and pnpm **12.23.0** (stable). `mise.toml` and `package.json` pin both tools; pnpm enforces them through `engineStrict`. Use `pnpm install --frozen-lockfile` rather than updating `pnpm-lock.yaml` during routine setup. Installation may need network access; build/typecheck do not make venue or model API requests.

The project-local `activate_aggressive` setting keeps mise tools ahead of competing Node installations in child-process PATH without changing global mise settings. Shell activation is optional: `mise exec --` also works in Orca, ordinary terminals, or CI when mise is on PATH.

Before running browser tests in either environment, install the pinned Chromium:

```sh
mise exec -- pnpm --filter @raus-in-berlin/web install-test-browser
```

Ordinary browser test runs use the installed browser without downloading it or contacting venues. The web test target reserves its Nx machine slot so its browser workers do not compete with collector subprocess tests.

## Infisical for local venue repair

The repair launcher maps the shared `OPENROUTER_VENUE_REPAIR_API_KEY` from **Raus In Berlin — Dev**, `dev`, `/`, to `OPENROUTER_API_KEY` inside the repair process. The separate **Raus In Berlin — Prod** project holds production credentials; the orb identity must not have access to it.

On an operator Mac, install the [Infisical CLI](https://infisical.com/docs/cli/usage) and sign into the US region with the existing named profile. The launcher specifies the Dev project ID, so no checkout needs a project link.

```sh
brew install infisical/get-cli/infisical
infisical login --save-as raus-in-berlin
```

For an interactive operator session only, `INFISICAL_PROFILE`, `INFISICAL_PROJECT_ID`, `INFISICAL_ENV`, `INFISICAL_SECRET_PATH`, and `INFISICAL_SECRET_NAME` can override those defaults. Unset any old repair-specific overrides for the Dev cutover.

In an Amp orb, set `INFISICAL_CLIENT_ID` as an Amp project environment variable and `INFISICAL_CLIENT_SECRET` as an Amp project secret for the Dev-only Universal Auth identity. The launcher exchanges them for a short-lived access token, or accepts an already-issued `INFISICAL_TOKEN`. This path needs no Infisical CLI and always targets the single Dev secret regardless of the interactive overrides. It does not pass Infisical credentials to the worker.

Check access from the repository root (`mise exec --` is optional in an activated shell). This looks up only the named key, prints no value, and makes no OpenRouter request. Passing this check does not qualify the orb to run paid repair isolation.

```sh
mise exec -- node apps/event-collector/acceptance/legacy-worker-infisical.mjs --check
```

Use the [legacy repair runbook](event-collector/venue-worker.md#single-attempt-operator-dispatch) to prepare and run a bounded repair under the standing OpenRouter policy. Keep keys in Infisical and out of chat, logs, terminal arguments and repository files.

For now, run sandboxed compile/replay of unreviewed generated collector code and paid repair on a Mac with the qualified Docker runtime. The ordinary orb is not that sandbox. BLE-345 tracks a manual, credential-free hosted compile/replay check before the automated repair loop; neither is available yet.

Builds, offline tests, scheduled collection and Vercel deployment do not need an OpenRouter key. Use `pnpm incident:brief` and the venue-incident skill to investigate breakage; Actions does not dispatch repair.

## Infisical for GitHub Actions

Update GitHub Actions values in **Raus In Berlin — CI Prod**, environment `prod`. The main Vercel release, production watch, collector and rollback, Dash0 assets, and reviewed storage operators read from there. Amp orbs and Mac development still use the existing Dev setup above; the CI identity cannot read the Dev or shared Prod projects.

The [CI reader](../.github/actions/read-infisical/action.yml) uses GitHub OIDC: the runner exchanges a short-lived GitHub identity token for read-only access, with no stored Infisical client secret or fallback to GitHub values. Required credentials fail the job when unavailable. An absent, invalid, or unreadable retention switch is off; only lowercase `true` enables it. Telemetry uses both ingest values or neither, not a separate switch.

Name CI values `PROVIDER_PURPOSE_KIND` (for example, `VERCEL_DEPLOY_TOKEN`) or `COMPONENT_PURPOSE_ENABLED` for on/off controls. Include the store or capability when it distinguishes two credentials from the same provider. These are the stored names; when a tool expects another name, map it on the consuming step rather than storing a second copy. For example, the Blob SDK still receives `BLOB_READ_WRITE_TOKEN`.

| CI Prod folder | Store this key | Previous GitHub key or default |
| --- | --- | --- |
| `/ci/storage` | `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` | Required for private EU R2; no fallback |
| `/ci/blob` | `VERCEL_BLOB_CHECKPOINTS_READ_WRITE_TOKEN` | Temporary rollback and migration source only |
| `/ci/vercel` | `VERCEL_DEPLOY_TOKEN` | `VERCEL_TOKEN` |
| `/ci/dash0` | `DASH0_DATASET` | `DASH0_DATASET` |
| `/ci/dash0/assets` | `DASH0_MANAGEMENT_API_TOKEN` | `DASH0_API_TOKEN` |
| `/ci/dash0/assets` | `DASH0_MANAGEMENT_API_URL` | `DASH0_API_URL` |
| `/ci/dash0/assets` | `DASH0_NOTIFICATION_EMAIL` | `DASH0_OWNER_EMAIL` |
| `/ci/dash0/telemetry` | `DASH0_OTLP_INGEST_TOKEN` | `DASH0_AUTH_TOKEN`, if telemetry is enabled |
| `/ci/dash0/telemetry` | `DASH0_OTLP_ENDPOINT` | `DASH0_OTLP_ENDPOINT`, if telemetry is enabled |
| `/ci/flags` | `COLLECTOR_STORAGE_RETENTION_ENABLED` | `STORAGE_RETENTION_ACTIVE` |

Do not recreate `PUBLICATION_MODE` or `DASH0_TELEMETRY_ENABLED`. Keep the Dash0 management and ingest credentials separate.

### CI identity and retirement checklist

1. Create the folders above in CI Prod and enter the values there, not in GitHub, Amp chat, or source control. Omit retired repair keys and flags.
2. Give the GitHub machine identity read-only Viewer access to CI Prod only. Use OIDC only, with GitHub's token issuer, the repository audience configured in the reader, and the immutable repository and `refs/heads/main` claims. Restrict `workflow_ref` to `web-main.yml`, `collector.yml`, `dash0-assets.yml`, and `storage-maintenance.yml` on `main`.
3. Verify each consumer on `main` before removing its GitHub copy. Keep the old Blob token until the last Blob consumer is verified. Use the next automatic or separately authorized run rather than dispatching extra production operations.

PR jobs cannot use the production identity or deploy to Vercel. Browser validation still publishes its credential-free static preview artifact.

## Build, typecheck and offline tests

```sh
mise exec -- pnpm run build
mise exec -- pnpm run typecheck
mise exec -- pnpm test
```

Nx discovers `@raus-in-berlin/events` and `@raus-in-berlin/event-collector` from pnpm workspaces. The collector declares its dependency on the shared package, so Nx builds dependencies first. Typechecking may build dependency declarations, but does not emit the project being checked. TypeScript project references support a solution build, and each package emits ESM JavaScript and declarations into its own ignored `dist/` directory.

No global `nx`/`tsc`, duplicate mise task graph, web app or hosted service is required. These packages are scaffolds: event contracts, the collector CLI and actual collection are later work. Vitest runs only each package's `tests/**/*.test.ts`; it does not discover archived benchmarks or `evals/`. Shared setup rejects fetch and native TCP connections, including HTTP(S), before requests are sent. Supply deterministic transport fakes for unit tests. This catches accidental calls in the test worker; it is not generated-code isolation and does not constrain child processes, UDP or native addons. Paid evals and parser execution require their separate workflows. Tests and their config are included in typecheck.

## Task cache policy

Nx caches `build`, `typecheck` and offline `test` locally. Build outputs include the entire package `dist/` (including TypeScript incremental metadata); typecheck/test have no output artifacts. Dependencies build first so package exports/declarations resolve even in a clean worktree. Tests fail if no files are found.

`default` inputs include every project file, including fixtures, schemas and config, plus dependency project inputs. Shared inputs cover root compiler/test/task configuration, package metadata, the lockfile, mise pins, shared `tests/`, `fixtures/`, `schemas/`, `config/` and the selected research taxonomy. Installed Node/pnpm versions and `NODE_OPTIONS`, `TZ`, `LANG`, `LC_ALL`, `CI` also affect hashes. Generated `dist/` and installed `node_modules/` are excluded. Add any new external input or behavior-changing environment variable before enabling caching for a target that reads it; never hash credentials into task inputs. Avoid wall-clock-dependent offline assertions: inject a reference clock.

`collect`, `health`, `eval`, `eval:paid`, `generate`, `repair` and `snapshot` have `cache: false` defaults. They are policy declarations for later tickets, not implemented commands. Snapshot stays uncached while using a live clock; caching it later requires master JSON plus an explicit reference date/clock. Any differently named live/model target must also disable caching. Neither default tests nor builds depend on these targets. No Nx Cloud is configured.

Inspect resolved policy with `mise exec -- pnpm exec nx show project @raus-in-berlin/event-collector --json`. To bypass local cache for verification, append `--skip-nx-cache` to a root script. For a clean dependency install use `mise exec -- pnpm install --frozen-lockfile` (add `--offline` when dependencies are already in the pnpm store).

## Frontend and Storybook

`apps/web` is the static Astro/React/Tailwind frontend and its colocated Storybook, discovered by Nx as `@raus-in-berlin/web`. Use `pnpm dev` for the mock-data site on port 4321 and `pnpm storybook` for component development on port 6006. `pnpm build-storybook` writes the separate Storybook output. See the [frontend guide](../apps/web/README.md) for structure, static-output validation and the real-data/filter handoff.

The app pins TypeScript 6.0.3 locally because the Astro checker currently supports TypeScript 5/6. Backend packages retain root TypeScript 7.0.2. Generated `.astro/`, `dist/` and `storybook-static/` files are ignored and excluded from Nx source inputs. The frontend build never runs collection or deploys the site.

## Updating tools

Update the exact workspace pins in `mise.toml`, `package.json`, and any explicit pins in GitHub workflows and `vercel.json` together in a reviewed PR. Reinstall with mise, update the lockfile's package-manager entry when pnpm changes, and rerun frozen install, build, typecheck and offline tests in a fresh checkout. Keep versions exact; do not use floating runtime aliases in committed config. Separately qualified collector Docker images do not follow the workspace runtime pin.

## Review workflow

Use one ticket/worktree/branch/PR as described in [development workflow](development-workflow.md); docs and web app changes go straight to `main`. Never put API keys or local runtime data in tracked config. `mise.local.toml` and `.local/` are ignored; this setup does not load benchmark credentials or change global environment configuration.

Nx **23.3.0** pins Undici 7.29.0, which dependency audits flag. A narrowly scoped pnpm override selects the patched **7.29.1** for Nx. Remove the override when an upstream Nx release includes the fix; recheck build/typecheck and the dependency audit when updating.
