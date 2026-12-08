import type { MediaMetadata } from '@repo/contracts/uploads';
import { z } from 'zod';

// The part of `ffprobe -print_format json -show_format -show_streams` output
// the summary uses. ffprobe prints numbers such as durations as strings.
const StreamSchema = z.object({
  codec_type: z.string().optional(),
  codec_name: z.string().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
  avg_frame_rate: z.string().optional(),
  channels: z.number().optional(),
  sample_rate: z.string().optional(),
  disposition: z.object({ attached_pic: z.number().optional() }).optional(),
});

export const FfprobeOutputSchema = z.object({
  format: z.object({
    format_name: z.string().min(1),
    duration: z.string().optional(),
    bit_rate: z.string().optional(),
  }),
  streams: z.array(StreamSchema).default([]),
});
export type FfprobeOutput = z.infer<typeof FfprobeOutputSchema>;
type Stream = z.infer<typeof StreamSchema>;

/**
 * Summarizes ffprobe output as MediaMetadata (design D9): the container plus
 * the first video stream (cover art excluded) and the first audio stream.
 * Returns null when the file has neither, i.e. it is not audio or video.
 */
export function summarizeFfprobeOutput(
  output: FfprobeOutput,
): MediaMetadata | null {
  const video = output.streams.find(isVideo);
  const audio = output.streams.find(isAudio);
  if (!video && !audio) {
    return null;
  }

  const duration = toNumber(output.format.duration);
  const bitRate = toNumber(output.format.bit_rate);
  return {
    container: {
      formatName: output.format.format_name,
      durationSeconds: duration !== null && duration >= 0 ? duration : null,
      bitRate:
        bitRate !== null && Number.isInteger(bitRate) && bitRate >= 0
          ? bitRate
          : null,
    },
    video: video
      ? {
          codec: codecOf(video),
          width: video.width as number,
          height: video.height as number,
          frameRate: toFrameRate(video.avg_frame_rate),
        }
      : null,
    audio: audio
      ? {
          codec: codecOf(audio),
          channels: audio.channels as number,
          sampleRate: toNumber(audio.sample_rate) as number,
        }
      : null,
  };
}

/** A picture stream with dimensions; cover art (`attached_pic`) excluded. */
function isVideo(stream: Stream): boolean {
  return (
    stream.codec_type === 'video' &&
    stream.disposition?.attached_pic !== 1 &&
    isPositiveInt(stream.width) &&
    isPositiveInt(stream.height)
  );
}

function isAudio(stream: Stream): boolean {
  return (
    stream.codec_type === 'audio' &&
    isPositiveInt(stream.channels) &&
    isPositiveInt(toNumber(stream.sample_rate))
  );
}

function codecOf(stream: Stream): string {
  return stream.codec_name || 'unknown';
}

/** "30000/1001" -> 29.97; "0/0" (unknown) -> null. */
function toFrameRate(value: string | undefined): number | null {
  const [num, den] = (value ?? '').split('/').map(Number);
  if (!num || !den || num <= 0 || den <= 0) {
    return null;
  }
  return Math.round((num / den) * 1000) / 1000;
}

function toNumber(value: string | undefined): number | null {
  if (value === undefined || value.trim() === '') {
    return null;
  }
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function isPositiveInt(value: number | null | undefined): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}
