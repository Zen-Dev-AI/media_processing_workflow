# media_processing_workflow

A media processing workflow platform: kick off processing jobs, orchestrate them with **Temporal**, and follow their progress and errors in a web UI. The apps, Postgres and Temporal run on your machine. S3 and SQS come from a small AWS stage of your own, and a `staging` stage can run everything in AWS.

Built on a TypeScript monorepo using **Turborepo**, **pnpm workspaces**, **NestJS 12**, **Drizzle ORM (PostgreSQL)**, **TanStack Start**, **Tailwind CSS v4**, **Zod v4**, **Oxlint**, **Vitest**, and **Playwright**.

Changes are planned and recorded with [OpenSpec](https://github.com/Fission-AI/OpenSpec): see [`openspec/`](./openspec) for the current specs and the history of changes.

## Status

The project is complete, and no new features are planned.

- **Parked:** two proposals that won't be built, [content moderation](./openspec/changes/add-content-moderation/proposal.md) and [media through CloudFront](./openspec/changes/serve-media-through-cloudfront/proposal.md). Each says why.
- **Known gaps in the code:** the reconciler (`apps/worker/src/reconcile/reconcile.activities.ts`) has its own copy of the job status rules, so a change to them must be made in both places. The design's other weak spots are in [Failure modes](./concepts/10-failure-modes.md#known-gaps-stated-honestly), and the open UI issues are in the [UX walkthrough](./docs/ux-walkthrough.md).
- **Never checked on staging:** the search attribute check against Temporal Cloud, and per-visitor rate limits behind the real proxies.
- **Not run since the last fix:** the Playwright suite, which needs the `e2e` AWS stage.

## Quick Start

You need Node 22, pnpm 10, Docker, FFmpeg, the AWS CLI and an AWS account you can sign in to with SSO. [Running locally](./docs/running-locally.md) covers each one, and the one-time AWS bootstrap.

1. Clone and install, then copy the six `.env` templates ([the commands](./docs/running-locally.md#1-environment-files)):

   ```bash
   git clone https://github.com/Zen-Dev-AI/media_processing_workflow.git
   cd media_processing_workflow
   pnpm install
   ```

2. Generate a `JWT_SECRET` and paste it into `apps/api/.env`:

   ```bash
   node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
   ```

3. Sign in to AWS and deploy the `dev` stage. This also fills in the AWS settings in both apps' `.env` files:

   ```bash
   aws sso login
   pnpm infra:deploy dev
   ```

4. Start Postgres and Temporal, migrate, and run the apps:

   ```bash
   docker compose up -d --wait
   pnpm db:migrate
   pnpm dev
   ```

| Service     | Address                 |
| ----------- | ----------------------- |
| Web app     | `http://localhost:3000` |
| API         | `http://localhost:3001` |
| Temporal UI | `http://localhost:8233` |

When you're done with it, `pnpm infra:destroy dev` removes the AWS stage.

## Documentation

- [`concepts/`](./concepts/README.md): **start here to learn how it works.** The ideas behind the system, one upload traced through every file, and exercises.
- [`docs/`](./docs/README.md): running, testing and extending the project.
- A `README.md` in each main feature folder: how that code works, with something to try. [The list](./docs/architecture.md#where-each-feature-is-explained).
- [`openspec/`](./openspec): the current specs and the history of changes.
