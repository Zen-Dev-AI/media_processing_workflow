import type { Step } from '@repo/contracts/jobs';
import {
  STEP_EDGES,
  STEP_LABELS,
  STEP_NAMES,
  type StepName,
} from '@repo/contracts/steps';
import type { Edge, Node } from '@xyflow/react';

// The step graph never changes shape, so positions are fixed here rather
// than computed by a layout library (design D9). Columns follow the step
// order: promote, probe, the five output steps stacked, the captions and the
// HLS playlist, then the review.

const COLUMN = 230;
const ROW = 100;

/** Top-left position of each step's node. */
export const STEP_LAYOUT: Readonly<Record<StepName, { x: number; y: number }>> =
  {
    promote: { x: 0, y: 2 * ROW },
    probe: { x: COLUMN, y: 2 * ROW },
    thumbnail: { x: 2 * COLUMN, y: 0 },
    preview: { x: 2 * COLUMN, y: ROW },
    hls_360p: { x: 2 * COLUMN, y: 2 * ROW },
    hls_720p: { x: 2 * COLUMN, y: 3 * ROW },
    hls_1080p: { x: 2 * COLUMN, y: 4 * ROW },
    hls_playlist: { x: 3 * COLUMN, y: 3 * ROW },
    captions: { x: 3 * COLUMN, y: ROW },
    qc_review: { x: 4 * COLUMN, y: 2 * ROW },
  };

/** Width of a step node, in graph units. */
export const STEP_NODE_WIDTH = 190;

export type StepNodeData = {
  name: StepName;
  label: string;
  /** The step's record; null if the API did not return one. */
  step: Step | null;
};
export type StepNode = Node<StepNodeData, 'step'>;

/** One node per step, in step order, carrying the step's record. */
export function buildStepNodes(steps: readonly Step[]): StepNode[] {
  return STEP_NAMES.map((name) => ({
    id: name,
    type: 'step',
    position: STEP_LAYOUT[name],
    data: {
      name,
      label: STEP_LABELS[name],
      step: steps.find((step) => step.name === name) ?? null,
    },
  }));
}

/** One edge per `STEP_EDGES` pair; animated while the step it leads to runs. */
export function buildStepEdges(steps: readonly Step[]): Edge[] {
  const running = new Set(
    steps.filter((step) => step.status === 'running').map((step) => step.name),
  );
  return STEP_EDGES.map(([source, target]) => ({
    id: `${source}->${target}`,
    source,
    target,
    animated: running.has(target),
  }));
}
