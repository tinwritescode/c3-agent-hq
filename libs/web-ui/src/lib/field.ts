import { cva } from 'class-variance-authority';

/** What every text field shares. `flush` is for a field inside a frame that several fields share. */
export const fieldVariants = cva(
  'placeholder:text-muted-foreground w-full text-base text-ellipsis disabled:cursor-not-allowed disabled:opacity-50',
  {
    variants: {
      frame: {
        boxed:
          'border-input bg-card focus-ring focus-visible:border-ring aria-invalid:border-danger-foreground rounded-lg border px-3 outline-offset-0 transition-colors md:text-sm',
        flush: 'border-0 bg-transparent px-5 outline-none',
      },
    },
    defaultVariants: { frame: 'boxed' },
  },
);

export interface FieldFrameProps {
  /** `flush` leaves out the border and the focus ring; the frame around it must show both. */
  readonly frame?: 'boxed' | 'flush';
}
