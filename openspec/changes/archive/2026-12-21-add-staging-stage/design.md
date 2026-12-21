# Design

## Context

See proposal.md for why. The current state that shapes the approach:

- **CDK app.**
  - `infra/bin/app.ts` creates one `MediaIngestionStack` per entry in `STAGES` (`dev`, `e2e`). Every CDK command synthesizes all of them.
  - The stack holds the landing and long-term buckets, the upload queue and its dead-letter queue, and `ApiRole`/`WorkerRole`. The roles' trust is `AccountRootPrincipal`.
  - `infra/scripts/cdk-stage.ts` wraps `cdk deploy` and `cdk destroy` for one stage.
  - CDK is at `aws-cdk-lib` 2.278.
- **Images.** `apps/api/Dockerfile` and `apps/worker/Dockerfile` build from the repository root (`containerize-apps`). The API image also runs `node dist/migrate.js`.
- **API.**
  - Routes sit at the root (`/auth`, `/jobs`, `/job-events`, `/uploads`, `/health`, `/ingestion/set-aside-events`).
  - The refresh cookie's path is `/auth/token` (`REFRESH_COOKIE_PATH`).
  - CORS and the cross-site write check trust one `CORS_ORIGIN`.
  - The throttler keys requests by `req.ip`, and Express doesn't trust any proxy.
  - `GET /health` is public.
- **Temporal.**
  - The API uses `Connection.lazy({ address })` and the worker `NativeConnection.connect({ address })`, with no TLS and no credentials.
  - The worker creates the reconciler's schedule on startup.
- **Database.** Both apps and the migration command read one `DATABASE_URL`.
- **Web.**
  - `VITE_API_URL` is inlined at build time and used as ky's `prefixUrl`.
  - The HLS player attaches the token only to URLs that start with that base, so the base has to be absolute.
  - The build output is `apps/web/dist/client`.
- **Temporal Cloud and secrets.**
  - Namespace `space1.tm5a6`, endpoint `space1.tm5a6.tmprl.cloud:7233`, hosted in AWS **us-west-2**. The stage itself deploys to **us-east-1**, the account's region for the `dev` and `e2e` stages and for the API key secret.
  - The API key is in Secrets Manager as `prod/temporal/api_key`, JSON field `temporal_key`, created by the developer.

## Goals / Non-Goals

**Goals:**

- A stage anyone can open over HTTPS, running the real images against managed services.
- No secret in code, the template or images.
- Least-privilege network and IAM, matching how the local stages work.
- Deploy and destroy as single commands, with nothing left behind.
- Cheap while idle.

**Non-Goals:**

- High availability: one task per app and a single database instance.
- Per-user IP handling behind the proxies. The API's rate limits key on the request's IP, which in staging is CloudFront's. With one developer walking through, that changes nothing.
- Zero-downtime deploys beyond what ECS rolling updates give.
- Locking down sign-up (see Risks).
- Pipelines.

## Decisions

### D1. One stack per stage, and only the requested stage is synthesized

- **Choice:**
  - `staging` joins `STAGES` with `deployed: true`. For a deployed stage, `MediaIngestionStack` adds the network, database, services, migration step and CDN constructs, in the same stack.
  - `bin/app.ts` creates only the stack for the stage in the `stage` context value. `cdk-stage.ts` always passes `-c stage=<name>`.
  - With no `stage` context, the app synthesizes `dev` and `e2e` as today, so plain `cdk synth` still works. `staging` is never synthesized implicitly.
- **Why one stack:** the buckets' CORS rules need the distribution's domain, and the distribution needs the load balancer. Keeping them in one stack avoids cross-stack references and the cycles they would create. It also makes destroy all-or-nothing.
- **Why synthesize only one stage:** the staging stack bundles the web build (`apps/web/dist/client`), and that folder has to exist at synth time. Docker images are only built for the stacks being deployed, but the web build is needed at synth. So a `dev` deploy must not synthesize `staging`.
- **Alternatives:**
  - (a) A separate `StagingAppStack` that depends on `MediaIngestion-staging`. The CORS origin would then have to cross stacks in the other direction, which is a cycle.
  - (b) Always synthesize every stage, and make the web asset optional. It would hide a missing build behind a silent fallback.

### D2. Network: public subnets for the load balancer and tasks, isolated subnets for the database, no NAT

