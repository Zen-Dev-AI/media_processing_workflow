# Design

**Status:** built. Option C of D1 was approved on 2026-12-24.

## Measured (2026-12-24)

Queries through the app's own Postgres client, with the connection cut at a proxy. A refused connection fails in about 16 ms, so an outage uses up attempts as fast as the retry delays allow:

| Activity                     | Attempts | Gives up after  |
| ---------------------------- | -------- | --------------- |
| Thumbnail                    | 3        | 3 s (measured)  |
| Captions (doesn't fail jobs) | 3        | 6 s             |
| Promote, probe, HLS playlist | 5        | 15 s            |
| Preview, HLS renditions      | 3        | 15 s (measured) |

The rows not marked are worked out from the retry settings.

There is a second problem in the same code. When a step fails for good, such as `UnsupportedMedia`, and Postgres is down, the error write throws first and hides the real failure. A permanent failure is then retried, and may be shown as a database error.

## Goals / Non-Goals

**Goals:** an outage of any length only delays a job; finished work is never repeated because of a status write; runs already open still replay.

**Non-Goals:** keeping live progress during an outage.

## Decisions

### D1. The workflow records a step's success

- After a step activity succeeds, the workflow runs `markStepSucceeded(jobId, step, ...)` with the status-write policy: 10 seconds per attempt, no limit on attempts, at most 30 seconds apart.
- Once the step activity has completed, Temporal holds that fact. No outage or worker restart can make the transcode run again.
- The next step waits for the write, so steps are still recorded in order.

| Option                                                                          | Outage it survives                                                                                            | Cost                                                                                                                                                    |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. Wait for Postgres inside the activity**                                    | About 5 minutes for the playlist, 6 for the thumbnail, 10 for promote and probe; up to an hour for transcodes | Smallest change, no new workflow commands. A waiting transcode holds one of the worker's slots, and a worker restart while it waits loses the transcode |
| **B. Workflow writes both start and success**                                   | Any                                                                                                           | Two more activities per step, and the workflow can't see attempt numbers, which is why the pipeline design rejected it                                  |
| **C. Workflow writes success; start and error writes are best effort (chosen)** | Any                                                                                                           | One more activity per step, up to 9 per video job, and two code paths until old runs finish                                                             |
| **D. Raise the attempt limits**                                                 | As long as we choose                                                                                          | One line per step, but a file that really fails is retried for as long, and transcodes are still repeated                                               |

### D2. Start and error writes are best effort

- Only the activity knows the attempt number, so it still writes them. If Postgres can't be reached within 5 seconds, it logs a warning and carries on.
- Only connection failures are ignored. An error in the query itself still fails the attempt.
- The real error of a step is always the one thrown.
- **Trade-off:** in an outage the page can show a step as `pending`, or with an old attempt number, until the next write. `markStepSucceeded` also fills in the attempt number and a missing start time.

### D3. The probe's metadata and the captions' language move too

- Both are written to Postgres by the step activity today. The activities return them, and the success write stores them in the same transaction.
- Captions delete the finished service job as their last action, and rely on the stored language to recognise a repeat. The delete moves to its own activity after the success write, so a repeat always finds the service job.

### D4. Open runs keep replaying

- The new commands are behind `patched('step-success-writes')`. A run started before the change doesn't get them, so its activities must still write their own success. The workflow says which through an activity argument; without it the activity behaves as it does today.
- A replay test covers a run recorded before this change, next to the existing ones.
- During a deploy, an old worker may pick up a step from a new run. It writes the success itself, and `markStepSucceeded` then waits for a new worker and changes nothing.

### D5. The guards stay as they are

- The check for "Postgres can't be reached" is the one the API answers `503` with. It moved to `@repo/db`, so the API and the worker share it.
- `markStepSucceeded` uses the same guard as every step write: a step or job that has ended never changes. Repeats are harmless.
- It becomes the only owner of the success write once old runs are gone.

### D6. Tests

- Workflow: a status write that fails for several minutes (time-skipping) delays the job, and the transcode activity runs exactly once.
- Activities: with Postgres unreachable, a step completes, and a permanent failure stays permanent.
- Real outage: the proxy above, cut for 30 seconds in the middle of a step. Result (2026-12-24, `clip.mp4`, real workflow, FFmpeg and Postgres, storage faked): the thumbnail, preview and 360p steps ended during the outage. Each activity ran once, their success writes landed on the 6th attempt, and the job reached review 1.3 seconds after the database was back.

### D7. The visitor's IP is counted back from the connection

- CloudFront and then the load balancer each append the address they were called from, so the header is `<what the client sent>, visitor, CloudFront`. Both behaviors are documented by AWS. `TRUSTED_PROXY_HOPS=2` makes Express skip the load balancer and CloudFront and stop at the visitor. The client's own entries are further left and are never reached.
- 0 is the default, so locally the header is ignored.
- **Alternative: `trust proxy: true`.** Rejected: it takes the leftmost entry, which the client controls.
- **Alternative: a list of trusted addresses.** Rejected: CloudFront's ranges change, and the load balancer's addresses do too.
- **Known gap:** the load balancer accepts any CloudFront distribution, not only ours. Someone could send requests through their own distribution and rewrite the header there. A secret origin header would close this. It needs a secret, a listener rule and rotation, so it isn't part of this fix.
- Not checked on AWS. The first staging deploy should sign in from two networks and compare the limits.
