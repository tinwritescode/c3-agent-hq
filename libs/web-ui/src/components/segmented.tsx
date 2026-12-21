import { cn } from 'cn';
import { Slot } from 'radix-ui';
import type { ComponentProps } from 'react';

/** The track of a small set of choices. Give it to the element that groups and names them. */
export const segmentedTrack = 'bg-muted inline-flex items-center gap-0.5 rounded-full p-0.5';

/** One choice. Mark the chosen one with `aria-pressed` on a button, or `aria-current` on a link. */
export function SegmentedItem({
  className,
  asChild = false,
  ...props
}: ComponentProps<'button'> & { readonly asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : 'button';
  return (
    <Comp
      data-slot="segmented-item"
      className={cn(
        'text-muted-foreground hover:text-foreground focus-ring aria-pressed:bg-card aria-pressed:text-foreground aria-[current=true]:bg-card aria-[current=true]:text-foreground dark:aria-pressed:bg-border-strong dark:aria-[current=true]:bg-border-strong inline-flex h-7 min-w-7 cursor-pointer items-center justify-center rounded-full px-2 text-xs font-medium whitespace-nowrap transition-colors aria-pressed:shadow-xs aria-[current=true]:shadow-xs',
        className,
      )}
      {...props}
    />
  );
}
