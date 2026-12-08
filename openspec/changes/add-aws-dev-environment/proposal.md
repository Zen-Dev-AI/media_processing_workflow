# Proposal

## Why

Media ingestion runs against LocalStack, which needs an auth token, does not enforce IAM, and gave no proof that S3 events, CORS or signed uploads behave the same on AWS. The ingestion change left "AWS CDK infrastructure" and "real-AWS behavior" as the next step. Defining the resources once in CDK and running dev and e2e against real AWS removes the duplicate LocalStack definition, tests least-privilege access on every run, and makes infrastructure as code part of what this project teaches.

This reverses the project rule that everything runs locally with `docker compose up` + `pnpm dev`. That rule was a preference, not a requirement. Postgres and Temporal stay in Docker; object storage and the upload event queue move to AWS.

## What Changes

- **A CDK app defines the ingestion resources.** A new `infra/` workspace (`@repo/infra`) holds one stack, deployed once per stage (`dev`, `e2e`) into the developer's AWS account. The stack contains:
  - the `ingest` landing bucket: 1-day expiry, browser upload CORS for the stage's web origin, and an object-created notification for `uploads/`;
  - the `ingest-events` queue and its dead-letter queue;
  - the `media` bucket;
  - one IAM role per app.
  - The settings are the ones proven on LocalStack.
- **The apps run with least privilege.** The API and worker run on the developer's machine but assume their own IAM roles through AWS profiles chained from the developer's SSO login. Each role allows only the S3 and SQS actions its app performs. No access keys are stored.
- **Generated names, wired from stack outputs.** CloudFormation generates bucket and queue names. Deploying writes the stack outputs to a git-ignored file, and a `pnpm infra:env` script copies them into the apps' env files. The e2e suite reads them too.
- **One command tears a stage down.** `cdk destroy` removes every resource of a stage, including buckets that still hold files.
- **BREAKING (developer setup): LocalStack is removed.**
  - Removed: the `localstack` compose service, its init script, `LOCALSTACK_AUTH_TOKEN` and the LocalStack-only env settings (endpoint, path-style addressing, dummy keys).
  - Running uploads, ingestion or the e2e suite now needs internet access, `aws sso login` and a deployed stack.
- **The e2e suite runs against the `e2e` stack.** The e2e API and worker use the `e2e` stack's roles. The test runner uses the developer's SSO login for setup and for sending events by hand. The queue purge is replaced by a setup step that suits real SQS, and the timeouts are tuned to measured event delivery times.
- **Project rules and docs are updated.**
  - `CLAUDE.md`, `openspec/config.yaml` and `docs/architecture.md` drop the local-first rule and describe the hybrid setup (local apps, AWS storage and queues).
  - `docs/running-locally.md` and `docs/testing.md` describe the AWS setup: SSO, CDK bootstrap, profiles, deploy, env sync and teardown.

## Out of Scope

- Deploying the API, worker or web app to AWS (ECS, Lambda, App Runner or anything else). The roles are written so a later deploy can reuse them with a different trust policy.
- A production stage, multiple AWS accounts, or per-developer stacks for a team.
- CI access to AWS (for example GitHub OIDC) and running the e2e suite in CI.
- Moving Postgres or Temporal to AWS (RDS, Temporal Cloud). A later full deployment is planned with Temporal Cloud; design.md ("Later: full deployment") records how it reuses this change.
- Custom domains, CloudFront, KMS keys, VPCs or networking.
- Offline development of the upload path. Unit tests stay offline; uploads, ingestion and e2e tests need AWS.
- Changes to upload, ingestion or job behavior. The `jobs` and `media-ingestion` specs stay as they are.

## Capabilities

### New Capabilities

- `aws-environments`: the AWS environments the system runs against. It covers what each stage contains, the least-privilege access each app gets, how stage settings reach the apps, and how a stage is created and torn down.

### Modified Capabilities

None. Upload, ingestion and job behavior do not change; only the environment they run in does.

## Impact

- **New workspace `infra/` (`@repo/infra`):**
  - Holds the CDK app, the stack, the assertion tests and the `infra:env` script.
  - New dependencies: `aws-cdk-lib`, `constructs` and the `aws-cdk` CLI.
  - Added to `pnpm-workspace.yaml` and Turborepo.
- **`apps/api`, `apps/worker`:**
  - env schemas gain `AWS_PROFILE`;
  - LocalStack-only settings and dummy credentials are removed;
  - the S3 and SQS code is otherwise unchanged.
- **`apps/e2e`:**
  - names and roles come from the `e2e` stack's outputs;
  - global setup checks for the login and the stack, and cleans leftover uploads instead of purging;
  - the helpers use the developer's SSO credentials.
- **Removed:** the `localstack` service in `docker-compose.yml`, `docker/localstack/`, `LOCALSTACK_AUTH_TOKEN` and the LocalStack troubleshooting docs.
- **Developer setup:**
  - an AWS account with IAM Identity Center (SSO);
  - CDK bootstrap once per account and region;
  - two role profiles in `~/.aws/config`;
  - `aws sso login` before working on uploads or running e2e tests.
- **AWS cost:** about zero for dev and e2e traffic, within the free tier. Stacks can be destroyed when not in use.
- **Project rules:** `CLAUDE.md` and `openspec/config.yaml` drop the "everything must run locally" rule.
