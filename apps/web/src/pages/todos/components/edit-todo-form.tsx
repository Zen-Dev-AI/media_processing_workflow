import type { Todo } from '@repo/contracts/todos';
import { useForm } from '@tanstack/react-form';
import { FieldError } from '~/components/field-error';
import { Button } from '~/components/ui/button';
import { Input } from '~/components/ui/input';
import { Label } from '~/components/ui/label';
import { Textarea } from '~/components/ui/textarea';
import { TodoFormSchema, type TodoFormValues } from '../lib/todo-form-schema';

interface EditTodoFormProps {
  todo: Todo;
  onSave: (values: TodoFormValues) => Promise<void>;
  onCancel: () => void;
}

export function EditTodoForm({ todo, onSave, onCancel }: EditTodoFormProps) {
  const form = useForm({
    defaultValues: { title: todo.title, description: todo.description ?? '' },
    validators: { onSubmit: TodoFormSchema },
    onSubmit: ({ value }) => onSave(value),
  });

  const titleId = `edit-title-${todo.id}`;
  const descriptionId = `edit-description-${todo.id}`;

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        void form.handleSubmit();
      }}
    >
      <form.Field name="title">
        {(field) => (
          <div className="grid gap-2">
            <Label htmlFor={titleId}>Edit Title</Label>
            <Input
              id={titleId}
              name={field.name}
              value={field.state.value}
              onBlur={field.handleBlur}
              onChange={(e) => field.handleChange(e.target.value)}
              aria-invalid={field.state.meta.errors.length > 0}
            />
            <FieldError errors={field.state.meta.errors} />
          </div>
        )}
      </form.Field>

      <form.Field name="description">
        {(field) => (
          <div className="grid gap-2">
            <Label htmlFor={descriptionId}>Edit Description</Label>
            <Textarea
              id={descriptionId}
              name={field.name}
              rows={2}
              value={field.state.value}
              onBlur={field.handleBlur}
              onChange={(e) => field.handleChange(e.target.value)}
              aria-invalid={field.state.meta.errors.length > 0}
            />
            <FieldError errors={field.state.meta.errors} />
          </div>
        )}
      </form.Field>

      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <form.Subscribe
          selector={(state) => [state.canSubmit, state.isSubmitting] as const}
        >
          {([canSubmit, isSubmitting]) => (
            <Button type="submit" disabled={!canSubmit || isSubmitting}>
              {isSubmitting ? 'Saving...' : 'Save'}
            </Button>
          )}
        </form.Subscribe>
      </div>
    </form>
  );
}
