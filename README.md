# Raus in Berlin

Find your next night out on [rausinberlin.de](https://rausinberlin.de/). Every week, we gather what's on at around 60 Berlin venues straight from their official websites and put it all in one filterable list.

![Raus in Berlin homepage with search, date, event type, genre and venue filters above the first three event listings](docs/assets/homepage.webp)

## How it works

- Each week, the collector reads the venues' official programmes.
- It checks the results and leaves out records that fail validation.
- The static site rebuilds from the published snapshot of events.

**Tech stack:** TypeScript, Astro with React components, Storybook, Zod, Vitest, Nx and pnpm.

**External services:** Vercel hosts the site and schedules the weekly collection. GitHub Actions runs collection and CI. Cloudflare R2 stores collector data; Vercel Blob remains for rollback. Dash0 monitors runs, Infisical manages secrets, and Linear tracks issues.

**For contributors:** [Getting started](docs/getting-started.md) · [Development workflow](docs/development-workflow.md) · [Web app](apps/web/README.md) · [Collector CLI](apps/event-collector/src/collector/README.md) · [MIT license](LICENSE)
