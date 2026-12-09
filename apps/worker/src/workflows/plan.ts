// Pure and deterministic: safe to call from workflow code.
import type { MediaMetadata } from '@repo/contracts/uploads';
import {
  HLS_RENDITIONS,
  OUTPUT_STEPS,
  type StepName,
} from '@repo/contracts/steps';

export interface OutputPlan {
  /** Output steps to run, plus `hls_playlist` when any rendition runs. */
  run: StepName[];
  /** Steps not needed for this source, recorded as `skipped`. */
  skipped: StepName[];
}

/**
 * Which output steps a source needs (add-processing-pipeline design D4):
 * audio-only sources get only the preview; video sources skip renditions
 * taller than the source, except 360p, which always runs so every video has
 * a stream.
 */
export function planOutputs(metadata: MediaMetadata): OutputPlan {
  const video = metadata.video;
  const needed = new Set<StepName>(['preview']);
  if (video) {
    needed.add('thumbnail');
    for (const rendition of HLS_RENDITIONS) {
      if (rendition.name === '360p' || rendition.height <= video.height) {
        needed.add(rendition.step);
      }
    }
    needed.add('hls_playlist');
  }
  const candidates: StepName[] = [...OUTPUT_STEPS, 'hls_playlist'];
  return {
    run: candidates.filter((step) => needed.has(step)),
    skipped: candidates.filter((step) => !needed.has(step)),
  };
}
