import { describe, expect, it } from 'vitest';
// oxlint-disable-next-line import/default -- Vite's ?raw import has a default export the linter cannot see.
import processingSource from './processing.ts?raw';
// oxlint-disable-next-line import/default -- as above.
import stepsSource from './steps.ts?raw';
import {
  ANALYSIS_STEPS,
  HLS_RENDITIONS,
  OUTPUT_STEPS,
  STEP_EDGES,
  STEP_LABELS,
  STEP_NAMES,
  type StepName,
} from './steps.js';

describe('the step graph', () => {
  it('names only known steps in its edges', () => {
    for (const [from, to] of STEP_EDGES) {
      expect(STEP_NAMES).toContain(from);
      expect(STEP_NAMES).toContain(to);
    }
  });

  it('has edges that only go forward in step order', () => {
    for (const [from, to] of STEP_EDGES) {
      expect(STEP_NAMES.indexOf(from)).toBeLessThan(STEP_NAMES.indexOf(to));
    }
  });

  it('has no cycles', () => {
    // Kahn's algorithm: a graph has no cycles exactly when every node can be
    // removed in some order that only removes nodes with no incoming edges.
    const incoming = new Map<StepName, number>(
      STEP_NAMES.map((name) => [name, 0]),
    );
    for (const [, to] of STEP_EDGES) {
      incoming.set(to, (incoming.get(to) ?? 0) + 1);
    }
    const ready = STEP_NAMES.filter((name) => incoming.get(name) === 0);
    let removed = 0;
    while (ready.length > 0) {
      const name = ready.pop()!;
      removed++;
      for (const [from, to] of STEP_EDGES) {
        if (from !== name) continue;
        const left = incoming.get(to)! - 1;
        incoming.set(to, left);
        if (left === 0) ready.push(to);
      }
    }
    expect(removed).toBe(STEP_NAMES.length);
  });

  it('connects every step', () => {
    const connected = new Set(STEP_EDGES.flat());
    expect([...connected].sort()).toEqual([...STEP_NAMES].sort());
  });

  it('starts every output step after probe and ends with qc_review', () => {
    for (const step of OUTPUT_STEPS) {
      expect(STEP_EDGES).toContainEqual(['probe', step]);
    }
    expect(STEP_EDGES.filter(([, to]) => to === 'qc_review')).toEqual([
      ['thumbnail', 'qc_review'],
      ['preview', 'qc_review'],
      ['hls_playlist', 'qc_review'],
      ['captions', 'qc_review'],
    ]);
  });

  it('runs analysis steps on the preview, before the review', () => {
    for (const step of ANALYSIS_STEPS) {
      expect(STEP_EDGES).toContainEqual(['preview', step]);
      expect(STEP_EDGES).toContainEqual([step, 'qc_review']);
      // A failed output step fails the job; a failed analysis step doesn't.
      expect(OUTPUT_STEPS).not.toContain(step);
    }
  });

  it('has a rendition for every hls_* rendition step', () => {
    expect(HLS_RENDITIONS.map((r) => r.step)).toEqual([
      'hls_360p',
      'hls_720p',
      'hls_1080p',
    ]);
  });

  it('labels every step', () => {
    expect(Object.keys(STEP_LABELS).sort()).toEqual([...STEP_NAMES].sort());
  });

  it.each([
    ['steps.ts', stepsSource],
    ['processing.ts', processingSource],
  ])('%s imports nothing, so workflow code can load it', (_name, source) => {
    expect(source).not.toMatch(/from\s+['"]zod/);
    expect(source).not.toMatch(/^import\s/m);
  });
});
