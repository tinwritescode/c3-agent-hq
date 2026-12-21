import { cn } from 'cn';
import type { ComponentProps } from 'react';

/** A calm strip across the page for a state of the whole app, such as being offline. */
export function Banner({ className, children, ...props }: ComponentProps<'output'>) {
  return (
    <output
      aria-live="polite"
      data-slot="banner"
      className={cn(
        'bg-warning text-warning-foreground flex items-center justify-center gap-2 border-b px-4 py-2 text-center text-sm font-medium',
        className,
      )}
      {...props}
    >
      {children}
    </output>
  );
}
