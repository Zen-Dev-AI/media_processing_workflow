// The processing steps every job runs, and the graph they form.
// See openspec/changes/add-processing-pipeline/design.md (D1).
//
// This module has no Zod import on purpose: the worker's workflow code
// imports it, and workflow code runs in Temporal's sandbox, which should load
// as little as possible. The Zod schemas built on these constants are in
// jobs.ts.

/** Every step a job runs, in step order. */
export const STEP_NAMES = [
  'promote',
  'probe',
  'thumbnail',
  'preview',
  'hls_360p',
  'hls_720p',
  'hls_1080p',
  'hls_playlist',
  'captions',
  'qc_review',
] as const;
export type StepName = (typeof STEP_NAMES)[number];

/**
 * A step's lifecycle: pending -> running -> succeeded | failed, or
 * pending -> skipped when the step is not needed for this job.
 */
export const STEP_STATUSES = [
  'pending',
  'running',
  'succeeded',
  'failed',
  'skipped',
] as const;
export type StepStatus = (typeof STEP_STATUSES)[number];

/** Statuses a step never leaves. */
export const FINAL_STEP_STATUSES: readonly StepStatus[] = [
  'succeeded',
  'failed',
  'skipped',
];

/** An HLS rendition: its step, folder name, target height and video bitrate. */
export interface HlsRendition {
  step: Extract<StepName, `hls_${number}p`>;
  /** Folder under `outputs/hls/`, e.g. `360p`. */
  name: string;
  /** Target height in pixels; sources are never upscaled. */
  height: number;
  /** Target video bitrate in bits per second. */
  videoBitrate: number;
}

export const HLS_RENDITIONS: readonly HlsRendition[] = [
  { step: 'hls_360p', name: '360p', height: 360, videoBitrate: 800_000 },
  { step: 'hls_720p', name: '720p', height: 720, videoBitrate: 2_800_000 },
  { step: 'hls_1080p', name: '1080p', height: 1080, videoBitrate: 5_000_000 },
];

/** Audio bitrate of the preview and every HLS rendition, in bits per second. */
export const AUDIO_BITRATE = 128_000;

/** Output steps: they run side by side once `probe` has finished. */
export const OUTPUT_STEPS = [
  'thumbnail',
  'preview',
  ...HLS_RENDITIONS.map((r) => r.step),
] as const satisfies readonly StepName[];

/**
 * Steps a managed AWS service does while the workflow waits for its event
 * (add-captions D5). They inform the reviewer: a failed one is recorded, but
 * never fails the job.
 */
export const ANALYSIS_STEPS = [
  'captions',
] as const satisfies readonly StepName[];

/** Longest source that gets captions: Transcribe refuses longer audio. */
export const CAPTIONS_MAX_DURATION_SECONDS = 60 * 60;

/** `[from, to]`: `to` starts only after `from` has ended. */
export const STEP_EDGES: readonly (readonly [StepName, StepName])[] = [
  ['promote', 'probe'],
  ...OUTPUT_STEPS.map((step) => ['probe', step] as const),
  ...HLS_RENDITIONS.map((r) => [r.step, 'hls_playlist'] as const),
  ['preview', 'captions'],
  ['thumbnail', 'qc_review'],
  ['preview', 'qc_review'],
  ['hls_playlist', 'qc_review'],
  ['captions', 'qc_review'],
];

/** How each step is named in the UI. */
export const STEP_LABELS: Readonly<Record<StepName, string>> = {
  promote: 'Store source',
  probe: 'Read metadata',
  thumbnail: 'Thumbnail',
  preview: 'Preview',
  hls_360p: 'HLS 360p',
  hls_720p: 'HLS 720p',
  hls_1080p: 'HLS 1080p',
  hls_playlist: 'HLS playlist',
  captions: 'Captions',
  qc_review: 'QC review',
};
