---
name: venue-incident
description: Triages failed venue event collection, rejected recollects, missing events, and provider incidents. Uses recorded diagnostics to decide whether to fix a parser by PR or route transport, access, or storage failures without changing collector code.
---

# Investigate a venue incident

Run `pnpm incident:brief <GitHub issue number or URL>` before opening Dash0. Read the first relevant source diagnostic, request URL and capture hash, last accepted counts, and trace link. The command can show only issue evidence if the original private dossier is unavailable; that does not prove a cause. For an offline incident, use the supplied brief in place of the command.

## Classify from the first failure

- **Transient transport:** There was no HTTP response or body after native attempts. Later termination, unexplained-empty, and count-drop diagnostics describe the consequences, not a parsing regression. Keep prior accepted facts; no code change on this evidence. A later response and exact-code replay, or reproducible misbehavior in the request path, can change the diagnosis.
- **Access:** The route responds with a challenge, login, refusal, or incompatible representation. Confirm what the native request saw. Do not substitute a browser or curl success, bypass access controls, or loosen request policy. Use the [investigation route](../../../docs/event-collector/investigation-repair.md#explicit-investigation) for authorized missing evidence.
- **Parser or layout:** A usable response reached the collector, but extraction, occurrence identity, lifecycle, or coverage failed. A transport-policy wrapper is not conclusive if the request succeeded. Replay the same original bytes and request graph against the exact recorded code and the proposed fix. Apply the [venue rulings](../venue-build/rulings.md) to a selected slot that changed state mid-crawl. Do not treat missing data alone as cancellation.
- **Storage:** Collection or parsing may already have succeeded. Check the bound report and durable checkpoint before blaming parsing or retrying; use the [storage runbook](../../../docs/event-collector/storage-retention.md). Do not delete, reset, migrate, or write to production based on a brief.

If the evidence fits none of these, mark it unknown and name the missing observation that would distinguish the plausible causes. Keep failed, accepted, checkpointed, and published states separate.

## Fix only an evidenced defect

Separate status changes from required-fact loss. A changed or missing badge alone does not justify rejecting a complete programme. An undated announcement cannot prove inventory; a notice attached to an existing event cannot excuse a missing title, date or venue, or an unresolved move. Check scope and dropped-row evidence before restoring acceptance.

Make the smallest venue fix yourself and replay the failing shape and a previous-good control in isolation. For a retired slot, omit only the positively identified retired occurrence; a failed required request or systemic detail loss must still reject, never accept partial data. A reduced projection can prove a local regression, not original native parity. Fetch only separately authorized missing inputs. Do not invoke hosted model repair or dispatch a recollect.

For a legacy replacement, update the venue replay fixture and run `pnpm policy:entry <venue-dir>`; review the selected fixture and run the named test. For a generated replacement use `pnpm venue:accept <slug>` and the [replacement contract](../../../docs/event-collector/model-policy.md#agent-authored-generated-replacements--ble-428). Bind the implementation, fixture, and admission to one PR. After review, use `pnpm venue:ship <reviewed PR number>` and verify main. A scoped automatic recollect or later publication is follow-up evidence, not proof supplied by merge.
