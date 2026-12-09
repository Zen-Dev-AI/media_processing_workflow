import '@xyflow/react/dist/style.css';
import type { Step } from '@repo/contracts/jobs';
import { Background, type NodeTypes, ReactFlow } from '@xyflow/react';
import { useMemo } from 'react';
import { buildStepEdges, buildStepNodes } from '../lib/graph';
import { StepNode } from './step-node';

// Defined once: React Flow re-creates every node when nodeTypes changes.
const nodeTypes: NodeTypes = { step: StepNode };

/**
 * The job's steps as a read-only graph (design D9): positions are fixed,
 * nodes cannot be dragged, connected or deleted. Statuses update as the
 * page polls.
 */
export function StepGraph({ steps }: { steps: readonly Step[] }) {
  const nodes = useMemo(() => buildStepNodes(steps), [steps]);
  const edges = useMemo(() => buildStepEdges(steps), [steps]);

  return (
    <div
      data-testid="job-graph"
      className="h-[480px] overflow-hidden rounded-xl ring-1 ring-foreground/10"
    >
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        deleteKeyCode={null}
        fitView
        fitViewOptions={{ padding: 0.1 }}
        minZoom={0.3}
      >
        <Background />
      </ReactFlow>
    </div>
  );
}
