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
