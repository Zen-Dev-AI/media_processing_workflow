import { Link } from '@tanstack/react-router';
import { Button } from '~/components/ui/button';

/** Shown for any URL that matches no page. */
export function NotFound() {
  return (
    <section className="space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">Page not found</h1>
      <p className="text-muted-foreground">
        The page you are looking for does not exist.
      </p>
      <Button asChild variant="outline">
        <Link to="/">Back home</Link>
      </Button>
    </section>
  );
}
