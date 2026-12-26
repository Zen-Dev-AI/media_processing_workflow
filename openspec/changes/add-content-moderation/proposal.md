# Proposal

> **Parked on 2026-12-26:** it mostly repeats the pattern that captions already show, and the project is complete.

## Why

Every job ends at a person's review, and the reviewer has to watch the whole video to spot unsafe content. Amazon Rekognition Video can scan the preview first and point at what it found, with timestamps. The reviewer then starts from "possible violence at 0:42" instead of from nothing.

This is the second analysis step. It reuses the event path from `add-captions` (start a service job, wait for its event as a signal, fall back to checking), and adds a second way events arrive: Rekognition reports through SNS rather than EventBridge. The pattern becomes general rather than a one-off.

## What Changes

- **A new `moderation` step** runs after `preview` and before `qc_review`, beside `captions`.
  - It sends the preview to Rekognition Video content moderation and keeps the labels it finds at 60% confidence or more.
  - It is skipped for audio-only sources and on stages where moderation is off.
  - Jobs now have 11 steps.
- **Flags inform the reviewer; nothing is rejected automatically.**
  - The job page's review panel lists each flagged label: name, category, top confidence, and when it first appears. Clicking a timestamp seeks the preview there.
  - A job with no flags says it was checked and nothing was found.
  - Like captions, a failed `moderation` step is shown, but doesn't fail the job.
- **Events:**
  - Rekognition publishes to a per-stage SNS topic (named with the `AmazonRekognition` prefix).
  - The topic delivers to the analysis events queue from `add-captions`, and the worker's consumer learns the second message shape.
- **Settings:**
  - Worker: `MODERATION_ENABLED`, `MODERATION_TOPIC_ARN` and `MODERATION_ROLE_ARN`.
  - On in `dev` and `staging`, off in `e2e`.
- **Infra (every stage):**
  - the topic and its subscription to the analysis queue;
  - a role Rekognition uses to publish, trusted only by Rekognition calls from this account;
  - Rekognition permissions, plus `iam:PassRole` on that role, for `WorkerRole`.

## Capabilities

### New Capabilities

None. Moderation joins the `media-analysis` capability that `add-captions` creates.

### Modified Capabilities

- `media-analysis`: content moderation, and flags shown to the reviewer.
- `media-processing`: the step list gains `moderation`, and jobs have 11 step records.
- `jobs`: `GET /jobs/:id` returns the moderation result.
- `aws-environments`: a new requirement limits the worker's moderation access to its stage (it may pass only its own notification role).

## Impact

- **Depends on `add-captions`.** Apply and archive it first: this change reuses its queue, consumer, signal and wait helper, and its spec deltas are written against the step list as `add-captions` leaves it.
- **Contracts:** `moderation` step and label, its edges, `JobDetail.moderation` (`{ flagged, labels[] } | null`).
- **Database:** a `moderation` jsonb column on `jobs` (one migration).
- **Worker:** `ContentModerator` interface with a Rekognition implementation, `ModerationActivities`, SNS message parsing in the consumer, a `moderation` branch in `processJob`.
- **API:** the moderation result in `GET /jobs/:id`.
- **Web:** the flags in the review panel, with seek-to-timestamp on the preview, and the new step in the graph.
- **Infra:** topic, subscription, notification role, `WorkerRole` permissions, new outputs synced into `apps/worker/.env`.
- **E2E:** 11 steps, `moderation` `skipped`.
- **Cost:** Rekognition content moderation bills per minute of video, about $0.10 a minute. A walkthrough clip costs cents.
- **Out of scope:**
  - auto-rejecting flagged jobs;
  - custom moderation adapters;
  - moderating thumbnails or audio;
  - label detection for search;
  - moderating older jobs.
