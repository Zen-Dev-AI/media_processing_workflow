# Design

## Context

- `FfprobeMediaProbe` reads the source through a signed URL with a protocol whitelist, `http,https,tcp,tls`. The transcodes read a local copy with `file`, pinned to the format ffprobe found (`-f`).
- `createPreview` and `createHlsRendition` have a 60-second heartbeat timeout and 3 attempts. Heartbeats come from two separate throttles: one in the download, one in the progress reporter.

## Reproduced (worker image, ffmpeg 7.1.6 from Debian, 2026-12-24)

| Input                                       | Before                                                                                     | With a format whitelist             |
| ------------------------------------------- | ------------------------------------------------------------------------------------------ | ----------------------------------- |
| HLS playlist naming a URL                   | Probed as `hls`; the URL inside was requested                                              | Refused; only the playlist was read |
| DASH manifest naming a URL                  | Probed as `dash`; the URL inside was requested                                             | Refused; only the manifest was read |
| concat list naming a URL                    | Absolute URLs refused by FFmpeg ("Unsafe file name") but retried; relative names requested | Refused at once                     |
| HLS playlist naming local media, transcoded | The local file's content was in the output                                                 | Refused; no output                  |

FFmpeg recognises a playlist with no `.m3u8` name only by its content type, which S3 repeats from the upload. So `audio/mpegurl` is what makes the attack work.

Pinning the format didn't help: the pinned format was `hls`, because that's what the probe reported.

FFmpeg keeps printing a progress block every half second while its input is stuck, with the same numbers in each.

## Goals / Non-Goals

**Goals:** refuse formats that point at other files before they are read; heartbeat for as long as a step advances, and only then.

**Non-Goals:** sandboxing ffmpeg; a timeout for files that decode very slowly but do advance.

## Decisions

### D1. An allow list of container formats, enforced as the file is opened

- `ACCEPTED_FORMATS` (`probe/accepted-formats.ts`) goes to ffprobe and ffmpeg as `-format_whitelist`. FFmpeg checks it after it recognises the format and before that format's reader runs, so nothing inside the file is acted on.
- The list has what people upload: MP4/MOV, Matroska/WebM, MP3, WAV, FLAC, Ogg, AAC, AC-3, AIFF, CAF, AMR, AVI, FLV, MPEG-PS, MPEG-TS and ASF/WMV.
- **Alternative: a block list of `hls`, `dash` and `concat`.** Rejected: FFmpeg has other formats that open files, and new versions add more.
- **Alternative: check `format_name` after the probe.** Rejected: ffprobe has already fetched the URLs by then.
- **Alternative: refuse playlist content types at upload.** Not enough: the content type is the client's claim.

### D2. Refused formats are permanent

- FFmpeg's "Format not on whitelist" becomes `UnsupportedMediaError`, which `MediaActivities` already turns into a non-retryable failure.
- Its message is `Unsupported media: this file format is not accepted`, because "no audio or video stream found" would be wrong for a real but unusual format.
- The transcoder also checks the metadata's format before it starts ffmpeg. That covers a run probed by an older worker, and `OutputActivities` makes it non-retryable too.

### D3. One heartbeat, driven by real progress

- `progressHeartbeat(ctx)` (`activities/heartbeat.ts`) is the only throttle: at most one heartbeat a second, carrying the last known percentage. The download, the transcode and the upload each call it when they advance.
- **Download:** each chunk received, as before.
- **Transcode:** `onProgress` is called for each block in which FFmpeg's frame count, output size or position changed, with `null` when there is no duration to work out a percentage. Unchanged blocks are ignored, so a stuck ffmpeg still times out.
- **Upload:** each 64 KiB handed to the connection (D4).
- **Alternative: a timer.** Rejected: it says the worker is alive, not that the step is moving, so a stuck transcode would hold its slot for the full hour.
- The thumbnail keeps its timer. It has no progress to report, and its 2-minute limit catches a stuck ffmpeg.

### D4. Counting uploaded bytes, and stopping uploads

- `@aws-sdk/lib-storage` reports progress only when a whole part (5 MiB) is stored. Two renditions with four parts each in flight need about 5.6 Mbit/s for the first part to finish within a minute, more than some home connections send. Files under 5 MiB, which most segments are, report nothing until they are done.
- So each upload command's body is sent as 64 KiB pieces, counted as the connection takes them. It is a middleware on the command, in the step that runs once per attempt after signing, so SDK retries still work and the bytes sent are the ones signed.
- The upload stops on the activity's cancellation signal, including requests already in flight. Each `Upload` gets its own `AbortController`: the library assigns `signal.onabort`, so uploads sharing one signal would overwrite each other's handler.

## Risks / Trade-offs

- **A real format missing from the list is refused.** Adding one is a one-line change, and the message says why.
- **Images sent as video or audio, such as a GIF, are now refused.** Before, ffprobe could read them as a one-stream video.
- **A few megabytes can sit in the operating system's send buffer,** so the last heartbeat can be slightly early. That is far below the 60-second timeout.
- **Cancelled multipart uploads** ask S3 to drop their parts. `WorkerRole` has no `s3:AbortMultipartUpload`, so S3 refuses and the parts stay until the bucket is emptied. This already happens for failed uploads. It needs an infra change, so it isn't fixed here.
