# `transcode/`

Runs FFmpeg to make the thumbnail, the preview and the HLS renditions. [`probe/`](../probe) sits next to it and runs `ffprobe` to find out what a file is. Both read files that strangers uploaded, so both limit what the tools may open.

## Files

| File                              | What it does                                           |
| --------------------------------- | ------------------------------------------------------ |
| `media-transcoder.ts`             | The `MediaTranscoder` interface and its error messages |
| `ffmpeg-media-transcoder.ts`      | Builds the FFmpeg arguments and runs the process       |
| `ffmpeg-progress.ts`              | Turns FFmpeg's progress output into percentages        |
| `../probe/ffprobe-media-probe.ts` | Runs `ffprobe` on a signed link                        |
| `../probe/ffprobe-output.ts`      | Maps its JSON to `MediaMetadata`                       |
| `../probe/accepted-formats.ts`    | The container formats both tools may open              |

## Data flow

```text
probe:      signed URL --> ffprobe --> MediaMetadata {container, video, audio}
thumbnail:  signed URL --> ffmpeg (one frame, 10% in) --> thumbnail.jpg
preview:    local file --> ffmpeg --> preview.mp4 (720p at most, or audio only)
rendition:  local file --> ffmpeg --> index.m3u8 + segment_00000.ts, ... (6 s each)
```

## Key code

### Only real media files

From `ffmpeg-media-transcoder.ts`:

```ts
return [
  '-v',
  'error',
  '-y',
  '-protocol_whitelist',
  protocols,
  ...ACCEPTED_FORMAT_ARGS,
  // ffprobe's format name is the demuxer's own name, e.g.
  // `mov,mp4,m4a,3gp,3g2,mj2`, which `-f` accepts as is.
  '-f',
  metadata.container.formatName,
  ...(seekSeconds ? ['-ss', seekSeconds.toFixed(3)] : []),
  '-i',
  source,
];
```

A playlist is a text file that names other files, and FFmpeg would open them. The format list refuses playlists, and the protocol list means a local input can't reach the network, nor a URL input the disk. `-f` also stops FFmpeg from guessing the format again.

### Progress only when something moved

From `ffmpeg-progress.ts`:

```ts
if (COUNTERS.has(key)) {
  // `N/A` until there is a value, and for some outputs always.
  const count = Number(value);
  if (!Number.isFinite(count) || count < 0) return;
  if (count !== (this.counters.get(key) ?? 0)) this.advanced = true;
  this.counters.set(key, count);
} else if (key === 'progress') {
  if (value === 'end') {
    this.onProgress(100);
  } else if (this.advanced) {
    this.onProgress(this.percent());
  }
  this.advanced = false;
}
```

FFmpeg prints a progress block regularly, even when stuck. Heartbeats follow these reports, so a report without movement would hide a hang.

### Two at a time

From `../temporal/temporal-worker.service.ts`:

```ts
// Transcodes only, a few at a time, so ten uploads do not start forty
// ffmpeg processes at once (add-processing-pipeline design D6).
const transcode = await Worker.create({
  connection: this.connection,
  namespace,
  taskQueue: transcodeQueue,
  activities: {
    createPreview: this.outputs.createPreview.bind(this.outputs),
    createHlsRendition: this.outputs.createHlsRendition.bind(this.outputs),
  },
  maxConcurrentActivityTaskExecutions: concurrency,
});
```

Each transcode uses all the CPU it can get. A queue of their own with a small limit makes extra transcodes wait, while status writes carry on.

## Not obvious from the code

- **No shell.** `spawn` and `execFile` take an argument list, so a filename can't become a command.
- **Keyframes are forced every 6 seconds**, so all renditions cut segments at the same moments and a player can switch between them.
- **`0:V:0`, capital V,** skips cover art. A lowercase `v` would treat an MP3's album cover as video.
- **Users see one short message.** FFmpeg's own output goes to the log, with links removed.
- **Missing tools stop the worker at startup**, instead of failing the first job.

## Try it

In `../probe/ffprobe-media-probe.ts`, delete the line `...ACCEPTED_FORMAT_ARGS,`. What could an uploaded playlist make the worker do? Then run (needs FFmpeg):

```bash
pnpm --filter @repo/worker exec vitest run ffprobe-media-probe
```

<details><summary>What happens</summary>

Three tests fail: for HLS, DASH and concat playlists, `ffprobe` now requests `clip.mp4`, the file the playlist names. On a real network that could be an internal address.

</details>

## Related

- Ideas: [Media delivery](../../../../concepts/08-media-delivery.md), [Security](../../../../concepts/09-security.md)
