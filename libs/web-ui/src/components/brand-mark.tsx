import { cn } from 'cn';
import type { ComponentProps } from 'react';

/** The app's mark, drawn like `favicon.svg`. Decorative: put the name of the app next to it. */
export function BrandMark({ className, ...props }: ComponentProps<'svg'>) {
  return (
    <svg
      width="28"
      height="28"
      viewBox="0 0 32 32"
      aria-hidden="true"
      data-slot="brand-mark"
      className={cn('size-7 shrink-0', className)}
      {...props}
    >
      <rect width="32" height="32" rx="8" className="fill-primary" />
      <path
        d="M9 11h14M9 16h14M9 21h8"
        fill="none"
        strokeWidth="2.5"
        strokeLinecap="round"
        className="stroke-primary-foreground"
      />
    </svg>
  );
}