- **Choice:** a VPC with two availability zones and two subnet groups: `public` and `isolated` (no route to the internet).
  - **Fargate tasks** run in `public` subnets with a public IP, so they can reach Temporal Cloud, ECR, S3, SQS, Secrets Manager and CloudWatch without a NAT gateway.
  - **Security groups:** the API task's allows inbound 3001 only from the load balancer's group. The worker's allows no inbound.
  - **The load balancer** is a regular internet-facing ALB in the `public` subnets with one HTTP listener on port 80. Its security group allows inbound 80 only from CloudFront's managed origin-facing prefix list (`com.amazonaws.global.cloudfront.origin-facing`), so a direct request from anywhere else never reaches it.
  - **The database** sits in the `isolated` subnets and allows 5432 only from the API and worker task groups.
  - **No VPC endpoints.** The tasks reach S3 and every other AWS service over their public IPs. An S3 gateway endpoint would be free, but it's one more resource this stage doesn't need.
- **Why:** a NAT gateway costs about $33 per month, plus traffic. Two public IPv4 addresses cost about $7 per month and only while running. Security groups, not subnet placement, keep the tasks unreachable.
- **Alternatives:**
  - (a) NAT gateways with private subnets. That's the textbook setup, but the cost conflicts with a cheap short-lived stage.
  - (b) Interface VPC endpoints for every AWS service (ECR API, ECR DKR, Logs, Secrets Manager, SQS, STS). That's 6 endpoints × 2 availability zones × about $7 per month, and Temporal Cloud would still need internet access.

### D3. One small RDS PostgreSQL instance, deleted without a snapshot

- **Choice:**
  - RDS PostgreSQL 16, a single `db.t4g.micro` instance with 20 GB of gp3 storage, not Multi-AZ;
  - database name `app_db`;
  - credentials generated by CDK into a Secrets Manager secret the stack owns;
  - `RemovalPolicy.DESTROY`, `deletionProtection: false`, and no automated backups (`backupRetention: 0`): no final snapshot, as decided on 2026-12-08.
- **Why:** it's the simplest managed Postgres, has no cold start during a walkthrough, and costs about $0.02 per hour.
- **Alternatives:**
  - (a) Aurora Serverless v2 scaling to zero. It costs almost nothing while idle, but every pause brings a resume of about 15 seconds, and it has more moving parts (cluster plus instance, capacity settings). That suits a stage left up between uses, which this one isn't.
  - (b) Postgres in a Fargate container. No managed patching, and it isn't what a real deployment would use.

### D4. The apps get the database as separate fields

- **Choice:** `@repo/db` gains `resolveDatabaseUrl(env)`:
  - with `DATABASE_URL` set, it uses that;
  - otherwise it builds the URL from `DATABASE_HOST`, `DATABASE_PORT`, `DATABASE_NAME`, `DATABASE_USER` and `DATABASE_PASSWORD` (all required together), URL-encoding the user and password;
  - `DATABASE_SSL=require` adds `sslmode=require`.

  Both apps' env schemas and `migrate-database.ts` use it.

- **Why:** ECS injects secrets one field at a time (`ecs.Secret.fromSecretsManager(dbSecret, 'password')`). It can't compose a URL, and the generated secret holds separate fields. Putting the composition in `@repo/db` keeps it in one place.
- **TLS:** staging sets `DATABASE_SSL=require`, because RDS PostgreSQL 16 enforces TLS by default (`rds.force_ssl=1`). Local and e2e leave it unset.
- **Alternatives:**
  - (a) An entrypoint shell script that builds `DATABASE_URL`. That's a shell layer in the image, and it's hard to test.
  - (b) Store a full URL secret in CDK. CDK would have to write the password into it at deploy time, through the template.

### D5. Services: one task each, secrets injected, rolling updates with rollback

- **Cluster:** one ECS cluster.
- **API service:**
  - 0.25 vCPU and 0.5 GB, `desiredCount: 1`;
  - behind the load balancer, with health check `GET /api/health`;
  - deployment circuit breaker with rollback; minimum healthy 100%, maximum 200%.
- **Worker service:**
  - 1 vCPU and 2 GB, `desiredCount: 1`, `TRANSCODE_CONCURRENCY=1`, `stopTimeout: 120s`;
  - circuit breaker with rollback.
