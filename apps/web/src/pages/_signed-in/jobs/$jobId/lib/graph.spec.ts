import type { Step } from '@repo/contracts/jobs';
import { STEP_EDGES, STEP_NAMES } from '@repo/contracts/steps';
import { describe, expect, it } from 'vitest';
import {
  buildStepEdges,
  buildStepNodes,
  STEP_LAYOUT,
  STEP_NODE_WIDTH,
} from './graph';

const step = (name: Step['name'], status: Step['status']): Step => ({
  name,
  status,
  attempt: status === 'pending' ? 0 : 1,
  progress: null,
  startedAt: null,
  completedAt: null,
  errorMessage: null,
});

describe('STEP_LAYOUT', () => {
  it('has a position for every step and no other', () => {
    expect(Object.keys(STEP_LAYOUT).sort()).toEqual([...STEP_NAMES].sort());
  });

  it('never puts two nodes on top of each other', () => {
    const positions = Object.values(STEP_LAYOUT);
    for (const [i, a] of positions.entries()) {
      for (const b of positions.slice(i + 1)) {
        const apart =
          Math.abs(a.x - b.x) >= STEP_NODE_WIDTH || Math.abs(a.y - b.y) >= 80;
        expect(apart).toBe(true);
      }
    }
  });

  it('places every step to the right of the steps it follows', () => {
    for (const [from, to] of STEP_EDGES) {
      expect(STEP_LAYOUT[to].x).toBeGreaterThan(STEP_LAYOUT[from].x);
    }
  });
});

describe('buildStepNodes', () => {
  it('builds one node per step, in step order, with its record', () => {
    const steps = [step('promote', 'succeeded'), step('probe', 'running')];

    const nodes = buildStepNodes(steps);

    expect(nodes.map((n) => n.id)).toEqual([...STEP_NAMES]);
    expect(nodes[0]).toMatchObject({
      type: 'step',
      position: STEP_LAYOUT.promote,
      data: { name: 'promote', label: 'Store source', step: steps[0] },
    });
    expect(nodes.find((n) => n.id === 'thumbnail')?.data.step).toBeNull();
  });
});

describe('buildStepEdges', () => {
  it('builds one edge per STEP_EDGES pair', () => {
    const edges = buildStepEdges([]);

    expect(edges.map((e) => [e.source, e.target])).toEqual(
      STEP_EDGES.map(([from, to]) => [from, to]),
    );
    expect(new Set(edges.map((e) => e.id)).size).toBe(edges.length);
  });

  it('animates the edges into a running step', () => {
    const edges = buildStepEdges([
      step('promote', 'succeeded'),
      step('probe', 'running'),
    ]);

    expect(edges.filter((e) => e.animated).map((e) => e.id)).toEqual([
      'promote->probe',
    ]);
  });
});
