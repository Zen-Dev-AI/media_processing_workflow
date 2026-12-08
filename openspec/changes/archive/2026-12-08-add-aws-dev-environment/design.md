# Design

## Context

See proposal.md for why and what, and `specs/aws-environments/spec.md` for the required behavior. Upload, ingestion and job behavior (`openspec/specs/media-ingestion`, `openspec/specs/jobs`) do not change.

Current state, from the archived ingestion change (`openspec/changes/archive/2026-12-08-add-media-upload-ingestion/design.md`):

- LocalStack in `docker-compose.yml` provides S3, SQS and STS. An idempotent `ready.d` init script creates two environments, `ingest`/`media`/`ingest-events` and `-e2e` copies, with the settings from that change's D2.
- The API and worker build S3 and SQS clients from env (`AWS_ENDPOINT_URL`, `AWS_REGION`, optional `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE`). Keys are passed explicitly, because Nest's `ConfigModule` exposes only variables the Zod schema validates.
- The S3 and SQS code sits behind `UploadStorage`, `UploadEventSource` (API) and `MediaStorage`, `MediaProbe` (worker). Unit tests use fakes, or a real `S3Client` with a stubbed `send`.
- Missing objects are detected by HTTP 404 (`S3UploadStorage.headUpload`, `S3MediaStorage.promoteSource`). LocalStack never enforces IAM, so a 403 path has never been exercised.
- The e2e suite purges `ingest-events-e2e` in global setup and uses fixed 4 s waits to prove that no job appeared.
- The developer's machine has an IAM Identity Center (SSO) `default` profile with `AdministratorAccess` in `us-east-1`. The account already holds an unrelated CDK app (`BasicApp`).

Target topology:

```
  developer machine                                AWS account, us-east-1
  +----------------------------------+             +-------------------------------------+
  | docker compose: Postgres,        |             | stack MediaIngestion-dev            |
  |                 Temporal         |             |   IngestBucket  -- uploads/ -->     |
  |                                  |  assume     |   IngestQueue (30 s) --10--> DLQ    |
  | pnpm dev                         |  ApiRole    |   MediaBucket                       |
  |   api    --SSO default---------->+------------>|   ApiRole, WorkerRole               |
  |   worker --SSO default---------->+------------>|   outputs: names, URLs, role ARNs   |
  |   web    (browser POSTs upload ->+-- signed -->|                                     |
  |                                  |             | stack MediaIngestion-e2e            |
  | pnpm test:e2e (runner as you)    |             |   same resources, own names,        |
  |   e2e api / worker (e2e roles) ->+------------>|   CORS origin localhost:3100        |
  +----------------------------------+             +-------------------------------------+

  infra/ (CDK):  pnpm infra:deploy <stage>   -> cdk deploy + outputs file + env sync
                 pnpm infra:destroy <stage>  -> cdk destroy (buckets emptied first)
```

## Goals / Non-Goals

**Goals:**

- One definition of the ingestion resources, used by both stages.
- Every local run exercises the same least-privilege access a deployed app would get.
- No hand-copied names or ARNs, and no long-lived keys anywhere.
- A stage can be created and removed with one command each, and removal leaves nothing billable.
- The app code changes only where credentials are obtained. The storage, event and probe code stays as it is.

**Non-Goals:**

- Hardening for production: KMS keys, access logging, alarms, or consuming the dead-letter queue.
- Making the stack reusable as a library construct or publishing it.

## Decisions

### D1. Real AWS replaces LocalStack

Dev and e2e run against two real stages. LocalStack and its init script are removed in this change.

- **Alternatives:**
  - (a) Keep LocalStack for dev and e2e and use CDK only for AWS, with assertion tests pinning the shared settings. This keeps two definitions in step by hand, and IAM is still never enforced in daily work.
  - (b) Deploy the CDK stack into LocalStack with `cdklocal`. One definition, but LocalStack then needs CloudFormation, IAM, SSM and Lambda emulation, `docker compose up` alone no longer yields a working stack, and IAM is still not enforced.
  - (c) Synthesize and assertion-test the stack without deploying it anywhere. The cheapest option, but nothing is ever proven against AWS.
