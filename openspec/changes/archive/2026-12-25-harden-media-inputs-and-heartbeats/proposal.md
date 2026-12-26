# Proposal

## Why

A code review of the worker found three problems, all reproduced before this change (design, "Reproduced"):

- **A playlist can be uploaded as media.** An HLS playlist sent as `audio/mpegurl` passes the probe as format `hls`. ffprobe fetches every URL it names, from inside the worker's network. The transcodes then read local media files it names and put them in the job's outputs.
- **Files with no known duration never heartbeat while transcoding.** The progress parser stays silent until the end when there is no duration, and progress is the only heartbeat. A browser-recorded WebM that takes over 60 seconds to transcode times out on every attempt.
- **Output uploads never heartbeat.** An upload that takes over 60 seconds fails a healthy attempt, and the whole transcode runs again.

## What Changes

- ffprobe and ffmpeg open only a fixed list of real audio and video container formats. Anything else is refused before the content is read, so nothing it names is fetched.
- A refused format fails the job at once as `UnsupportedMedia`, with its own message.
- Downloads, transcodes and uploads share one heartbeat, sent only when work has advanced: bytes received, FFmpeg's position moved, bytes sent. A stalled step is still noticed.
- Uploads stop when Temporal cancels the activity.

Out of scope:

- Sandboxing ffmpeg, or limiting the worker's outbound network.
- The other two review findings (short database outages, rate limits behind the load balancer), which get their own change.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `jobs`: refused formats fail like other unsupported media, without anything they name being requested.
- `media-processing`: a long step keeps running while it advances, whatever its source's duration, and fails when it stalls.

## Impact

- `apps/worker`: `probe/`, `transcode/`, `storage/`, `activities/output.activities.ts`.
- Docs: `system-design/05-workflow-orchestration.md`, `system-design/09-security.md`, `dev/architecture.md`.
- No workflow, database, contract, API, web or infra change. Running workflows aren't affected.
