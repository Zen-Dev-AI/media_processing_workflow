# Test media

Tiny media files shared by the worker's ffprobe tests and the e2e suite. They are generated with FFmpeg's built-in test sources, so they contain no third-party content.

| File            | Contents                                                       | Expected ffprobe result                              |
| --------------- | -------------------------------------------------------------- | ---------------------------------------------------- |
| `clip.mp4`      | 1 s, 320x240, 25 fps H.264 test pattern + 440 Hz mono AAC tone | video `h264` and audio `aac` streams, duration 1.0 s |
| `tone.m4a`      | 1 s, 440 Hz mono AAC tone                                      | one audio `aac` stream, no video                     |
| `not-media.mp4` | one line of plain text                                         | fails: "Invalid data found when processing input"    |

To regenerate them, run from this folder:

```bash
ffmpeg -y -f lavfi -i testsrc=duration=1:size=320x240:rate=25 \
  -f lavfi -i sine=frequency=440:duration=1 \
  -c:v libx264 -preset veryslow -crf 35 -pix_fmt yuv420p \
  -c:a aac -b:a 32k -shortest -movflags +faststart clip.mp4

ffmpeg -y -f lavfi -i sine=frequency=440:duration=1 -c:a aac -b:a 32k tone.m4a

printf 'This is a plain text file, not media.\n' > not-media.mp4
```

Tests depend on the stream layout above, not on exact byte sizes. Re-check the table after regenerating with a different FFmpeg version.
