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

export interface DeletedNoteDialogProps {
  readonly open: boolean;
  readonly isSavingAsNew: boolean;
  readonly errorMessage?: string | undefined;
  readonly requestId?: string | undefined;
  readonly onSaveAsNew: () => void;
  readonly onDiscard: () => void;
  readonly onCancel: () => void;
}

/**
 * Shown on 404 while saving a Note that was deleted on another device.
 * Lets the Owner save their Draft as a brand-new Note or discard it.
 */
export function DeletedNoteDialog({
  open,
  isSavingAsNew,
  errorMessage,
  requestId,
  onSaveAsNew,
  onDiscard,
  onCancel,
}: DeletedNoteDialogProps) {
  return (
    <AlertDialog
      open={open}
      dismissible={!isSavingAsNew}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !isSavingAsNew) {
          onCancel();
        }
      }}
    >
      <AlertDialogHeader>
        <AlertDialogTitle>{m.deleted_note_dialog_title()}</AlertDialogTitle>
        <AlertDialogDescription>{m.deleted_note_dialog_description()}</AlertDialogDescription>
      </AlertDialogHeader>

      {errorMessage !== undefined ? (
        <Alert variant="destructive">
          <AlertTitle>{m.deleted_note_dialog_error_title()}</AlertTitle>
          <AlertDescription>
            <p>{errorMessage}</p>
            {requestId ? (
              <p className="font-mono text-xs">{m.deleted_note_dialog_request_id({ requestId })}</p>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      <AlertDialogFooter>
        <Button
          type="button"
          variant="destructive-quiet"
          disabled={isSavingAsNew}
          onClick={onDiscard}
        >
          {m.deleted_note_dialog_discard()}
        </Button>
        <Button type="button" disabled={isSavingAsNew} onClick={onSaveAsNew}>
          {isSavingAsNew
            ? m.deleted_note_dialog_saving_as_new()
            : m.deleted_note_dialog_save_as_new()}
        </Button>
      </AlertDialogFooter>
    </AlertDialog>
  );
}
