import type { JobStatus } from '@repo/contracts/jobs';
import { cn } from '~/lib/utils';

const STYLES: Record<JobStatus, string> = {
  queued: 'bg-muted text-muted-foreground',
  running: 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300',
  succeeded:
    'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300',
  failed: 'bg-destructive/10 text-destructive',
};

export function JobStatusBadge({
  status,
  className,
  ...props
}: { status: JobStatus } & React.ComponentProps<'span'>) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium',
        STYLES[status],
        className,
      )}
      {...props}
    >
      {status === 'running' && (
        <span
          aria-hidden
          className="size-1.5 animate-pulse rounded-full bg-current"
        />
      )}
      {status}
    </span>
  );
}
