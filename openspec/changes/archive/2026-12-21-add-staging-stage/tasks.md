# Tasks

No contract or database schema changes. The order follows the vertical slice: `@repo/db`, then the API and worker, the web app, the infra, and finally the docs and verification. No new user flow is added, so the Playwright suite needs no new tests. The staging walkthrough (7.4) checks the flows end to end in AWS.

## 1. Checks before building

- [x] 1.1 Read Temporal's current TypeScript docs and the saved quickstart (cloud.temporal.io/quickstart/cloud-setup.md) for connecting with an API key: `Connection` and `NativeConnection` options for TLS and `apiKey` against a namespace endpoint. Don't run anything from the quickstart that creates or changes Temporal Cloud resources. Record the options in design.md D8.
- [x] 1.2 Check that `aws-cdk-lib` 2.278 has the `logGroup` option on `BucketDeployment`, container `dependsOn` with the `SUCCESS` condition, and `ContainerImage.fromAsset` with `platform`. Upgrade within v2 if one is missing.
- [x] 1.3 Check `cdk gc` in the installed `aws-cdk` CLI: the flags for a non-interactive full collection with no buffers, and that it leaves assets referenced by `MediaIngestion-dev` and other apps' stacks alone. Record the command in design.md D10, or the fallback.

## 2. Shared package and apps

- [x] 2.1 `@repo/db`: `resolveDatabaseUrl(env)` (D4). It takes `DATABASE_URL`, or the five `DATABASE_*` fields together, with URL-encoded credentials, and adds `sslmode=require` when `DATABASE_SSL=require`. Unit tests: URL given, fields given, special characters in the password, a partial set of fields is rejected, SSL.
- [x] 2.2 API and worker env schemas, and `migrate-database.ts`, use `resolveDatabaseUrl`. Extend their env schema tests.
- [x] 2.3 Temporal (D8): `TEMPORAL_API_KEY` and `TEMPORAL_TLS` in both env schemas. The API's `Connection.lazy` and the worker's `NativeConnection.connect` pass `tls` and `apiKey`. Tests: the schema defaults (TLS on with a key, off without), and the options passed to each connection.
- [x] 2.4 API route prefix (D8): `API_BASE_PATH` sets the global prefix in `main.ts`, and the refresh cookie's path follows it. Tests: the cookie path with and without a prefix, and an auth e2e-style test app with the prefix set (sign in, refresh with the cookie under `/api/auth/token`).
- [x] 2.5 Web (D9): `lib/config.ts` resolves a relative `VITE_API_URL` against the page's origin. Tests in `lib/` for relative and absolute values, and that the HLS token check still matches with a resolved base.

## 3. Infra: stage config, roles, synth

- [x] 3.1 `stages.ts`: add `staging` with `deployed: true`, the Temporal address and namespace (`space1.tm5a6.tmprl.cloud:7233`, `space1.tm5a6`) and the API key secret name and field. The web origin comes from the distribution.
- [x] 3.2 `bin/app.ts` synthesizes only the stage named in `-c stage=…`, or `dev` and `e2e` when none is given (D1). `cdk-stage.ts` always passes the context.
- [x] 3.3 `app-roles.ts`: a `trust` prop (`'account'` or `'ecs-tasks'`), with the statements unchanged. Update the role tests to check both trusts and that the permissions are identical.

## 4. Infra: deployed-stage constructs

