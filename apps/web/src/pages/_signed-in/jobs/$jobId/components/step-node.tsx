import { Handle, type NodeProps, Position } from '@xyflow/react';
import { cn } from '~/lib/utils';
import { formatDuration } from '../../lib/format';
import { STEP_NODE_WIDTH, type StepNode as StepNodeType } from '../lib/graph';
import { StepStatusBadge } from './step-status-badge';

/** One step in the graph: label, status, attempt, progress and error. */
export function StepNode({ data }: NodeProps<StepNodeType>) {
  const { name, label, step } = data;
  const status = step?.status ?? 'pending';

  return (
    <div
      data-testid={`step-node-${name}`}
      style={{ width: STEP_NODE_WIDTH }}
      className={cn(
        'space-y-1.5 rounded-lg border bg-card px-3 py-2 text-card-foreground shadow-xs',
        status === 'failed' && 'border-destructive/50',
        status === 'skipped' && 'opacity-60',
      )}
    >
      {/* Edges attach here; nothing can be connected by hand. */}
      <Handle
        type="target"
        position={Position.Left}
        isConnectable={false}
        className="!opacity-0"
      />
      <div className="truncate text-sm font-medium" title={label}>
        {label}
      </div>
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <StepStatusBadge status={status} data-testid={`step-status-${name}`} />
        {step && step.attempt > 1 && (
          <span data-testid={`step-attempt-${name}`}>
            Attempt {step.attempt}
          </span>
        )}
        <span className="ml-auto">
          {formatDuration(step?.startedAt ?? null, step?.completedAt ?? null)}
        </span>
      </div>
      {status === 'running' && step && step.progress !== null && (
        <div
          role="progressbar"
          aria-label={`${label} progress`}
          aria-valuenow={step.progress}
          aria-valuemin={0}
          aria-valuemax={100}
          className="h-1.5 overflow-hidden rounded-full bg-muted"
        >
          <div
            className="h-full bg-sky-500 transition-[width]"
            style={{ width: `${step.progress}%` }}
          />
        </div>
      )}
      {status === 'failed' && step?.errorMessage && (
        <p
          data-testid={`step-error-${name}`}
          title={step.errorMessage}
          className="line-clamp-3 text-xs break-words text-destructive"
        >
          {step.errorMessage}
        </p>
      )}
      <Handle
        type="source"
        position={Position.Right}
        isConnectable={false}
        className="!opacity-0"
      />
    </div>
  );
}
