import { m } from '@c3/web-i18n';
import { Alert, AlertDescription, AlertTitle } from '@c3/web-ui/alert';
import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@c3/web-ui/alert-dialog';
import { Button } from '@c3/web-ui/button';

export interface RemoveAttachmentDialogProps {
  readonly open: boolean;
  readonly filename: string;
  readonly isRemoving: boolean;
  readonly errorMessage?: string | undefined;
  readonly requestId?: string | undefined;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

/** Confirmation dialog shown before permanently removing an Attachment from a Note. */
export default function RemoveAttachmentDialog({
  open,
  filename,
  isRemoving,
  errorMessage,
  requestId,
  onConfirm,
  onCancel,
}: RemoveAttachmentDialogProps) {
  return (
    <AlertDialog
      open={open}
      dismissible={!isRemoving}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !isRemoving) {
          onCancel();
        }
      }}
    >
      <AlertDialogHeader>
        <AlertDialogTitle>{m.remove_attachment_dialog_title()}</AlertDialogTitle>
        <AlertDialogDescription>
          {m.remove_attachment_dialog_description({ filename })}
        </AlertDialogDescription>
      </AlertDialogHeader>

      {errorMessage !== undefined ? (
        <Alert variant="destructive">
          <AlertTitle>{m.remove_attachment_dialog_error_title()}</AlertTitle>
          <AlertDescription>
            <p>{errorMessage}</p>
            {requestId ? (
              <p className="font-mono text-xs">
                {m.remove_attachment_dialog_request_id({ requestId })}
              </p>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      <AlertDialogFooter>
        <Button type="button" variant="outline" disabled={isRemoving} onClick={onCancel}>
          {m.remove_attachment_dialog_cancel()}
        </Button>
        <Button type="button" variant="destructive" disabled={isRemoving} onClick={onConfirm}>
          {isRemoving
            ? m.remove_attachment_dialog_removing()
            : m.remove_attachment_dialog_confirm()}
        </Button>
      </AlertDialogFooter>
    </AlertDialog>
  );
}
