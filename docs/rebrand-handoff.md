# Raus in Berlin rebrand handoff — BLE-177

9 November 2026. Ticket. Base: `11da8fc50704b7f78513f9e6ce204277a62354a2`; task branch: `blessanm86/ble-177-raus-in-berlin-rebrand`; Orca task path: `/Users/bmathew/orca/workspaces/was-geht-berlin/ble-177-raus-in-berlin-rebrand`. The ticket completion comment and PR carry the final merge and cleanup evidence.

## Current identities

- Brand: **Raus in Berlin**. Repository/package scope: `raus-in-berlin` / `@raus-in-berlin`.
- Existing private [GitHub repository](https://github.com/blessanm86/raus-in-berlin) renamed in place; database ID **1424657757** / node ID `R_kgDOVOqNXQ` retained. Main and PR history remain intact. Old PR #76 and issue-route #1 resolve to their original PRs under the new name. Do not recreate the old repository name: its redirects preserve historical evidence.
- Existing Linear project renamed in place; UUID `bbd14c66-04c1-424a-932e-b66080bae55d`, team key **BLE**, issues, relationships and 15 milestones retained. Original project slug resolves to that same UUID. Updated current project copy, four project documents, parent BLE-168, hosting BLE-169 and domain/SEO/feed handoffs. Added new repository/workflow resources; original dated resource aliases remain and redirect.
- Canonical production origin: **https://rausinberlin.de**, apex. BLE-174 owns www → apex, DNS and TLS; BLE-169 hosting, BLE-175 canonical/indexing/sitemap details, BLE-176 feeds. Astro `site` records the origin, and page/social names are current. Mock pages retain `noindex,follow`; no DNS or deployment was performed. The old domain was never owned and cannot be assumed to redirect.
- Shared `origin` now uses `https://github.com/blessanm86/raus-in-berlin.git`. Fetch is verified; branch push and merged PR evidence are recorded in the ticket.

## Retained historical names and evidence

This is a naming change, not a source-data migration. All 2913 tracked files in the protected evidence groups were compared byte-for-byte to the base: `data/`, collector `tests/fixtures/`, benchmark snapshots/results, release/maintenance/provider acceptance and audit records, frozen Storybook reference bytes/provenance, and archived design documents/validation. They remain unchanged. The original reference hashes are additionally checked by the frontend build-output verifier. Existing favicon artwork contains no old name and remains unchanged.

Historical old names remain in the dated goal/ideation decision, archived research/design evidence, original Storybook source (explicitly labelled untouched), old PR URLs and literal capture paths. Runnable archived experiment pages/components use the new brand; the original byte-for-byte template stays historical. Collector acceptance scripts update only their package imports, retaining recorded local capture paths. Event descriptions such as “Was geht mich das an?” are event facts, not branding. The regression assertion intentionally spells old variants to reject them in built pages. Internal `wg-*` CSS selectors retain their stable component identity and are not a public product name. Source IDs, canonical occurrence IDs, master history, facts and fixture bytes were not rewritten.

Default telemetry service/user-agent labels now use `raus-in-berlin`; dashboard queries/config match. Existing Dash0 records retain their earlier service label and historical queries may need that label. No telemetry backend change or live send was performed.

## Validation and review evidence

Pinned Node 24.22.0 and pnpm 12.14.0. Clean frozen install required one registry metadata fill (`cliui` missing from the local pnpm mirror); the frozen offline install then passed. No dependency versions or integrity values changed; the lockfile change is only the workspace package key.

- Nx graph resolves all three renamed projects and dependency builds.
- Uncached workspace build and typecheck passed.
- Full offline Nx tests: 105 shared-schema tests, 1,333 collector tests, 16 web unit/contract tests, built-route/provenance checks, and 168 Storybook browser/accessibility tests passed.
- Storybook production build, offline Evalite, collector and maintenance `--help` commands passed. Ordinary tests used local fixtures/fake transports; no paid operations or venue collection.
- Chromium visual checks at 320px/1280px in light/dark: compact two-line Figtree wordmark fits, keyboard focus visible, no page errors, no horizontal overflow including 200% root text size. All four screenshots inspected. Mechanical detector returned `[]` for changed active UI. Existing tokens, CSS and interaction behavior preserved.
- Logs, screenshots, result JSON, full name inventory and protected-file hash manifest are kept under `.local/ble-177/` during implementation, then copied and verified under the main checkout's `.local/rebrand/ble-177/` before task removal. Rebuildable node_modules/dist/Storybook/Nx caches are not evidence.

GitHub audit: zero Actions workflows, no hosted reusable Actions, no Pages site, no repository webhooks, no deployments and no check runs on the pre-rebrand main. Protection/ruleset APIs return the private-repository plan restriction (403), so no bypass is attempted. App-installation enumeration is unavailable to this token (404); neither GitHub App installation state nor Linear native repository automation nor a Vercel account configuration is claimed verified. Explicit Linear/Orca ticket and PR references are verified separately. BLE-169 must confirm the selected renamed repository in any future Vercel connection; the owner can check existing GitHub App/Linear integration access by the unchanged GitHub repository ID.

## Final local folder rename and Orca reconnection — owner handoff

The main folder remains **`/Users/bmathew/Desktop/repos/was-geht-berlin` throughout BLE-177**. Do not move it while this chat/session or any worktree still depends on it.

1. After the merged handoff, close active shells/agents/watchers in the checkout. Verify `git status --short` is empty, main matches origin/main, and `git worktree list --porcelain` has no remaining linked task worktrees. Keep `.local/` and other ignored evidence with the checkout; save any Orca session/reference history needed before reconnecting.
2. From its parent directory, rename the folder to `/Users/bmathew/Desktop/repos/raus-in-berlin` only after the destination is confirmed absent. This step was deliberately not performed by BLE-177. No clone or data deletion is needed.
3. Reconnect/import that existing renamed folder in Orca using its supported UI or `orca repo add --path /Users/bmathew/Desktop/repos/raus-in-berlin --kind git --json`. Discover the resulting repository selector with `orca repo list --json`; do not reuse the previous UUID. Verify path, actual remote and GitHub identity are the new values before making future worktrees. Remove the stale old-path Orca connection only after preserving its session/reference history and confirming the new connection works.
4. Orca's display name was updated to **Raus in Berlin** through `project setup-update`. Its cached provider key/remote identity still says `github:blessanm86/was-geht-berlin`: re-adding the same unchanged path did not refresh it, and the CLI exposes no remote-identity setter. Final reconnection must explicitly verify this rather than trusting the label or editing Orca's database. Old setup ID: `76f3c0b7-aafb-4648-aabb-55aeb5efb2a9` (historical diagnostic only).
5. Verify `origin`, fetch, main, and representative PR/Linear links from the new folder. Restore ticket/PR references to the new Orca connection if necessary. Never recreate a hosted repository at the old slug.
6. Historical manifests/logs and several acceptance replay scripts record absolute paths under the old folder. Preserve those bytes. Record an old → new evidence-root mapping when relocating; any maintained replay-path changes belong in a later scoped PR. Keep source hashes/history immutable. Check external editor bookmarks, automation working directories and other clones separately; they were not inventoried as local clones by this ticket.

Repository file changes, including later path maintenance, still require their own task worktree and reviewed PR. Production hosting/domain changes remain separately scoped.
