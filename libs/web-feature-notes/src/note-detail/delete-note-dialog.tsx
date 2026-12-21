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

export interface DeleteNoteDialogProps {
  readonly open: boolean;
  readonly noteTitle: string;
  readonly isDeleting: boolean;
  readonly errorMessage?: string | undefined;
  readonly requestId?: string | undefined;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

/** Confirmation dialog shown before permanently deleting a Note. */
export default function DeleteNoteDialog({
  open,
  noteTitle,
  isDeleting,
  errorMessage,
  requestId,
  onConfirm,
  onCancel,
}: DeleteNoteDialogProps) {
  return (
    <AlertDialog
      open={open}
      dismissible={!isDeleting}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !isDeleting) {
          onCancel();
        }
      }}
    >
      <AlertDialogHeader>
        <AlertDialogTitle>{m.delete_note_dialog_title()}</AlertDialogTitle>
        <AlertDialogDescription>
          {m.delete_note_dialog_description({ title: noteTitle })}
        </AlertDialogDescription>
      </AlertDialogHeader>

      {errorMessage !== undefined ? (
        <Alert variant="destructive">
          <AlertTitle>{m.delete_note_dialog_error_title()}</AlertTitle>
          <AlertDescription>
            <p>{errorMessage}</p>
            {requestId ? (
              <p className="font-mono text-xs">{m.delete_note_dialog_request_id({ requestId })}</p>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      <AlertDialogFooter>
        <Button type="button" variant="outline" disabled={isDeleting} onClick={onCancel}>
          {m.delete_note_dialog_cancel()}
        </Button>
        <Button type="button" variant="destructive" disabled={isDeleting} onClick={onConfirm}>
          {isDeleting ? m.delete_note_dialog_deleting() : m.delete_note_dialog_confirm()}
        </Button>
      </AlertDialogFooter>
    </AlertDialog>
  );
}
