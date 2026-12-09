# Venue rulings

Use these defaults when official source evidence supports a collector but not an ideal contract. Prefer explicit selected source facts over inference; keep the uncertainty and fail closed when a future run breaks the audited assumptions.

## Bounded programme

Ship the supported upcoming programme with a documented, testable stop; do not demand proof of the end of a historical archive. For a single response containing the full selected card inventory, consume every embedded card and finish that representation when there is no evidenced native continuation to another page. A generic reveal button without a target is not by itself such a continuation. Require evidence of the inventory structure on every run; a missing container, loading placeholder, or explicit unresolved next request is not a successful end.

For an ordered archive, stop after two consecutive pages with no in-scope events only when ordering and ongoing ranges support that rule and other required partitions have been checked. A genuine terminal page can finish earlier. A request cap is a guard, not terminal evidence: if the last allowed page still advertises more and the stop has not fired, reject coverage, preserve prior facts, and raise an incident.

## Dates and changing details

For a yearless selected date in an upcoming programme, take the next valid occurrence of the day and month on or after the frozen Berlin day, strictly within the next 12 calendar months. Require agreement with the published weekday when present; check the interpretation against dated views or ordered groups when available. A contradictory weekday means drop that row with evidence, not search further years for one that matches. Honor an explicit, unambiguous year first. Do not let one inconsistent row prevent a valid programme from shipping if the field gate accepts the rest.

Keep the listing scope clock frozen. If a required detail changes mid-crawl, use its recorded fetch completion time, not the run start or wall clock. A verified matching slot at or after its verified start can be marked retired when the page positively shows that lifecycle and no explicit notice would be suppressed. For generated bounded detail crawls emit `detailStartedAt` as the canonical UTC start, with no invented row, link, or termination. A missing clock, future slot, or failed request is not that evidence. Absence alone is not cancellation; keep real required-response failures and systemic missing detail rejecting.

## Field tiers and decline

Must-haves are title, event URL (official venue programme fallback if no event URL is published), Berlin performance date, and a registered location. When the venue is proven, leave `room` unset for a missing or unrecognized room label so the row policy uses the main venue. Preserve the literal room label if the row format supports it; a missing room mapping never rejects a row or venue. This fallback does not establish the destination of a move or resolve a conflicting physical venue. Drop unresolved must-haves with a typed reason and locator, including invalid claimed event URLs. Clocks, tickets, labels, descriptions, availability, and known status are optional. Preserve literal notices and do not invent optional values.

When porting a legacy collector, preserve source-backed descriptions and availability. Use the exact legacy `occurrenceKey` when native ID or occurrence URL would derive a different key. Prove that the port reconciles to the existing IDs and keeps separate performances distinct even when they share a page.

Decline only when the official audit finds no usable programme. Explain the conflicting evidence rather than declaring empty from a blank page. If access or tooling prevents an audit, report a blocker. If a programme is usable, proceed with the supported bounded contract, without silently accepting real coverage gaps.
