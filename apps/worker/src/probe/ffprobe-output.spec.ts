import { MediaMetadataSchema } from '@repo/contracts/uploads';
import {
  type FfprobeOutput,
  FfprobeOutputSchema,
  summarizeFfprobeOutput,
} from './ffprobe-output.js';

// Recorded from ffprobe 9.1 on test-fixtures/media (trimmed to the fields the
// mapper reads), plus hand-written cases for layouts the fixtures lack.
const MP4_FORMAT = 'mov,mp4,m4a,3gp,3g2,mj2';

const h264 = {
  codec_type: 'video',
  codec_name: 'h264',
  width: 320,
  height: 240,
  avg_frame_rate: '25/1',
  disposition: { attached_pic: 0 },
};
const aac = {
  codec_type: 'audio',
  codec_name: 'aac',
  avg_frame_rate: '0/0',
  channels: 1,
  sample_rate: '44100',
  disposition: { attached_pic: 0 },
};

function summarize(raw: unknown) {
  return summarizeFfprobeOutput(FfprobeOutputSchema.parse(raw));
}

describe('summarizeFfprobeOutput', () => {
  it('summarizes video and audio (clip.mp4)', () => {
    const metadata = summarize({
      format: {
        format_name: MP4_FORMAT,
        duration: '1.000000',
        bit_rate: '84832',
      },
      streams: [h264, aac],
    });

    expect(metadata).toEqual({
      container: { formatName: MP4_FORMAT, durationSeconds: 1, bitRate: 84832 },
      video: { codec: 'h264', width: 320, height: 240, frameRate: 25 },
      audio: { codec: 'aac', channels: 1, sampleRate: 44100 },
    });
    expect(MediaMetadataSchema.safeParse(metadata).success).toBe(true);
  });

  it('has no video for audio-only files (tone.m4a)', () => {
    const metadata = summarize({
      format: {
        format_name: MP4_FORMAT,
        duration: '1.000000',
        bit_rate: '41312',
      },
      streams: [aac],
    });

    expect(metadata?.video).toBeNull();
    expect(metadata?.audio).toEqual({
      codec: 'aac',
      channels: 1,
      sampleRate: 44100,
    });
  });

  it('does not count cover art as video', () => {
    const metadata = summarize({
      format: { format_name: 'mp3', duration: '183.2', bit_rate: '320000' },
      streams: [
        { ...aac, codec_name: 'mp3', channels: 2 },
        {
          codec_type: 'video',
          codec_name: 'mjpeg',
          width: 600,
          height: 600,
          avg_frame_rate: '0/0',
          disposition: { attached_pic: 1 },
        },
      ],
    });

    expect(metadata?.video).toBeNull();
    expect(metadata?.audio?.codec).toBe('mp3');
  });

  it('uses the first video and first audio stream only', () => {
    const metadata = summarize({
      format: { format_name: 'matroska,webm' },
      streams: [
        { ...aac, codec_name: 'opus' },
        { ...h264, codec_name: 'vp9', width: 1920, height: 1080 },
        { ...aac, codec_name: 'aac' },
        h264,
      ],
    });

    expect(metadata?.video?.codec).toBe('vp9');
    expect(metadata?.audio?.codec).toBe('opus');
  });

  it.each([
    ['30000/1001', 29.97],
    ['24000/1001', 23.976],
    ['0/0', null],
    ['', null],
  ])('maps avg_frame_rate %s to %s', (avg_frame_rate, expected) => {
    const metadata = summarize({
      format: { format_name: MP4_FORMAT },
      streams: [{ ...h264, avg_frame_rate }],
    });
    expect(metadata?.video?.frameRate).toBe(expected);
  });

  it('uses null for a missing or unreadable duration and bit rate', () => {
    for (const format of [
      { format_name: MP4_FORMAT },
      { format_name: MP4_FORMAT, duration: 'N/A', bit_rate: 'N/A' },
    ]) {
      expect(summarize({ format, streams: [aac] })?.container).toEqual({
        formatName: MP4_FORMAT,
        durationSeconds: null,
        bitRate: null,
      });
    }
  });

  it('returns null when there is no audio or video stream', () => {
    const output: FfprobeOutput = FfprobeOutputSchema.parse({
      format: { format_name: 'srt' },
      streams: [{ codec_type: 'subtitle', codec_name: 'subrip' }],
    });
    expect(summarizeFfprobeOutput(output)).toBeNull();
  });

  it('rejects output without a format, such as the `{}` printed for unreadable files', () => {
    expect(FfprobeOutputSchema.safeParse({}).success).toBe(false);
  });
});
