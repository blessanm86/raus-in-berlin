# Public snapshot → frontend — BLE-170

The owner chose the **whole collected programme**, including theatre, readings,
parties and unclassified events. Production staging supplies `PUBLIC_SNAPSHOT_DIR`
with the exact Blob publication and provenance. The homepage validates with
`PublicSnapshotSchema` from `@raus-in-berlin/events`; missing or invalid staged
input fails rather than substituting sample data. With no staging directory,
local builds and credential-free PR previews use a small fictional programme.
Vercel keeps its prior successful production deployment when a new build fails.

## Initial input and provenance

The initial BLE-170 publication was the **unchanged public export** from BLE-144 / PR #76's
final acceptance using the seven-provider registry, generated
2026-11-09T17:07:50.845Z. It contained 49 Astra occurrences and no undated notices.
Only Astra was collected in that retained run; six selected providers have
`not-collected` coverage. The UI reports one complete feed out of seven rather
than pretending the artifact is a combined seven-venue run. No new live requests,
model calls, master migration or source revalidation happened in BLE-170.

`events.public.provenance.json` binds the reviewed bytes with SHA-256 and source
PR/ticket. Do not rewrite historical source facts, times or coverage to make the
page appear fresh. A later reviewed snapshot replaces this input and updates the
provenance record. Tests and Storybook use the fictional programme or the frozen
`apps/web/tests/fixtures/astra-public-2026-11-09.json`; they do not depend on
production event counts or mutable publication data.
Enabled venues/locations come entirely from data, without
venue-specific frontend code. Public JSON endpoint/feed publication remains
BLE-176; this build input is not copied to public static output.

## Presentation and classification

Stable occurrence IDs remain DOM IDs/data identities. Names, venues/rooms, clocks,
source URLs, ticket URLs and literal notices come from the public contract.
Source text is rendered as text, never HTML. Titles link to the first official
source; onward event and ticket details belong to that official page. A missing
location is labelled "Venue N/A"; separate rooms retain their names.

Public tag arrays contain supported deterministic rules plus validated model
output. Pending model proposals are not in these arrays. Preserve those supported
tags even when another classification head is unresolved; invalid classifications
are not used as filters. Filter options use the shared type/genre taxonomy and
only values present in current rows. An unclassified option preserves untagged
rows; the default All view includes everything. Never guess genres/types from a
title, venue or raw source label. All events remain independently discoverable
when tags are incomplete. One radio selects one type/genre; a multi-tag event
matches each of its published tags. Broader filter/calendar/URL work is BLE-172.

Cancellation, postponement, reschedule, sold-out and venue changes are explicit
text. Routine/unknown lifecycle has no row. Freshness and coverage are explained
at publication level; these are not lifecycle changes. Unknown times say "N/A"; ambiguous,
nonexistent and unresolved wall clocks retain uncertainty labels and no fabricated
instant. Published doors/end facts are optional context, not invented show times.
Undated notices remain a separate section outside event counts/date filters.

## Clock, dates and freshness

The pure adapter receives a frozen ISO reference time. Grouping uses the published
Berlin local date, with deterministic wall-time then ID ordering. Resolved events
remain until an explicit end instant, or the show instant if no end is published.
An explicit date-only final day retains a range through that Berlin day; unknown
or DST-uncertain clocks retain their date without inventing a midnight instant.
The original start-date grouping remains for ongoing ranges; date filters match
published start dates and do not expand ranges into invented performances.
No forward horizon is imposed. Notices never receive guessed dates.

Nx dev, Storybook build/dev and browser-test targets build shared schema
dependencies first, including on a clean checkout.

The web build is deliberately **uncached** in Nx because its projection reads the
clock; shared schema builds remain cacheable. JSON input is inside the web project
and included in its normal Nx inputs. Do not restore time-dependent build caching
without an explicit reference clock/input contract. Vercel's ignored-build filter
remains unset, so data-only changes trigger the same frontend build.

With JavaScript, the existing small controller uses the current Berlin date and
rechecks expiry/freshness on load and filter changes. No-JS browsing retains the
build-time projection and meaningful venue links. There is no polling, runtime
service or automatic redeploy. A warning appears when the export is older than
48 hours; its saved timestamp remains visible at all ages. This measures export
age, not proof that every venue was fetched at that time. Coverage and record
warnings independently describe missing/incomplete checks. A future-dated export
shows uncertain freshness. Static HTML ages between deployments; BLE-171 owns
refresh cadence, publication, retention and data rollback before real-data launch.

## Validation and launch boundary

