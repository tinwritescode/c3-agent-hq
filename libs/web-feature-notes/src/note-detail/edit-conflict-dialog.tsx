import { m } from '@c3/web-i18n';
import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@c3/web-ui/alert-dialog';
import { Button } from '@c3/web-ui/button';
import { useState } from 'react';

export interface EditConflictDialogProps {
  readonly open: boolean;
  readonly baseVersion: number;
  readonly isLoadingNewest: boolean;
  readonly isOverwriting: boolean;
  readonly onLoadNewest: () => void;
  readonly onConfirmOverwrite: () => void;
  readonly onCancel: () => void;
}

/**
 * Shown on 412 or 409 when an edit started from an older Note Version.
 * Offers loading the newest Note Version (keeping the Draft alongside) or Overwrite (`If-Match: *`)
 * only after an explicit confirmation step. Never auto-merges.
 */
export function EditConflictDialog({
  open,
  baseVersion,
  isLoadingNewest,
  isOverwriting,
  onLoadNewest,
  onConfirmOverwrite,
  onCancel,
}: EditConflictDialogProps) {
  const [confirmingOverwrite, setConfirmingOverwrite] = useState(false);
  const busy = isLoadingNewest || isOverwriting;

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && !busy) {
      setConfirmingOverwrite(false);
      onCancel();
    }
  };

  return (
    <AlertDialog open={open} dismissible={!busy} onOpenChange={handleOpenChange}>
      {confirmingOverwrite ? (
        <>
          <AlertDialogHeader>
            <AlertDialogTitle>{m.edit_conflict_dialog_confirm_title()}</AlertDialogTitle>
            <AlertDialogDescription>
              {m.edit_conflict_dialog_confirm_description()}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => {
                setConfirmingOverwrite(false);
              }}
            >
              {m.edit_conflict_dialog_confirm_back()}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={busy}
              onClick={onConfirmOverwrite}
            >
              {isOverwriting
                ? m.edit_conflict_dialog_overwriting()
                : m.edit_conflict_dialog_confirm_submit()}
            </Button>
          </AlertDialogFooter>
        </>
      ) : (
        <>
          <AlertDialogHeader>
            <AlertDialogTitle>{m.edit_conflict_dialog_title()}</AlertDialogTitle>
            <AlertDialogDescription>
              {m.edit_conflict_dialog_description({ version: baseVersion })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setConfirmingOverwrite(false);
                onCancel();
              }}
            >
              {m.edit_conflict_dialog_cancel()}
            </Button>
            <Button
              type="button"
              variant="destructive-quiet"
              disabled={busy}
              onClick={() => {
                setConfirmingOverwrite(true);
              }}
            >
              {m.edit_conflict_dialog_overwrite()}
            </Button>
            <Button type="button" disabled={busy} onClick={onLoadNewest}>
              {isLoadingNewest
                ? m.edit_conflict_dialog_loading_newest()
                : m.edit_conflict_dialog_load_newest()}
            </Button>
          </AlertDialogFooter>
        </>
      )}
    </AlertDialog>
  );
}
