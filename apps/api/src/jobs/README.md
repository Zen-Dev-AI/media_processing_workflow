# `jobs/`

Reading jobs, playing their HLS streams, and approving or rejecting them. Nothing here changes a job directly: reads come from Postgres, and a review goes to the job's workflow.

## Files

| File                           | What it does                                                        |
| ------------------------------ | ------------------------------------------------------------------- |
| `jobs.controller.ts`           | The routes below                                                    |
| `jobs.service.ts`              | List, detail with signed links, review and its error mapping        |
| `job-reviewer.ts`              | Sends the decision to the workflow as an Update                     |
| `hls-playlists.service.ts`     | Serves playlists, with every segment signed                         |
| `job-workflow.starter.ts`      | Starts `processJob`; used by [`ingestion/`](../ingestion/README.md) |
| `../storage/output-storage.ts` | The `OutputStorage` interface: read text, sign a read link          |

| Route                                     | Answers                                                             |
| ----------------------------------------- | ------------------------------------------------------------------- |
| `GET /jobs`                               | A page of jobs, newest first, with `nextCursor`                     |
| `GET /jobs/:id`                           | The job, its ten steps and links to the outputs that exist          |
| `GET /jobs/:id/hls/master.m3u8`           | The stored master playlist                                          |
| `GET /jobs/:id/hls/:rendition/index.m3u8` | The rendition's playlist, each segment as a signed link             |
| `POST /jobs/:id/review`                   | The decided job, 202 while it is being saved, or 400, 404, 409, 503 |

## Data flow

```text
GET /jobs/:id --> Postgres (job + steps) --> sign a link per succeeded output

player --> master.m3u8 (API) --> 360p/index.m3u8 (API) --> segments (S3, signed)

POST /jobs/:id/review --> Update submitReview --> workflow validates, records
                      <-- the workflow's own answer
```

## Key code

### Signing the segments

From `hls-playlists.service.ts`:

```ts
private async signSegments(playlist: string, prefix: string) {
  const lines = playlist.split('\n');
  const signed = await Promise.all(
    lines.map(async (line) => {
      const uri = line.trim();
      if (uri === '' || uri.startsWith('#')) return line;
      if (!SEGMENT_FILE.test(uri)) {
        throw new Error(`Unexpected segment URI in ${prefix}: ${uri}`);
      }
      return this.outputs.signReadUrl(
        `${prefix}${uri}`,
        OUTPUT_LINK_TTL_SECONDS,
      );
    }),
  );
  return signed.join('\n');
}
```

A signed link covers one object. A player resolves segment names against the playlist's URL and drops the signature, so a signed playlist alone can't play. Here the API serves the text and S3 still serves the bytes.

### A review waits twice

From `job-reviewer.ts`:

```ts
const update = await connection.withDeadline(
  Date.now() + REVIEW_ACCEPT_DEADLINE_MS,
  () =>
    // Workflow ID = job id (walking-skeleton D5).
    workflow
      .getHandle(jobId)
      .startUpdate<ProcessJobResult, [SubmitReviewInput]>(
        SUBMIT_REVIEW_UPDATE,
        {
          args: [review],
          updateId: reviewUpdateId(review),
          waitForStage: 'ACCEPTED',
        },
      ),
);
```

First for the workflow to accept the decision, then up to 3 seconds for `update.result()`. An accepted decision will be recorded, so if the second wait ends early the route answers 202, not an error. `refusalOf` turns the workflow's refusals into 409 or 400. If nothing accepts the decision in time, the answer is 503.

### Paging by position

From `jobs.service.ts`:

```ts
const { limit, cursor } = query;
const rows = await this.db
  .select()
  .from(jobs)
  .where(
    cursor
      ? sql`(${jobs.createdAt}, ${jobs.id}) < (select c.created_at, c.id from ${jobs} c where c.id = ${cursor})`
      : undefined,
  )
  .orderBy(desc(jobs.createdAt), desc(jobs.id))
  .limit(limit + 1);
const page = rows.slice(0, limit);
return {
  jobs: page.map(toJob),
  nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
};
```

The cursor is the last job's ID, and the query compares `(created_at, id)`. New jobs arriving at the top don't shift the next page, as they would with `OFFSET`. Asking for one row extra says whether another page exists.

## Not obvious from the code

- **Whether an output exists is read from its step**, never from S3. A step is marked succeeded only after its file is stored.
- **A malformed ID gets the same 404** as an unknown one.
- **A refused decision also passes the first wait.** `startUpdate` returns normally for it. The refusal is only in the result.
- **The update ID is a hash of the decision, note and reviewer.** The same decision sent again joins the first. With one ID per job, Temporal would answer a reject with the earlier approve.
- **The 202 body is the job as it was read before**, because Postgres may be what is down.
- **Links last an hour**, so a page left open longer needs a reload.

## Try it

In `hls-playlists.service.ts`, change `!rendition || !succeeded.has(rendition.step)` to `!rendition`. Predict the answer for a skipped 1080p rendition. Then run:

```bash
pnpm --filter @repo/api exec vitest run src/jobs
```

<details><summary>What happens</summary>

Two tests fail. A failed rendition answers 200 with a playlist, and a skipped one answers 500, because the file it tries to read was never made.

</details>

## Related

- Ideas: [Media delivery](../../../../concepts/08-media-delivery.md), [Workflow orchestration](../../../../concepts/05-workflow-orchestration.md)
- The other side of the Update: [`workflows/`](../../../worker/src/workflows/README.md)
- The player: [`jobs/$jobId`](../../../web/src/pages/_signed-in/jobs/$jobId/README.md)
