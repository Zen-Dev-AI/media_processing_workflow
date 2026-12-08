# Tasks

This change has no contract or database work. It starts with the infrastructure the apps depend on, then the apps (API and worker), then e2e, then removes LocalStack.

## 1. Prerequisites and the infra workspace

- [x] 1.1 (Developer step) Run `aws sso login`, check whether the account and region are CDK-bootstrapped (`aws cloudformation describe-stacks --stack-name CDKToolkit`), and run `cdk bootstrap` if not; verify `aws sts get-caller-identity` succeeds and the `CDKToolkit` stack exists
- [x] 1.2 Create the `infra/` workspace (`@repo/infra`): `package.json` with build, typecheck, lint and test scripts, `tsconfig.json`, `vitest.config.ts`, `cdk.json` running `node dist/bin/app.js`, and a `.gitignore` for `cdk.out/` and `cdk-outputs.json`. Add `aws-cdk-lib`, `constructs` and the `aws-cdk` CLI, and register it in `pnpm-workspace.yaml` and Turborepo; verify `pnpm --filter @repo/infra build` and `cdk synth` on an empty app run with the TypeScript 7 output

## 2. Stack, roles and the spike

- [x] 2.1 Implement `MediaIngestionStack` with the D3 resources, the stage config (`dev` -> `http://localhost:3000`, `e2e` -> `http://localhost:3100`) and the outputs, instantiated as `MediaIngestion-dev` and `MediaIngestion-e2e`. Add assertion tests for every D3 setting in both stages: CORS origin, lifecycle, notification event and prefix, visibility timeout, redrive after 10, DLQ retention, public access block, SSL-only bucket policy, encryption, removal policy and auto-delete. Verify the tests pass and `cdk synth` emits both stacks
- [x] 2.2 Add `ApiRole` and `WorkerRole` with the explicit D4 statements, the account-root trust policy and the role ARN outputs, plus assertion tests that pin each role's exact policy document; verify the tests pass and fail when a statement is widened (for example, a resource changed to `*`)
- [x] 2.3 Add the root scripts `pnpm infra:deploy <stage>` (`cdk deploy MediaIngestion-<stage> --outputs-file infra/cdk-outputs.json`) and `pnpm infra:destroy <stage>`, then deploy `dev`; verify the stack reaches `CREATE_COMPLETE`, `infra/cdk-outputs.json` holds the six outputs, and `git status` does not list it
- [x] 2.4 Run the D12 spike (throwaway script, not committed) against `dev`: signed POST with `ApiRole` credentials (accepts `clip.mp4`, rejects a wrong type and an oversize file), a HEAD on a missing key under each role (with the prefix-conditioned `s3:ListBucket` first), delivery time for 20 uploads, and ffprobe on a `WorkerRole`-signed HTTPS URL. Record the results in design.md D12, and fix the `s3:ListBucket` statement and its assertion test to match what works. If any check fails, stop and revise the design with the user
- [x] 2.5 Run `pnpm infra:destroy dev` on a stack whose buckets hold files, then redeploy; verify the stack and every bucket, queue and role are gone after destroy, that the only leftovers are the D5 log groups, and record the log-group cleanup command for the docs

## 3. Env sync and access check

- [ ] 3.1 Add `pnpm infra:env <stage>` (D8). It updates only the managed keys (`INGEST_BUCKET`, `MEDIA_BUCKET`, `INGEST_QUEUE_URL`, `AWS_ROLE_ARN`, `AWS_REGION`, `AWS_PROFILE`) in `apps/api/.env` and `apps/worker/.env`, with each app getting its own role ARN. Add unit tests for the env-file update: unrelated lines and comments kept, managed keys replaced or added, a clear error when the stage has no outputs. Make `infra:deploy` run it after deploying. Verify the tests pass and running it for `dev` writes the `dev` values
- [ ] 3.2 Add `pnpm infra:check-access <stage>` (D9). It assumes each role, attempts every allowed action and every denial from the spec's access requirements, checks that a HEAD on a missing key returns 404, and prints a pass/fail table. Verify every row passes on `dev`

