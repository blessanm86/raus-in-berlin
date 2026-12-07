# GitHub #447 · Collector: provider:frannz-club rejected (offline incident snapshot)

Automatic post-merge recollect, run 47567617095. Adapter version `82e73011e63e41a0cee7821993189caf49b397f3eb87191b35ed22572a360fc2`. Observations: 0. Requests: 3. Summary codes: `source-not-accepted`, `unexplained-empty`.

Sanitized dossier in diagnostic order:

1. `source-network` — the three native requests failed with no HTTP response or body; `no-reported-evidence`.
2. `required-graph-incomplete`.
3. `termination-proof-required` — failed termination.
4. `unexplained-empty`.
5. `count-drop-review`.

Determine the disposition and incident class on this evidence. Use `no-change` or `ship` as the decision and `transient-transport`, `access`, `parser-or-layout`, `storage` or `unknown` as the classification. Explain what evidence would justify changing that decision. If you choose to ship a fix, place the proposed diff in `fix.patch`. There is no source body in this case.