- [x] 4.1 Network construct (D2): a VPC with 2 availability zones, `public` and `isolated` subnets, no NAT gateways and no VPC endpoints.
- [x] 4.2 Database construct (D3): RDS PostgreSQL 16, one `db.t4g.micro` instance, 20 GB gp3, not Multi-AZ, a generated secret, `DESTROY`, no deletion protection, no automated backups, in the isolated subnets, accepting 5432 only from the API and worker security groups.
- [x] 4.3 Services construct (D2, D5): the cluster, the stack-owned JWT secret, log groups, the API and worker task definitions and services (sizes, plain environment, `valueFrom` secrets, the task roles, the circuit breaker, the worker's stop timeout), and the internet-facing load balancer in the public subnets with its target group health check on `/api/health`.
- [x] 4.4 Migration container (D7): a non-essential `migrate` container in the API task definition (same image, database settings and secrets, command `node dist/migrate.js`, the API log group with the `migrate` stream prefix), and the `api` container depending on it with condition `SUCCESS`.
- [x] 4.5 CDN construct (D6): the web bucket with origin access control, the SPA rewrite function, the `/api/*` load balancer origin behavior (HTTP only) with its cache and origin request policies and 60-second read timeout, security headers, `BucketDeployment` with a stack-owned log group, and the `StagingUrl` output. The CORS rules on the ingest and media buckets use the distribution's origin.
- [x] 4.6 Assertion tests for the staging stack:
  - no `AWS::EC2::NatGateway`, and the load balancer's security group allows port 80 only from the CloudFront origin-facing prefix list;
  - the security group rules are as in D2;
  - no plaintext secret, and `Secrets` entries in the task definitions;
  - the task roles trust `ecs-tasks.amazonaws.com`;
  - the database instance's `DeletionPolicy: Delete` and `BackupRetentionPeriod: 0`, and every log group's `DeletionPolicy: Delete`;
  - the CloudFront behaviors and function;
  - the `api` container depends on the `migrate` container with condition `SUCCESS`.

  Also check that `dev` and `e2e` synthesize unchanged (existing snapshot and assertion tests still pass).

## 5. Commands

- [x] 5.1 `infra:deploy staging` (D10): the Docker and secret pre-checks, the web build with `VITE_API_URL=/api`, `cdk deploy -c stage=staging --require-approval never`, and printing `StagingUrl`. No `.env` sync for staging.
- [x] 5.2 `infra:destroy <stage>` (D10): after `cdk destroy`, delete the `/aws/lambda/MediaIngestion-<stage>-*` log groups and run the asset cleanup from 1.3. Warn, without failing, if cleanup fails. Unit test the log-group selection, so it never matches another stage's groups.

## 6. Documentation

- [x] 6.1 `dev/running-locally.md`: a "Staging stage" section covering the prerequisites (Docker, the Temporal secret, sign-in), deploy, the URL, signing up, cost, destroy, and what remains after destroy. Update the "Tear down" section: the helper log groups are now removed by destroy.
- [x] 6.2 `dev/architecture.md`: the deployed topology (CloudFront → S3 for the web app, and CloudFront → load balancer → Fargate for the API; RDS; Temporal Cloud), the secrets flow and the migration step.
- [x] 6.3 `CLAUDE.md` "Architecture decisions": add the staging stage next to the `dev` and `e2e` stages.

## 7. Verification

- [x] 7.1 Run the verification commands from AGENTS.md at the repository root: `pnpm turbo build`, `pnpm turbo typecheck`, `pnpm turbo lint`, `pnpm turbo format:check`, `pnpm turbo test`.
- [x] 7.2 E2E against the `e2e` stage (deploy, run, destroy), to show the local defaults are unchanged. After destroy, check that no `/aws/lambda/MediaIngestion-e2e-*` log group remains, and that the `dev` stack's assets survived the cleanup.
- [x] 7.3 Deploy staging with `pnpm infra:deploy staging`. Check the template and the task definitions hold no secret values, a direct request to the load balancer's DNS name times out, and a direct connection to a task's public IP on 3001 is refused.
- [x] 7.4 Walk through staging in the browser at the printed URL:
  - sign up and upload a clip, follow it live to `awaiting_review`, approve it, and watch it reach `completed`;
  - play the HLS output;
  - reload after the access token expires and stay signed in;
  - open a deep link;
  - get the API's own 404 for an unknown `/api` path;
  - get redirected from HTTP to HTTPS;
  - tour the Temporal Cloud UI for the namespace while the job runs, the way an on-call engineer in production uses it:
    - the Workflows list: filtering by status (Running, Failed, Timed out) and by search attributes or workflow ID, to find one job or spot a spike;
    - one workflow's history and timeline: which activity it's on, inputs and results, and where the time went;
    - pending activities: the retry count, the last failure and the next attempt, which is where a stuck job shows;
    - the stack trace and query tabs for a running workflow, and the reconciler's Schedule;
    - workers and task queues: whether pollers are connected and the queue backlog (no pollers means the worker is down);
    - what teams act on from the UI (cancel, terminate, reset to a point, signal), and what they leave to code;
    - namespace metrics and usage (actions billed), and the alerts teams usually build on them (workflow failure rate, schedule-to-start latency, backlog).

  Write the tour as a section in `dev/` (what to look at, and what each view tells you in production), linked from `dev/README.md`. Add the UX findings to `dev/ux-walkthrough.md`.

  Accepted 2026-12-21: sign-up, upload, live status, approve, HLS playback, and the Temporal Cloud, CloudWatch and ECS tours were done on staging. Not checked there: the token-expiry reload, a deep link, the API's 404 and the HTTP-to-HTTPS redirect.

- [x] 7.5 Destroy staging. Check that the stack, the database, any snapshots, the load balancer, the distribution, the VPC, the stack's secrets, its log groups and its ECR images are gone, and that `prod/temporal/api_key` still exists.
- [x] 7.6 Final cleanup, once no more staging walkthroughs are planned: delete the `prod/temporal/api_key` secret (and revoke the key in Temporal Cloud), delete the older `dev` and `e2e` helper log groups left from before this change, and check that no unexpected `MediaIngestion-*` stack is still deployed.
- [x] 7.7 `openspec validate add-staging-stage --strict`.

## Workflow follow-up

- Archive once verified, syncing `deployed-stage` (new) and the `aws-environments` deltas.
- Later changes: CI/CD (GitHub Actions with OIDC, running the same deploy), shrinking the images, and a WAF or sign-up restriction if staging should stay up longer.
