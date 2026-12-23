// The signal a waiting workflow gets when a managed service's job ends
// (add-captions D2). No imports: workflow code loads this file.

export const ANALYSIS_JOB_ENDED_SIGNAL = 'analysisJobEnded';

export interface AnalysisJobEnded {
  service: 'transcribe';
  /** The service job's name or ID, as its start activity returned it. */
  providerJobId: string;
  status: 'completed' | 'failed';
  failureReason?: string;
}