- **Images:** `ContainerImage.fromAsset(repoRoot, { file: 'apps/<app>/Dockerfile', platform: Platform.LINUX_AMD64 })`.
- **Roles:** the task roles are the stage's `ApiRole` and `WorkerRole`. `AppRoleProps.trust` takes `'account'` (dev, e2e) or `'ecs-tasks'` (staging), and the permission statements are unchanged. The execution role is CDK's default, and it may read only the secrets each task references.
- **Plain environment (non-secret):**
  - `NODE_ENV=production`;
  - bucket names and queue URLs;
  - `TEMPORAL_ADDRESS=space1.tm5a6.tmprl.cloud:7233`, `TEMPORAL_NAMESPACE=space1.tm5a6`;
  - `CORS_ORIGIN=https://<distribution domain>`;
  - `API_BASE_PATH=api`;
  - `DATABASE_HOST`, `DATABASE_PORT`, `DATABASE_NAME`, `DATABASE_SSL=require`.

  `AWS_PROFILE` and `AWS_ROLE_ARN` are unset, so the SDK uses the task role (no code change).

- **Secrets (`valueFrom`, never values):**
  - `TEMPORAL_API_KEY` from `prod/temporal/api_key:temporal_key`, imported with `Secret.fromSecretNameV2`;
  - `DATABASE_USER` and `DATABASE_PASSWORD` from the database secret;
  - `JWT_SECRET` (API only) from a stack-owned secret generated by CDK (48 random characters).
- **Logs:** a log group per service, created by the stack, with one week of retention and `RemovalPolicy.DESTROY`.
- **Alternatives:**
  - (a) `ApplicationLoadBalancedFargateService` from `ecs-patterns`. Less code, but it makes a public load balancer and hides the wiring that's the point of building this.
  - (b) One task with both containers. Simpler, but the worker's FFmpeg load would starve the API, and they couldn't be redeployed or sized apart.

### D6. One CloudFront distribution: S3 for the web app, the load balancer for `/api/*`

- **Default behavior (`/*`):**
  - the web bucket (private, read through origin access control), with `CACHING_OPTIMIZED`, redirect to HTTPS, and the managed `SECURITY_HEADERS` response headers policy;
  - a CloudFront Function on viewer request rewrites any path without a file extension to `/index.html`, which is the SPA fallback.
- **`/api/*` behavior:**
  - `LoadBalancerV2Origin(alb, { protocolPolicy: HTTP_ONLY })`, a regular custom origin;
  - all HTTP methods, `CACHING_DISABLED`, and `ALL_VIEWER_EXCEPT_HOST_HEADER`, so `Authorization` and cookies reach the API;
  - origin read timeout 60 seconds.
- **Why CloudFront in front of the load balancer:** without a custom domain, the load balancer can't have a TLS certificate, but CloudFront's own domain has one. Putting both behaviors on one distribution gives the web app and the API one HTTPS address. That means no CORS, a first-party refresh cookie, and no HTTPS page calling a plain-HTTP API.
- **Why a regular ALB:** it's the simplest setup, the common one, and the CDK code is a few lines. The hop from CloudFront to the load balancer is plain HTTP over AWS's network edge (see Risks).
- **Why a function instead of error responses:** distribution-wide 403/404 → `index.html` rules would also turn the API's own 404s into the web page, which the "Unknown API path" scenario forbids.
- **Live updates:** the API's 15-second heartbeat keeps `GET /api/job-events` under the 60-second read timeout.
- **Web build:**
  - `BucketDeployment` uploads `apps/web/dist/client` and invalidates `/*`;
  - the build uses `VITE_API_URL=/api` (D9), so it doesn't depend on the distribution's domain;
  - its Lambda log group is passed in explicitly (stack-owned, `DESTROY`).
- **Alternatives:**
  - (a) An internal load balancer reached through a CloudFront VPC origin. The load balancer would have no public address, and the hop would stay inside the VPC, but it's a newer, more involved setup. Kept as the hardening step if staging ever holds real data.
  - (b) The browser calls the load balancer directly. It would be plain HTTP from an HTTPS page, which browsers block, and the refresh cookie would become cross-site.
  - (c) A custom domain with an ACM certificate on the load balancer. It needs a registered domain, which is out of scope.
  - (d) Serve the web app from the API. That mixes concerns, and the API would serve static files.

### D7. Migrations run in a first container of the API task

