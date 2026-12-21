import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from 'cn';
import { type ComponentProps, type ReactNode, useId } from 'react';

import { PaperclipIcon, UploadIcon } from '#components/icon';

const filePickerVariants = cva(
  'has-focus-visible:outline-ring relative flex outline-2 outline-offset-2 outline-transparent transition-colors',
  {
    variants: {
      variant: {
        /** A quiet button for a toolbar. */
        button:
          'hover:bg-accent h-9 w-fit items-center gap-2 rounded-full px-3 text-sm font-medium has-disabled:hover:bg-transparent',
        /** A framed area with room for a hint. Files can be dropped anywhere on it. */
        dropzone:
          'border-input hover:border-ring hover:bg-accent bg-surface has-disabled:hover:border-input has-disabled:hover:bg-surface flex-col items-center gap-1 rounded-xl border border-dashed px-4 py-5 text-center text-sm font-medium',
      },
    },
    defaultVariants: { variant: 'button' },
  },
);

interface FilePickerProps
  extends
    Omit<ComponentProps<'input'>, 'type' | 'children'>,
    VariantProps<typeof filePickerVariants> {
  /** Names the control, for example "Attach files". */
  readonly label: ReactNode;
  /** What may be picked; read out together with the label. */
  readonly hint?: ReactNode;
}

/**
 * A native file input that covers its own label: click, keyboard and drag and drop all come from the
 * browser. The browser's "No file chosen" is hidden, so show what became of the files elsewhere.
 */
export function FilePicker({
  variant = 'button',
  label,
  hint,
  id,
  className,
  disabled,
  ...props
}: FilePickerProps) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const hintId = useId();
  // The hint keeps its full contrast: it may be what says why nothing more can be picked.
  const dimmed = disabled ? 'opacity-50' : undefined;
  const Icon = variant === 'dropzone' ? UploadIcon : PaperclipIcon;

  return (
    <div data-slot="file-picker" className={cn(filePickerVariants({ variant }), className)}>
      <Icon className={cn('text-muted-foreground', dimmed)} />
      <label htmlFor={inputId} className={dimmed}>
        {label}
      </label>
      {hint === undefined ? null : (
        <p id={hintId} className="text-muted-foreground text-xs/relaxed font-normal text-pretty">
          {hint}
        </p>
      )}
      <input
        id={inputId}
        type="file"
        disabled={disabled}
        aria-describedby={hint === undefined ? undefined : hintId}
        className="absolute inset-0 size-full cursor-pointer opacity-0 file:cursor-pointer disabled:cursor-not-allowed"
        {...props}
      />
    </div>
  );
}
