# media_processing_workflow

A media processing workflow platform: kick off processing jobs, orchestrate them with **Temporal**, and follow their progress and errors in a web UI. It runs fully local, with external services (storage, transcoding) behind interfaces that can be switched to real AWS services.

Built on a TypeScript monorepo using **Turborepo**, **pnpm workspaces**, **NestJS 12**, **Drizzle ORM (PostgreSQL)**, **TanStack Start**, **Tailwind CSS v4**, **Zod v4**, **Oxlint**, **Vitest**, and **Playwright**.

Changes are planned and recorded with [OpenSpec](https://github.com/Fission-AI/OpenSpec): see [`openspec/`](./openspec) for the current specs and the history of changes.

## Quick Start

```bash
pnpm install
docker compose up -d
pnpm db:migrate
pnpm dev
```

- Web app: `http://localhost:3000`
- API server: `http://localhost:3001`

## Documentation

- [`system-design/`](./system-design/README.md): how and why the system works, written to teach system design. It covers the business domain, architecture, data model, ingestion, workflow orchestration, consistency, live updates, media delivery, security, failure modes, scaling, and interview practice questions.
- [`dev/`](./dev/README.md): working on the code.
  - [Getting Started](./dev/getting-started.md)
  - [Running Locally](./dev/running-locally.md)
  - [Architecture](./dev/architecture.md)
  - [Adding a Feature](./dev/adding-a-feature.md)
  - [Testing](./dev/testing.md)