- **Choice:** the API task definition gets a second container, `migrate`.
  - It uses the same image and the same database settings and secrets, with command `node dist/migrate.js`, and `essential: false`.
  - The `api` container declares `dependsOn: [{ containerName: 'migrate', condition: 'SUCCESS' }]`. ECS starts it only after `migrate` exits with code 0.
  - Its output goes to the API's log group with the `migrate` stream prefix.
- **What it gives:**
  - every new API task (each deploy, and any restart) migrates before serving;
  - if the migration fails, the new task never becomes healthy, the deployment circuit breaker rolls the service back, and the old task keeps serving;
  - on the first deploy, the API serves only after the schema exists.
- **Why this is enough here:** there's exactly one API task, so two migrations can't run at once, which is the race `containerize-apps` D6 avoided by not migrating on startup. A rolling deploy starts one new task while the old one serves, and that's still one migration.
- **The worker:**
  - it doesn't wait for the migration. On the very first deploy it may start a few seconds before the tables exist;
  - nothing it does then is lost: no job exists before the API is up, the reconciler's run fails and runs again on its schedule, and activities retry.
- **Alternatives:**
  - (a) A deploy-time custom resource that runs a one-off ECS task and waits for it (Provider framework with an `isComplete` Lambda). It's the textbook "once per deploy, before any service", but it needs two Lambda handlers, their tests and an IAM policy for RunTask. That's too much for one API task.
  - (b) A script step after `cdk deploy`. On the first deploy the services would start against an empty database, and a failed migration wouldn't stop the new version.
  - (c) `runMigrations()` in the API's bootstrap. It works with one task too, but `containerize-apps` already made migration its own command. Reusing it keeps the image the same everywhere.

### D8. App settings for Temporal Cloud and the route prefix

**Temporal**

- Both env schemas gain `TEMPORAL_API_KEY` (optional) and `TEMPORAL_TLS` (boolean, defaulting to true when a key is set, false otherwise).
- The connections pass `{ address, tls, apiKey }`. The namespace endpoint (`<ns>.<account>.tmprl.cloud:7233`) needs no extra metadata.
- **Checked at apply (task 1.1):**
  - SDK 1.27's `ConnectionOptions` and `NativeConnectionOptions` both take `tls?: TLSConfig | boolean` and `apiKey`.
  - Temporal's TypeScript client page and its API key page (updated 2026-12-14) show exactly `{ address: '<ns>.<account>.tmprl.cloud:7233', tls: true, apiKey }`. The namespace goes on `new Client` and `Worker.create`, as the apps already do.
  - The namespace endpoint is the recommended endpoint for API keys. No metadata header and no SNI override are needed.
  - A new key can be refused for 1 to 3 minutes after it's created.

**Route prefix**

- The API gains `API_BASE_PATH` (default empty). `main.ts` calls `setGlobalPrefix(API_BASE_PATH)` when it's set.
- The refresh cookie's path becomes `/${API_BASE_PATH}/auth/token`, or `/auth/token` when no prefix is set.
- The load balancer health check uses the prefixed `/api/health`.

### D9. The web app accepts a relative API URL

- **Choice:** `lib/config.ts` resolves `VITE_API_URL` against `window.location.origin` when it's relative (`new URL('/api', origin).href`). The rest of the app, including the HLS token check, keeps getting an absolute base URL.
- The staging build sets `VITE_API_URL=/api`. Local builds keep their absolute default.
- **Alternatives:** two-phase deploy (deploy, read the domain, rebuild the web app, deploy again). Slower, with a window where the web app is missing.

### D10. Deploy and destroy commands; cleanup of leftovers on every destroy

**`pnpm infra:deploy staging`**

1. Checks that Docker is running and that the `prod/temporal/api_key` secret exists (`describe-secret`, which never reads the value).
2. Builds the web app with `VITE_API_URL=/api`.
3. Runs `cdk deploy -c stage=staging --require-approval never` plus any extra arguments.
4. Prints the `StagingUrl` output.

Outputs are written to `cdk-outputs.json` like the other stages. The apps' `.env` files aren't synced, as with `e2e`.

**`pnpm infra:destroy <stage>`**, for every stage, after `cdk destroy`:

