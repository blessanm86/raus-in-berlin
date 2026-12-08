# Web hosting — BLE-169

Raus in Berlin uses one static Vercel project, `raus-in-berlin`, in the owner's
`blessan-babu-mathews-projects` team on the existing Hobby plan. The owner approved
public mock production hosting on 11 November 2026. No paid add-ons are required.
Custom domain/DNS/TLS work remains BLE-174; do not attach a domain in this ticket.

## Build contract

- Git repository: `blessanm86/raus-in-berlin`; production branch: `main`.
- Project root: repository root (not `apps/web`), retaining workspace/shared packages.
- Framework preset: Other. For source builds, both install and build explicitly use
  the exact workspace Node and pnpm pins via npm exec; strict engines remain enforced.
  Check versions in build logs. Public output is static with no Node server runtime.
  Production also packages one [private schedule function](event-collector/scheduled-collection.md), not a web route.
- `vercel.json` performs a frozen-lockfile install,
  then runs `build:web`: only the web Nx build and its required dependencies.
- Publish only `apps/web/dist-hosted`. The staging script permits the adopted
  homepage, compiled `_astro` assets, favicon, social card, robots/sitemap and 404. Archived experiment HTML stays
  in local `dist` for regression checks, outside the hosted artifact. Storybook,
  master/history, captures, reports and credentials are never public build outputs.
- BLE-175 supersedes the initial blanket noindex policy: only the real homepage
  in an explicit `WEB_DEPLOY_TARGET=production` build is indexable. Preview/local
  HTML and all archived experiments retain noindex; generated hosting routes add
  HTTP noindex to every non-apex hostname and all 404 responses. See [SEO policy](web-seo.md).
- No collector/model task, credential, telemetry export or runtime function is needed to build the public site.

## GitHub Actions deployments — BLE-187

The owner uses the same GitHub identity with separate work/personal Vercel
accounts. Native Git deployments require a login connection that can belong to
only one Vercel account at a time. This project therefore deploys through the
supported Vercel CLI/Build Output API path, authenticated by a dedicated token.
The owner's work account connection is unchanged. The existing Hobby project,
domains, TLS and preview protection remain; no new paid service is configured.

`.github/workflows/web-deploy.yml` runs on PRs and provides the shared jobs called
by `web-main.yml` on main pushes and dispatches. Validation checks out the exact source SHA with persisted Git
credentials disabled, installs the [exact workspace toolchain](getting-started.md) with a frozen
lockfile, and runs the web typecheck/build/unit/Storybook browser gates. The build
reads only the existing public snapshot; it never invokes collection or models.

The packaging script copies only validated `dist-hosted` static files into Vercel
Build Output API v3, generating environment/host-aware robots headers and a real branded 404 fallback. It rejects
unexpected roots, symlinks, source maps and private/JSON assets; only the specifically allowlisted crawl metadata and social card are added. `release.json`
binds the source SHA, deployment target and file hashes, including the allowlisted
private schedule function on production only. The upload job verifies its target matches the workflow target. The generated upload artifact has three-day
retention. Build work runs without the deployment token.

