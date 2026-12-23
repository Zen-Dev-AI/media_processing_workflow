import { z } from 'zod';
import type { AnalysisJobEnded } from './analysis-job-ended.js';

/** A service's completion event, and the job it belongs to. */
export interface AnalysisEvent {
  jobId: string;
  result: AnalysisJobEnded;
}

const TranscribeEventSchema = z.object({
  source: z.literal('aws.transcribe'),
  detail: z.object({
    TranscriptionJobName: z.string().min(1),
    TranscriptionJobStatus: z.enum(['COMPLETED', 'FAILED']),
    FailureReason: z.string().optional(),
  }),
});

/** Name of a job's Transcribe job; unique per stage and job (add-captions D2). */
export function captionsJobName(prefix: string, jobId: string): string {
  return `${prefix}-captions-${jobId}`;
}

/**
 * Reads a message from the analysis events queue. Null for anything that is
 * not a completion event of this stage's jobs, which no retry would fix.
 */
export function parseAnalysisEvent(
  body: string,
  jobPrefix: string,
): AnalysisEvent | null {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return null;
  }
  const event = TranscribeEventSchema.safeParse(json);
  if (!event.success) return null;
  const { detail } = event.data;
  const start = captionsJobName(jobPrefix, '');
  const name = detail.TranscriptionJobName;
  const jobId = z.uuid().safeParse(name.slice(start.length));
  if (!name.startsWith(start) || !jobId.success) return null;
  return {
    jobId: jobId.data,
    result: {
      service: 'transcribe',
      providerJobId: name,
      status:
        detail.TranscriptionJobStatus === 'COMPLETED' ? 'completed' : 'failed',
      ...(detail.FailureReason === undefined
        ? {}
        : { failureReason: detail.FailureReason }),
    },
  };
}
