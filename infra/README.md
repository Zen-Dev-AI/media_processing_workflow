# `infra/`

The AWS side, as a CDK app: one stack class, deployed once per stage. How to deploy and remove a stage is in [Running locally](../docs/running-locally.md#aws-dev-stage-s3-and-sqs).

## Files

| File                                                                                                                     | What it does                                                 |
| ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| `bin/app.ts`                                                                                                             | Entry: builds the stage named by `-c stage=`                 |
| `lib/config/stages.ts`                                                                                                   | The stages and their settings                                |
| `lib/stacks/media-ingestion-stack.ts`                                                                                    | Puts the constructs together and writes the outputs          |
| `lib/constructs/upload-ingestion.ts`                                                                                     | Ingest bucket, upload queue, dead-letter queue               |
| `lib/constructs/analysis-events.ts`                                                                                      | The rule and queue for Transcribe's events                   |
| `lib/constructs/app-roles.ts`                                                                                            | `ApiRole` and `WorkerRole`: exactly what each app may do     |
| `lib/constructs/private-bucket.ts`                                                                                       | The bucket settings every bucket shares                      |
| `lib/constructs/stage-network.ts`, `api-load-balancer.ts`, `web-distribution.ts`, `stage-database.ts`, `app-services.ts` | Staging only: the parts that run the apps                    |
| `scripts/`                                                                                                               | Deploy, destroy with cleanup, `.env` sync, live access check |
| `test/`                                                                                                                  | Assertions on the generated template; no AWS account needed  |

| Stage     | Holds                                                   | Used by                      |
| --------- | ------------------------------------------------------- | ---------------------------- |
| `dev`     | Buckets, queues, roles                                  | `pnpm dev`                   |
| `e2e`     | The same, separate                                      | `pnpm test:e2e`              |
| `staging` | The same, plus everything needed to run the apps in AWS | Walkthroughs, then destroyed |

## Data flow

Staging:

```text
browser --HTTPS--> CloudFront
                    +- /*     --> S3 web bucket (/index.html for app routes)
                    +- /api/* --> load balancer (CloudFront only)
                                    --> API task ----> RDS PostgreSQL
                                                 ----> Temporal Cloud
                     worker task (no inbound) -------> RDS, Temporal Cloud, S3
```

## Key code

### Permissions follow the signer

From `lib/constructs/app-roles.ts`:

```ts
// Signing counts as acting: a signed upload works only if the
// signer may PutObject. GetObject covers HEAD on an upload.
allow(
  'SignAndInspectUploads',
  ['s3:PutObject', 's3:GetObject'],
  [props.ingestBucket.arnForObjects(`${UPLOADS_PREFIX}*`)],
),
```

From `lib/constructs/app-roles.ts`:

```ts
// Sign read links to outputs and read HLS playlists. Sources
// (jobs/<id>/source) stay out of reach, and the API never writes.
allow(
  'ReadJobOutputs',
  ['s3:GetObject'],
  [props.mediaBucket.arnForObjects(JOB_OUTPUTS_PATTERN)],
),
```

A signed link works only if whoever signed it may do the thing itself. So the API needs `PutObject` for uploads it never makes, and it can't sign a link to a source file, because it may read `outputs/` only.

### One role per app, locally too

From `../apps/api/src/aws/aws-credentials.ts`:

```ts
  const source = fromNodeProviderChain(
    options.profile ? { profile: options.profile } : {},
  );
  if (!options.roleArn) return source;
  return fromTemporaryCredentials({
    params: {
      RoleArn: options.roleArn,
      RoleSessionName: options.roleSessionName,
    },
    masterCredentials: source,
    clientConfig: { region: options.region },
  });
}
```

On your machine each app assumes its own role from your sign-in, so a missing permission shows up in development. On staging `AWS_ROLE_ARN` is unset, and the default chain finds the task's role.

### Migrating before serving

From `lib/constructs/app-services.ts`:

```ts
api.addContainerDependencies({
  container: migrate,
  condition: ContainerDependencyCondition.SUCCESS,
});
```

A `migrate` container runs first in each new API task. The API container starts only if it succeeds, and a failed rollout is rolled back.

## Not obvious from the code

- **Everything is disposable.** Buckets are emptied and the database is deleted without a snapshot. Don't put real data here.
- **Resource names are generated**, and reach the apps as stack outputs. `pnpm infra:env dev` writes them into the `.env` files.
- **No NAT gateway.** Staging's tasks have public IPs for outbound calls. Security groups allow the load balancer in to the API, and nothing in to the worker.
- **Secrets stay out of the template.** ECS reads them from Secrets Manager when a task starts.
- **The load balancer checks `/api/health`**, which doesn't touch the database. An outage there shouldn't restart healthy tasks.
- **The heartbeat (15 s) must stay below CloudFront's read timeout (60 s)**, or live updates drop.
- **`cdk destroy` leaves things behind**: helper Lambda logs and pushed images. `pnpm infra:destroy` removes those too.

## Try it

In `lib/constructs/app-roles.ts`, change `arnForObjects(JOB_OUTPUTS_PATTERN)` to ``arnForObjects(`${JOBS_PREFIX}*`)``. What could the API now hand out? Then run (no AWS needed):

```bash
pnpm --filter @repo/infra exec vitest run app-roles
```

<details><summary>What happens</summary>

One test fails: the role's policy is compared in full, so any wider permission needs a deliberate change to the test. The API could now sign links to original source files.

</details>

## Related

- The idea: [Security](../concepts/09-security.md), [Scaling and evolution](../concepts/11-scaling-and-evolution.md)
