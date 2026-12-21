import { cn } from 'cn';
import type { ComponentProps } from 'react';

import { ChevronDownIcon } from '#components/icon';

/** A native `<select>`, so phones show their own picker. */
export function Select({ className, children, ...props }: ComponentProps<'select'>) {
  return (
    <span data-slot="select" className="relative inline-flex">
      <select
        className={cn(
          'border-input bg-card focus-ring focus-visible:border-ring h-10 w-full cursor-pointer appearance-none rounded-full border pr-9 pl-4 text-base outline-offset-0 transition-colors disabled:cursor-not-allowed disabled:opacity-50 md:text-sm',
          className,
        )}
        {...props}
      >
        {children}
      </select>
      <ChevronDownIcon className="text-muted-foreground pointer-events-none absolute top-1/2 right-3 -translate-y-1/2" />
    </span>
  );
}
