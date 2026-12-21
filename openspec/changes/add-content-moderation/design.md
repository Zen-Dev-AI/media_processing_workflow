# Design

## Context

- **What `add-captions` leaves behind:**
  - a `captions` analysis step after `preview`;
  - the per-stage analysis events queue, fed by an EventBridge rule;
  - the worker's `AnalysisEventsConsumer`, which signals `analysisJobEnded`;
  - `awaitAnalysisJob(providerJobId, check)` (10-minute checks, 1-hour limit);
  - the rule that analysis steps never fail the job.
- **Review today:** the review panel on the job page shows approve and reject controls. It knows nothing about the content beyond the players.

Facts from AWS's docs (checked 2026-12-21):

- **Input:** Rekognition Video reads stored video from S3. It must be H.264 in MP4 or MOV, at most 10 GB and 6 hours.
- **`StartContentModeration`:**
  - takes `Video.S3Object`, `MinConfidence` (default 50), an optional `JobTag`, and `NotificationChannel { SNSTopicArn, RoleArn }`;
  - with the `AmazonRekognitionServiceRole` policy, the topic name must begin with `AmazonRekognition`.
- **Completion message** (SNS only, no EventBridge): `JobId`, `Status` (`SUCCEEDED`, `FAILED` or `ERROR`), `API`, `JobTag`, `Timestamp`, `Video`.
- **`GetContentModeration`:**
  - returns `ModerationLabels[]`, each with `Timestamp` and `ModerationLabel { Name, ParentName, Confidence, TaxonomyLevel }`;
  - also `JobStatus`, `ModerationModelVersion`, and `NextToken` for pages of up to 1000.
- **Role trust:** AWS recommends `aws:SourceAccount` and `aws:SourceArn` conditions on the role Rekognition assumes.

## Goals / Non-Goals

**Goals:**

- Flags with timestamps in front of the reviewer, for every video job.
- Reuse the captions completion path, adding only what SNS needs.
- Off in e2e, never automatic rejection.

**Non-Goals:**

- Auto-reject, custom adapters, audio or thumbnail moderation, label search, backfill.

## Decisions

### D1. A `moderation` step beside `captions`

- **Placement:**
  - `STEP_NAMES` gains `moderation` after `captions`.
  - Edges: `preview → moderation` and `moderation → qc_review`.
  - It runs in the same analysis branch as `captions`, side by side with it.
- **Input:** Rekognition reads `preview.mp4`. For video sources that's always H.264 MP4, and far under 10 GB and 6 hours, given 500 MiB uploads.
- **Skipped:** audio-only sources (`metadata.video` is null), a failed preview, and moderation turned off. As with captions, the start activity returns `{ disabled: true }` when it's off.
- **Confidence:** `MinConfidence: 60`. It drops the noisiest labels below the default of 50, and the reviewer still sees borderline ones. It's a constant in `@repo/contracts`, so a test pins it.

### D2. SNS into the same queue

```text
worker activity ──StartContentModeration──► Rekognition
                  (JobTag = job id, NotificationChannel = this stage's topic + role)
                                              │ SUCCEEDED | FAILED | ERROR
                                              ▼
                       SNS topic AmazonRekognition-<stack name>
                                              ▼ (raw message delivery)
                       analysis events queue (from add-captions)
                                              ▼
                 AnalysisEventsConsumer ──signal analysisJobEnded──► processJob
```

- **Delivery:** the topic delivers to the existing queue with **raw message delivery**, so the message body is Rekognition's JSON, not an SNS envelope. The queue policy also allows `sns.amazonaws.com` from this topic's ARN.
- **Parsing:** the consumer tells the two shapes apart by their fields. A Transcribe event has `source: aws.transcribe`; a Rekognition message has `API: StartContentModeration`. The job ID comes from `JobTag`, and the provider job ID from `JobId`.
- **Stage routing:** each stage has its own topic, and only that stage's worker passes it. Events therefore never cross stages, and no name prefix is needed.
- **Alternative: a second queue.** Rejected: one consumer with two parsers is simpler than two loops. The dead-letter queue and the alarms stay in one place.

### D3. Starting, finishing and the result

