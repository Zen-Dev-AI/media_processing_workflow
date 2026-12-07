import { useQuery } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { todosQueryOptions } from '~/api/todos';
import { CreateTodoForm } from './components/create-todo-form';
import { TodoItem } from './components/todo-item';

export const Route = createFileRoute('/todos/')({
  component: TodosPage,
});

function TodosPage() {
  const todosQuery = useQuery(todosQueryOptions());

  return (
    <section className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold tracking-tight">Todos</h1>

      <CreateTodoForm />

      {todosQuery.isPending && (
        <p className="text-sm text-muted-foreground">Loading todos...</p>
      )}

      {todosQuery.error && (
        <p role="alert" className="text-sm text-destructive">
          {todosQuery.error.message}
        </p>
      )}

      {todosQuery.data?.length === 0 && (
        <p
          data-testid="empty-todos"
          className="text-center text-sm text-muted-foreground"
        >
          No todos yet. Create your first one above.
        </p>
      )}

      {todosQuery.data && todosQuery.data.length > 0 && (
        <ul data-testid="todo-list" className="flex flex-col gap-3">
          {todosQuery.data.map((todo) => (
            <TodoItem key={todo.id} todo={todo} />
          ))}
        </ul>
      )}
    </section>
  );
}
