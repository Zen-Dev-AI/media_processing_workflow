import type { Job } from '@repo/contracts/jobs';
import { Link } from '@tanstack/react-router';
import { Fragment } from 'react';
import {
  formatBytes,
  formatDateTime,
  formatDuration,
  formatMetadataSummary,
} from '../lib/format';
import { JobStatusBadge } from './job-status-badge';

/**
 * List of jobs: no controls to retry, cancel or change them. The filename
 * is the row's only link, to the job's page.
 */
export function JobTable({ jobs }: { jobs: Job[] }) {
  return (
    <div className="overflow-x-auto rounded-xl ring-1 ring-foreground/10">
      <table data-testid="job-table" className="w-full text-sm">
        <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
          <tr>
            <th scope="col" className="px-4 py-2 font-medium">
              Job
            </th>
            <th scope="col" className="px-4 py-2 font-medium">
              File
            </th>
            <th scope="col" className="px-4 py-2 font-medium">
              Status
            </th>
            <th scope="col" className="px-4 py-2 font-medium">
              Media
            </th>
            <th scope="col" className="px-4 py-2 font-medium">
              Created
            </th>
            <th scope="col" className="px-4 py-2 font-medium">
              Finished
            </th>
          </tr>
        </thead>
        <tbody>
          {jobs.map((job) => (
            <Fragment key={job.id}>
              <tr
                data-testid={`job-row-${job.id}`}
                className="border-t border-foreground/10"
              >
                <td className="px-4 py-3 font-mono text-xs" title={job.id}>
                  {job.id.slice(0, 8)}
                </td>
                <td className="max-w-56 px-4 py-3">
                  <Link
                    to="/jobs/$jobId"
                    params={{ jobId: job.id }}
                    data-testid={`job-link-${job.id}`}
                    className="block truncate font-medium underline-offset-4 hover:underline"
                    title={job.source.filename}
                  >
                    {job.source.filename}
                  </Link>
                  <div className="text-xs text-muted-foreground">
                    {formatBytes(job.source.sizeBytes)}
                  </div>
                </td>
                <td className="px-4 py-3">
                  <JobStatusBadge
                    status={job.status}
                    data-testid={`job-status-${job.id}`}
                  />
                </td>
                <td
                  data-testid={`job-metadata-${job.id}`}
                  className="px-4 py-3 whitespace-nowrap text-muted-foreground"
                >
                  {job.metadata ? formatMetadataSummary(job.metadata) : '—'}
                </td>
                <td className="px-4 py-3 whitespace-nowrap text-muted-foreground">
                  {formatDateTime(job.createdAt)}
                </td>
                <td className="px-4 py-3 whitespace-nowrap text-muted-foreground">
                  {formatDateTime(job.completedAt)}
                  {job.completedAt && job.startedAt && (
                    <span className="ml-1 text-xs">
                      ({formatDuration(job.startedAt, job.completedAt)})
                    </span>
                  )}
                </td>
              </tr>
              {job.status === 'failed' && job.errorMessage && (
                <tr>
                  <td
                    colSpan={6}
                    data-testid={`job-error-${job.id}`}
                    className="px-4 pb-3 text-xs text-destructive"
                  >
                    {job.errorMessage}
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}
