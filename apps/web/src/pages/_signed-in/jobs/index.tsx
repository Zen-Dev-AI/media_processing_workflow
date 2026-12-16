import { useInfiniteQuery } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { jobsQueryOptions } from '~/api/jobs';
import { Button } from '~/components/ui/button';
import { JobTable } from './components/job-table';
import { UploadForm } from './components/upload-form';
import { useJobEventStream } from './hooks/use-job-event-stream';

export const Route = createFileRoute('/_signed-in/jobs/')({
  component: JobsPage,
});

function JobsPage() {
  // Live updates; polls only while the event stream is down.
  const live = useJobEventStream();
  const jobsQuery = useInfiniteQuery(jobsQueryOptions(live));
  const jobs = jobsQuery.data?.pages.flatMap((page) => page.jobs);

  return (
    <section className="flex flex-col gap-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">Jobs</h1>
        <p className="text-sm text-muted-foreground">
          Upload an audio or video file to start a job. This list refreshes
          automatically.
        </p>
      </div>

      <UploadForm />

      {jobsQuery.isPending && (
        <p className="text-sm text-muted-foreground">Loading jobs...</p>
      )}

      {jobsQuery.error && (
        <p role="alert" className="text-sm text-destructive">
          {jobsQuery.error.message}
        </p>
      )}

      {jobs?.length === 0 && (
        <p
          data-testid="empty-jobs"
          className="text-center text-sm text-muted-foreground"
        >
          No jobs yet. Upload a file to start one.
        </p>
      )}

      {jobs && jobs.length > 0 && <JobTable jobs={jobs} />}

      {jobsQuery.hasNextPage && (
        <Button
          variant="outline"
          className="self-center"
          data-testid="load-more-jobs"
          disabled={jobsQuery.isFetchingNextPage}
          onClick={() => void jobsQuery.fetchNextPage()}
        >
          {jobsQuery.isFetchingNextPage ? 'Loading...' : 'Load more'}
        </Button>
      )}
    </section>
  );
}