1. Deletes log groups named `/aws/lambda/MediaIngestion-<stage>-*`. These are the helper Lambdas' log groups that CloudFormation never owned, the leftover noted in `add-aws-dev-environment` D5.
2. Runs `cdk gc aws://<account>/<region> --unstable=gc --action=full --type=all --rollback-buffer-days=0 --created-buffer-days=0 --confirm=false` (flags checked at apply in CLI 2.1149, task 1.3). It must have both buffers at 0, because the images just pushed are less than a day old. It deletes the bootstrap bucket's files and ECR images that no deployed stack references, so the pushed images go. Assets of `dev` and other apps (`BasicApp`) stay referenced and untouched. `cdk gc` scans every CloudFormation stack in the account and region and keeps any asset a template references. It only deletes unreferenced ones. Because the creation buffer is 0, it must not run while another app in the same account is mid-deploy; destroy is only run by hand, so that's accepted. If it fails, destroy still succeeds and prints a warning.

**Not deleted:**

- the `prod/temporal/api_key` secret, which the developer owns;
- the Temporal Cloud namespace and its workflow history, which Temporal's retention removes.

**Alternatives:**

- (a) Give the stack its own ECR repository with `emptyOnDelete`. CDK's image assets always publish to the bootstrap repository, so this would need a third-party deployment construct.
- (b) Leave the leftovers and document them. That fails the removal requirement.

## Failure modes

| Failure                                 | What happens                                                                                                                                                                                                                          | Where it shows                                                                        |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Migration fails during deploy           | The `migrate` container exits non-zero, the new API task never starts serving, the circuit breaker rolls the service back, and the old task keeps serving. On a first deploy the deploy fails and CloudFormation rolls the stack back | `cdk deploy` output; the `migrate` log stream                                         |
| New API task fails its health check     | The circuit breaker rolls the service back to the previous task definition                                                                                                                                                            | `cdk deploy` waits, then reports the rollback; ECS service events                     |
| Temporal Cloud unreachable or key wrong | Worker: it can't connect at startup and exits, ECS restarts it, and the circuit breaker rolls back a new version. API: starting a workflow fails and the upload event is retried later (existing ingestion behavior)                  | Worker and API logs; jobs stay `queued` and the reconciler catches up once it's fixed |
| Secret `prod/temporal/api_key` missing  | The deploy script stops before `cdk deploy` with a message naming the secret                                                                                                                                                          | Deploy command output                                                                 |
| Docker not running                      | The deploy script stops before `cdk deploy`                                                                                                                                                                                           | Deploy command output                                                                 |
| `cdk gc` unavailable or failing         | Destroy still succeeds, and the cleanup step warns, naming what's left                                                                                                                                                                | Destroy command output                                                                |

## Risks / Trade-offs

- [Public sign-up on a public URL: anyone who finds the address can create an account and upload files up to 500 MB, which cost storage and transcoding] → The stage is short-lived and destroyed after each walkthrough, and the `cloudfront.net` address isn't advertised. A WAF IP allowlist or turning off sign-up is a follow-up if staging stays up longer.
- [Tasks in public subnets with public IPs] → No inbound rules (the worker) or load-balancer-only inbound (the API). The infra tests check the security groups.
- [Plain HTTP between CloudFront and the load balancer, carrying tokens and cookies] → The prefix list means only CloudFront can connect, and the traffic runs between CloudFront's edge and the AWS region. Accepted for a short-lived stage with test data. The VPC origin (D6 alternative a) or a custom domain with HTTPS to the load balancer removes it.
- [Any CloudFront distribution, not only ours, can reach the load balancer, because the prefix list covers all of CloudFront] → Someone would need the load balancer's DNS name and their own distribution, and the API still requires a valid token for everything but `/api/health` and sign-in. A secret origin header checked by a listener rule closes this if needed later.
- [Worker image of 1.44 GB] → The first task start pulls for about a minute. Accepted, and shrinking it is a separate change.
- [`cdk gc` is marked unstable] → It only deletes assets that no stack references. Fallback in D10.
- [Rate limits see CloudFront's IP, not the user's] → One user, so no effect. A `trust proxy` setting fixes it if more people ever share the stage.
- [The worker may start before the first migration] → Its work is retried (D7). After the first deploy, the schema always exists before a new worker starts.
- [The Temporal namespace is in us-west-2 and the stage in us-east-1: each worker poll and activity result crosses the country (about 65 ms round trip)] → Fine for a walkthrough, since a job makes tens of Temporal calls, which adds a few seconds at most. The alternatives are moving the stage to us-west-2, which means bootstrapping CDK there and copying the secret, or creating the namespace in us-east-1. Either is a config change later.
- [The Temporal namespace is shared by every staging deploy] → Workflow IDs include the job ID, and job IDs are UUIDs, so redeploys don't collide. Old workflows from destroyed stages remain until Temporal's retention period removes them.
- [Cost while deployed: about $2 to $3 per day (load balancer about $0.55, Fargate about $1.50, public IPv4 about $0.50, the database about $0.40)] → Destroy after each walkthrough. Nothing billable remains except the developer's secret.