- **Why:** the user chose a dev AWS environment for a learning project. It removes the drift problem instead of managing it, and real IAM, S3 events and CORS are exercised on every run. The cost is a dependency on network and sign-in (see Risks).

### D2. CDK app layout: one stack class, one instance per stage

A new top-level workspace `infra/` (`@repo/infra`, added to `pnpm-workspace.yaml`):

```
infra/
├── bin/app.ts                          # entry: one MediaIngestionStack per stage
├── lib/
│   ├── config/stages.ts                # stage names and web origins
│   ├── constructs/private-bucket.ts    # PrivateBucket: private, TLS-only, encrypted, disposable
│   ├── constructs/upload-ingestion.ts  # landing bucket, event queue, DLQ, notification
│   ├── constructs/app-roles.ts         # ApiRole, WorkerRole (D4)
│   ├── constructs/prefixes.ts          # uploads/ and jobs/ key prefixes
│   └── stacks/media-ingestion-stack.ts # composes the constructs, emits outputs
├── scripts/sync-env.ts                 # pnpm infra:env <stage>
├── scripts/check-access.ts             # pnpm infra:check-access <stage> (D9)
├── test/                               # assertion tests (Vitest), one file per construct + the stack
│   └── support/cdk.ts                  # test stack and template lookup helpers
└── cdk.json                            # "app": "node dist/bin/app.js"
```

- **One construct per concern, the stack only composes them** (user request during apply). Each construct is tested on its own in a bare test stack; the stack test checks only the per-stage wiring (CORS origin, which resources each role points at, outputs). A later deployed stage can reuse `PrivateBucket`, `UploadIngestion` and the roles without the dev-only pieces.
- **Tests live in `infra/test/`, not next to the source** (user request), following the CDK project convention (`bin/`, `lib/`, `test/`). This is an exception to the repo's co-located `*.spec.ts` rule for this workspace only; the build compiles `bin/` and `lib/` only. Files keep the `.spec.ts` suffix used across the repo.
- `MediaIngestionStack` takes `{ stage: 'dev' | 'e2e', webOrigin }`. Both stages deploy to the account and region of the developer's SSO profile (`CDK_DEFAULT_ACCOUNT`/`CDK_DEFAULT_REGION`).
- The app compiles with the repo's TypeScript 7 `tsc` to `dist/`, and `cdk.json` runs the compiled JavaScript. This matches how the API and worker build without a TypeScript JS API. The spike (D12) confirms the CDK CLI is happy with this.
- Root scripts:
  - `pnpm infra:deploy <stage>`: `cdk deploy MediaIngestion-<stage> --outputs-file infra/cdk-outputs.json`, then the env sync from D8.
  - `pnpm infra:destroy <stage>`: `cdk destroy MediaIngestion-<stage>`.
  - `pnpm infra:env <stage>`: the env sync on its own.
- Turborepo runs build, typecheck, lint and test for `@repo/infra` like any workspace. Deploying is never part of `pnpm turbo build`.
- **Alternatives:**
  - (a) Put the stack under `packages/` or `apps/`. It is neither a shared library nor an app, and a top-level `infra/` is the common convention.
  - (b) Run the app through `tsx` or `ts-node`. That adds a TypeScript runtime that may lag TypeScript 7; compiled JavaScript has no such dependency.
  - (c) One stack per resource type. Pointless at this size, and a single stack keeps one outputs block and one `destroy`.

### D3. Resources and settings

The same settings as the LocalStack init script, now in CDK L2 constructs:

