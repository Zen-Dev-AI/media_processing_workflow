import Hls from 'hls.js';
import { useEffect, useRef, useState } from 'react';
import { session } from '~/auth/session';
import { apiUrl } from '~/lib/config';
import type { CaptionsTrack as Track } from '../lib/captions';
import { hlsAuthorization } from '../lib/hls-auth';
import { CaptionsTrack } from './captions-track';

export const HLS_UNSUPPORTED_MESSAGE =
  'This browser cannot play the stream here. Try a recent Chrome, Edge or Firefox.';
export const HLS_FAILED_MESSAGE = 'The stream could not be played.';

/**
 * Plays a job's HLS stream with hls.js (design D7). The playlists come from
 * the API with the access token; the segments come straight from S3 as
 * signed links, without it. Browsers that only play HLS natively (Safari on
 * iOS) cannot add the token, so they get a message instead.
 */
export function HlsPlayer({
  masterPath,
  captions,
}: {
  masterPath: string;
  captions: Track | null;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(() =>
    Hls.isSupported() ? null : HLS_UNSUPPORTED_MESSAGE,
  );

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !Hls.isSupported()) return;
    let hls: Hls | null = null;
    let cancelled = false;

    // VOD playlists are fetched once, at load: start with a fresh token so
    // it cannot expire between the master and the rendition playlist.
    void session.refresh().then(() => {
      if (cancelled) return;
      hls = new Hls({
        xhrSetup(xhr, url) {
          const authorization = hlsAuthorization(
            url,
            apiUrl,
            session.accessToken,
          );
          if (authorization) {
            // Headers can only be set on an opened request; hls.js does
            // not open it again.
            xhr.open('GET', url, true);
            xhr.setRequestHeader('authorization', authorization);
          }
        },
      });
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (data.fatal) {
          setError(HLS_FAILED_MESSAGE);
          hls?.destroy();
        }
      });
      hls.loadSource(`${apiUrl.replace(/\/+$/, '')}${masterPath}`);
      hls.attachMedia(video);
    });

    return () => {
      cancelled = true;
      hls?.destroy();
    };
  }, [masterPath]);

  return (
    <div className="space-y-2">
      <video
        ref={videoRef}
        data-testid="job-hls-player"
        controls
        playsInline
        crossOrigin="anonymous"
        className="aspect-video w-full rounded-lg bg-black"
      >
        <CaptionsTrack captions={captions} />
      </video>
      {error && (
        <p
          data-testid="job-hls-error"
          role="alert"
          className="text-sm text-destructive"
        >
          {error}
        </p>
      )}
    </div>
  );
}
