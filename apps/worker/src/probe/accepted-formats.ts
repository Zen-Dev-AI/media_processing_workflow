/**
 * The container formats the worker opens, by FFmpeg demuxer name. All of them
 * hold their own audio and video. Formats that name other files, such as
 * `hls`, `dash` and `concat`, must never be added: FFmpeg would open whatever
 * an uploaded file names (harden-media-inputs-and-heartbeats D1).
 */
const ACCEPTED_FORMATS = [
  'mov', // also MP4, M4A, 3GP
  'matroska', // also WebM
  'mp3',
  'wav',
  'flac',
  'ogg', // also Opus
  'aac',
  'ac3',
  'aiff',
  'caf',
  'amr',
  'avi',
  'flv',
  'mpeg',
  'mpegts',
  'asf', // WMV, WMA
];

/**
 * Input options for ffprobe and ffmpeg. FFmpeg checks the list once it has
 * recognised the format and before that format's reader runs, so a refused
 * file can't make it open anything else.
 */
export const ACCEPTED_FORMAT_ARGS = [
  '-format_whitelist',
  ACCEPTED_FORMATS.join(','),
];

/** `formatName` as ffprobe reports it, e.g. `mov,mp4,m4a,3gp,3g2,mj2`. */
export function isAcceptedFormat(formatName: string): boolean {
  return formatName.split(',').some((name) => ACCEPTED_FORMATS.includes(name));
}
