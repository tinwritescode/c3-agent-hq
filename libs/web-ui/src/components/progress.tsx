import { cn } from 'cn';
import type { ComponentProps } from 'react';

/**
 * A native `<progress>`: the Content Security Policy blocks the inline width a drawn bar needs.
 * Leave out `value` while the total is unknown. Always give it an `aria-label`.
 */
export function Progress({ className, ...props }: ComponentProps<'progress'>) {
  return (
    <progress
      data-slot="progress"
      className={cn(
        'bg-muted [&::-moz-progress-bar]:bg-primary [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:bg-primary indeterminate:bg-primary/40 indeterminate:[&::-webkit-progress-bar]:bg-primary/40 block h-1.5 w-full appearance-none overflow-hidden rounded-full border-0 indeterminate:animate-pulse motion-reduce:animate-none [&::-moz-progress-bar]:rounded-full [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:transition-[inline-size]',
        className,
      )}
      {...props}
    />
  );
}
