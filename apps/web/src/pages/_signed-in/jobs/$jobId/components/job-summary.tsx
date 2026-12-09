import type { JobDetail } from '@repo/contracts/jobs';
import type { MediaMetadata } from '@repo/contracts/uploads';
import { JobStatusBadge } from '../../components/job-status-badge';
import {
  formatBytes,
  formatDateTime,
  formatDuration,
  formatMediaDuration,
} from '../../lib/format';

/** The job's file, status, times and media details. */
export function JobSummary({ job }: { job: JobDetail }) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1
          className="min-w-0 truncate text-2xl font-semibold tracking-tight"
          title={job.source.filename}
        >
          {job.source.filename}
        </h1>
        <JobStatusBadge status={job.status} data-testid="job-status" />
      </div>

      {job.status === 'failed' && job.errorMessage && (
        <p
          data-testid="job-error"
          role="alert"
          className="text-sm text-destructive"
        >
          {job.errorMessage}
        </p>
      )}

      <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1 text-sm sm:grid-cols-[max-content_1fr_max-content_1fr]">
        <Item label="Job">
          <span className="font-mono text-xs">{job.id}</span>
        </Item>
        <Item label="Size">{formatBytes(job.source.sizeBytes)}</Item>
        <Item label="Created">{formatDateTime(job.createdAt)}</Item>
        <Item label="Finished">
          {formatDateTime(job.completedAt)}
          {job.completedAt && job.startedAt && (
            <span className="ml-1 text-xs text-muted-foreground">
              ({formatDuration(job.startedAt, job.completedAt)})
            </span>
          )}
        </Item>
        {job.metadata && <MetadataItems metadata={job.metadata} />}
      </dl>
    </div>
  );
}

function MetadataItems({ metadata }: { metadata: MediaMetadata }) {
  const { container, video, audio } = metadata;
  return (
    <>
      <Item label="Duration">
        {container.durationSeconds === null
          ? '—'
          : formatMediaDuration(container.durationSeconds)}
      </Item>
      <Item label="Video" testId="job-metadata-video">
        {video
          ? [
              `${video.width}x${video.height}`,
              video.codec,
              video.frameRate === null ? null : `${video.frameRate} fps`,
            ]
              .filter(Boolean)
              .join(' · ')
          : 'none'}
      </Item>
      <Item label="Audio">
        {audio
          ? `${audio.codec} · ${audio.channels} ch · ${audio.sampleRate} Hz`
          : 'none'}
      </Item>
      <Item label="Container">{container.formatName}</Item>
    </>
  );
}

function Item({
  label,
  testId,
  children,
}: {
  label: string;
  testId?: string;
  children: React.ReactNode;
}) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd data-testid={testId} className="min-w-0 truncate">
        {children}
      </dd>
    </>
  );
}
