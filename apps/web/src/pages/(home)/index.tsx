import { createFileRoute, Link } from '@tanstack/react-router';
import { Button } from '~/components/ui/button';

export const Route = createFileRoute('/(home)/')({
  component: HomePage,
});

function HomePage() {
  return (
    <section className="space-y-4">
      <h1 className="text-3xl font-semibold tracking-tight">
        TypeScript Monorepo Starter
      </h1>
      <p className="text-muted-foreground">
        Turborepo + pnpm + NestJS 12 + Drizzle ORM + TanStack Start + Zod v4.
      </p>
      <Button asChild>
        <Link to="/todos">Open Todos</Link>
      </Button>
    </section>
  );
}