- **`startModeration(jobId)`:**
  - calls `StartContentModeration` with `ClientRequestToken = jobId`, so a retried start returns the same Rekognition job instead of a second one;
  - sends `JobTag = jobId` and returns `JobId`.
- **Waiting:** the workflow waits with `awaitAnalysisJob(JobId, checkModeration)`, where `checkModeration` reads the job status from `GetContentModeration`.
- **`finishModeration(jobId, providerJobId)`:**
  - reads every page of `GetContentModeration` (`SortBy: TIMESTAMP`);
  - collapses the detections to one entry per label: `name`, `parentName`, highest `confidence`, the first `timestampMs`, and `occurrences`;
  - keeps the 20 entries with the highest confidence;
  - stores the result in `jobs.moderation` (jsonb):
    `{ checkedAt, modelVersion, flagged: labels.length > 0, labels }`;
  - marks the step `succeeded`.
- **Nothing to clean up:** Rekognition has no call to delete a video analysis job (task 1.1 confirms how long it keeps results).
- **Contract:** `JobDetail.moderation: { flagged, labels } | null`. It's null when moderation didn't run (skipped, failed, or a job from before this change).
- **Alternative: aggregate by `SEGMENTS`.** Rejected for now: per-label first-seen plus a count is all the review panel needs, and timestamps keep the seek simple.

### D4. Showing flags in review

- **The review panel** gains a "Content check" block:
  - a list of labels (`Violence · Graphic Violence · 94% · 0:42 · 3×`);
  - or "Checked: nothing found";
  - or "Not checked" when the step was skipped or failed.
- **Seeking:** each timestamp is a button. The job page passes a seek callback down to the preview player, which sets `currentTime` and starts playing.
- **Flagged jobs look different but stay normal:** the approve button stays enabled, and the label list sits right above it. This follows the decision that the reviewer decides, and a person can always override a machine flag.

### D5. Permissions and the notification role

- **`RekognitionNotifyRole`** (per stage):
  - trusted by `rekognition.amazonaws.com`, with `aws:SourceAccount` set to the account and `aws:SourceArn` like `arn:aws:rekognition:<region>:<account>:*`;
  - an inline policy allowing `sns:Publish` on this stage's topic only.
- **`WorkerRole` gains:**
  - `rekognition:StartContentModeration` and `rekognition:GetContentModeration`. Rekognition Video doesn't support resource-level permissions for these, so they're granted on `*`, and the role and topic limit the blast radius;
  - `iam:PassRole` on `RekognitionNotifyRole` only, with `iam:PassedToService: rekognition.amazonaws.com`.
- **Settings:** `MODERATION_ENABLED`, `MODERATION_TOPIC_ARN` and `MODERATION_ROLE_ARN`, synced from the stack's outputs. e2e sets `MODERATION_ENABLED=false`.

## Failure modes

| What fails                                           | What happens                                                                       |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Start refused (throttling, `VideoTooLargeException`) | The activity retries, then the step fails and the review panel says "Not checked". |
| `Status: FAILED` or `ERROR`                          | The step is `failed`, with `StatusMessage` reduced to one line.                    |
| SNS message lost or undeliverable                    | The 10-minute check finds the result.                                              |
| Rekognition too slow (over 1 hour)                   | `Timed out`, and the job still goes to review.                                     |

## Risks / Trade-offs

- **[Unverified] `iam:PassRole` and S3 access.** The docs read so far don't state whether the caller needs `iam:PassRole` for `NotificationChannel.RoleArn`, or whose permissions Rekognition uses to read the S3 object. D5 assumes both the usual way (PassRole needed, caller's S3 read). Task 1.1 confirms them on `dev` before any code.
- **False positives and negatives.** Moderation models make mistakes. The UI words results as "possible" and never acts on them.
- **Cost:** about $0.10 a minute of video, in `dev` and `staging` only.
- **`*` resources for Rekognition.** A compromised worker could start moderation on any object it can read, which is only this stage's `jobs/` prefix. Acceptable.

## Migration Plan

1. Apply after `add-captions` is archived. Deploy the stage, sync the settings, run the migration, restart the worker.
2. Rollback: `MODERATION_ENABLED=false`.

## Open Questions

None. Task 1.1 settles the two unverified points.