`Vercel deployment` receives that same-run artifact on a fresh runner, with **no
source checkout**, verifies source identity/static checksums, then uses pinned
Vercel CLI 65.14.0 to upload prebuilt output to the existing project. The
project-scoped `VERCEL_TOKEN` repository secret is available only to the upload
step, after the CLI is installed. The job writes the existing org/project IDs
into a generated `.vercel/project.json` rather than calling CLI link/pull or
passing global scope/project selectors. Those selectors trigger unrelated user
lookups that project-scoped tokens cannot perform; see the [upstream issue](https://github.com/vercel/vercel/issues/17506).
Only same-repository PRs receive authenticated
previews; forks run validation without deployment credentials. No
`pull_request_target` workflow is used. Workflow permissions default to contents
read; deployment adds artifact read, with no repository write permission.

PR previews and successful manual branch deployments are linked in the Vercel
deployment job's **Summary**. Main deploys production and updates the existing
apex domain; www routing remains on the existing domain configuration. Workflow
concurrency cancels superseded PR runs, serializes main, and checks current main
SHA again before production upload to avoid deploying an outdated revision.

Disable/disconnect only this project's former native Git deployment link after
verifying the new Actions preview. Do not uninstall the GitHub App globally or
change work-account login connections. The replacement review checks are
**Web validation** and **Vercel deployment**; retired native Vercel contexts must
not remain required. At migration the private GitHub Free repository cannot
configure branch protection (403 plan restriction), so the documented PR review
and merge gate remains operationally enforced. Never bypass configured checks.

Snapshot-only updates trigger this same workflow. Collection/classification,
refresh cadence and publication remain explicitly separate under BLE-171.

### Credential setup and rotation

Use a dedicated Vercel token restricted to project
`prj_RUc9jM8Caag5eAsImZaUql1gYRkx` in team
`team_MgbURZDHQKWDIw8iNcIIKxRN`, stored only as this GitHub repository's
`VERCEL_TOKEN` Actions secret. Initial token expiry is recorded in the ticket's
sanitized operator evidence. Before expiry or after suspected exposure, create a
replacement restricted to this same project, update the repository secret through
secure stdin, verify a PR preview, then revoke the old token. Never paste tokens
into chat, PRs, workflow source, shell tracing or build artifacts. Missing/expired
auth fails deployment while preserving the prior production site.

### Retries, validation and rollback

Retry a failed job from GitHub Actions after resolving its cause. Once the
workflow is merged, manual dispatch on the selected branch rebuilds and deploys
that branch: main means production; another branch means preview. Preview links
are attached to the run summary rather than native Vercel bot comments. This
needs no GitHub login reconnection in Vercel.

Review `release.json`, the source SHA and the Actions logs. Verify home, source
links, environment-appropriate indexing, assets and excluded-route 404s after preview and production.
Build/test/package/upload failures must preserve the previous production
release. Production rollback uses Vercel Instant Rollback to a verified Ready
release or a reviewed revert PR; retain source/data evidence. A manual main
retry deliberately creates a new time-based projection of the existing saved
snapshot, not a fresh collection. It does not fire the weekly schedule.

## Validate and operate

From a clean task checkout with the documented pinned local toolchain:

```sh
pnpm install --offline --frozen-lockfile
pnpm run build:web
pnpm exec nx run @raus-in-berlin/web:typecheck --skip-nx-cache
pnpm exec nx run @raus-in-berlin/web:test --skip-nx-cache
```

Inspect the build's static output before pushing. After a PR preview becomes Ready,
verify the home page/saved-data context, response noindex header and HTML directive,
asset/font responses, robots/sitemap/social-card responses and a genuine 404 for `/experiments/ticket-wall/`. Confirm no
Storybook route, source map, collector state or public function route is deployed. Check
production again after merge; a local build alone does not establish hosted health.

Use Actions run summaries/logs and the artifact release manifest for the source
SHA, tool versions and failed command. CLI `vercel inspect <deployment-url> --logs` also reads build logs.
A failed build must not replace the current Ready production deployment.

For rollback, choose a previously verified Ready production deployment in the
project's Deployments view and use Instant Rollback, verifying its source SHA and
artifact before selecting it. Recheck home, noindex and assets after rollback.
Alternatively revert the bad code through a reviewed PR to `main`. Do not rebuild
an unreviewed local checkout as an emergency substitute. BLE-171 adds data-specific
revision/freshness checks once real snapshots are integrated.

Local `.vercel/` project links and `.env.local` remain ignored; never copy their
tokens into tickets or Git. `.vercelignore` excludes collector/local evidence from
CLI source uploads; the Actions deployment job uploads only validated prebuilt output,
without a Git checkout or private collector state.

## Delivery evidence

Local clean frozen offline install, web build, hosting staging, uncached typecheck
and complete web tests passed on 11 November 2026. Hosted preview, Git linkage,
production settings and final deployment evidence are recorded in the PR/ticket
handoff after verification; project creation alone is not deployment acceptance.

## Owned production domain

BLE-174 connects `https://rausinberlin.de` to this same project. See the
[domain runbook](web-domain.md) for Porkbun records, www-to-apex routing, renewal
ownership, verification and domain rollback. The current production indexing policy is documented in [SEO policy](web-seo.md).

## Programme analytics

Production builds load [Umami Cloud](https://cloud.umami.is/) only on `https://rausinberlin.de`, on the homepage and full programme. Umami's standard page views provide referrer, country, browser, OS and device reports. The browser loads the tracker from `cloud.umami.is` and sends requests to `gateway.umami.is`; the account's EU region controls analytics storage. No cookies, browser storage, session replay or custom visitor IDs are used.

`outbound` sends `kind` and `venue`, never the event title or destination URL. The current programme has event-title links and no separate ticket links. `filter` sends `facet` and `value` for each changed facet: selected IDs, `cleared`, a date preset, a custom range's inclusive day count, or `used` for search. Search typing in a single session does not emit one event per keystroke. Drafts and browser history restores do not send filter events. Page and referrer URLs omit queries and fragments; raw search text and exact custom dates are never sent.

Budget about 10 counted events per visit: one page view, two filter changes and one outbound click, counting each custom event and its two properties. At 1,000 monthly visits that's about 10,000 events, 10% of the 100,000-event Hobby cap. Actual traffic is unknown; check the dashboard's Usage after the first week. Collection pauses at the cap.

## Actions migration verification — 15 November 2026

The first authenticated Actions preview completed in run
`43670763004` at source `4c45f57353bc02679f5a2ff2dc8f5059f7c5ac91`.
Its 458 upcoming source-linked events, noindex/canonical, assets and excluded-route
404s passed hosted checks. Only 16 validated static files entered the artifact
(about 176 KB compressed), with source/private state absent and hashes verified.
The project-scoped token remains in use; no team-wide credential was added.
Only this project's old native Git connection was disconnected after that proof.
The existing domain, account plan, login connections and token scope are unchanged.
Production and resumed UI refinement evidence is recorded in the ticket/PR handoff.
