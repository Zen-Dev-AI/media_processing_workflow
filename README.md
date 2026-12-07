# media_processing_workflow

A media processing workflow platform: kick off processing jobs, orchestrate them with **Temporal**, and follow their progress and errors in a web UI. It runs fully local, with external services (storage, transcoding) behind interfaces that can be switched to real AWS services.

Built on a TypeScript monorepo using **Turborepo**, **pnpm workspaces**, **NestJS 12**, **Drizzle ORM (PostgreSQL)**, **TanStack Start**, **Tailwind CSS v4**, **Zod v4**, **Oxlint**, **Vitest**, and **Playwright**.

Changes are planned and recorded with [OpenSpec](https://github.com/Fission-AI/OpenSpec): see [`openspec/`](./openspec) for the current specs and the history of changes.

> The template's **Todos CRUD** slice is still in place as a reference and will be replaced by the media job features.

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

See the [`docs/`](./docs/README.md) directory for full guides:

- [Getting Started](./docs/getting-started.md)
- [Running Locally](./docs/running-locally.md)
- [Architecture](./docs/architecture.md)
- [Adding a Feature](./docs/adding-a-feature.md)
- [Testing](./docs/testing.md)
