# Proposal

## Why

A reviewer can get an error although their decision counted. The API waits up to 10 seconds for the workflow to finish the `submitReview` Update. If the workflow has accepted the decision but is still saving it (Postgres down or slow), the API answers `503 Could not record the review, try again`. Trying again answers `409 The job is not awaiting review`. The job still ends `succeeded` or `rejected`. Reproduced with the real reviewer and workflow (design, "Reproduced").

## What Changes

- The API waits for the workflow to accept the decision, then briefly for the result.
- A decision that is accepted but not saved yet gets `202 Accepted`, and the job page says it is being saved.
- Sending the same decision again joins the first one instead of being refused, also after it was saved.
- When the workflow doesn't answer in time, the `503` message says the decision may still go through and is safe to send again.

Out of scope:

- The workflow code: it doesn't change, so runs in progress aren't affected.
- Remembering on the page, across a reload, that a decision is being saved.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `jobs`: what a review answers while the decision is being saved, when it can't be confirmed, and when it is sent again; what the job page shows meanwhile.

## Impact

- `apps/api`: `jobs/`, plus Temporal's testing packages as dev dependencies.
- `apps/web`: `api/jobs.ts` and the review panel.
- Docs: the `jobs/` READMEs and the concept pages that describe the old behavior.
- No contract, database, worker or infra change.
