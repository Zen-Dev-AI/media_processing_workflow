import type { JobOutputs as Outputs } from '@repo/contracts/jobs';
import { captionsTrack } from '../lib/captions';
import { useStableUrl } from '../lib/stable-url';
import { AudioPlayer } from './audio-player';
import { CaptionsTrack } from './captions-track';
import { HlsPlayer } from './hls-player';

/**
 * The job's outputs, each shown only when it exists: the thumbnail, the
 * preview (video, or audio for audio-only files) and the HLS stream. The
 * links are signed for an hour; the page refetches them while it polls.
 */
export function JobOutputs({ outputs }: { outputs: Outputs }) {
  const { preview, hlsMasterPath } = outputs;
  const thumbnailUrl = useStableUrl(outputs.thumbnailUrl);
  const previewUrl = useStableUrl(preview?.url ?? null);
  const captionsUrl = useStableUrl(outputs.captions?.url ?? null);
  const captions = captionsTrack(outputs.captions, captionsUrl);
  if (!thumbnailUrl && !preview && !hlsMasterPath) {
    return null;
  }

  return (
    <div className="grid gap-6 md:grid-cols-2">
      {hlsMasterPath && (
        <Output title="Stream (HLS)" className="md:col-span-2">
          <HlsPlayer masterPath={hlsMasterPath} captions={captions} />
        </Output>
      )}
      {preview && (
        <Output title="Preview">
          {preview.contentType.startsWith('audio/') ? (
            <AudioPlayer src={previewUrl ?? undefined} captions={captions} />
          ) : (
            <video
              data-testid="job-preview"
              controls
              playsInline
              crossOrigin="anonymous"
              src={previewUrl ?? undefined}
              className="aspect-video w-full rounded-lg bg-black"
            >
              <CaptionsTrack captions={captions} />
            </video>
          )}
        </Output>
      )}
      {thumbnailUrl && (
        <Output title="Thumbnail">
          <img
            data-testid="job-thumbnail"
            src={thumbnailUrl}
            alt="Thumbnail"
            className="aspect-video w-full rounded-lg bg-muted object-contain"
          />
        </Output>
      )}
    </div>
  );
}

function Output({
  title,
  className,
  children,
}: {
  title: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <section className={className}>
      <h2 className="mb-2 text-sm font-medium text-muted-foreground">
        {title}
      </h2>
      {children}
    </section>
  );
}