## Found while applying

- **Role trust has confused-deputy conditions.** The ECS trust adds `aws:SourceAccount` (this account) and `aws:SourceArn` (`arn:aws:ecs:<region>:<account>:*`), as AWS recommends for `ecs-tasks.amazonaws.com`, so only this account's tasks can use the roles. The permission statements are unchanged, and a test pins that both trusts get identical policies.
- **`@repo/db` gets a test setup.** `resolveDatabaseUrl` is the package's first unit-tested module, so it gains Vitest and a `tsconfig.build.json` that leaves specs out of `dist/`, the same setup as `@repo/contracts`.
- **The env schemas wrap the objects.** `DATABASE_URL` is filled in by a `z.preprocess` step before validation, and the Temporal TLS default by a final `.transform`. Everything downstream keeps reading `DATABASE_URL` and `TEMPORAL_TLS` from `ConfigService` unchanged. A partial set of database fields is reported under the first missing key.
- **The web build prerenders the SPA shell in Node.** `lib/config.ts` runs at build time with no `window`, so it uses a placeholder origin there. Nothing calls the API during the prerender.
- **Context lookups stay out of git.** Synthesizing staging looks up the availability zones and the CloudFront prefix list (`pl-3b927c52` in us-east-1) into `infra/cdk.context.json`. That file holds the account ID, so it's git-ignored and Docker-ignored like `cdk-outputs.json`, and CDK looks the values up again on a fresh clone.
- **`infra:env` and `infra:check-access` refuse staging.** Both assume the roles with the developer's sign-in, which the staging roles don't trust. A deployed stage also runs its own apps.
- **Destroying staging may need the web build.** `cdk destroy` synthesizes the stack, which bundles `apps/web/dist/client`, so the destroy command builds it first when it's missing.
- **Database TLS encrypts without verifying the server.** postgres-js maps `sslmode=require` to `ssl: 'require'`: the connection is encrypted, but the RDS certificate isn't checked against the RDS CA. That's accepted for staging, with traffic inside the VPC. Verifying it would mean shipping the RDS CA bundle in the image and using `verify-full`.
- **The new destroy, checked on `e2e` (task 7.2).** After e2e passed 49/49 on a fresh `e2e` stage, `pnpm infra:destroy e2e --force` removed the stack, then deleted 8 helper log groups (2 from this run, plus 6 left by earlier runs). `cdk gc` then deleted 108 unused files (7.4 MB) from the bootstrap bucket and kept exactly one, the asset `MediaIngestion-dev` references.
- **The worker image needs the system's root certificates.** The first staging deploy failed: the worker exited at startup with `TransportError: … NativeCertsNotFound` and ECS's circuit breaker rolled the stack back, deleting the worker's log group with it. A second deploy with `--no-rollback` kept the logs. The worker's `NativeConnection` is Temporal's Rust core, which trusts only the operating system's root certificates, and the `node` slim image ships none. Locally the worker had never used TLS. The fix is `ca-certificates` in the worker's runtime stage. The API is unaffected: its client is Node's gRPC, which ships its own certificates. Lesson for a first deploy: keep `--no-rollback` until the stack has come up once, so failures leave their logs behind.
- **The web deploy's log group survived every destroy.** `WebDeployLogs` is owned by the stack and deleted by CloudFormation, but the `BucketDeployment` Lambda still runs for the delete and Lambda creates its log group again. Three were left, one per stack created. `pnpm infra:destroy` now deletes leftover groups under `<stack>-` as well as `/aws/lambda/<stack>-` (`infra/scripts/stage-cleanup.ts`); it runs only once the stack is gone.

## Migration Plan

- The `dev` and `e2e` stages are unchanged apart from the cleanup step on destroy and the `-c stage` context. The app settings default to today's behavior, so local runs and the e2e suite don't change.
- First staging deploy: `pnpm infra:deploy staging`. Rollback: CloudFormation rolls back a failed deploy, and `pnpm infra:destroy staging` removes the stage entirely.
