import { createFileRoute } from '@tanstack/react-router';

/** Catches Clerk's multi-step paths under `/sign-in/*` (such as `/sign-in/factor-one`). */
export const Route = createFileRoute('/sign-in/$')({
  component: () => null,
});
