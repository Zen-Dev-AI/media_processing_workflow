# Developer documentation

How to set up, run, test and extend **media_processing_workflow**, a media processing workflow platform built on a TypeScript monorepo using Turborepo, pnpm, NestJS 12, Drizzle ORM, TanStack Start, Tailwind CSS v4, Zod v4, Oxlint, Vitest, and Playwright.

For why the system is built the way it is (the business domain, data flows, tradeoffs and failure modes), read [`system-design/`](../system-design/README.md).

## Contents

- [Getting Started](./getting-started.md) — Quick overview, environment variable reference, and common root commands.
- [Running Locally](./running-locally.md) — Detailed local setup: Docker Postgres lifecycle, dev & production servers, verification, local E2E, and troubleshooting.
- [Architecture](./architecture.md) — Monorepo topology, dependency boundaries, TypeScript configs, ESM conventions, and Turborepo task graph.
- [Adding a Feature](./adding-a-feature.md) — End-to-end guide to building a new vertical slice, with the jobs and uploads features as references (Zod contracts, Drizzle, NestJS, TanStack Query, TanStack Form, Playwright).
- [Testing](./testing.md) — Vitest unit tests, Playwright E2E architecture, database fixtures, and local test execution.
- [Temporal UI tour](./temporal-ui-tour.md) — reading the Temporal UI the way on-call does in production: finding a job, pending activities, workers and task queues, actions, metrics and alerts.
- [UX walkthrough](./ux-walkthrough.md) — issues found walking through the app's flows, with their status.
