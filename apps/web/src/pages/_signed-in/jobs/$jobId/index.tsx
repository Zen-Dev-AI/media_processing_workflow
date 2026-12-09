import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { jobDetailQueryOptions, JobNotFoundError } from '~/api/jobs';
import { Button } from '~/components/ui/button';
import { useJobEventStream } from '../hooks/use-job-event-stream';
import { JobOutputs } from './components/job-outputs';
import { JobSummary } from './components/job-summary';
import { ReviewPanel, ReviewResult } from './components/review-panel';
import { StepGraph } from './components/step-graph';

export const Route = createFileRoute('/_signed-in/jobs/$jobId/')({
  component: JobPage,
});

/** A job's steps as a graph, its details and outputs (design D9). */
function JobPage() {
  const { jobId } = Route.useParams();
  // Live updates; polls only while the event stream is down.
  const live = useJobEventStream();
  const jobQuery = useQuery(jobDetailQueryOptions(jobId, live));

  if (jobQuery.error instanceof JobNotFoundError) {
    return (
      <section className="space-y-4">
        <h1
          data-testid="job-not-found"
          className="text-2xl font-semibold tracking-tight"
        >
          Job not found
        </h1>
        <p className="text-muted-foreground">
          There is no job with the id {jobId}.
        </p>
        <BackToJobs />
      </section>
    );
  }

  return (
    <section className="flex flex-col gap-6">
      <BackToJobs />

      {jobQuery.isPending && (
        <p className="text-sm text-muted-foreground">Loading job...</p>
      )}

      {jobQuery.error && !jobQuery.data && (
        <p role="alert" className="text-sm text-destructive">
          {jobQuery.error.message}
        </p>
      )}

      {jobQuery.data && (
        <>
          <JobSummary job={jobQuery.data} />
          {jobQuery.data.review && (
            <ReviewResult review={jobQuery.data.review} />
          )}
          {jobQuery.data.status === 'awaiting_review' ? (
            <ReviewPanel job={jobQuery.data}>
              <JobOutputs outputs={jobQuery.data.outputs} />
            </ReviewPanel>
          ) : (
            <JobOutputs outputs={jobQuery.data.outputs} />
          )}
          {jobQuery.data.steps.length > 0 ? (
            <StepGraph steps={jobQuery.data.steps} />
          ) : (
            <p
              data-testid="no-step-details"
              className="rounded-xl p-6 text-center text-sm text-muted-foreground ring-1 ring-foreground/10"
            >
              No step details: this job was processed before steps were
              recorded.
            </p>
          )}
        </>
      )}
    </section>
  );
}

function BackToJobs() {
  return (
    <Button asChild variant="ghost" size="sm" className="self-start">
      <Link to="/jobs">← Jobs</Link>
    </Button>
  );
}
