# Raus in Berlin

A Berlin events app using official venue programmes, deterministic collection and a static Astro frontend.

Repository: [blessanm86/raus-in-berlin](https://github.com/blessanm86/raus-in-berlin). Implementation uses one Linear ticket per Orca worktree, branch and pull request; docs and web app changes go straight to `main`. See [development workflow](docs/development-workflow.md).

Development onboarding and tool versions: [getting started](docs/getting-started.md). For local venue repair, see [Infisical setup](docs/getting-started.md#infisical-for-local-venue-repair).

Frontend and Ticket Wall component stories: [Astro app](apps/web/README.md) (`pnpm dev`, `pnpm storybook`).

Callable collection and `pnpm collector`/`pnpm collect`: [controller and CLI](apps/event-collector/src/collector/README.md).
