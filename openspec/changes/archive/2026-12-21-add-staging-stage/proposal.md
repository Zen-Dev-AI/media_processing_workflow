# Proposal

## Why

The app only runs on a developer's machine, so its flows can't be walked through at a public URL, and nothing proves the system works outside `pnpm dev`. The previous change (`containerize-apps`) built the API and worker images for exactly this. Now they need somewhere to run.

The plan agreed on 2026-12-08 and 2026-12-16 is a short-lived staging stage:

- The API and worker run on ECS Fargate.
- Temporal Cloud handles orchestration, and RDS PostgreSQL is the database.
- One CloudFront distribution serves the web app and the API from a single HTTPS address.
- It's deployed by hand with `cdk deploy`, walked through, and destroyed.

## What Changes

**A new `staging` stage in the CDK app.** On top of the existing per-stage storage, queues and roles, it adds:

- **Network:**
  - a VPC with no NAT gateways;
  - the Fargate tasks run in public subnets with public IPs, and nothing can reach them except the load balancer;
  - an internet-facing Application Load Balancer sits in the public subnets and accepts traffic only from CloudFront;
  - the database sits in isolated subnets.
- **Apps:**
  - ECS Fargate services for the API and the worker, built from the `containerize-apps` Dockerfiles during `cdk deploy`;
  - the existing least-privilege roles become the task roles, trusted by ECS tasks instead of the developer's sign-in.
- **Database:** one RDS PostgreSQL instance (`db.t4g.micro`), deleted with no final snapshot.
- **Public entry point:**
  - one CloudFront distribution: `/*` serves the web build from a private S3 bucket, and `/api/*` goes to the load balancer as a regular CloudFront origin;
  - the HTTPS address is CloudFront's own `*.cloudfront.net` domain.
- **Secrets:**
  - the Temporal Cloud API key comes from the existing Secrets Manager secret `prod/temporal/api_key` (field `temporal_key`), which the stack only references;
  - the JWT secret and the database credentials are created by the stack;
  - ECS passes all of them to the containers at start, and none appears in the template, the task definition's environment or an image.
- **Migrations:** the API task runs `node dist/migrate.js` in a short-lived first container. The API container starts only if it succeeds.
- **Logs:** CloudWatch log groups owned by the stack, kept for one week and removed on destroy.

**App changes needed to run behind CloudFront and against managed services.** All are configuration-driven, so local and e2e defaults stay as they are.

- `TEMPORAL_API_KEY` (and TLS) for both apps' Temporal connections.
- The database connection given as separate fields (host, port, name, user, password), as an alternative to `DATABASE_URL`, with TLS.
- An `API_BASE_PATH` route prefix (`api` in staging). The refresh cookie's path follows the prefix.
- The web app accepts a relative API URL (`/api`) and resolves it against the page's own address. That way the web build doesn't need the CloudFront domain, which isn't known until after deploy.

**Commands:**

- `pnpm infra:deploy staging` builds the web app, then deploys. Docker must be running.
- `pnpm infra:destroy staging` removes the stage.
- Every `infra:destroy` (all stages) now also deletes the log groups left by CDK's helper Lambdas and cleans up unused CDK assets, including pushed images. These were the known leftovers.

Out of scope:

- CI/CD, and running the e2e suite against staging. Both are for a later change.
- A custom domain, WAF, autoscaling, high availability, backups, and per-user IP handling behind the proxies (rate limits see CloudFront's address). The stage is short-lived, used by one developer, and holds test data only.
- Shrinking the images (worker 1.44 GB). That's a separate improvement, and only the first pull is slower.
- Creating or deleting the Temporal Cloud namespace or the API key secret. They belong to the developer and outlive the stage.
- Any change to features, API contracts or the database schema.

## Capabilities

### New Capabilities

- `deployed-stage`: a public, short-lived staging environment that runs the whole system in AWS. It covers:
  - one HTTPS address for the web app and the API;
  - managed database and orchestration;
  - secrets supplied at run time only;
  - migrations before the new version takes traffic;
  - only the CDN can reach the apps;
  - one deploy command and one destroy command, leaving nothing behind except the resources the developer owns.

### Modified Capabilities

- `aws-environments`:
  - "Stages are isolated" now covers the `staging` stage, which also has its own database.
  - "Apps use temporary credentials": in a deployed stage, the credentials come from the app's role through ECS, not from the developer's sign-in.
  - "A stage can be removed with one command" now also covers the helper-Lambda log groups and unused deploy assets.

## Impact

- **Infra:**
  - `infra/bin/app.ts` (synthesizes only the requested stage), `infra/lib/config/stages.ts`;
  - new constructs for the network, database, services, migration step and CDN;
  - `app-roles.ts` (trust principal per stage);
  - `infra/scripts/cdk-stage.ts` (web build before a staging deploy, cleanup after destroy);
  - assertion tests in `infra/test/`.
- **API:** env schema, Temporal module, `main.ts` (prefix, trust proxy), refresh cookie path.
- **Worker:** env schema, Temporal worker connection.
- **`@repo/db`:** building the connection URL from separate fields.
- **Web:** `lib/config.ts`.
- **Docs:** `dev/running-locally.md` (deploying staging), `dev/architecture.md`.
- **Dependencies:** none new in the apps. The infra uses only `aws-cdk-lib` modules.
- **Cost while deployed:** roughly $2 to $3 per day. Most of it is the load balancer, two Fargate tasks, the database instance and four public IPv4 addresses. After destroy, nothing billable remains except the developer-owned API key secret ($0.40 per month).
- **Temporal Cloud:** the namespace's own usage, billed by Temporal.
