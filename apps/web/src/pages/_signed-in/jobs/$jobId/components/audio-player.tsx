import { useCallback, useState } from 'react';
import type { CaptionsTrack } from '../lib/captions';

/**
 * An audio file with its captions under the player. Browsers draw captions
 * over a picture, so an audio file gets none, in <audio> or <video>
 * (add-captions D6). The track still loads and reports the current line,
 * which is shown here instead.
 */
export function AudioPlayer({
  src,
  captions,
}: {
  src: string | undefined;
  captions: CaptionsTrack | null;
}) {
  const [line, setLine] = useState('');

  const followTrack = useCallback((element: HTMLTrackElement | null) => {
    if (!element) return;
    const { track } = element;
    const update = () =>
      setLine(
        Array.from(track.activeCues ?? [])
          .map((cue) => (cue as VTTCue).text)
          .join('\n'),
      );
    // A disabled track never loads; a hidden one loads and fires events.
    track.mode = 'hidden';
    track.addEventListener('cuechange', update);
    return () => track.removeEventListener('cuechange', update);
  }, []);

  return (
    <div className="space-y-2">
      <audio
        data-testid="job-preview"
        controls
        crossOrigin="anonymous"
        src={src}
        className="w-full"
      >
        {captions && (
          <track
            ref={followTrack}
            kind="captions"
            src={captions.url}
            srcLang={captions.language}
            label={captions.label}
          />
        )}
      </audio>
      {captions && (
        <div className="rounded-lg border px-3 py-2 text-sm">
          <p className="text-muted-foreground text-xs">
            Captions: {captions.label}
          </p>
          <p
            data-testid="audio-caption"
            lang={captions.language}
            className="min-h-10 whitespace-pre-line"
          >
            {line}
          </p>
        </div>
      )}
    </div>
  );
}
