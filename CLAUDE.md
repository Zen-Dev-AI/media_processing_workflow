# CLAUDE.md

@AGENTS.md

## Project

A media processing workflow platform: users kick off jobs from the web UI, a Temporal workflow runs the processing steps, and the UI shows live status, a workflow graph, and errors. It is a learning project built to enterprise-grade patterns; the focus is fullstack software engineering, not cloud operations.

## Change workflow (OpenSpec)

Every non-trivial change is an OpenSpec change. Specs and change history live in `openspec/` and are the project's record of technical decisions — there is no separate ADR folder.

1. Propose: create `openspec/changes/<change-name>/` with `proposal.md`, `design.md` (put the technical decisions and their reasoning here), `tasks.md`, and spec deltas.
2. Apply: implement against `tasks.md`, ticking tasks off as they're done.
3. Archive: once the change is verified, archive it so its deltas merge into `openspec/specs/`.

Small fixes (typos, a one-line bug) don't need a change.

## Architecture decisions

- **Orchestration:** Temporal. Locally, the Temporal dev server (`localhost:7233`, UI on `localhost:8233`).
- **Worker:** a NestJS app (`apps/worker`, planned) hosts Temporal workers and shares `@repo/contracts` and `@repo/db`. Temporal workflow code must stay deterministic: no I/O, no Nest DI, no `Date.now()`/`Math.random()` in workflows — side effects belong in activities.
- **External services behind interfaces:** storage, transcoding and any other external service is an interface with a local stand-in and a real AWS implementation, picked by env config via Nest DI (e.g. FFmpeg vs. MediaConvert, local S3-compatible storage vs. S3). Workflows and services depend only on the interface.
- **Local first:** everything must run with `docker compose up` + `pnpm dev`. AWS is optional and added per adapter.

## Working notes

- The stack uses very new major versions (NestJS 12, TypeScript 7, Vite 8, Zod 4). Check current docs rather than relying on memory for their APIs.
