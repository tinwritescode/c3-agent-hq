import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from 'cn';
import { Slot } from 'radix-ui';
import * as React from 'react';

const badgeVariants = cva(
  'focus-ring inline-flex w-fit shrink-0 items-center justify-center gap-1.5 rounded-full border border-transparent px-2.5 py-0.5 text-xs font-medium whitespace-nowrap tabular-nums transition-colors [&>svg]:pointer-events-none [&>svg]:size-3.5',
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground [a&]:hover:bg-primary-hover',
        secondary: 'bg-muted text-foreground [a&]:hover:bg-accent',
        destructive: 'bg-danger text-danger-foreground [a&]:hover:border-danger-foreground/25',
        // What still waits for the Owner or the network: an Unsynced Note, a running job.
        warning: 'bg-warning text-warning-foreground [a&]:hover:border-warning-foreground/25',
        success: 'bg-success text-success-foreground [a&]:hover:border-success-foreground/25',
        outline:
          'border-border text-foreground [a&]:hover:bg-accent [a&]:hover:text-accent-foreground',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
);

function Badge({
  className,
  variant = 'default',
  asChild = false,
  dot = false,
  children,
  ...props
}: React.ComponentProps<'span'> &
  VariantProps<typeof badgeVariants> & {
    asChild?: boolean;
    /** Marks a state rather than a label, such as "Pending sync". Not together with `asChild`. */
    dot?: boolean;
  }) {
  const Comp = asChild ? Slot.Root : 'span';

  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    >
      {asChild ? (
        children
      ) : (
        <>
          {dot ? <span aria-hidden="true" className="size-1.5 rounded-full bg-current" /> : null}
          {children}
        </>
      )}
    </Comp>
  );
}

export { Badge, badgeVariants };
