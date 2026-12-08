import type { MediaMetadata } from '@repo/contracts/uploads';

const dateTimeFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'short',
  timeStyle: 'medium',
});

/** Local date and time for an ISO timestamp, or an em dash when not set. */
export function formatDateTime(iso: string | null): string {
  return iso ? dateTimeFormat.format(new Date(iso)) : '—';
}

/** Time between two ISO timestamps, e.g. "1.2s" or "2m 5s"; empty if unknown. */
export function formatDuration(
  startIso: string | null,
  endIso: string | null,
): string {
  if (!startIso || !endIso) {
    return '';
  }
  const ms = new Date(endIso).getTime() - new Date(startIso).getTime();
  if (ms < 0) {
    return '';
  }
  if (ms < 60_000) {
    return `${(ms / 1000).toFixed(1)}s`;
  }
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes}m ${seconds}s`;
}

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB'] as const;

/** A file size for display, e.g. "10.4 KB" or "1.5 MB" (1 KB = 1024 B). */
export function formatBytes(bytes: number): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 || value >= 100 ? 0 : 1;
  return `${value.toFixed(digits)} ${BYTE_UNITS[unit]}`;
}

/** A media duration as "m:ss" or "h:mm:ss", e.g. 65.2 -> "1:05". */
export function formatMediaDuration(seconds: number): string {
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/**
 * One-line summary of a job's media, e.g. "1:05 · 1920x1080 · h264 / aac",
 * or "0:01 · audio · aac" for audio-only files.
 */
export function formatMetadataSummary(metadata: MediaMetadata): string {
  const parts: string[] = [];
  if (metadata.container.durationSeconds !== null) {
    parts.push(formatMediaDuration(metadata.container.durationSeconds));
  }
  parts.push(
    metadata.video
      ? `${metadata.video.width}x${metadata.video.height}`
      : 'audio',
  );
  const codecs = [metadata.video?.codec, metadata.audio?.codec].filter(Boolean);
  parts.push(codecs.join(' / '));
  return parts.join(' · ');
}