The web gate covers the retained real snapshot, malformed/unknown public fields,
unsafe URLs, dangling IDs, date-only/DST, overnight/range expiry, statuses,
multiple tags, genuine empty and degraded/stale states. Actual build-failure and
synthetic SSR probes separately verify missing/malformed/schema-invalid inputs,
last valid hosting artifact preservation and escaped source text. Synthetic
fixtures stay clearly labelled and never replace the committed retained input.

All rows, source links, metadata and notices are initial HTML; no React hydration,
public schema validator or collector code is sent in the requested filter graph.
Storybook retains historical fictional scale fixtures and adds real-data/edge
stories. Production staging excludes Storybook and experiment routes. Preserve
HTML/header noindex and apex canonical settings; indexing/SEO release is BLE-175.

## Missing-field labels — BLE-180

The original BLE-180 convention used `N/A` for unavailable details. BLE-186
supersedes type/genre and lifecycle placeholders: omit unknown genre and routine
or unknown status rows. Unavailable show time still displays `N/A`, and an absent
venue displays `Venue N/A`. Here N/A means
information is not available. The Unclassified filter still selects untagged
events. Published uncertain times and actionable lifecycle/freshness/coverage
warnings retain their explicit wording. Optional absent doors/end/ticket fields
stay omitted. These are presentation labels; public records remain unchanged.

## Live publication — 11 November 2026 / BLE-182

The owner authorized a full seven-provider collection and website update. The run
`run:7c02c329-1b4a-4d10-9e96-7ca78611de1f` collected all types from Berlin
11 November onward with no future cutoff. Four providers passed: Heimathafen
Neukölln (113), Schokoladen (68), Cassiopeia (46) and Pfefferberg Theater (209).
These 436 accepted public events are the fresh portion of this publication.
Kesselhaus had unresolved upcoming room identity, Badehaus rejected ticket links
and category-union closure, and Astra rejected a JSON-labelled HTML-fragment
response. They remain degraded; attempted collection is not proof of completeness.

The page additionally retains the prior 49 Astra public events as **stale**, with
`source-degraded` warnings and the real failed-attempt time. Existing confirmation
times, IDs, source facts and links remain unchanged. Its coverage retains the
previous accepted time but reports the latest failed check. This is an explicitly
composed last-known-good publication, not a claim those rows were refreshed or
that they are in the newly created master. Current coverage is **4 of 7**;
Badehaus/Kesselhaus have no accepted rows to publish. All 485 dated rows stay
within the existing upcoming/expiry projection.

The primary master was absent before this run and was initialized by the normal
collector writer. It committed 436 canonical occurrences at revision 1; all
older isolated acceptance evidence remains untouched. Master/detailed reports
remain private local operational state, excluded through `.git/info/exclude`;
only validated public JSON, provenance and compact release evidence enter Git.
Source captures and reports are retained outside disposable worktrees.

The standard CLI supplied no paid model services: zero paid calls and no budget
exposure. 421 events still need model classification; supported rules and the
Unclassified filter remain available. Exit 2 reflects rejected sources/pending
classification, not a rolled-back master. The invocation allowed 12,000 physical
requests / 3,600,000 ms while retaining narrower per-source limits; 371 HTTP
responses were captured and source work finished in under three minutes.

`events.public.provenance.json` and
`agent-research/release-evidence/ble182-publication-2026-11-11.json` bind the master,
report, fresh export, previous public input and composed output by SHA-256. The
previous publication/code revision is `4a120277d96e9b6e42055f7af5b0c14590a46521`;
rollback uses a reviewed revert/data PR, preserving collector history. No
scheduler, automatic collection, new venue or indexing release was added.

## Compact event rows — owner feedback, 15 November / BLE-186

The list is for discovering events, with the title linking to the official venue
page. There is no Event details disclosure, ticket action or secondary source
link in a dated row. Those fields remain in the public contract unchanged;
undated programme notices retain their separate section. A known type/genre is
shown first; unclassified events have no placeholder row and remain available
through All and Unclassified filters.

Only meaningful lifecycle/availability changes render a status row: Cancelled,
Postponed, Rescheduled, Sold out and Venue changed, with no Status prefix.
Uncertain published clocks remain qualified; saved-data freshness, degraded
coverage and tagging context stay in the page-level publication area.
Venue and room labels are combined only when the location does not already
start with the venue name at a word/separator boundary, case-insensitively;
`Pfefferberg Theater — Theatersaal` must never gain a second venue prefix.
Collector facts and the published snapshot are unchanged.
