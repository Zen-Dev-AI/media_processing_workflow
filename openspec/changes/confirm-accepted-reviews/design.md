# Design

## Reproduced

The real `JobReviewer` against the real `processJob`, with `markReviewed` failing until the database is back: the first approve fails after 10 s with `WorkflowUpdateRPCTimeoutOrCancelledError`, the same approve again is refused as not awaiting review, and the run ends `succeeded` with one approve saved.

What a resend does isn't in Temporal's docs, so it was measured on a dev server (`temporalio/temporal:1.10.1`):

| Sent                                          | Answer                                                |
| --------------------------------------------- | ----------------------------------------------------- |
| Same ID while the first is being saved        | Joins the first                                       |
| Same ID with a **different** decision         | Joins the first; the new decision is silently ignored |
| Same ID after the run closed                  | The first one's result                                |
| Same ID after it was refused                  | Checked again as a new Update                         |
| A refused Update, waiting only for acceptance | Returns normally; the refusal is only in its result   |
| No worker, and the client gives up after 3 s  | The Update still goes through when the worker is back |

## Decisions

### D1: Wait for acceptance, then briefly for the result

`startUpdate` with `waitForStage: 'ACCEPTED'` and a 10 s deadline, then the handle's `result()` with a 3 s deadline. Once a decision is accepted it is in the run's history and will be saved, so a failure to read the result is not a failure of the review.

- _Only wait for acceptance:_ refused decisions would look accepted, and every review would answer before it is saved.
- _Keep `executeUpdate`:_ its timeout doesn't say whether the decision was accepted.

### D2: The Update ID is made from the decision

A SHA-256 of the decision, the note and the reviewer. The same decision sent again joins the first; anything different is a new Update, which the validator refuses once one was accepted.

- _One ID per job:_ a reject after an approve would get the approve's answer.
- _An ID from the browser:_ it is lost on a reload, which is when people try again.

### D3: 202 for accepted but not saved

The body is the job as it was read before the decision was sent. It isn't read again, because Postgres may be what is down. The page shows that the decision is being saved and turns the buttons off. It doesn't store the body: the live update, or polling, brings the saved job.

- _200 with a flag in the body:_ needs a contract change for what the status code already says.

### D4: Test the API against a stand-in workflow

`apps/api` can't import the worker's workflow. Its tests run `JobReviewer` on Temporal's time-skipping server with a small workflow that has the same Update and refusals. This adds `@temporalio/testing`, `@temporalio/worker` and `@temporalio/workflow` as dev dependencies, at the worker's versions. They aren't in the production image.

## Failure modes

| Situation                                        | API                       | Afterwards                                                   |
| ------------------------------------------------ | ------------------------- | ------------------------------------------------------------ |
| Accepted, Postgres down or slow                  | `202`                     | `markReviewed` retries; the page updates once it's saved     |
| Worker down or slow, or Temporal unreachable     | `503`, safe to send again | Goes through when the worker is back, if it reached Temporal |
| A different decision after one was accepted      | `409`                     | The first decision stands                                    |
| Two different decisions while the worker is down | `503` for both            | The first to be accepted stands; the page shows which        |
| The run is stopped after accepting               | `503`                     | The reconciler sets the job's outcome                        |
