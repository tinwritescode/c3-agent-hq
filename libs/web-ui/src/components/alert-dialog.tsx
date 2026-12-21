import { cn } from 'cn';
import * as React from 'react';

interface AlertDialogContextValue {
  readonly titleId: string;
  readonly descriptionId: string;
}

const AlertDialogContext = React.createContext<AlertDialogContextValue | null>(null);

export interface AlertDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** Allows closing with Escape; set to false while a destructive action is in flight. */
  readonly dismissible?: boolean;
  readonly className?: string | undefined;
  readonly children: React.ReactNode;
}

/**
 * Accessible modal alert dialog built on native `<dialog>` with `showModal()`.
 * Adds zero runtime dependencies and injects no inline `<style>` tags under strict CSP.
 */
function AlertDialog({
  open,
  onOpenChange,
  dismissible = true,
  className,
  children,
}: AlertDialogProps) {
  const titleId = React.useId();
  const descriptionId = React.useId();
  const contextValue = React.useMemo(() => ({ titleId, descriptionId }), [titleId, descriptionId]);

  if (!open) {
    return null;
  }

  return (
    <AlertDialogContext value={contextValue}>
      <AlertDialogModal
        titleId={titleId}
        descriptionId={descriptionId}
        dismissible={dismissible}
        className={className}
        onOpenChange={onOpenChange}
      >
        {children}
      </AlertDialogModal>
    </AlertDialogContext>
  );
}

interface AlertDialogModalProps {
  readonly titleId: string;
  readonly descriptionId: string;
  readonly dismissible: boolean;
  readonly className?: string | undefined;
  readonly onOpenChange: (open: boolean) => void;
  readonly children: React.ReactNode;
}

function AlertDialogModal({
  titleId,
  descriptionId,
  dismissible,
  className,
  onOpenChange,
  children,
}: AlertDialogModalProps) {
  const dialogRef = React.useRef<HTMLDialogElement | null>(null);

  React.useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return undefined;
    }
    if (!dialog.open) {
      dialog.showModal();
    }
    return () => {
      if (dialog.open) {
        dialog.close();
      }
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      data-slot="alert-dialog"
      onCancel={(event) => {
        event.preventDefault();
        if (dismissible) {
          onOpenChange(false);
        }
      }}
      className={cn(
        'bg-popover text-popover-foreground shadow-overlay fixed inset-0 m-auto max-h-[85dvh] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-2xl border transition-[translate] duration-200 ease-out backdrop:bg-black/50 backdrop:transition-opacity backdrop:duration-200 motion-reduce:transition-none dark:backdrop:bg-black/65 starting:translate-y-3 starting:backdrop:opacity-0',
        className,
      )}
    >
      <div className="flex flex-col gap-5 pt-6 *:mx-6">{children}</div>
    </dialog>
  );
}

function AlertDialogHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="alert-dialog-header"
      className={cn('flex flex-col gap-2 text-left', className)}
      {...props}
    />
  );
}

function AlertDialogTitle({ className, id, children, ...props }: React.ComponentProps<'h2'>) {
  const ctx = React.use(AlertDialogContext);
  return (
    <h2
      data-slot="alert-dialog-title"
      id={id ?? ctx?.titleId}
      className={cn('text-lg leading-snug font-semibold tracking-tight wrap-anywhere', className)}
      {...props}
    >
      {children}
    </h2>
  );
}

function AlertDialogDescription({ className, id, ...props }: React.ComponentProps<'p'>) {
  const ctx = React.use(AlertDialogContext);
  return (
    <p
      data-slot="alert-dialog-description"
      id={id ?? ctx?.descriptionId}
      className={cn('text-muted-foreground text-sm/relaxed text-pretty wrap-anywhere', className)}
      {...props}
    />
  );
}

function AlertDialogFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="alert-dialog-footer"
      className={cn(
        'bg-surface mx-0! mt-1 flex flex-col-reverse gap-2 border-t px-6 py-4 sm:flex-row sm:flex-wrap sm:justify-end',
        className,
      )}
      {...props}
    />
  );
}

export {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
};
