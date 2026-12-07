import type { Todo } from '@repo/contracts/todos';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { PencilIcon, Trash2Icon } from 'lucide-react';
import { useState } from 'react';
import { deleteTodo, todoKeys, updateTodo } from '~/api/todos';
import { Button } from '~/components/ui/button';
import { Card, CardContent } from '~/components/ui/card';
import { Checkbox } from '~/components/ui/checkbox';
import { cn } from '~/lib/utils';
import { EditTodoForm } from './edit-todo-form';

export function TodoItem({ todo }: { todo: Todo }) {
  const queryClient = useQueryClient();
  const [isEditing, setIsEditing] = useState(false);

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: todoKeys.all });

  const updateMutation = useMutation({
    mutationFn: (input: Parameters<typeof updateTodo>[1]) =>
      updateTodo(todo.id, input),
    // Returning the promise keeps the mutation pending until the list has
    // refetched, so the optimistic value below never flickers back.
    onSuccess: invalidate,
  });

  // Optimistic toggle: show the new value as soon as the box is clicked, then
  // fall back to server state once the request settles (reverting on error).
  const [optimisticCompleted, setOptimisticCompleted] = useState<
    boolean | null
  >(null);
  const completed = optimisticCompleted ?? todo.completed;

  const toggleCompleted = (next: boolean) => {
    setOptimisticCompleted(next);
    updateMutation.mutate(
      { completed: next },
      { onSettled: () => setOptimisticCompleted(null) },
    );
  };

  const deleteMutation = useMutation({
    mutationFn: () => deleteTodo(todo.id),
    onSuccess: invalidate,
  });

  const checkboxId = `todo-${todo.id}`;

  return (
    <li data-testid={`todo-item-${todo.id}`}>
      <Card size="sm">
        <CardContent>
          {isEditing ? (
            <EditTodoForm
              todo={todo}
              onCancel={() => setIsEditing(false)}
              onSave={async (values) => {
                await updateMutation.mutateAsync({
                  title: values.title,
                  description: values.description.trim() || null,
                });
                setIsEditing(false);
              }}
            />
          ) : (
            <div className="flex items-start gap-3">
              <Checkbox
                id={checkboxId}
                className="mt-0.5"
                checked={completed}
                disabled={updateMutation.isPending}
                onCheckedChange={(checked) => toggleCompleted(checked === true)}
                aria-label={`Mark "${todo.title}" as ${completed ? 'incomplete' : 'complete'}`}
              />
              <label htmlFor={checkboxId} className="min-w-0 flex-1">
                <span
                  className={cn(
                    'block font-medium break-words',
                    completed && 'text-muted-foreground line-through',
                  )}
                >
                  {todo.title}
                </span>
                {todo.description && (
                  <span className="mt-1 block text-sm break-words text-muted-foreground">
                    {todo.description}
                  </span>
                )}
              </label>
              <div className="flex shrink-0 gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setIsEditing(true)}
                >
                  <PencilIcon />
                  Edit
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-destructive hover:text-destructive"
                  onClick={() => deleteMutation.mutate()}
                  disabled={deleteMutation.isPending}
                >
                  <Trash2Icon />
                  Delete
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </li>
  );
}