| Resource       | Settings                                                                                                                                                                                                                     |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `IngestBucket` | lifecycle: expire all objects after 1 day; CORS: `POST` from the stage's web origin, all headers, max age 3000 s; notification: `s3:ObjectCreated:*` with prefix `uploads/` to `IngestQueue`                                 |
| `MediaBucket`  | no lifecycle                                                                                                                                                                                                                 |
| Both buckets   | `BlockPublicAccess.BLOCK_ALL`, `enforceSSL: true`, S3-managed encryption, no versioning, `RemovalPolicy.DESTROY` with `autoDeleteObjects` (D5)                                                                               |
| `IngestQueue`  | visibility timeout 30 s, SQS-managed encryption, redrive to `IngestDlq` after 10 receives. The queue policy allows `sqs:SendMessage` from `s3.amazonaws.com` only for `IngestBucket`'s ARN (added by CDK's `SqsDestination`) |
| `IngestDlq`    | retention 14 days                                                                                                                                                                                                            |
| Outputs        | `IngestBucketName`, `MediaBucketName`, `IngestQueueUrl`, `IngestDlqUrl`, `ApiRoleArn`, `WorkerRoleArn`                                                                                                                       |

- Names are generated by CloudFormation (user decision). They are globally unique, and resources can be replaced without name clashes.
- **The notification uses `bucket.addEventNotification(..., new SqsDestination(queue), { prefix: 'uploads/' })`.** CDK implements it with a small custom-resource Lambda (`BucketNotificationsHandler`), and it orders the queue policy before the notification, which S3 checks when the notification is saved.
  - **Alternative:** the L1 `CfnBucket.notificationConfiguration`, with a hand-written queue policy and `DependsOn`. No Lambda, but the bucket name must be known before the bucket exists, which works against generated names.
  - **Why:** idiomatic CDK, and AWS runs the helper Lambda for free at this scale. The design records what it does, so it is not magic.
- **Encryption:** S3-managed and SQS-managed keys, so the roles need no KMS permissions. Customer-managed KMS keys are out of scope.

### D4. Per-app roles with explicit least-privilege policies

Each stage has `ApiRole` and `WorkerRole`. Their policies are written as explicit `PolicyStatement`s, matching the spec's access requirements:

| Role         | Actions                                                              | Resource                                    |
| ------------ | -------------------------------------------------------------------- | ------------------------------------------- |
| `ApiRole`    | `s3:PutObject` (sign uploads), `s3:GetObject` (HEAD)                 | `IngestBucket/uploads/*`                    |
|              | `s3:ListBucket` (404 instead of 403 for missing keys)                | `IngestBucket`, keys under `uploads/` (D12) |
|              | `sqs:ReceiveMessage`, `sqs:DeleteMessage`                            | `IngestQueue`                               |
| `WorkerRole` | `s3:GetObject` (copy source), `s3:DeleteObject`                      | `IngestBucket/uploads/*`                    |
|              | `s3:PutObject` (copy target), `s3:GetObject` (HEAD, signed read URL) | `MediaBucket/jobs/*`                        |
|              | `s3:ListBucket`                                                      | each bucket, keys under its prefix (D12)    |

