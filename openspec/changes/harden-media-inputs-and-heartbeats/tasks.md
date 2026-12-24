# Tasks

## 1. Playlist uploads

- [x] 1.1 Failing tests with real ffprobe and a local HTTP server: `hls`, `dash` and `concat` files are refused as `UnsupportedMedia`, and the URL inside is never requested. mp4, mov, webm, mkv, mp3, wav, m4a, flac and ogg still work.
- [x] 1.2 Failing tests with real ffmpeg: a playlist is refused by the transcodes and the thumbnail, and the activity failure is non-retryable.
- [x] 1.3 `ACCEPTED_FORMATS`, `-format_whitelist` on ffprobe and every ffmpeg input, and the new error message.

## 2. Heartbeats

- [x] 2.1 Failing tests: progress without a duration, no progress for unchanged blocks, a file with no duration heartbeats while transcoding, a slow upload heartbeats, a stalled one doesn't, and a cancelled one stops.
- [x] 2.2 `progressHeartbeat`, used by the download, the transcode and the upload.
- [x] 2.3 `onData` and `signal` for `putOutputFile` and `putHlsRendition`.

## 3. Verification

- [x] 3.1 Build the worker image and check the playlists, the normal formats and a stalled ffmpeg against its ffmpeg 7.1.
- [x] 3.2 Docs: `system-design/05`, `system-design/09`, `dev/architecture.md`.
- [x] 3.3 `pnpm turbo build`, `typecheck`, `lint`, `format:check`, `test`; `openspec validate harden-media-inputs-and-heartbeats --strict`.
