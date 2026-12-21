import { createFileRoute } from '@tanstack/react-router';

/** Matches `/sign-in` itself; `routes/sign-in/route.tsx` renders the page for both index and splat. */
export const Route = createFileRoute('/sign-in/')({
  component: () => null,
});
