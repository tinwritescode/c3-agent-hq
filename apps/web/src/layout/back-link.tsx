import { Button } from '@c3/web-ui/button';
import { ArrowLeftIcon } from '@c3/web-ui/icon';
import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';

/** Leads from a page about one thing back to the Note list. */
export function BackLink({ children }: { readonly children: ReactNode }) {
  return (
    <Button
      asChild
      variant="ghost"
      size="sm"
      className="text-muted-foreground hover:text-foreground -ml-2.5"
    >
      <Link to="/notes">
        <ArrowLeftIcon />
        {children}
      </Link>
    </Button>
  );
}