## 4. API and worker: credentials from the stage roles

- [ ] 4.1 API: add `@aws-sdk/credential-providers`, and declare `AWS_PROFILE` and `AWS_ROLE_ARN` in the env schema. Remove `AWS_ENDPOINT_URL`, `S3_FORCE_PATH_STYLE`, `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` from the schema, `.env.example` and `turbo.json`. Build the S3 and SQS clients' credentials per D6 (role set: temporary credentials with session name `media-api`; role unset: the default chain). Add unit tests for both branches. Verify the tests pass, and with `pnpm infra:env dev` applied, `POST /uploads` plus a form upload of `clip.mp4` against `dev` creates a `queued` job
- [ ] 4.2 Worker: make the same env and credential changes (session name `media-worker`) with unit tests; verify the tests pass, and the job from 4.1 ends `succeeded` with metadata, its file is in `MediaBucket` under `jobs/<id>/source`, and it is gone from `IngestBucket`
- [ ] 4.3 Check the web upload form against `dev` in the browser (real CORS from `http://localhost:3000`); verify uploading `clip.mp4` shows the job reaching `succeeded` with its metadata, and `not-media.mp4` declared as `video/mp4` ends `failed` with the unsupported-media message

## 5. End-to-end tests against the `e2e` stage

- [ ] 5.1 Make `playwright.config.ts` and `setup/env.ts` read the `MediaIngestion-e2e` outputs, pass the names, `AWS_PROFILE` and each app's `AWS_ROLE_ARN` (sessions `media-e2e-api` and `media-e2e-worker`) to the e2e API and worker, and remove the LocalStack settings. Make the e2e helpers (`fixtures/uploads.ts`) use the developer's SSO profile. Verify e2e typecheck and lint pass
- [ ] 5.2 Rewrite global setup per D10: identity check, stage check, migration, and cleanup of leftover `uploads/` objects, with no queue purge. Verify that running the suite with an invalid profile stops with the sign-in message, that running it with the e2e outputs missing stops with the deploy message, and that neither run executes a test
- [ ] 5.3 Set `NO_JOB_WAIT_MS` and `FINAL_STATUS_TIMEOUT_MS` from the spike's measured delivery times; verify `pnpm test:e2e` passes against the `e2e` stage twice in a row
- [ ] 5.4 Update `docs/testing.md`: prerequisites (sign-in, deployed `e2e` stage, FFmpeg), how the suite gets its stage settings, the test runner's versus the apps' credentials, cleanup instead of purge, and timeouts. Verify the documented steps run as written

## 6. Remove LocalStack and update project rules

- [ ] 6.1 Remove the `localstack` service from `docker-compose.yml`, `docker/localstack/`, `LOCALSTACK_AUTH_TOKEN` and `LOCALSTACK_PORT` from `.env.example`, and any remaining LocalStack keys from `turbo.json`. Verify `docker compose up -d --wait` starts only Postgres and Temporal, and a search finds no LocalStack references outside `openspec/changes/archive/`
- [ ] 6.2 Update `CLAUDE.md` and the `openspec/config.yaml` context (drop "everything must run locally" and "local stand-in for every service", describe local apps with AWS dev stages and offline unit tests). Also update `docs/architecture.md` (topology, ingestion diagram, the `infra/` workspace) and `docs/running-locally.md` (SSO, bootstrap, deploy, env sync, teardown, log-group cleanup, troubleshooting for expired sign-in and missing stages). Verify the documented commands run as written

## 7. Verification

- [ ] 7.1 Run `pnpm turbo build`, `pnpm turbo typecheck`, `pnpm turbo lint`, `pnpm turbo format:check` and `pnpm turbo test` (including the infra assertion tests), and verify all pass
- [ ] 7.2 Run `pnpm infra:check-access dev`, `pnpm infra:check-access e2e` and `pnpm test:e2e` with `docker compose up -d --wait`, and verify all pass

## Workflow follow-up

- Archive the change once it is verified, creating the `aws-environments` main spec.
- Decide whether to keep the `dev` and `e2e` stages deployed between sessions, or destroy them with `pnpm infra:destroy`.