- **Signing counts as acting.** A signed upload form or read URL only works if the signer's role allows the action. That is why the API needs `s3:PutObject` even though the browser uploads, and why the worker needs `s3:GetObject` for the URL ffprobe reads.
- **`s3:ListBucket` decides 403 versus 404.** Without it, S3 answers a HEAD on a missing key with 403, which the storage code would treat as a retryable error. The spec's "Missing files are reported as missing" requirement depends on this.
- **Trust policy:** `AccountRootPrincipal`. Any identity in the account that IAM allows to call `sts:AssumeRole` (here, the developer's SSO admin role) may assume the role. A deployed stage (see "Later: full deployment") swaps in `ecs-tasks.amazonaws.com` as the principal and keeps the permission statements unchanged. The roles are kept separate from any compute for this reason.
- **Alternatives:**
  - (a) CDK grant helpers (`bucket.grantReadWrite(role, 'uploads/*')`). Less code, but the grants are broader than needed (`s3:GetObject*`, `s3:List*`, `s3:Abort*`) and hide what is granted, which is the point of learning this.
  - (b) Trust the exact SSO role ARN. Tighter, but Identity Center role names carry a random suffix and change when the permission set is reprovisioned.

### D5. `cdk destroy` removes everything

- Buckets: `RemovalPolicy.DESTROY` with `autoDeleteObjects: true`. CDK adds a custom-resource Lambda that empties a bucket before CloudFormation deletes it, so non-empty buckets do not block deletion.
- Queues and roles are deleted by default.
- **Known leftovers** (not billable, documented):
  - the CloudWatch log groups the two helper Lambdas create when they first run (CloudFormation did not create them, so it does not delete them);
  - the shared `CDKToolkit` bootstrap stack, which other CDK apps in the account (such as `BasicApp`) also use.
  - `docs/running-locally.md` lists the command that deletes the log groups.
- **Verified (task 2.5):** `pnpm infra:destroy dev` on a stack whose buckets held 21 files removed the stack and every bucket, queue, role and helper Lambda. The only leftovers were the two empty helper log groups (`/aws/lambda/MediaIngestion-<stage>-BucketNotificationsHandler…` and `…-CustomS3AutoDeleteObjectsCustom…`). They are removed with (PowerShell, documented in `docs/running-locally.md`):

  ```
  aws logs describe-log-groups --log-group-name-prefix /aws/lambda/MediaIngestion-<stage> --query "logGroups[].logGroupName" --output text |
    ForEach-Object { $_ -split '\s+' } | Where-Object { $_ } |
    ForEach-Object { aws logs delete-log-group --log-group-name $_ }
  ```

- **Alternative:** `RemovalPolicy.RETAIN`, the safe default for production data. Wrong for a disposable dev stage, and the user asked for single-command teardown.

### D6. Apps assume their role in code from a role ARN in env

The S3 and SQS clients in both apps get credentials from `fromTemporaryCredentials` (`@aws-sdk/credential-providers`):

```
AWS_PROFILE=default          # the developer's SSO profile: the source credentials
AWS_ROLE_ARN=<ApiRoleArn>    # from stack outputs, written by pnpm infra:env
AWS_REGION=us-east-1

clients get: fromTemporaryCredentials({
               params: { RoleArn: AWS_ROLE_ARN, RoleSessionName: 'media-api' },
               masterCredentials: fromNodeProviderChain({ profile: AWS_PROFILE }) })
```

- With `AWS_ROLE_ARN` unset, the clients use the default provider chain unchanged. That is how a deployed task picks up its task role.
- `AWS_PROFILE` and `AWS_ROLE_ARN` are declared in both env schemas, since `ConfigModule` exposes only declared variables (archived D3 finding). `AWS_ENDPOINT_URL`, `S3_FORCE_PATH_STYLE`, `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` are removed.
- The role session name (`media-api`, `media-worker`, `media-e2e-api`, ...) shows in CloudTrail, so app calls can be told apart from the developer's own. It is `AWS_ROLE_SESSION_NAME` in each env schema, defaulting to `media-api` / `media-worker`; the e2e config overrides it.
- Each SDK client caches its own temporary credentials, so the API (S3 and SQS clients) holds two role sessions. Harmless: one extra `AssumeRole` per client per hour.
- **Verified on `dev` (tasks 4.1 to 4.3):** CloudTrail shows `AssumeRole` by session `media-api` into `ApiRole` and `media-worker` into `WorkerRole`. A browser upload from `http://localhost:3000` went straight to the landing bucket (204, real CORS), and the job ended `succeeded` with metadata; `not-media.mp4` declared as `video/mp4` ended `failed` with the unsupported-media message after one probe attempt.
- `ConfigModule` is given a Zod `validate` function, which strips undeclared keys, and only the validated result is copied to `process.env`. Leftover LocalStack keys in a developer's `.env` therefore never reach the SDK (checked in `@nestjs/config` 12.1). Starting an app with `node --env-file=.env` would bypass this, which the project's scripts do not do.
- Temporary credentials last one hour and are refreshed automatically. The SSO session that backs them lasts as long as the Identity Center setting (8 hours by default).
- **Alternative:** profiles in `~/.aws/config` with `role_arn` and `source_profile`, which needs no app code. **Rejected:** role ARNs are generated (D3) and change when a role is replaced. Profiles would be per-stage, hand-maintained copies of stack outputs, the very thing D8 avoids.

### D7. Interfaces and stand-ins after LocalStack is gone

| Interface           | Used in unit tests                                      | Dev and e2e                                    |
| ------------------- | ------------------------------------------------------- | ---------------------------------------------- |
| `UploadStorage`     | fake, or `S3Client` with stubbed `send`                 | `S3UploadStorage` against the stage's S3       |
| `UploadEventSource` | fake                                                    | `SqsUploadEventSource` against the stage's SQS |
| `MediaStorage`      | `S3Client` with stubbed `send`                          | `S3MediaStorage` against the stage's S3        |
| `MediaProbe`        | recorded JSON, plus real ffprobe on a local HTTP server | `FfprobeMediaProbe` (unchanged)                |

There is no longer a local stand-in for S3 and SQS at runtime. This deliberately reverses the project rule "every external service has a local stand-in" for storage and events. Unit tests still need no network.

### D8. Stack outputs reach the apps through one script

- `cdk deploy --outputs-file infra/cdk-outputs.json` writes every deployed stage's outputs, keyed by stack name. The file is git-ignored because it contains the account ID.
- `pnpm infra:env <stage>` reads it and updates only its managed keys in `apps/api/.env` and `apps/worker/.env`, leaving every other line as it is:
  - `INGEST_BUCKET`, `MEDIA_BUCKET`, `INGEST_QUEUE_URL`, `AWS_ROLE_ARN`, `AWS_REGION`, `AWS_PROFILE`;
  - each app gets only the keys it reads: the API has no `MEDIA_BUCKET`, the worker no `INGEST_QUEUE_URL`, and each gets its own role ARN;
  - `AWS_REGION` is read from the queue URL (`sqs.<region>.amazonaws.com`), so the stack needs no extra output; `AWS_PROFILE` is the developer's current `AWS_PROFILE`, or `default`;
  - existing keys are replaced in place, missing ones appended under a `# Managed by pnpm infra:env` comment, and the file's line endings are kept;
  - the stage is usually `dev`. `pnpm infra:deploy` runs the sync only for `dev`: deploying `e2e` must not repoint the local apps, and the e2e suite reads the outputs file itself.
- The e2e Playwright config reads the `MediaIngestion-e2e` entry from the same file at load time and passes the values to the e2e API and worker.
- **Alternatives:**
  - (a) The apps read names from SSM Parameter Store at startup. Extra permissions, an extra network call on every start, and harder offline unit tests.
  - (b) Fixed bucket names built from stage and account. Readable, but breaks replacement, and someone still has to copy the role ARNs.
  - (c) Copying by hand. Error-prone, and this is the problem the script exists to solve.

### D9. Verifying the roles

- **Assertion tests** (`infra/test/`, Vitest, offline): `Template.fromStack` checks every D3 setting per construct, the exact policy documents in D4, and each stage's wiring. A policy change then shows up as a test diff.
- **Live access check** (`pnpm infra:check-access <stage>`, needs sign-in and a deployed stage): assumes each role and attempts each spec scenario. It covers the allowed actions, and the denials: API reads `MediaBucket`, API writes outside `uploads/`, worker reads the queue, worker deletes under `jobs/`. It also checks that a HEAD on a missing key returns 404. It prints a pass/fail table, and is run after each deploy and in the final verification.
  - It assumes the roles exactly as the apps do (`fromTemporaryCredentials` chained from the developer's profile), so it also proves the D6 credential path.
  - 22 checks: the allowed and denied actions for both roles, the 404s on missing keys, an anonymous read and a signed read over plain HTTP (both denied, the "Storage is private" scenarios).
  - **Safe while the apps run:** its files are named `uploads/check-access-…`, which the API ignores because the key holds no job ID. `DeleteMessage` is checked with a made-up receipt handle (IAM is evaluated first, so `ReceiptHandleIsInvalid` means allowed). `ReceiveMessage` uses visibility timeout 0, so any message goes straight back. The developer's credentials delete what it stored, since the worker may not delete job files.
  - First run on `dev` (2026-12-08): all 22 passed.
- **E2E** exercises the allowed paths under real roles on every run.

### D10. E2E against the `e2e` stage

- **Global setup:**
  1. Calls `sts:GetCallerIdentity` with the developer's profile. If that fails, it stops with "Sign in to AWS: aws sso login".
  2. Reads the `MediaIngestion-e2e` outputs and checks the ingest bucket exists (`HeadBucket`). If not, it stops with "Deploy the e2e stage: pnpm infra:deploy e2e".
  3. Creates and migrates `app_db_test`, as today.
  4. Deletes leftover objects under `uploads/` in the e2e ingest bucket.
- **Purging the queue is dropped.** On SQS, `PurgeQueue` may take up to 60 s and can delete messages sent during that time, so it would eat the first tests' events. Stale events from an earlier run are harmless once their uploads are deleted, because an event for a missing object creates no job (media-ingestion spec).
- **Credentials:** the test runner uses the developer's SSO profile (cleanup and sending duplicate events by hand), while the e2e API and worker assume the `e2e` stage's roles. Test tooling is not an app, so it needs no role of its own.
- **Timing:** real S3 delivers events in about a second, sometimes more. The spike (D12) measures delivery; `NO_JOB_WAIT_MS` and `FINAL_STATUS_TIMEOUT_MS` are set from the results with margin.

### D11. Removing LocalStack and the local-first rule

- **Removed:**
  - the `localstack` service and healthcheck in `docker-compose.yml`, and `docker/localstack/`;
  - `LOCALSTACK_AUTH_TOKEN` and `LOCALSTACK_PORT` in the root `.env.example`;
  - the LocalStack env keys in the app `.env.example` files;
  - those keys in `turbo.json` `globalEnv`.
- **Updated:**
  - `CLAUDE.md` and `openspec/config.yaml`: the "everything must run locally" and "local stand-in for every service" rules become "local apps, AWS dev stages for storage and events; unit tests stay offline";
  - `docs/architecture.md`: topology and the ingestion diagram;
  - `docs/running-locally.md`: SSO, bootstrap, deploy, env sync, teardown and troubleshooting;
  - `docs/testing.md`: e2e prerequisites and setup.
- The developer's local `.env` files keep working after `pnpm infra:env`. The old LocalStack keys are ignored, because the schema no longer declares them.

### D12. Spike before building on it

A throwaway script against a deployed `dev` stage, not committed. If any check fails, the design is revised with the user before work continues. It checks:

1. The TypeScript 7-compiled CDK app synthesizes and deploys; `cdk destroy` removes the stack, and the leftovers match D5.
2. A signed POST created with `ApiRole`'s temporary credentials uploads `clip.mp4` over HTTPS. The form then carries `X-Amz-Security-Token`. Storage still rejects a wrong content type and an oversize file.
3. Under each role, a HEAD on a missing key returns 404:
   - first with `s3:ListBucket` restricted by an `s3:prefix` condition;
   - if that returns 403 (the condition key is absent on HEAD requests), with an unconditioned `s3:ListBucket` on the bucket. Keys hold only job UUIDs, so listing them reveals nothing sensitive.
   - The policy in D4 is fixed to whichever works.
4. S3-to-SQS delivery time for 20 uploads (median and maximum), which sets the e2e timeouts.
5. ffprobe reads the HTTPS signed URL that `WorkerRole` creates.

**Results (2026-12-08, `MediaIngestion-dev` in us-east-1):** every check passed on the first run.

1. TypeScript 7 output works: `cdk.json` runs `node dist/bin/app.js` (ESM importing CommonJS `aws-cdk-lib`), `cdk synth` and `cdk deploy` succeed. No TypeScript 6 fallback is needed. Destroy is task 2.5.
2. The `ApiRole`-signed POST carries `X-Amz-Security-Token` and uploads `clip.mp4` (204). A mismatched `Content-Type` gets 403 `AccessDenied`, a file over the declared size 400 `EntityTooLarge`.
3. **The prefix-conditioned `s3:ListBucket` is enough:** a HEAD on a missing key returns 404 for `ApiRole` (ingest `uploads/`) and `WorkerRole` (ingest `uploads/`, media `jobs/`). D4 keeps the `s3:prefix` condition; the unconditioned fallback is not needed. `infra:check-access` re-checks the 404 on every run, so a change in S3's behavior would show up there.
4. Delivery for 20 uploads: all 20 received, min 271 ms, median 837 ms, max 1286 ms (measured from the POST's response to `ReceiveMessage` with 20 s long polling).
5. `WorkerRole` copies the upload to `jobs/<id>/source` and deletes it; a repeated promote then sees the upload missing (404). ffprobe reads the `WorkerRole`-signed HTTPS read URL (`clip.mp4`: 1.0 s, 2 streams) with the apps' `-protocol_whitelist`.

Also observed: S3 sends one `s3:TestEvent` message when the notification is created. The API already recognizes and skips it (`parseS3Message`), so it does not go to the dead-letter queue.

## Failure modes

| Failure                                            | What happens                                                                                                                                                                                               | Where it shows                                                                                    |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| SSO session expired while the apps run             | `POST /uploads` fails with 500; the consumer logs credential errors and backs off 5 s, and events stay queued (redriven to the DLQ after 10 receives); worker activities retry 5 times, then the job fails | upload form shows "Upload failed"; a job may end `failed` with the credentials error's first line |
| Missing permission (a policy bug)                  | the action fails with `AccessDenied`; activities retry, then the job fails; the consumer retries through SQS                                                                                               | the job error message names the denied action; `infra:check-access` reports it                    |
| Stage not deployed or destroyed while the apps run | `NoSuchBucket` / `NonExistentQueue` errors, retried as above                                                                                                                                               | API and worker logs, failed jobs                                                                  |
| Event delivery slower than usual                   | the job appears later; nothing is lost                                                                                                                                                                     | the job shows up after a delay                                                                    |
| E2E run without sign-in or stage                   | global setup stops before any test                                                                                                                                                                         | message naming `aws sso login` or `pnpm infra:deploy e2e` (spec)                                  |
| `cdk destroy` while a job is processing            | that job fails (source missing); later events are lost with the queue                                                                                                                                      | failed job; expected for a teardown                                                               |

No retry or failure semantics of the jobs themselves change. Everything above reaches the UI through the existing paths (`toSafeErrorMessage`, upload form errors).

## Risks / Trade-offs

- **[Online and signed in for the upload path]** → Unit tests stay offline. The docs and the e2e setup check name the exact fix (`aws sso login`), and the failure modes above degrade to retries, not lost data.
- **[Real-account blast radius]** → Apps run as least-privilege roles, and only the deploying developer uses admin. Stack names are prefixed `MediaIngestion-`, so they cannot touch `BasicApp`.
- **[Forgotten stacks]** → Cost is about zero (S3 and SQS at test volume, the ingest lifecycle rule, long polling within the free tier). `pnpm infra:destroy` removes a stage in one command.
- **[`s3:ListBucket` scope]** → The spike decides between a prefix-conditioned and an unconditioned grant (D12). The worst case lists UUID keys only.
- **[Slower, network-dependent e2e]** → Timeouts are set from measured delivery times. The suite still runs sequentially against its own stage.
- **[Helper Lambdas from CDK]** → Documented in D3 and D5. They run only during deploy and destroy.
- **[Toolchain: CDK with TypeScript 7 and ESM]** → Spike item 1. The fallback is building the CDK app with the TypeScript 6 compiler in `infra/` only.

## Migration Plan

1. The developer signs in, checks or runs `cdk bootstrap` once, then `pnpm infra:deploy dev` and `pnpm infra:deploy e2e`.
2. Merge the code changes. `pnpm infra:env dev` rewrites the managed keys in the local `.env` files.
3. `docker compose up -d --wait` no longer starts LocalStack. Remove the old container with `docker compose down --remove-orphans`.
4. **Rollback:** revert the merge and run `pnpm infra:destroy dev` and `pnpm infra:destroy e2e`. LocalStack's state was never persisted, so nothing needs migrating back.

Jobs in the dev database whose source files lived in LocalStack keep their metadata but lose their files. That is acceptable for dev data, and new uploads go to AWS.

## Later: full deployment

Not part of this change. The user decided (2026-12-08) that a later deployed stage runs the whole system in AWS, with Temporal Cloud for orchestration. This change is shaped so that stage reuses its pieces:

```
  AWS (deployed stage, e.g. "staging")
  +-------------------------------------------------------------------+
  |  CloudFront + S3 ---- web (static SPA build)                      |
  |        |  HTTPS                                                    |
  |        v                                                           |
  |  ALB --> ECS Fargate: api     (task role = ApiRole)                |
  |          ECS Fargate: worker  (task role = WorkerRole, has FFmpeg) |
  |                |   \--> MediaIngestionStack (this change)          |
  |                v                                                   |
  |          Aurora Serverless v2 Postgres (secret in Secrets Manager) |
  +-------------------------------|-----------------------------------+
                                  v
                            Temporal Cloud
```

**What carries over unchanged:**

- `MediaIngestionStack`: buckets, queues and their settings; a deployed stage is one more instance.
- The roles' permission statements. Only the trust policy changes (D4).
- The credential code (D6). On ECS `AWS_ROLE_ARN` is unset, so the default chain picks up the task role.
- The storage, event and probe code and its interfaces.
- Local dev. Developers keep running the apps locally against the `dev` stage, with the Temporal dev server in Docker.

**Decisions already made:**

- **Temporal Cloud, not self-hosted Temporal.** Self-hosting on ECS was rejected on 2026-12-07 for its operations load. Temporal Cloud is pay-as-you-go (checked 2026-12-08: no base fee, about $50 per million actions, $150 trial credits). A job is roughly 5 to 10 actions, so dev-scale use costs cents a month. The API and worker connect with an API key or mTLS certificate held in Secrets Manager; the Temporal address and namespace come from env as today.
- **Aurora Serverless v2 (PostgreSQL), not provisioned RDS.** It scales to zero capacity when idle, so the database costs almost nothing between short test sessions.
- **No NAT gateways** (about $32 a month each, billed even when idle). Tasks reach AWS services and Temporal Cloud through public subnets or VPC endpoints; the deployed-stage change picks which.
- **Short-lived stage.** The deployed stage is deployed for a test session and torn down right after, never left running. A running stage costs roughly $50 to $100+ a month (ALB, Fargate, Aurora, Temporal Cloud), so it is billed by the hour it exists.
- **No database snapshot on teardown.** The Aurora cluster uses `RemovalPolicy.DESTROY` (CDK's default for clusters is `SNAPSHOT`, which would leave a billed snapshot), and the stage's data is disposable. `cdk destroy` leaves nothing billable, as in D5.

**Follow-up changes, in order:**

1. **Authentication.** Today anyone who can reach the API can upload. A public stage needs sign-in (for example Cognito) first. This changes app behavior, so it gets its own spec changes. Note for that change: explore NestJS auth together with `@nestjs/authorization` for permissions (user note, 2026-12-08; not yet evaluated).
2. **Containerize the apps.** Dockerfiles for the API and worker (the worker image includes FFmpeg). Testable locally with Docker.
3. **Deployed stage.** VPC without NAT gateways, Aurora Serverless v2, ECS Fargate services, ALB, CloudFront for the web build, and Temporal Cloud wiring. ECS task definitions get their env directly from CDK; `pnpm infra:env` stays local-only. The ingest bucket's CORS origin becomes the CloudFront domain. Migrations run as a one-off task at deploy time or on API start.
4. **CI/CD.** GitHub Actions deploys through OIDC, and e2e runs against `staging`.

**Decisions left for those changes:**

- Public subnets versus VPC endpoints for outbound access without NAT.
- Where migrations run: a one-off task at deploy time, or on API start.
