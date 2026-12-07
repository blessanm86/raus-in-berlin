# Impeccable experiment

Open [the programme](http://127.0.0.1:4321/experiments/impeccable/) beside [the original Ticket Wall](http://127.0.0.1:4321/). Storybook: **Experiments / Impeccable / Programme**, with default, mobile and empty stories. Existing root development commands still apply.

This is a disposable design exploration, not an adopted replacement. It uses the existing eight fictional music events plus six fictional additional events. The reference day is fixed to Friday, 30 October 2026. Today, Friday–Sunday weekend, next seven days (including the reference day), next thirty days, specific date and single genre filters combine locally. All fourteen events are in the initial HTML; without JavaScript the complete list remains available. Filters do not persist in the URL yet. No collector integration or deployment is included.

## Installation and provenance

The project-local skill at `.agents/skills/impeccable/` is the official compiled Codex distribution from [pbakaus/impeccable](https://github.com/pbakaus/impeccable), version **4.8.1**, upstream commit **924bbd194d02e5e15a227e75b5901fb0d7a4ecad**. Installed with the Codex skill installer's Git method. Upstream LICENSE and NOTICE.md accompany it. The launcher checks and downloads its engine to the local tool cache; engine binaries and captures are not committed. The supplied font index and reference guidance are part of the official distribution.

Impeccable is agent design guidance and tooling, not a separate design-generating model. The implementation used its context, grounded direction selection, direction contract, craft floor, source detector, finish review and documentation workflow. The user delegated the choice; the selected cultural-centre programme direction and adjusted prompt are in [brief.md](brief.md). Selection reference: `seed:57b7fa1e77b833cd`. No paid image generation or external model run was used, and there are no raster assets to attribute.

Typography: **Figtree Variable**, self-hosted through exact dependency `@fontsource-variable/figtree@5.3.0`, SIL Open Font License 1.1. One normal Latin variable WOFF2, approximately 20 KB. The page uses ordinary CSS, React only for build-time presentation, and one small DOM filtering script; it does not hydrate React.

Review evidence is retained locally under `apps/web/.impeccable/review/` and ignored. Native Safari supplied desktop and empty-state captures; the same component's Storybook iPhone 12 viewport supplied a 390×844 mobile capture. These are viewport captures, not full-page automation. The detector returned no findings on the new source. See [review.md](review.md) for the independent review's actual scope and disposition.
