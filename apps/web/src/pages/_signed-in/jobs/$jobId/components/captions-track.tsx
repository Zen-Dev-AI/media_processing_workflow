import type { CaptionsTrack as Track } from '../lib/captions';

/**
 * The job's captions in a player's own captions menu, off until chosen
 * (add-captions D6). The file is on another origin, so the player it goes in
 * needs `crossOrigin="anonymous"`.
 */
export function CaptionsTrack({ captions }: { captions: Track | null }) {
  if (!captions) return null;
  return (
    <track
      kind="captions"
      src={captions.url}
      srcLang={captions.language}
      label={captions.label}
    />
  );
}
